import { addDays } from "./dates";
import { originalFxAmount } from "./fx";
import { accountActiveOn } from "./memberLifecycle";
import { defaultKind, type Account, type Member, type Transaction } from "./types";

/**
 * What the Android app found in the bank messages on this phone. It is evidence,
 * not the ledger: nothing here changes a recorded total until someone adds it.
 */
const PHONE_KINDS = ["purchase", "cash", "transfer", "card_payment", "fee", "interest", "reversal", "other"] as const;
type PhoneKind = (typeof PHONE_KINDS)[number];

export interface PhoneAccountKey {
  bank: string;
  type: "card" | "account";
  /** Last digits the bank prints; empty when its texts never say. */
  ending: string;
}

export interface PhoneEntry extends PhoneAccountKey {
  id: string;
  at: number;
  date: string;
  /** Exact cents, in `currency`. */
  cents: number;
  currency: string;
  /** The same movement in the account's own currency, when the texts show it. */
  settledCents: number | null;
  settledCurrency: string;
  direction: "out" | "in";
  kind: PhoneKind;
  place: string;
  /** The other half of a transfer between two of these accounts. */
  pairId: string | null;
  /** The purchase this reversal cancels. */
  reversesId: string | null;
}

/** A change in an account's balance that none of its texts mention. */
export interface PhoneGap extends PhoneAccountKey {
  id: string;
  direction: "out" | "in";
  cents: number;
  currency: string;
  after: string;
  before: string;
  approximate: boolean;
  otherSideId: string | null;
  /** The bank's own notice says it was a transfer made from the phone. */
  noticed: boolean;
  answer: "known" | "unknown" | null;
}

export interface PhoneAccount extends PhoneAccountKey {
  currency: string;
  lastTextAt: number;
  /** Null when this bank's texts carry no balance, so nothing can be checked. */
  lastBalanceAt: number | null;
  count: number;
}

export interface PhoneReport {
  entries: PhoneEntry[];
  missing: PhoneGap[];
  accounts: PhoneAccount[];
  banks: { bank: string; lastTextAt: number; unreadAt: number[] }[];
  /** Ids of accounts whose texts the phone leaves out. Absent when the app is too old to do that. */
  notOurs?: string[];
}

const ISO_DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

type Raw = Record<string, unknown>;
const isText = (value: unknown): value is string => typeof value === "string";
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isDay = (value: unknown): value is string => isText(value) && ISO_DAY.test(value);
const orNull = (check: (value: unknown) => boolean) => (value: unknown) => value === null || check(value);
const isWay = (value: unknown) => value === "out" || value === "in";
const isKey = (raw: Raw) => isText(raw.bank) && (raw.type === "card" || raw.type === "account") && isText(raw.ending);

const VALID = {
  entries: (raw: Raw) => isKey(raw) && isText(raw.id) && isCount(raw.at) && isDay(raw.date) && isCount(raw.cents)
    && isText(raw.currency) && orNull(isCount)(raw.settledCents) && isText(raw.settledCurrency) && isWay(raw.direction)
    && (PHONE_KINDS as readonly unknown[]).includes(raw.kind) && isText(raw.place) && orNull(isText)(raw.pairId)
    && orNull(isText)(raw.reversesId),
  missing: (raw: Raw) => isKey(raw) && isText(raw.id) && isWay(raw.direction) && isCount(raw.cents) && isText(raw.currency)
    && isDay(raw.after) && isDay(raw.before) && typeof raw.approximate === "boolean" && orNull(isText)(raw.otherSideId)
    && typeof raw.noticed === "boolean" && [null, "known", "unknown"].includes(raw.answer as null),
  accounts: (raw: Raw) => isKey(raw) && isText(raw.currency) && isCount(raw.lastTextAt) && orNull(isCount)(raw.lastBalanceAt)
    && isCount(raw.count),
  banks: (raw: Raw) => isText(raw.bank) && isCount(raw.lastTextAt) && Array.isArray(raw.unreadAt) && raw.unreadAt.every(isCount),
};

/**
 * Accept the phone's report whole or not at all. The app and the page update
 * separately; quietly skipping a row it cannot read would hide money.
 */
export function readPhoneReport(value: unknown): PhoneReport | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Raw;
  const complete = Object.entries(VALID).every(([name, valid]) => {
    const rows = raw[name];
    return Array.isArray(rows) && rows.every((row) => Boolean(row) && typeof row === "object" && valid(row as Raw));
  });
  const notOurs = raw.notOurs === undefined || (Array.isArray(raw.notOurs) && raw.notOurs.every(isText));
  return complete && notOurs ? (value as PhoneReport) : null;
}

export const phoneAccountId = (key: PhoneAccountKey): string => `${key.bank}|${key.type}|${key.ending}`;

export function phoneAccountOf(id: string): PhoneAccountKey {
  const [bank = "", type, ending = ""] = id.split("|");
  return { bank, type: type === "card" ? "card" : "account", ending };
}

export function phoneAccountName(key: PhoneAccountKey): string {
  return `${key.bank} ${key.type}${key.ending ? ` ending ${key.ending}` : ""}`;
}

/** The account text a phone row carries, and the match pattern that links it. */
export function phoneAccountText(key: PhoneAccountKey): string {
  return `${key.bank} ${key.type} ${key.ending}`.replace(/[^A-Za-z0-9 ]/g, "").toUpperCase().trim();
}

/** A household account made from what the texts already say; whose it is stays a question unless one person lives here. */
export function accountFromTexts(id: string, key: PhoneAccount, members: readonly Member[]): Account {
  const solo = members.length === 1 ? members[0] : undefined;
  return {
    id, label: phoneAccountName(key), currency: key.currency, owner: solo?.id ?? "unassigned",
    beneficiaryDefault: solo ? "owner" : "review", match: [phoneAccountText(key)],
  };
}

const BANK_WORDS: Record<string, string[]> = {
  NTB: ["NTB", "NATIONS"],
  DFCC: ["DFCC"],
  "People's": ["PEOPLE"],
  Commercial: ["COMMERCIAL", "COMBANK"],
  Amana: ["AMANA"],
  Seylan: ["SEYLAN"],
  HNB: ["HNB", "HATTON"],
};

function endsAlike(text: string, ending: string): boolean {
  const last = text.match(/\d+/g)?.at(-1) ?? "";
  return last.length >= 3 && ending.length >= 3 && (last.endsWith(ending) || ending.endsWith(last));
}

/**
 * Which household account each phone account is. Only one clear answer counts;
 * two cards with the same ending stay unlinked until someone says which.
 */
export function linkPhoneAccounts(keys: readonly PhoneAccountKey[], accounts: readonly Account[], today: string): Map<string, Account> {
  const links = new Map<string, Account>();
  const active = accounts.filter((account) => accountActiveOn(account, today));
  for (const key of keys) {
    const exact = active.filter((account) => account.match.some((pattern) => pattern.trim().toUpperCase() === phoneAccountText(key)));
    const alike = active.filter((account) => {
      const texts = [account.label, ...account.match];
      const words = texts.join(" ").toUpperCase();
      const named = Object.entries(BANK_WORDS).filter(([, spellings]) => spellings.some((word) => words.includes(word))).map(([bank]) => bank);
      return texts.some((text) => endsAlike(text, key.ending)) && (!named.length || named.includes(key.bank));
    });
    const [account, ...others] = exact.length ? exact : alike;
    if (account && !others.length) links.set(phoneAccountId(key), account);
  }
  return links;
}

const TEXT_ROW = "text_";
/** A statement can print a purchase a few days from the moment it was approved. */
const POSTING_DAYS = 4;
/** What a bank finally charges for a foreign purchase can differ a little from the first hold. */
const FOREIGN_TOLERANCE = 0.05;

function daysApart(left: string, right: string): number {
  return Math.abs(Date.parse(`${left}T00:00:00Z`) - Date.parse(`${right}T00:00:00Z`)) / 86_400_000;
}

function sameAmount(entry: PhoneEntry, txn: Transaction): boolean {
  const cents = Math.round(txn.amount * 100);
  if (entry.settledCents !== null && cents === entry.settledCents) return true;
  const original = originalFxAmount(txn, entry.currency);
  if (original !== null) return Math.round(original * 100) === entry.cents;
  return entry.currency !== entry.settledCurrency && entry.settledCents !== null
    && Math.abs(cents - entry.settledCents) <= entry.settledCents * FOREIGN_TOLERANCE;
}

const wayOf = (txn: Transaction) => (txn.direction === "debit" ? "out" : "in");

/** Entry id to the ledger row that already records it. Each row answers for one text only. */
export function recordedEntries(
  entries: readonly PhoneEntry[],
  links: ReadonlyMap<string, Account>,
  transactions: readonly Transaction[],
): Map<string, string> {
  const byAccount = new Map<string, Transaction[]>();
  for (const txn of transactions) {
    if (txn.accountId) byAccount.set(txn.accountId, [...(byAccount.get(txn.accountId) ?? []), txn]);
  }
  const recorded = new Map<string, string>();
  const used = new Set<string>();
  const candidates: { entry: PhoneEntry; txn: Transaction; distance: number }[] = [];
  for (const entry of entries) {
    const account = links.get(phoneAccountId(entry));
    for (const txn of account ? byAccount.get(account.id) ?? [] : []) {
      if (txn.id === TEXT_ROW + entry.id) {
        recorded.set(entry.id, txn.id);
        used.add(txn.id);
      } else if (!txn.id.startsWith(TEXT_ROW) && wayOf(txn) === entry.direction && sameAmount(entry, txn)) {
        const distance = daysApart(entry.date, txn.date);
        if (distance <= POSTING_DAYS) candidates.push({ entry, txn, distance });
      }
    }
  }
  candidates.sort((left, right) => left.distance - right.distance || left.entry.at - right.entry.at || left.txn.id.localeCompare(right.txn.id));
  for (const { entry, txn } of candidates) {
    if (recorded.has(entry.id) || used.has(txn.id)) continue;
    recorded.set(entry.id, txn.id);
    used.add(txn.id);
  }
  return recorded;
}

/** Purchases a reversal cancelled, and the reversals themselves: together they are nothing. */
function cancelled(entries: readonly PhoneEntry[]): Set<string> {
  return new Set(entries.flatMap((entry) => (entry.reversesId ? [entry.id, entry.reversesId] : [])));
}

export interface PhoneMonth {
  /** Money out in this month that no ledger row records yet, newest first. */
  waiting: PhoneEntry[];
  /** Cards, cash and charges, in whole household-currency cents. */
  spentCents: number;
  /** Transfers to someone else. They may or may not be spending, so they are never mixed in. */
  sentCents: number;
  /** Entries whose amount in the household currency is not known yet. */
  unpriced: number;
}

/** This month as the texts tell it, on top of what the ledger already has. */
export function phoneMonth(
  report: PhoneReport,
  recorded: ReadonlyMap<string, string>,
  month: string,
  householdCurrency: string,
): PhoneMonth {
  const nothing = cancelled(report.entries);
  const waiting = report.entries
    .filter((entry) => entry.date.startsWith(month) && entry.direction === "out" && entry.kind !== "card_payment"
      && !entry.pairId && !nothing.has(entry.id) && !recorded.has(entry.id))
    .sort((left, right) => right.at - left.at);
  const priced = waiting.filter((entry) => entry.settledCents !== null && entry.settledCurrency === householdCurrency);
  const total = (rows: PhoneEntry[]) => rows.reduce((sum, entry) => sum + entry.settledCents!, 0);
  return {
    waiting,
    spentCents: total(priced.filter((entry) => entry.kind !== "transfer")),
    sentCents: total(priced.filter((entry) => entry.kind === "transfer")),
    unpriced: waiting.length - priced.length,
  };
}

/** Trying every mix of more rows than this proves nothing. */
const MAX_EDGE_ROWS = 12;

/**
 * The ledger rows that together are this change in the balance, to the cent, or
 * null. Weeks without a text leave one gap that is really every payment in
 * between. Rows inside it all belong to it. Only a row dated on its first or last
 * day may have happened just outside it. Reaching further would let one round
 * amount stand in for another, and a missing payment would go unnoticed.
 */
function rowsBehind(gap: PhoneGap, rows: readonly Transaction[]): Transaction[] | null {
  const signed = (txn: Transaction) => Math.round(txn.amount * 100) * (wayOf(txn) === "in" ? 1 : -1);
  const wanted = gap.direction === "in" ? gap.cents : -gap.cents;
  const inside = rows.filter((txn) => txn.date > gap.after && txn.date < gap.before);
  const left = wanted - inside.reduce((sum, txn) => sum + signed(txn), 0);
  const edges = rows.filter((txn) => txn.date === gap.after || txn.date === gap.before);
  if (edges.length > MAX_EDGE_ROWS) return null;
  // The total of every mix; bit n of a position says whether row n is in it.
  const totals = edges.reduce((sums, txn) => sums.concat(sums.map((sum) => sum + signed(txn))), [0]);
  const mix = totals.indexOf(left);
  return mix < 0 ? null : [...inside, ...edges.filter((_, index) => mix & (1 << index))];
}

/** After this many days without a text, the change is a total of whatever moved, hardly ever one payment. */
const LONG_GAP_DAYS = 7;

export const isLongGap = (gap: PhoneGap): boolean => daysApart(gap.after, gap.before) > LONG_GAP_DAYS;

/** Large movements no text and no ledger row explains, largest first; ones already recognised are gone. */
export function phoneQuestions(
  report: PhoneReport,
  links: ReadonlyMap<string, Account>,
  recorded: ReadonlyMap<string, string>,
  transactions: readonly Transaction[],
  options: { fromCents: number; since: string; householdCurrency: string },
): PhoneGap[] {
  const used = new Set(recorded.values());
  return report.missing
    .filter((gap) => gap.cents >= options.fromCents && gap.currency === options.householdCurrency && gap.before >= options.since
      && gap.answer !== "known" && !gap.otherSideId && !gap.noticed)
    .sort((left, right) => right.cents - left.cents)
    .filter((gap) => {
      const account = links.get(phoneAccountId(gap));
      const from = addDays(gap.after, -POSTING_DAYS);
      const to = addDays(gap.before, POSTING_DAYS);
      if (!account) return true;
      const near = transactions.filter((txn) => txn.accountId === account.id && !used.has(txn.id) && txn.date >= from && txn.date <= to);
      const row = near.find((txn) => wayOf(txn) === gap.direction && Math.round(txn.amount * 100) === gap.cents);
      const behind = row ? [row] : gap.approximate ? null : rowsBehind(gap, near);
      behind?.forEach((txn) => used.add(txn.id));
      return !behind;
    });
}

/** Statements stay the record for these banks: Mizan reads them, and adding texts too would count money twice. */
const STATEMENT_BANKS = new Set(["NTB", "DFCC"]);

/**
 * Money out that a text announced but the month's statement never charged. A
 * purchase in the last days before the statement closed may be on the next one.
 */
export function neverCharged(
  report: PhoneReport,
  links: ReadonlyMap<string, Account>,
  recorded: ReadonlyMap<string, string>,
  month: string,
): PhoneEntry[] {
  const nothing = cancelled(report.entries);
  return report.entries.filter((entry) => {
    const coverage = links.get(phoneAccountId(entry))?.coverage;
    return entry.date.startsWith(month) && entry.direction === "out" && entry.kind === "purchase"
      && !nothing.has(entry.id) && !recorded.has(entry.id)
      && coverage?.source === "statement" && addDays(entry.date, POSTING_DAYS + 1) <= coverage.throughDate;
  });
}

/** A ledger row made from what the texts say. */
function textRow(key: PhoneAccountKey, id: string, date: string, cents: number, direction: "out" | "in", description: string, note: string): Transaction {
  const way = direction === "out" ? "debit" : "credit";
  return {
    id: TEXT_ROW + id, date, description, amount: cents / 100, category: "uncategorized",
    beneficiary: { type: "unassigned" }, account: phoneAccountText(key), rawAccount: phoneAccountText(key),
    note, source: "imported", direction: way, kind: defaultKind(way),
  };
}

const FROM_TEXT = "From a bank text";

/**
 * Money out since `since` that no statement has brought in yet, as rows someone
 * can already say something about: "that became Singapore dollars".
 */
export function textRowsToExplain(
  report: PhoneReport,
  links: ReadonlyMap<string, Account>,
  recorded: ReadonlyMap<string, string>,
  since: string,
  householdCurrency: string,
): Transaction[] {
  const nothing = cancelled(report.entries);
  return report.entries.flatMap((entry) => {
    const account = links.get(phoneAccountId(entry));
    if (!account || entry.direction !== "out" || entry.date < since || entry.pairId || nothing.has(entry.id) || recorded.has(entry.id)) return [];
    if (entry.kind === "card_payment" || entry.settledCents === null || entry.settledCurrency !== householdCurrency) return [];
    const row = textRow(entry, entry.id, entry.date, entry.settledCents, "out", entry.place || (entry.kind === "cash" ? "Cash withdrawal" : phoneAccountName(entry)), FROM_TEXT);
    return [{ ...row, account: account.label, accountId: account.id }];
  });
}

export interface TextFill {
  account: Account;
  key: PhoneAccountKey;
  throughDate: string;
  rows: Transaction[];
  /** Foreign amounts with no household-currency figure in the texts. They are named, never guessed. */
  unpriced: PhoneEntry[];
  /** False when the texts carry no balance, so a silent movement cannot be ruled out. */
  checked: boolean;
}

/**
 * The rows that finish a month for accounts whose bank has no statement Mizan
 * can read. A balance change with no text becomes a row too, so the account
 * adds up to the cent instead of drifting.
 */
export function textFills(
  report: PhoneReport,
  links: ReadonlyMap<string, Account>,
  transactions: readonly Transaction[],
  month: string,
  monthEnd: string,
  householdCurrency: string,
): TextFill[] {
  const known = new Set(transactions.map((txn) => txn.id));
  const nothing = cancelled(report.entries);
  return report.accounts.flatMap((key): TextFill[] => {
    const id = phoneAccountId(key);
    const account = links.get(id);
    if (!account || STATEMENT_BANKS.has(key.bank) || account.coverage?.source === "statement" || key.currency !== householdCurrency) return [];
    if (account.cadence?.period === "manual" || (account.coverage && account.coverage.throughDate >= monthEnd)) return [];
    const after = account.coverage?.throughDate ?? addDays(`${month}-01`, -1);
    const inside = (date: string) => date > after && date <= monthEnd;
    const entries = report.entries.filter((entry) => phoneAccountId(entry) === id && inside(entry.date) && !nothing.has(entry.id));
    const priced = entries.filter((entry) => entry.settledCents !== null);
    const rows = [
      ...priced.map((entry) => textRow(key, entry.id, entry.date, entry.settledCents!, entry.direction, entry.place || phoneAccountName(key), FROM_TEXT)),
      ...report.missing.filter((gap) => phoneAccountId(gap) === id && inside(gap.before) && !gap.approximate).map((gap) =>
        textRow(key, gap.id, gap.before, gap.cents, gap.direction, gap.noticed || gap.otherSideId ? "Transfer" : "Balance change with no text",
          `From ${key.bank}'s printed balances, between ${gap.after} and ${gap.before}`)),
    ].filter((txn) => !known.has(txn.id));
    if (!rows.length && priced.length === entries.length) return [];
    return [{
      account, key, throughDate: monthEnd, rows: rows.sort((left, right) => left.date.localeCompare(right.date)),
      unpriced: entries.filter((entry) => entry.settledCents === null), checked: key.lastBalanceAt !== null,
    }];
  });
}

/**
 * Statement rows that repeat what a text already added. Someone may later find a
 * CSV for an account they had been closing from texts.
 */
export function withoutTextTwins(existing: readonly Transaction[], incoming: Transaction[]): Transaction[] {
  const left = existing.filter((txn) => txn.id.startsWith(TEXT_ROW));
  if (!left.length) return incoming;
  return incoming.filter((txn) => {
    if (txn.id.startsWith(TEXT_ROW)) return true;
    const twin = left.findIndex((text) => text.accountId === txn.accountId && Boolean(txn.accountId) && text.direction === txn.direction
      && Math.round(text.amount * 100) === Math.round(txn.amount * 100) && daysApart(text.date, txn.date) <= POSTING_DAYS);
    if (twin < 0) return true;
    left.splice(twin, 1);
    return false;
  });
}

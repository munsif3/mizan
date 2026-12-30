import type { DocumentData } from "firebase/firestore";
import type { Account, AppData, AssetHolding, Counterparty, CustomCategory, EfficiencyPlan, FixedCost, IncomeReceipt, Member, SharedContribution, Settlement, Transaction } from "../domain/types";
import { cloudCollectionsToAppData, safeDocId } from "./households";
import { onTopOf, sameDocument } from "../domain/mergeEdit";
import { receiptId } from "../domain/income";
import { cleanMerchant } from "../domain/rules";
import { planOrder, type StoredDocs } from "./syncPlan";
import type { CloudChange, CloudCollections, CloudCsvPreset, CloudMerchantRule, CloudSettings } from "./types";

/** The household as Firestore documents, and back. Pure: nothing here reads or writes the cloud. */

export const ORDER_FIELD = "__order";

/** The subcollections that make up one snapshot revision. */
export const SNAPSHOT_DATA_COLLECTIONS = [
  "transactions",
  "sharedContributions",
  "settlements",
  "accounts",
  "fixedCosts",
  "assetHoldings",
  "incomeReceipts",
  "efficiencyPlans",
  "members",
  "customCategories",
  "counterparties",
  "merchantRules",
  "csvPresets",
] as const;

export type DataCollection = (typeof SNAPSHOT_DATA_COLLECTIONS)[number];
export type HouseholdDocs = Record<DataCollection, StoredDocs>;

/** One document a save has to write, or delete when `next` is null. */
export interface DocumentChange {
  name: DataCollection;
  id: string;
  next: DocumentData | null;
}

/** The household exactly as Firestore last confirmed it, so a save compares without reading it all again. */
export interface ConfirmedHousehold {
  revision: string;
  /** Compare-and-swap identity of the save this copy was made from. */
  version: string;
  settings: CloudSettings;
  docs: HouseholdDocs;
  changes: CloudChange[];
}

export function cleanForFirestore(value: unknown): DocumentData {
  return JSON.parse(JSON.stringify(value)) as DocumentData;
}

function withoutWriteMetadata(value: DocumentData): DocumentData {
  const { updatedAt: _updatedAt, updatedBy: _updatedBy, ...rest } = value;
  return rest;
}

/** Same record for the person, whatever its position and whoever wrote it last. Undefined means not there. */
export function sameRecord(left: DocumentData | undefined, right: DocumentData | undefined): boolean {
  if (left === right) return true;
  return Boolean(left && right) && sameDocument(stripOrder(withoutWriteMetadata(left!)), stripOrder(withoutWriteMetadata(right!)));
}

function stripOrder<T>(data: DocumentData): T {
  const { [ORDER_FIELD]: _order, ...rest } = data;
  return rest as T;
}

function orderedItems<T>(docs: StoredDocs): T[] {
  return [...docs.values()]
    .map((data) => ({ order: Number(data[ORDER_FIELD] ?? 0), data: stripOrder<T>(data) }))
    .sort((a, b) => a.order - b.order)
    .map((item) => item.data);
}

function keyedItems<T>(docs: StoredDocs): T[] {
  return [...docs.values()] as T[];
}

export function appDataFromDocs(settings: CloudSettings, docs: HouseholdDocs): AppData {
  return cloudCollectionsToAppData({
    settings,
    transactions: orderedItems<Transaction>(docs.transactions),
    sharedContributions: orderedItems<SharedContribution>(docs.sharedContributions),
    settlements: orderedItems<Settlement>(docs.settlements),
    accounts: orderedItems<Account>(docs.accounts),
    fixedCosts: orderedItems<FixedCost>(docs.fixedCosts),
    assetHoldings: orderedItems<AssetHolding>(docs.assetHoldings),
    incomeReceipts: orderedItems<IncomeReceipt>(docs.incomeReceipts),
    efficiencyPlans: orderedItems<EfficiencyPlan>(docs.efficiencyPlans),
    members: orderedItems<Member>(docs.members),
    customCategories: orderedItems<CustomCategory>(docs.customCategories),
    counterparties: orderedItems<Counterparty>(docs.counterparties),
    merchantRules: keyedItems<CloudMerchantRule>(docs.merchantRules),
    csvPresets: keyedItems<CloudCsvPreset>(docs.csvPresets),
  });
}

function orderedDocs(items: Array<{ id: string }>, stored?: StoredDocs): StoredDocs {
  const orders = planOrder(items.map((item) => item.id), (id) => stored?.get(id)?.[ORDER_FIELD]);
  return new Map(items.map((item, index) => {
    const next = cleanForFirestore({ ...item, [ORDER_FIELD]: orders[index] });
    const current = stored?.get(item.id);
    return [item.id, current && sameDocument(current, next) ? current : next];
  }));
}

/** Settlement documents are immutable ledger evidence: only missing ids may be appended. */
function settlementDocs(items: Settlement[], stored?: StoredDocs): StoredDocs {
  const next: StoredDocs = new Map(stored);
  items.forEach((item, order) => {
    if (!next.has(item.id)) next.set(item.id, cleanForFirestore({ ...item, [ORDER_FIELD]: order }));
  });
  return next;
}

function keyedDocs<T>(items: T[], idOf: (item: T) => string, stored?: StoredDocs): StoredDocs {
  return new Map(items.map((item) => {
    const id = idOf(item);
    const next = cleanForFirestore(item);
    const current = stored?.get(id);
    return [id, current && sameDocument(withoutWriteMetadata(current), withoutWriteMetadata(next)) ? current : next];
  }));
}

/** Every document the household should hold. A document that is unchanged is the stored one itself. */
export function householdDocs(cloud: CloudCollections, stored?: HouseholdDocs): HouseholdDocs {
  return {
    transactions: orderedDocs(cloud.transactions, stored?.transactions),
    sharedContributions: orderedDocs(cloud.sharedContributions, stored?.sharedContributions),
    settlements: settlementDocs(cloud.settlements, stored?.settlements),
    accounts: orderedDocs(cloud.accounts, stored?.accounts),
    fixedCosts: orderedDocs(cloud.fixedCosts, stored?.fixedCosts),
    assetHoldings: orderedDocs(cloud.assetHoldings, stored?.assetHoldings),
    incomeReceipts: orderedDocs(cloud.incomeReceipts, stored?.incomeReceipts),
    efficiencyPlans: orderedDocs(cloud.efficiencyPlans, stored?.efficiencyPlans),
    members: orderedDocs(cloud.members, stored?.members),
    customCategories: orderedDocs(cloud.customCategories, stored?.customCategories),
    counterparties: orderedDocs(cloud.counterparties, stored?.counterparties),
    merchantRules: keyedDocs(cloud.merchantRules, (item) => safeDocId("rule", item.key), stored?.merchantRules),
    csvPresets: keyedDocs(cloud.csvPresets, (item) => safeDocId("csv", item.signature), stored?.csvPresets),
  };
}

/** The id a stored record is shown and saved under, whatever id it was stored with. */
function readAs(name: DataCollection, id: string, stored: DocumentData): string {
  if (name === "merchantRules") return safeDocId("rule", cleanMerchant(stored.key));
  if (name !== "incomeReceipts") return id;
  const { month, memberId, portionId } = stored;
  return receiptId(String(month ?? ""), String(memberId ?? "").trim(), String(portionId ?? "").trim());
}

/**
 * A page may be older than the version that wrote a record. Rows and fields it was
 * not shown stay as they are stored, and so does a record nobody changed.
 */
export function keepUnshown(edited: HouseholdDocs, shown: HouseholdDocs, stored: HouseholdDocs): HouseholdDocs {
  return Object.fromEntries(SNAPSHOT_DATA_COLLECTIONS.map((name) => {
    const kept: StoredDocs = new Map();
    for (const [id, next] of edited[name]) {
      const [before, current] = [shown[name].get(id), stored[name].get(id)];
      if (!before || !current) kept.set(id, next);
      else if (!sameRecord(next, before)) kept.set(id, onTopOf(next, before, current, true));
      else if (next[ORDER_FIELD] === before[ORDER_FIELD]) kept.set(id, current);
      else kept.set(id, { ...current, [ORDER_FIELD]: next[ORDER_FIELD] });
    }
    for (const [id, current] of stored[name]) {
      if (!edited[name].has(id) && !shown[name].has(id) && !shown[name].has(readAs(name, id, current))) kept.set(id, current);
    }
    return [name, kept];
  })) as HouseholdDocs;
}

export function changedDocs(stored: HouseholdDocs, next: HouseholdDocs): DocumentChange[] {
  return SNAPSHOT_DATA_COLLECTIONS.flatMap((name): DocumentChange[] => [
    ...[...stored[name].keys()].filter((id) => !next[name].has(id)).map((id) => ({ name, id, next: null })),
    ...[...next[name]].filter(([id, data]) => stored[name].get(id) !== data).map(([id, data]) => ({ name, id, next: data })),
  ]);
}

/** A change log entry this version understands: a known collection and one document id. */
export function isDocumentPath(path: string): boolean {
  const [name, id, ...rest] = path.split("/");
  return Boolean(id) && rest.length === 0 && (SNAPSHOT_DATA_COLLECTIONS as readonly string[]).includes(name!);
}

export function documentCount(docs: HouseholdDocs): number {
  return SNAPSHOT_DATA_COLLECTIONS.reduce((total, name) => total + docs[name].size, 0);
}

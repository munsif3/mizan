import { useCallback, useEffect, useState } from "react";
import {
  applyAccountBeneficiaryDefaults,
  applyAccounts,
} from "./domain/accounts";
import { confirmAccountCoverage, importedAccountCoverageCandidates } from "./domain/accountCoverage";
import {
  transitionAccounts,
  transitionAssetHoldings,
  transitionCategorizeMerchant,
  transitionClearSplit,
  transitionConfirmTransfer,
  transitionCounterparties,
  transitionCustomCategories,
  transitionDeleteRules,
  transitionIncomeReceipts,
  transitionFixedCosts,
  transitionMembers,
  transitionRememberMerchant,
  transitionRejectTransfer,
  transitionRemoveSharedContribution,
  transitionRemoveTransaction,
  transitionResetClassification,
  transitionSaveSplit,
  transitionSharedContribution,
  transitionTransactionAccount,
  transitionTransactionClassification,
  transitionUnlinkCommitment,
} from "./domain/appDataTransitions";
import { applyCommitments } from "./domain/commitments";
import { addMonths, isoDateOf, latestMonth, monthLabel, monthOf } from "./domain/dates";
import {
  sharedContributionError,
  type SharedContributionCandidate,
} from "./domain/contributions";
import { filterNew } from "./domain/dedupe";
import {
  confirmEfficiencyOutcome,
  createEfficiencyPlan,
  type EfficiencyPlanInput,
} from "./domain/efficiency";
import { convertAtRate, normalizeFxTransaction } from "./domain/fx";
import { removeReceipt, unlinkTransaction, type PortionResolution } from "./domain/income";
import type { IncomeCandidate } from "./domain/incomeMatch";
import { validLifecycleDate } from "./domain/memberLifecycle";
import {
  transitionCashBack, transitionCashCounted, transitionCashIn, transitionCashWasSpent,
  type CashIn, type CashPocket, type CashSpending,
} from "./domain/cashPockets";
import { changeBetween, undoLedgerChange, type LedgerChange } from "./domain/ledgerChange";
import { directionForKind } from "./domain/movements";
import { accountFromTexts, phoneAccountText, withoutTextTwins, type PhoneAccount, type TextFill } from "./domain/phoneTexts";
import { applyRules } from "./domain/rules";
import { restoredSettlements, stillOwed, undoableSettlement } from "./domain/settlements";
import {
  applyConfirmedPeriods,
  holdUnconvertedRows,
  resolveStatementEvidence,
  undoConfirmedPeriods,
  type CoverageUndoEntry,
  type HeldStatementRows,
  type StatementEvidence,
} from "./domain/statementEvidence";
import { needsClassificationReview } from "./domain/summary";
import type { Transfer } from "./domain/summary";
import {
  uid,
  type AppData,
  type AssetHolding,
  type CategoryKey,
  type Account,
  type Counterparty,
  type CustomCategory,
  type EfficiencyOpportunity,
  type EfficiencyOutcomeResult,
  type EfficiencyPlan,
  type FixedCost,
  type IncomeReceipt,
  type IncomePortion,
  type MerchantRule,
  type Member,
  type MemberId,
  type MovementKind,
  type SpendBeneficiary,
  type Split,
  type SharedContribution,
  type Transaction,
} from "./domain/types";
import { backupRequiresPassword, parseBackup, parseEncryptedBackup, serializeBackup } from "./storage/backup";
import { assertBackupFile } from "./security/resourceLimits";
import { hasLegacyLocalData } from "./storage/legacyBrowserData";
import { saveTextFile } from "./platform/saveFile";
import { openWithAny, readStatements, type StatementFailure } from "./app/readStatements";
import { useAppDerivedState } from "./app/useAppDerivedState";
import { useCash } from "./app/useCash";
import { usePhone } from "./app/usePhone";
import { EMPTY_LEDGER_FILTERS, useHouseholdSession } from "./app/useHouseholdSession";
import { AppPresentation, type AppPresentationModel, type ModalState } from "./app/AppPresentation";
import type { ImportRequest, ImportResult } from "./ui/ImportModal";
import type { AccountCoverageConfirmation } from "./ui/AccountCoverageConfirm";
import type { ManualEntry } from "./ui/ManualModal";

export function importedMonthContext(transactions: Pick<Transaction, "date">[]): {
  latest: string;
  spreadNotice: string;
} {
  const byMonth = new Map<string, number>();
  for (const transaction of transactions) {
    const month = monthOf(transaction.date);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) continue;
    byMonth.set(month, (byMonth.get(month) ?? 0) + 1);
  }
  const spread = [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, count]) => `${monthLabel(month)} (${count})`)
    .join(", ");
  return {
    latest: latestMonth(transactions),
    spreadNotice: byMonth.size > 1 ? `They span ${byMonth.size} months: ${spread}.` : "",
  };
}

interface UndoChange {
  label: string;
  change: LedgerChange;
  householdId: string;
}

/** Automatic coverage confirmations that can still be taken back this session. */
interface CoverageUndo {
  householdId: string;
  notice: string;
  entries: CoverageUndoEntry[];
}

interface IngestOptions {
  notes?: string[];
  scopedAccountId?: string;
  overlappingRows?: number;
  evidence?: StatementEvidence[];
  failedFiles?: StatementFailure[];
  /** The receipt this import continues, when files are retried in the same sitting. */
  earlier?: ImportResult;
}

export default function App() {
  const [undoChange, setUndoChange] = useState<UndoChange | null>(null);
  const [coverageUndo, setCoverageUndo] = useState<CoverageUndo | null>(null);
  const [ledgerUndo, setLedgerUndo] = useState<{ notice: string; householdId: string; change: LedgerChange } | null>(null);
  const [modal, setModal] = useState<ModalState>(null);
  const [pendingBackup, setPendingBackup] = useState<AppData | null>(null);
  const [backupPasswordRequest, setBackupPasswordRequest] = useState<
    { mode: "export" } | { mode: "import"; encryptedText: string } | null
  >(null);
  const [splitTxn, setSplitTxn] = useState<Transaction | null>(null);
  const [incomeConfirm, setIncomeConfirm] = useState<{ item: PortionResolution; candidate?: IncomeCandidate } | null>(null);
  const [contributionConfirm, setContributionConfirm] = useState<{
    candidate?: SharedContributionCandidate;
    expenseId?: string;
    contribution?: SharedContribution;
  } | null>(null);
  const [efficiencyReview, setEfficiencyReview] = useState<EfficiencyOpportunity | null>(null);
  const [efficiencyVerification, setEfficiencyVerification] = useState<EfficiencyOpportunity | null>(null);
  const [csvFile, setCsvFile] = useState<File | null>(null);
  /** Rows reconstructed from a statement with no verified parser, awaiting mapping. */
  const [statementTable, setStatementTable] = useState<{ rows: string[][]; signature: string } | null>(null);
  const [statementAccountId, setStatementAccountId] = useState<string | undefined>(undefined);

  const clearUndo = useCallback(() => setUndoChange(null), []);
  const resetTransientState = useCallback(() => {
    setModal(null);
    setCoverageUndo(null);
    setLedgerUndo(null);
    setPendingBackup(null);
    setBackupPasswordRequest(null);
    setSplitTxn(null);
    setIncomeConfirm(null);
    setContributionConfirm(null);
    setEfficiencyReview(null);
    setEfficiencyVerification(null);
    setCsvFile(null);
    setStatementTable(null);
    setStatementAccountId(undefined);
  }, []);
  const session = useHouseholdSession({ clearUndo, resetTransientState });
  const {
    repository,
    data,
    setData,
    legacyPresent,
    finishLegacyMigration,
    setView,
    month,
    setMonth,
    privacy,
    setLedgerFilters,
    setNotice,
    householdMeta,
    bootstrapPhase,
    saveAuthoritativeSnapshot,
    saveSettlement,
    auth,
  } = session;

  const derived = useAppDerivedState({
    data,
    month,
    setMonth,
    bootstrapPhase,
    privacy,
  });
  const {
    currentMonth,
    money,
  } = derived;

  const phone = usePhone(data, derived.today);
  const cash = useCash(data, phone?.reading, derived.today);

  /** Make one change that "Undo last" can take back. Only what it touched goes back: an import or a payment added since stays. */
  function changeLedger(label: string, apply: (previous: AppData) => AppData) {
    const next = apply(data);
    setLedgerUndo(null);
    setUndoChange({ label, change: changeBetween(data, next), householdId: householdMeta?.id ?? "" });
    setData((previous) => (previous === data ? next : apply(previous)));
  }

  /** The message that announces a change offers the way back for as long as it is showing. */
  function announceChange(message: string, change: LedgerChange) {
    setUndoChange(null);
    setLedgerUndo({ notice: message, householdId: householdMeta?.id ?? "", change });
    setNotice(message);
  }

  // The message stays in view while it can be undone, so it must not stay for good.
  useEffect(() => {
    if (!ledgerUndo) return;
    const timer = window.setTimeout(() => {
      setNotice((current) => (current === ledgerUndo.notice ? "" : current));
      setLedgerUndo(null);
    }, 30_000);
    return () => window.clearTimeout(timer);
  }, [ledgerUndo, setNotice]);

  function undoAnnouncedChange() {
    if (!ledgerUndo || ledgerUndo.householdId !== (householdMeta?.id ?? "")) return;
    setData((previous) => undoLedgerChange(previous, ledgerUndo.change));
    setLedgerUndo(null);
    setNotice("Undone.");
  }

  function undoLastLedgerChange() {
    if (!undoChange || undoChange.householdId !== (householdMeta?.id ?? "")) return;
    setData((previous) => undoLedgerChange(previous, undoChange.change));
    setNotice(`${undoChange.label} undone.`);
    setUndoChange(null);
  }

  /** Apply a protected, one-transaction classification override. */
  function classifyTransaction(
    id: string,
    patch: Partial<Pick<Transaction, "category" | "beneficiary" | "kind" | "counterpartyId" | "holdingId">>,
  ) {
    const current = data.transactions.find((item) => item.id === id);
    if (!current) return;
    changeLedger(`Classification for ${current.description}`, (previous) => transitionTransactionClassification(previous, id, patch).data);
    if (transitionTransactionClassification(data, id, patch).contributionLinkRemoved) {
      setNotice("Changing this loan may remove its contribution link if the three-row evidence is no longer valid.");
    }
  }

  function setTransactionCategory(id: string, category: CategoryKey) {
    classifyTransaction(id, { category });
  }

  function setTransactionBeneficiary(id: string, beneficiary: SpendBeneficiary) {
    classifyTransaction(id, { beneficiary });
  }

  function setTransactionKind(id: string, kind: MovementKind) {
    classifyTransaction(id, { kind });
  }

  function setTransactionCounterparty(id: string, counterpartyId: string | undefined) {
    classifyTransaction(id, { counterpartyId });
  }

  function setTransactionHolding(id: string, holdingId: string | undefined) {
    classifyTransaction(id, { holdingId });
  }

  function rememberTransactionMerchant(id: string) {
    const current = data.transactions.find((item) => item.id === id);
    if (!current) return;
    if (needsClassificationReview(current)) {
      setNotice("Choose both a purpose and who it was for before saving a merchant default.");
      return;
    }
    changeLedger(`Merchant rule for ${current.description}`, (previous) => transitionRememberMerchant(previous, id));
    setNotice(`${current.description} will now use this purpose and who it was for by default.`);
  }

  function setTransactionAccount(id: string, accountId: string) {
    const current = data.transactions.find((item) => item.id === id);
    const account = data.accounts.find((item) => item.id === accountId);
    if (!current || !account) return;
    changeLedger(`Account for ${current.description}`, (previous) => transitionTransactionAccount(previous, id, account));
  }

  function updateAccounts(accounts: Account[]) {
    setData((previous) => transitionAccounts(previous, accounts));
  }

  function updateFixedCosts(fixedCosts: FixedCost[]) {
    setData((previous) => transitionFixedCosts(previous, fixedCosts));
  }

  function updateAssetHoldings(assetHoldings: AssetHolding[]) {
    setData((previous) => transitionAssetHoldings(previous, assetHoldings));
  }

  /**
   * Save several merchant defaults as one ledger change. Accepting a queue of
   * suggestions is a single decision from the user's side, so it takes a single
   * undo and a single state update rather than N of each.
   */
  function categorizeMerchants(entries: { merchant: string; rule: MerchantRule }[]) {
    if (!entries.length) return;
    changeLedger(
      entries.length === 1 ? `Rule for ${entries[0]!.merchant}` : `${entries.length} merchant rules`,
      (previous) => entries.reduce((next, entry) => transitionCategorizeMerchant(next, entry.merchant, entry.rule), previous),
    );
  }

  function categorizeMerchant(merchant: string, rule: MerchantRule) {
    categorizeMerchants([{ merchant, rule }]);
  }

  function addManual(entry: ManualEntry) {
    const { accountId, foreign, ...manualEntry } = entry;
    const registeredAccount = accountId ? data.accounts.find((account) => account.id === accountId) : undefined;
    const typed: Transaction = {
      id: uid("txn"),
      source: "manual",
      direction: directionForKind(entry.kind),
      classificationLocked: true,
      ...manualEntry,
      account: registeredAccount?.label ?? entry.account,
      ...(registeredAccount ? { accountId: registeredAccount.id } : {}),
    };
    const txn = foreign ? convertAtRate(typed, foreign.currency, foreign.rate, data.settings.currency) : typed;
    if (!registeredAccount && txn.beneficiarySource === "account_default") delete txn.beneficiarySource;
    if (!txn.counterpartyId) delete txn.counterpartyId;
    setData((previous) => ({
      ...previous,
      transactions: [...previous.transactions, txn].sort((a, b) => a.date.localeCompare(b.date)),
    }));
    setMonth(monthOf(txn.date));
  }

  /** Shared tail for every import route: apply accounts + rules, dedupe, store, notify. */
  function ingestTransactions(parsed: Transaction[], options: IngestOptions = {}): ImportResult {
    const { notes = [], scopedAccountId, overlappingRows = 0, evidence = [], failedFiles = [], earlier } = options;
    // An import skips rows it already knows, so taking an earlier answer back afterwards could lose one.
    setLedgerUndo(null);
    const scopedAccount = scopedAccountId ? data.accounts.find((account) => account.id === scopedAccountId) : undefined;
    const scoped = scopedAccount
      ? parsed.map((txn) => ({
          ...txn,
          account: scopedAccount.label,
          accountId: scopedAccount.id,
          rawAccount: txn.rawAccount ?? txn.account,
        }))
      : parsed;
    const normalized = applyAccounts(scoped.map((txn) => normalizeFxTransaction(txn, data.settings.currency)), data.accounts);
    const { ready: resolvedRows, held: newlyHeld, duplicates: heldDuplicates } = holdUnconvertedRows(
      normalized, evidence, data.transactions, data.settings.currency, data.accounts,
    );
    const linked = withoutTextTwins(data.transactions, resolvedRows);
    const defaulted = applyAccountBeneficiaryDefaults(linked, data.accounts, data.settings.members);
    const ruled = applyCommitments(
      applyRules(defaulted, data.merchantRules, data.accounts, data.settings.members),
      data.fixedCosts,
      data.assetHoldings,
    );
    const fresh = filterNew(data.transactions, ruled);
    const duplicates = resolvedRows.length - fresh.length + overlappingRows + heldDuplicates;
    const needsReview = fresh.filter(needsClassificationReview).length;
    const importedMonths = importedMonthContext(fresh);
    const today = isoDateOf(new Date());

    // Evidence stays with the sitting: a file that opens on the second try can
    // close the gap that made an earlier one wait for review.
    const sittingEvidence = [...(earlier?.evidence ?? []), ...evidence];
    const held = newlyHeld.reduce<HeldStatementRows[]>((groups, group) => {
      const known = groups.find((item) => item.account === group.account && item.currency === group.currency);
      if (!known) return [...groups, group];
      const merged = { ...known, transactions: [...known.transactions, ...filterNew(known.transactions, group.transactions)] };
      return groups.map((item) => (item === known ? merged : item));
    }, earlier?.held ?? []);
    const waiting = new Set(held.map((group) => group.account));
    const confirmedByUid = auth.status === "signed-in" ? auth.user.uid : "";
    const resolved = confirmedByUid
      ? resolveStatementEvidence(sittingEvidence.filter((section) => !waiting.has(section.account)), data.accounts, today)
      : { confirmed: [], review: [], alreadyCovered: [] };
    const audit = { confirmedAt: new Date().toISOString(), confirmedByUid };
    const coverage = applyConfirmedPeriods(data.accounts, resolved.confirmed, audit);

    const answered = new Set([
      ...resolved.confirmed.map((period) => period.accountId),
      ...resolved.review.map((period) => period.accountId),
      ...resolved.alreadyCovered,
      ...(earlier?.confirmedCoverage ?? []).map((period) => period.accountId),
      ...held.flatMap((group) => group.transactions).map((txn) => txn.accountId ?? ""),
    ]);
    const candidates = new Map([
      ...(earlier?.coverageCandidates ?? []),
      ...importedAccountCoverageCandidates(ruled, data.accounts, today),
    ].filter((candidate) => !answered.has(candidate.accountId)).map((candidate) => [candidate.accountId, candidate]));
    const confirmedCoverage = [
      ...(earlier?.confirmedCoverage ?? []).filter((period) =>
        !resolved.confirmed.some((next) => next.accountId === period.accountId)),
      ...resolved.confirmed.map((period) => ({
        ...period,
        start: earlier?.confirmedCoverage?.find((previous) => previous.accountId === period.accountId)?.start ?? period.start,
      })),
    ].sort((left, right) => left.label.localeCompare(right.label));

    if (fresh.length || coverage.undo.length) {
      setData((previous) => ({
        ...previous,
        accounts: applyConfirmedPeriods(previous.accounts, resolved.confirmed, audit).accounts,
        transactions: fresh.length
          ? [...previous.transactions, ...filterNew(previous.transactions, ruled)].sort((a, b) => a.date.localeCompare(b.date))
          : previous.transactions,
      }));
    }
    if (fresh.length) {
      // A statement period straddles two months, and a stray posting can touch a
      // third. Land on the month the household is closing when the files feed it.
      const closing = addMonths(today.slice(0, 7), -1);
      setMonth(sittingEvidence.length && fresh.some((txn) => monthOf(txn.date) === closing) ? closing : importedMonths.latest);
    }

    // A card statement period straddles a calendar boundary, so an import
    // routinely lands rows in two months while the ledger below shows one.
    // Say so, or the month we land on looks like it lost the other rows.
    const failures = failedFiles.map((failure) => `${failure.name}: ${failure.message}`);
    const notice = [
      `Imported ${fresh.length} transaction${fresh.length === 1 ? "" : "s"}; skipped ${duplicates} duplicate${duplicates === 1 ? "" : "s"}.`,
      importedMonths.spreadNotice,
      coverage.undo.length ? `${coverage.undo.map((entry) => entry.label).join(", ")} marked up to date from the statement period.` : "",
      needsReview ? `${needsReview} need a purpose or who they were for — open Sort to review them.` : "",
      ...notes,
      ...failures,
    ].filter(Boolean).join(" ");
    setNotice(notice);
    if (coverage.undo.length) {
      const householdId = householdMeta?.id ?? "";
      const sitting = earlier && coverageUndo?.householdId === householdId ? coverageUndo.entries : [];
      setCoverageUndo({
        householdId,
        notice,
        entries: [
          ...sitting.filter((entry) => !coverage.undo.some((next) => next.accountId === entry.accountId)),
          // Two statements for one account in one sitting undo together.
          ...coverage.undo.map((entry) => ({
            ...entry,
            before: sitting.find((previous) => previous.accountId === entry.accountId)?.before ?? entry.before,
          })),
        ],
      });
    } else if (!earlier) {
      setCoverageUndo(null);
    }
    if (needsReview && session.view !== "balance") {
      setLedgerFilters(EMPTY_LEDGER_FILTERS);
      setView("sort");
    }
    return {
      imported: (earlier?.imported ?? 0) + fresh.length,
      duplicates: (earlier?.duplicates ?? 0) + duplicates,
      needsReview: (earlier?.needsReview ?? 0) + needsReview,
      failures,
      failedFiles,
      evidence: sittingEvidence,
      confirmedCoverage,
      coverageReview: resolved.review,
      coverageCandidates: [...candidates.values()],
      held,
      unlinkedAccounts: [...new Set([
        ...(earlier?.unlinkedAccounts ?? []),
        ...(evidence.length ? ruled.filter((txn) => !txn.accountId).map((txn) => txn.account) : []),
      ])].sort(),
    };
  }

  /**
   * Close an account's month from its bank texts, for a bank whose statements
   * Mizan cannot read. One tap adds the rows and marks the month covered.
   */
  function addTexts(fill: TextFill) {
    if (auth.status !== "signed-in") {
      setNotice("Sign in before adding bank texts.");
      return;
    }
    const audit = { confirmedAt: new Date().toISOString(), confirmedByUid: auth.user.uid, source: "manual" as const };
    const { imported } = ingestTransactions(fill.rows, {
      scopedAccountId: fill.account.id,
      // Texts are only added when they are in the household's currency, whatever the account is set to.
      evidence: [{ account: phoneAccountText(fill.key), currency: data.settings.currency }],
    });
    const covered = (previous: AppData): AppData => ({
      ...previous,
      accounts: previous.accounts.map((account) =>
        account.id === fill.account.id ? confirmAccountCoverage(account, fill.throughDate, audit) : account),
    });
    setData(covered);
    announceChange([
      `Added ${imported} row${imported === 1 ? "" : "s"} to ${fill.account.label} from its bank texts.`,
      fill.unpriced.length ? `${fill.unpriced.length} foreign amount${fill.unpriced.length === 1 ? " was" : "s were"} left out because no text gives the ${data.settings.currency} figure; add ${fill.unpriced.length === 1 ? "it" : "them"} by hand.` : "",
      fill.checked ? "" : "This bank's texts show no balance, so a missing one cannot be ruled out.",
    ].filter(Boolean).join(" "), {
      transactions: fill.rows.filter((row) => !data.transactions.some((known) => known.id === row.id)).map((row) => ({ id: row.id, before: null })),
      assetHoldings: [],
      accounts: changeBetween(data, covered(data)).accounts,
    });
  }

  function changeCash(message: string, apply: (previous: AppData) => AppData) {
    announceChange(message, changeBetween(data, apply(data)));
    setData(apply);
  }

  function cashIn(input: Omit<CashIn, "id">) {
    const id = uid("txn");
    changeCash(
      input.currency === data.settings.currency
        ? "Kept as cash, not counted as spending. Count what's left when you want to."
        : `${derived.exactMoney(input.received, input.currency)} saved. Count what's left when you're back; only what's gone counts as spending.`,
      (previous) => transitionCashIn(previous, { ...input, id }),
    );
  }

  function cashCounted(pocket: CashPocket, input: CashSpending & { date: string; left: number }) {
    const id = uid("txn");
    changeCash(
      `${derived.exactMoney(pocket.left - input.left, pocket.currency)} recorded as spent.`,
      (previous) => transitionCashCounted(previous, pocket, { ...input, id }),
    );
  }

  function cashBack(pocket: CashPocket, input: CashSpending & { date: string; amount: number; received: number; keptAsCash: boolean }) {
    const ids: [string, string, string] = [uid("txn"), uid("txn"), uid("txn")];
    changeCash(
      `${derived.exactMoney(input.amount, pocket.currency)} changed back.`,
      (previous) => transitionCashBack(previous, pocket, { ...input, ids }),
    );
  }

  function cashWasSpent(row: Transaction) {
    changeCash(`${money(row.amount)} counted as spent.`, (previous) => transitionCashWasSpent(previous, row));
  }

  function linkPhoneAccount(accountId: string, pattern: string) {
    updateAccounts(data.accounts.map((account) =>
      account.id === accountId && !account.match.includes(pattern) ? { ...account, match: [...account.match, pattern] } : account));
  }

  function addPhoneAccount(key: PhoneAccount) {
    updateAccounts([...data.accounts, accountFromTexts(uid("acc"), key, data.settings.members)]);
  }

  function confirmImportedAccountCoverage(
    confirmations: AccountCoverageConfirmation[],
    source: "statement" | "manual" = "statement",
  ) {
    if (auth.status !== "signed-in") {
      setNotice("Sign in before confirming account coverage.");
      return;
    }
    const confirmedByUid = auth.user.uid;
    const today = isoDateOf(new Date());
    const dates = new Map(confirmations
      .filter((item) => validLifecycleDate(item.throughDate) && item.throughDate <= today)
      .map((item) => [item.accountId, item.throughDate]));
    if (!dates.size) {
      setNotice("Choose at least one valid coverage date that is not in the future.");
      return;
    }
    const confirmedAt = new Date().toISOString();
    setData((previous) => ({
      ...previous,
      accounts: previous.accounts.map((account) => {
        const throughDate = dates.get(account.id);
        return throughDate ? confirmAccountCoverage(account, throughDate, { confirmedAt, confirmedByUid, source }) : account;
      }),
    }));
    setNotice(`Coverage confirmed for ${dates.size} account${dates.size === 1 ? "" : "s"}.`);
  }

  /** Take back automatic coverage only. Imported rows and every other edit stay. */
  function undoImportedCoverage(): string {
    if (!coverageUndo || coverageUndo.householdId !== (householdMeta?.id ?? "")) {
      return "There is no automatic update left to undo.";
    }
    const { entries } = coverageUndo;
    const outcome = undoConfirmedPeriods(data.accounts, entries);
    if (outcome.restored.length) {
      setData((previous) => ({ ...previous, accounts: undoConfirmedPeriods(previous.accounts, entries).accounts }));
    }
    const message = [
      outcome.restored.length
        ? `${outcome.restored.join(", ")} went back to the earlier up-to-date day. Imported transactions stay.`
        : "",
      outcome.superseded.length
        ? `${outcome.superseded.join(", ")} changed again after this import, so that newer answer was kept.`
        : "",
    ].filter(Boolean).join(" ");
    setCoverageUndo(null);
    setNotice(message);
    return message;
  }

  /**
   * Read a statement no verified parser recognized as a plain table and hand it
   * to the column mapper. The mapping step is the same explicit, user-confirmed
   * one the CSV route uses, so an unsupported bank stops being a dead end without
   * anything being guessed silently (ADR #12). PDF.js stays lazily imported.
   */
  async function mapStatementTable(file: File, passwords: string[], scopedAccountId?: string) {
    try {
      const { extractStatementTable } = await import("./import/pdfTable");
      const table = await openWithAny(passwords, (password) => extractStatementTable(file, password));
      if (!table.rows.length) {
        setNotice(`Mizan could not read a table out of ${file.name}.`);
        return;
      }
      setModal(null);
      setStatementTable({ rows: table.rows, signature: table.signature });
      setStatementAccountId(scopedAccountId);
      setCsvFile(file);
    } catch (error) {
      setNotice(`Could not read ${file.name}: ${(error as Error).message}`);
    }
  }

  async function importStatements(request: ImportRequest): Promise<ImportResult> {
    const { files, passwords, onProgress, scopedAccountId, earlier } = request;
    const scopedAccount = scopedAccountId ? data.accounts.find((account) => account.id === scopedAccountId) : undefined;
    try {
      const batch = await readStatements(files, passwords, onProgress, scopedAccount);
      return ingestTransactions(batch.transactions, {
        overlappingRows: batch.overlappingRows,
        evidence: batch.evidence,
        failedFiles: batch.failures,
        earlier,
      });
    } catch (error) {
      const message = (error as Error).message;
      return { ...ingestTransactions([], { earlier, notes: [message] }), failures: [message] };
    }
  }

  /** Bring in foreign rows at the rate the household just confirmed for them. */
  function importHeldRows(group: HeldStatementRows, rate: number, earlier: ImportResult): ImportResult {
    return ingestTransactions(
      group.transactions.map((txn) => convertAtRate(txn, group.currency, rate, data.settings.currency)),
      { earlier: { ...earlier, held: (earlier.held ?? []).filter((item) => item !== group) } },
    );
  }

  function updateMembers(members: Member[]) {
    const result = transitionMembers(data, members, new Date().toISOString());
    setData(result.data);
    if (result.removedMemberIds.length) {
      setLedgerFilters((current) => ({
        ...current,
        beneficiary: current.beneficiary.startsWith("member:")
          && result.removedMemberIds.includes(current.beneficiary.slice("member:".length)) ? "all" : current.beneficiary,
        payer: current.payer.startsWith("member:")
          && result.removedMemberIds.includes(current.payer.slice("member:".length)) ? "all" : current.payer,
      }));
    }
  }

  function recordIncomeReceipts(receipts: IncomeReceipt[]) {
    setData((previous) => transitionIncomeReceipts(previous, receipts));
    setIncomeConfirm(null);
  }

  function addOneOffIncome(memberId: string, portion: IncomePortion) {
    updateMembers(data.settings.members.map((member) => member.id === memberId
      ? { ...member, portions: [...member.portions, portion] }
      : member));
    setModal(null);
    setNotice(`${portion.label} added for ${monthLabel(portion.schedule.frequency === "one_off" ? portion.schedule.month : currentMonth)}.`);
  }

  function unlinkIncomeEvidence(transactionId: string) {
    setData((previous) => ({ ...previous, incomeReceipts: unlinkTransaction(previous.incomeReceipts, transactionId) }));
    setIncomeConfirm(null);
    setNotice("Statement evidence unlinked. Confirmed income amounts were preserved.");
  }

  function removeIncomeConfirmation(monthValue: string, memberId: MemberId, portionId: string) {
    setData((previous) => ({ ...previous, incomeReceipts: removeReceipt(previous.incomeReceipts, monthValue, memberId, portionId) }));
    setIncomeConfirm(null);
  }

  function saveSplit(id: string, split: Split) {
    setData((previous) => transitionSaveSplit(previous, id, split));
  }

  function clearSplit(id: string) {
    setData((previous) => transitionClearSplit(previous, id));
  }

  function removeTransaction(id: string) {
    const result = transitionRemoveTransaction(data, id);
    setData(result.data);
    if (result.contributionLinkRemoved) {
      setNotice("The linked contribution was removed and household settlement was recalculated.");
    }
  }

  function unlinkCommitment(transactionId: string) {
    setData((previous) => transitionUnlinkCommitment(previous, transactionId));
    setNotice("Imported payment unlinked from the commitment and returned to review.");
  }

  function deleteRules(merchants: string[]) {
    if (!merchants.length) return;
    const label = merchants.length === 1 ? `Rule for ${merchants[0]}` : `${merchants.length} merchant rules`;
    changeLedger(label, (previous) => transitionDeleteRules(previous, merchants));
    setNotice(merchants.length === 1
      ? `Removed the rule for ${merchants[0]}; affected rows returned to review.`
      : `Removed ${merchants.length} merchant rules; affected rows returned to review.`);
  }

  function resetTransactionClassification(id: string) {
    const current = data.transactions.find((txn) => txn.id === id);
    if (!current) return;
    changeLedger(`Classification for ${current.description}`, (previous) => transitionResetClassification(previous, id));
    setNotice(`${current.description} returned to review as a one-transaction override.`);
  }

  function updateCounterparties(counterparties: Counterparty[]) {
    setData((previous) => transitionCounterparties(previous, counterparties));
  }

  function updateCustomCategories(customCategories: CustomCategory[]) {
    const retainedCategoryKeys = new Set(customCategories.map((category) => `custom:${category.id}`));
    setData((previous) => transitionCustomCategories(previous, customCategories, new Date().toISOString()));
    setLedgerFilters((current) => current.category.startsWith("custom:")
      && !retainedCategoryKeys.has(current.category)
      ? { ...current, category: "all" }
      : current);
  }

  /** Confirm a suggested transfer pair: mark both legs internal_transfer (not spend). */
  function confirmTransfer(debitId: string, creditId: string) {
    const debit = data.transactions.find((txn) => txn.id === debitId);
    changeLedger(`Transfer${debit ? ` for ${debit.description}` : ""}`, (previous) => transitionConfirmTransfer(previous, debitId, creditId));
  }

  function rejectTransfer(debitId: string, creditId: string) {
    const debit = data.transactions.find((txn) => txn.id === debitId);
    changeLedger(`Answer${debit ? ` for ${debit.description}` : ""}`, (previous) => transitionRejectTransfer(previous, debitId, creditId));
  }

  function saveSharedContribution(contribution: SharedContribution) {
    const error = sharedContributionError(contribution, data.transactions, data.accounts, data.settings.members, data.sharedContributions);
    if (error) {
      setNotice(`Could not link contribution: ${error}`);
      return;
    }
    const contributor = data.settings.members.find((member) => member.id === contribution.contributorMemberId);
    changeLedger(`Contribution from ${contributor?.name ?? "household member"}`, (previous) => transitionSharedContribution(previous, contribution));
    setContributionConfirm(null);
    setNotice(`${contributor?.name ?? "Household member"}'s ${money(contribution.amount)} contribution is linked to the loan payment.`);
  }

  function removeSharedContribution(id: string) {
    setData((previous) => transitionRemoveSharedContribution(previous, id));
    setContributionConfirm(null);
    setNotice("The contribution link was removed; its transfer rows remain internal transfers and settlement was recalculated.");
  }

  function exportBackup() {
    setBackupPasswordRequest({ mode: "export" });
  }

  async function completeBackupPassword(password: string) {
    if (!backupPasswordRequest) return;
    if (backupPasswordRequest.mode === "export") {
      const encrypted = await serializeBackup(data, password);
      const saved = await saveTextFile(`mizan-backup-${isoDateOf(new Date())}.mizan`, encrypted, "application/json");
      setBackupPasswordRequest(null);
      if (!saved) {
        setNotice("No backup was saved.");
        return;
      }
      setNotice("Encrypted backup saved. Keep its password separately; Mizan cannot recover it.");
      return;
    }
    const nextData = await parseEncryptedBackup(backupPasswordRequest.encryptedText, password);
    setPendingBackup(nextData);
    setBackupPasswordRequest(null);
  }

  function importBackup(file: File) {
    if (!repository) {
      setNotice("Create or join a Firestore household before importing a backup.");
      return;
    }
    try {
      assertBackupFile(file);
    } catch (error) {
      setNotice(`That backup file could not be imported: ${(error as Error).message}`);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const backupText = String(reader.result);
        if (backupRequiresPassword(backupText)) {
          setBackupPasswordRequest({ mode: "import", encryptedText: backupText });
          return;
        }
        const nextData = parseBackup(backupText);
        setPendingBackup(nextData);
      } catch (error) {
        setNotice(`That backup file could not be imported: ${(error as Error).message}`);
      }
    };
    reader.onerror = () => setNotice("That backup file could not be read.");
    reader.readAsText(file);
  }

  async function confirmBackupImport() {
    if (!pendingBackup || !repository || auth.status !== "signed-in" || !householdMeta) return;
    const backup = pendingBackup;
    const { uid: restoredBy } = auth.user;
    const householdId = householdMeta.id;
    let takenOver = 0;
    try {
      await saveAuthoritativeSnapshot(repository, (household) => {
        const settlements = restoredSettlements(backup.settlements, household.settlements, householdId, restoredBy);
        takenOver = settlements.filter((item, index) => item.settledByUid !== backup.settlements[index]!.settledByUid).length;
        return { ...backup, settlements };
      });
      setPendingBackup(null);
      setUndoChange(null);
      setNotice(`Backup imported to Firestore.${takenOver
        ? ` ${takenOver} settlement${takenOver === 1 ? "" : "s"} someone else had recorded ${takenOver === 1 ? "is" : "are"} now recorded by you.`
        : ""}`);
    } catch (error) {
      setNotice(`That backup file could not be imported: ${(error as Error).message}`);
    }
  }

  function clearAllData() {
    if (!legacyPresent && !hasLegacyLocalData()) {
      setNotice("No legacy browser financial data was found.");
      return;
    }
    finishLegacyMigration();
    setNotice("Legacy browser financial data cleared.");
  }

  async function markSettled(transfer: Transfer) {
    if (auth.status !== "signed-in" || !householdMeta) {
      setNotice("Sign in to record a household settlement.");
      return;
    }
    const { uid: settledByUid } = auth.user;
    const householdId = householdMeta.id;
    try {
      const recorded = await saveSettlement((household) => stillOwed(household, currentMonth, transfer) ? {
        id: uid("settlement"),
        householdId,
        month: currentMonth,
        fromMemberId: transfer.fromId,
        toMemberId: transfer.toId,
        amount: transfer.amount,
        settledAt: new Date().toISOString(),
        settledByUid,
      } : null);
      setNotice(recorded
        ? "Settlement recorded. This month’s figures were not changed."
        : "Nothing was recorded: what is owed has changed. Check the new amount first.");
    } catch (error) {
      setNotice(`Settlement could not be recorded: ${(error as Error).message}`);
    }
  }

  async function undoLastSettlement() {
    if (auth.status !== "signed-in" || !householdMeta) return;
    const { uid: settledByUid } = auth.user;
    const householdId = householdMeta.id;
    try {
      const recorded = await saveSettlement((household) => {
        const latest = undoableSettlement(household.settlements, householdId, currentMonth, settledByUid);
        return latest && { ...latest, id: uid("settlement"), amount: -latest.amount, settledAt: new Date().toISOString() };
      });
      if (recorded) setNotice("The last settlement was undone. This month’s figures were not changed.");
    } catch (error) {
      setNotice(`Settlement undo could not be recorded: ${(error as Error).message}`);
    }
  }

  function saveEfficiencyDecision(opportunity: EfficiencyOpportunity, input: EfficiencyPlanInput): EfficiencyPlan {
    const existing = opportunity.planId
      ? data.efficiencyPlans.find((plan) => plan.id === opportunity.planId)
      : undefined;
    const plan = createEfficiencyPlan(opportunity, input, currentMonth, new Date().toISOString(), existing);
    setData((previous) => ({
      ...previous,
      efficiencyPlans: [...previous.efficiencyPlans.filter((item) => item.id !== plan.id), plan],
    }));
    setEfficiencyReview(null);
    setNotice(input.action === "keep"
      ? "Value check recorded. Mizan will revisit it in six months or after a material price increase."
      : "Efficiency plan saved to the shared household board.");
    return plan;
  }

  function verifyEfficiencyOutcome(opportunity: EfficiencyOpportunity, result: EfficiencyOutcomeResult) {
    const plan = opportunity.planId
      ? data.efficiencyPlans.find((item) => item.id === opportunity.planId)
      : undefined;
    if (!plan) {
      setNotice("That efficiency plan changed. Reopen the opportunity and try again.");
      setEfficiencyVerification(null);
      return;
    }
    const confirmed = confirmEfficiencyOutcome(plan, opportunity, result, new Date().toISOString());
    setData((previous) => ({
      ...previous,
      efficiencyPlans: previous.efficiencyPlans.map((item) => item.id === confirmed.id ? confirmed : item),
    }));
    setEfficiencyVerification(null);
    setNotice("Efficiency outcome recorded as an informational comparison. Ledger savings were not changed.");
  }

  const presentationModel: AppPresentationModel = {
    session,
    derived,
    phone,
    cash,
    ui: {
      modal,
      setModal,
      pendingBackup,
      setPendingBackup,
      backupPasswordRequest,
      setBackupPasswordRequest,
      splitTxn,
      setSplitTxn,
      incomeConfirm,
      setIncomeConfirm,
      contributionConfirm,
      setContributionConfirm,
      efficiencyReview,
      setEfficiencyReview,
      efficiencyVerification,
      setEfficiencyVerification,
      csvFile,
      setCsvFile,
      statementTable,
      setStatementTable,
      statementAccountId,
      setStatementAccountId,
      undoChange,
      ledgerUndoNotice: ledgerUndo?.householdId === (householdMeta?.id ?? "") ? ledgerUndo.notice : "",
      coverageUndoNotice: coverageUndo?.householdId === (householdMeta?.id ?? "") ? coverageUndo.notice : "",
    },
    actions: {
      household: {
        updateMembers,
        updateCounterparties,
        updateCustomCategories,
        addOneOffIncome,
        markSettled,
        undoLastSettlement,
      },
      budget: {
        updateAccounts,
        linkPhoneAccount,
        addPhoneAccount,
        updateFixedCosts,
        updateAssetHoldings,
        deleteRules,
        saveEfficiencyDecision,
        verifyEfficiencyOutcome,
      },
      ledger: {
        addManual,
        importStatements,
        mapStatementTable,
        ingestTransactions,
        importHeldRows,
        addTexts,
        cashIn,
        cashCounted,
        cashBack,
        cashWasSpent,
        confirmImportedAccountCoverage,
        undoImportedCoverage,
        setTransactionCategory,
        setTransactionBeneficiary,
        setTransactionKind,
        setTransactionCounterparty,
        setTransactionHolding,
        setTransactionAccount,
        categorizeMerchant,
        categorizeMerchants,
        rememberTransactionMerchant,
        undoLastLedgerChange,
        undoAnnouncedChange,
        resetTransactionClassification,
        unlinkCommitment,
        confirmTransfer,
        rejectTransfer,
        removeTransaction,
        saveSplit,
        clearSplit,
        recordIncomeReceipts,
        removeIncomeConfirmation,
        unlinkIncomeEvidence,
        saveSharedContribution,
        removeSharedContribution,
      },
      maintenance: {
        exportBackup,
        completeBackupPassword,
        importBackup,
        confirmBackupImport,
        clearAllData,
      },
    },
  };
  return <AppPresentation model={presentationModel} />;
}

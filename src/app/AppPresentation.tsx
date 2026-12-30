import type { ComponentProps, CSSProperties, Dispatch, SetStateAction } from "react";
import { lazy, Suspense, useEffect, useState } from "react";
import { Eye, EyeOff, Moon, Settings, Sun } from "lucide-react";
import { monthOf } from "../domain/dates";
import type { Transfer } from "../domain/summary";
import { eligibleCredits, type IncomeCandidate } from "../domain/incomeMatch";
import type { EfficiencyPlanInput } from "../domain/efficiency";
import type {
  Account,
  AppData,
  AssetHolding,
  CategoryKey,
  Counterparty,
  CustomCategory,
  EfficiencyOpportunity,
  EfficiencyOutcomeResult,
  EfficiencyPlan,
  FixedCost,
  IncomeReceipt,
  Member,
  MemberId,
  MerchantRule,
  MovementKind,
  SharedContribution,
  SpendBeneficiary,
  Split,
  Transaction,
  MonthlyClose as MonthlyCloseRecord,
  MonthlyCloseStep,
} from "../domain/types";
import { closeStateFor, monthlyCloseId, monthlyCloseState } from "../domain/monthlyClose";
import { undoableSettlement } from "../domain/settlements";
import { hasLocalFinancialData } from "../household/households";
import type { ImportResult } from "../ui/ImportModal";
import type { AccountCoverageConfirmation } from "../ui/AccountCoverageConfirm";
import type { ManualEntry } from "../ui/ManualModal";
import { AuthGate } from "../ui/AuthGate";
import { Alert, Button, ConfirmDialog, IconButton, PageHeader, Skeleton } from "../ui/bits";
import { ConflictRecoveryDialog } from "../ui/ConflictRecoveryDialog";
import { LockScreen } from "../ui/OfflineCopy";
import { CreateHouseholdDialog, JoinHouseholdDialog } from "../ui/HouseholdDialogs";
import { isSyncProblem, syncChipLabel } from "./syncState";
import { AppRail } from "../ui/AppRail";
import { BalanceConfidenceChip, BalanceView } from "../ui/BalanceView";
import { BooksView } from "../ui/BooksView";
import { CatchUpView } from "../ui/CatchUpView";
import type { HomeViewProps } from "../ui/HomeView";
import { MonthNavigator } from "../ui/MonthNavigator";
import { OnboardingView } from "../ui/OnboardingView";
import { SortView } from "../ui/SortView";
import { MonthlyClose } from "../ui/MonthlyClose";
import { TransactionsView } from "../ui/TransactionsView";
import type { AppDerivedState } from "./useAppDerivedState";
import type { Cash } from "./useCash";
import type { Phone } from "./usePhone";
import type { CashModalProps } from "../ui/CashModal";
import type { CashTask } from "../ui/CashCard";
import type { PhoneAccount, TextFill } from "../domain/phoneTexts";
import { handlePhoneBack } from "../platform/phone";
import type { HouseholdSession, View } from "./useHouseholdSession";
import { EMPTY_LEDGER_FILTERS } from "./useHouseholdSession";
import {
  DEFAULT_SETTINGS_TARGET,
  type SettingsTarget,
} from "./settingsTarget";

// History, Settings, import tooling, and the secondary modals are split into
// their own chunks so their code (and heavy dependencies such as the statement
// parsers) is fetched only when a user opens the matching screen or modal.
const HistoryView = lazy(() => import("../ui/HistoryView").then((m) => ({ default: m.HistoryView })));
const SettingsModal = lazy(() => import("../ui/SettingsModal").then((m) => ({ default: m.SettingsModal })));
const ClearTransactionsModal = lazy(() => import("../ui/ClearTransactionsModal").then((m) => ({ default: m.ClearTransactionsModal })));
const ResetHouseholdModal = lazy(() => import("../ui/ResetHouseholdModal").then((m) => ({ default: m.ResetHouseholdModal })));
const ImportModal = lazy(() => import("../ui/ImportModal").then((m) => ({ default: m.ImportModal })));
const CsvImportModal = lazy(() => import("../ui/CsvImportModal").then((m) => ({ default: m.CsvImportModal })));
const ManualModal = lazy(() => import("../ui/ManualModal").then((m) => ({ default: m.ManualModal })));
const CashModal = lazy(() => import("../ui/CashModal").then((m) => ({ default: m.CashModal })));
const PhoneModal = lazy(() => import("../ui/PhoneModal").then((m) => ({ default: m.PhoneModal })));
const IncomeConfirmModal = lazy(() => import("../ui/IncomeConfirmModal").then((m) => ({ default: m.IncomeConfirmModal })));
const OneOffIncomeModal = lazy(() => import("../ui/OneOffIncomeModal").then((m) => ({ default: m.OneOffIncomeModal })));
const SharedContributionModal = lazy(() => import("../ui/SharedContributionModal").then((m) => ({ default: m.SharedContributionModal })));
const SplitModal = lazy(() => import("../ui/SplitModal").then((m) => ({ default: m.SplitModal })));
const EfficiencyOutcomeModal = lazy(() => import("../ui/EfficiencyModal").then((m) => ({ default: m.EfficiencyOutcomeModal })));
const EfficiencyReviewModal = lazy(() => import("../ui/EfficiencyModal").then((m) => ({ default: m.EfficiencyReviewModal })));
const BackupPasswordDialog = lazy(() => import("../ui/BackupPasswordDialog").then((m) => ({ default: m.BackupPasswordDialog })));

type SimpleModalKind = "import" | "manual" | "phone" | "one-off-income" | "clear-transactions" | "reset";

export type ModalState =
  | null
  | { kind: SimpleModalKind; accountId?: string }
  | { kind: "cash"; task: CashTask }
  | { kind: "settings"; target: SettingsTarget };

interface UndoChange {
  label: string;
  householdId: string;
}

interface PresentationUiState {
  modal: ModalState;
  setModal: Dispatch<SetStateAction<ModalState>>;
  pendingBackup: AppData | null;
  setPendingBackup: Dispatch<SetStateAction<AppData | null>>;
  backupPasswordRequest: { mode: "export" } | { mode: "import"; encryptedText: string } | null;
  setBackupPasswordRequest: Dispatch<SetStateAction<
    { mode: "export" } | { mode: "import"; encryptedText: string } | null
  >>;
  splitTxn: Transaction | null;
  setSplitTxn: Dispatch<SetStateAction<Transaction | null>>;
  incomeConfirm: { item: ComponentProps<typeof IncomeConfirmModal>["item"]; candidate?: IncomeCandidate } | null;
  setIncomeConfirm: Dispatch<SetStateAction<{ item: ComponentProps<typeof IncomeConfirmModal>["item"]; candidate?: IncomeCandidate } | null>>;
  contributionConfirm: {
    candidate?: ComponentProps<typeof SharedContributionModal>["candidate"];
    expenseId?: string;
    contribution?: SharedContribution;
  } | null;
  setContributionConfirm: Dispatch<SetStateAction<{
    candidate?: ComponentProps<typeof SharedContributionModal>["candidate"];
    expenseId?: string;
    contribution?: SharedContribution;
  } | null>>;
  efficiencyReview: EfficiencyOpportunity | null;
  setEfficiencyReview: Dispatch<SetStateAction<EfficiencyOpportunity | null>>;
  efficiencyVerification: EfficiencyOpportunity | null;
  setEfficiencyVerification: Dispatch<SetStateAction<EfficiencyOpportunity | null>>;
  csvFile: File | null;
  setCsvFile: Dispatch<SetStateAction<File | null>>;
  statementTable: { rows: string[][]; signature: string } | null;
  setStatementTable: Dispatch<SetStateAction<{ rows: string[][]; signature: string } | null>>;
  statementAccountId?: string;
  setStatementAccountId: Dispatch<SetStateAction<string | undefined>>;
  undoChange: UndoChange | null;
  /** The notice that announced automatic coverage, while it can still be undone. */
  coverageUndoNotice: string;
  /** The notice that announced a cash answer or bank texts, while it can still be undone. */
  ledgerUndoNotice: string;
}

interface PresentationActions {
  household: {
    updateMembers: (members: Member[]) => void;
    updateCounterparties: (counterparties: Counterparty[]) => void;
    updateCustomCategories: (categories: CustomCategory[]) => void;
    addOneOffIncome: ComponentProps<typeof OneOffIncomeModal>["onSave"];
    markSettled: (transfer: Transfer) => Promise<void>;
    undoLastSettlement: () => Promise<void>;
  };
  budget: {
    updateAccounts: (accounts: Account[]) => void;
    linkPhoneAccount: (accountId: string, pattern: string) => void;
    addPhoneAccount: (key: PhoneAccount) => void;
    updateFixedCosts: (fixedCosts: FixedCost[]) => void;
    updateAssetHoldings: (holdings: AssetHolding[]) => void;
    deleteRules: (merchants: string[]) => void;
    saveEfficiencyDecision: (opportunity: EfficiencyOpportunity, input: EfficiencyPlanInput) => EfficiencyPlan;
    verifyEfficiencyOutcome: (opportunity: EfficiencyOpportunity, result: EfficiencyOutcomeResult) => void;
  };
  ledger: {
    addManual: (entry: ManualEntry) => void;
    importStatements: ComponentProps<typeof ImportModal>["onImport"];
    mapStatementTable: ComponentProps<typeof ImportModal>["onMapStatement"];
    ingestTransactions: (transactions: Transaction[], options?: { notes?: string[]; scopedAccountId?: string }) => ImportResult;
    importHeldRows: NonNullable<ComponentProps<typeof ImportModal>["onImportHeld"]>;
    addTexts: (fill: TextFill) => void;
    cashIn: CashModalProps["onCashIn"];
    cashCounted: CashModalProps["onCounted"];
    cashBack: CashModalProps["onCashBack"];
    cashWasSpent: (row: Transaction) => void;
    undoImportedCoverage: () => string;
    confirmImportedAccountCoverage: (confirmations: AccountCoverageConfirmation[], source?: "statement" | "manual") => void;
    setTransactionCategory: (id: string, category: CategoryKey) => void;
    setTransactionBeneficiary: (id: string, beneficiary: SpendBeneficiary) => void;
    setTransactionKind: (id: string, kind: MovementKind) => void;
    setTransactionCounterparty: (id: string, counterpartyId: string | undefined) => void;
    setTransactionAccount: (id: string, accountId: string) => void;
    setTransactionHolding: (id: string, holdingId: string | undefined) => void;
    categorizeMerchant: (merchant: string, rule: MerchantRule) => void;
    categorizeMerchants: (entries: { merchant: string; rule: MerchantRule }[]) => void;
    rememberTransactionMerchant: (id: string) => void;
    undoLastLedgerChange: () => void;
    undoAnnouncedChange: () => void;
    resetTransactionClassification: (id: string) => void;
    unlinkCommitment: (id: string) => void;
    confirmTransfer: (debitId: string, creditId: string) => void;
    rejectTransfer: (debitId: string, creditId: string) => void;
    removeTransaction: (id: string) => void;
    saveSplit: (id: string, split: Split) => void;
    clearSplit: (id: string) => void;
    recordIncomeReceipts: (receipts: IncomeReceipt[]) => void;
    removeIncomeConfirmation: (month: string, memberId: MemberId, portionId: string) => void;
    unlinkIncomeEvidence: (transactionId: string) => void;
    saveSharedContribution: ComponentProps<typeof SharedContributionModal>["onSave"];
    removeSharedContribution: ComponentProps<typeof SharedContributionModal>["onRemove"];
  };
  maintenance: {
    exportBackup: () => void;
    completeBackupPassword: (password: string) => Promise<void>;
    importBackup: (file: File) => void;
    confirmBackupImport: () => Promise<void>;
    clearAllData: () => void;
  };
}

export interface AppPresentationModel {
  session: HouseholdSession;
  derived: AppDerivedState;
  /** The bank texts on this phone; null in a browser. */
  phone: Phone | null;
  cash: Cash;
  ui: PresentationUiState;
  actions: PresentationActions;
}

const MONTHLY_CLOSE_HASH = "#monthly-close";

const VIEW_TITLES: Record<View, string> = {
  balance: "Balance",
  sort: "Sort",
  ledger: "Ledger",
  trend: "Trend",
};

function SettingsOverlays({ model }: { model: AppPresentationModel }) {
  const {
    auth, repository, data, setData, legacyPresent, householdMeta, availableHouseholds, syncStatus,
    clearActiveHouseholdTransactions, resetActiveHousehold, setHouseholdDialog,
    switchHousehold, rotateInvite, linkAccessMember, promoteOwner, revokeAccess, leaveHousehold,
    handleSignIn, handleSignOut, copyLock, turnOnCopy, turnOffCopy, lock,
  } = model.session;
  const {
    modal, setModal, pendingBackup, setPendingBackup,
    backupPasswordRequest, setBackupPasswordRequest,
  } = model.ui;
  const { updateMembers, updateCounterparties, updateCustomCategories } = model.actions.household;
  const { updateAccounts, updateFixedCosts, updateAssetHoldings, deleteRules } = model.actions.budget;
  const { categorizeMerchant } = model.actions.ledger;
  const {
    exportBackup, completeBackupPassword, importBackup, confirmBackupImport, clearAllData,
  } = model.actions.maintenance;
  const canResetHousehold = auth.status === "signed-in"
    && Boolean(householdMeta)
    && householdMeta?.membersByUid[auth.user.uid]?.role === "owner";
  const closeModal = () => setModal(null);
  const settingsProps: ComponentProps<typeof SettingsModal> = {
    data,
    onUpdateMembers: updateMembers,
    onUpdateShowSettlement: (showSettlementOnBalance) =>
      setData((previous) => ({ ...previous, settings: { ...previous.settings, showSettlementOnBalance } })),
    onUpdateTarget: (targetSaveRate) =>
      setData((previous) => ({ ...previous, settings: { ...previous.settings, targetSaveRate } })),
    onUpdateCurrency: (currency, locale) =>
      setData((previous) => ({ ...previous, settings: { ...previous.settings, currency, locale } })),
    onUpdateFxRates: (fxRates) =>
      setData((previous) => ({ ...previous, settings: { ...previous.settings, fxRates } })),
    onUpdateFixedCosts: updateFixedCosts,
    onUpdateAssetHoldings: updateAssetHoldings,
    onUpdateAccounts: updateAccounts,
    onUpsertRule: categorizeMerchant,
    onDeleteRules: deleteRules,
    onUpdateCounterparties: updateCounterparties,
    onUpdateCustomCategories: updateCustomCategories,
    sync: {
      auth,
      mode: repository!.mode,
      status: syncStatus,
      household: householdMeta,
      households: availableHouseholds,
    },
    onSignIn: handleSignIn,
    onSignOut: handleSignOut,
    onCreateHousehold: () => setHouseholdDialog("create"),
    onJoinHousehold: () => setHouseholdDialog("join"),
    onSwitchHousehold: switchHousehold,
    onRotateInvite: rotateInvite,
    onLinkAccessMember: linkAccessMember,
    onPromoteOwner: promoteOwner,
    onRevokeAccess: revokeAccess,
    onLeaveHousehold: leaveHousehold,
    offlineCopy: { lock: copyLock, onTurnOn: turnOnCopy, onTurnOff: turnOffCopy, onLock: lock },
    onExport: exportBackup,
    onImportBackup: importBackup,
    hasLegacyBrowserData: legacyPresent,
    onClearData: clearAllData,
    canClearTransactions: canResetHousehold,
    hasTransactions: data.transactions.length > 0,
    onClearTransactions: () => setModal({ kind: "clear-transactions" }),
    canResetHousehold,
    hasResettableData: hasLocalFinancialData(data),
    onResetHousehold: () => setModal({ kind: "reset" }),
    onClose: closeModal,
  };

  return (
    <Suspense fallback={null}>
      {modal?.kind === "settings" && repository && <SettingsModal {...settingsProps} target={modal.target} />}
      {modal?.kind === "clear-transactions" && householdMeta && canResetHousehold && data.transactions.length > 0 && (
        <ClearTransactionsModal
          householdName={householdMeta.name}
          data={data}
          onExport={exportBackup}
          onClear={clearActiveHouseholdTransactions}
          onClose={closeModal}
        />
      )}
      {modal?.kind === "reset" && householdMeta && canResetHousehold && (
        <ResetHouseholdModal
          householdName={householdMeta.name}
          data={data}
          onExport={exportBackup}
          onReset={resetActiveHousehold}
          onClose={closeModal}
        />
      )}
      {pendingBackup && (
        <ConfirmDialog
          title="Replace household from backup?"
          confirmLabel="Import and replace"
          onClose={() => setPendingBackup(null)}
          onConfirm={() => void confirmBackupImport()}
        >
          <p>
            This verified backup contains {pendingBackup.transactions.length} transactions, {pendingBackup.accounts.length} accounts,
            {" "}{pendingBackup.settings.members.length} members, {pendingBackup.fixedCosts.length} commitments, and
            {" "}{Object.keys(pendingBackup.merchantRules).length} merchant rules. It will become the authoritative Firestore household.
          </p>
          <p>Export the current household first if you may need to restore it.</p>
        </ConfirmDialog>
      )}
      {backupPasswordRequest && (
        <BackupPasswordDialog
          mode={backupPasswordRequest.mode}
          onClose={() => setBackupPasswordRequest(null)}
          onSubmit={completeBackupPassword}
        />
      )}
    </Suspense>
  );
}

function HouseholdGate({ model }: { model: AppPresentationModel }) {
  const {
    legacyPresent, notice, availableHouseholds, syncStatus, bootstrapPhase, bootstrapError,
    deviceRefused, reloadPage, retryBootstrap, setHouseholdDialog, switchHousehold, handleSignOut,
  } = model.session;
  const loadingProfile = bootstrapPhase === "idle" || bootstrapPhase === "loading-profile";
  const loadingHousehold = bootstrapPhase === "loading-household";
  const needsHousehold = bootstrapPhase === "needs-household";
  const failedBootstrap = bootstrapPhase === "error";
  const permissionFailure = failedBootstrap && /permission/i.test(bootstrapError);

  return (
    <main className="app onboarding">
      <section className="home-hero onboard-wide auth-gate">
        <div className="onboard-intro">
          <div className="wordmark"><img src="/icons/icon-192.png" alt="" /><span>Mizan</span></div>
          <h1>{needsHousehold ? "Choose a Firestore household" : failedBootstrap ? "We couldn’t open this household" : "Getting Mizan ready"}</h1>
          <p>
            {needsHousehold
              ? "Mizan stores financial data in a signed-in Firestore household. Create one for this budget or join an existing household with an invite code."
              : failedBootstrap
                ? "Your signed-in session is still active, but Mizan could not finish loading the household data. Nothing was replaced or cleared."
                : "Your session is ready. Mizan is securely loading the active household from Firestore."}
          </p>
          {legacyPresent && needsHousehold && (
            <div className="notice">
              Legacy browser financial data was found. Create a new household to migrate it safely; joining or switching
              will never overwrite an existing household.
            </div>
          )}
          {failedBootstrap && bootstrapError && (
            <div className="notice bootstrap-error" role="alert">
              <strong>
                {deviceRefused
                  ? "The security check did not accept this device."
                  : permissionFailure ? "Firestore blocked the household request." : "The cloud request was interrupted."}
              </strong>
              <span>{deviceRefused ? "This can happen now and then. Reload Mizan to run the check again." : bootstrapError}</span>
            </div>
          )}
          {notice && !failedBootstrap && <div className="notice" role="status" aria-live="polite">{notice}</div>}
        </div>
        <div className="auth-panel">
          <div className="auth-panel-heading">
            <span className="soft-label">Firestore</span>
            <strong>
              {loadingProfile
                ? "Loading cloud profile"
                : loadingHousehold
                  ? "Loading household data"
                  : failedBootstrap ? "Your data is still safe" : syncStatus.message}
            </strong>
            <p className="muted">
              {failedBootstrap
                ? deviceRefused
                  ? "Nothing is wrong with your account or your household."
                  : "Retry the secure cloud connection or choose another household."
                : "Raw statement files and passwords stay on this device while imports are processed."}
            </p>
          </div>
          {(loadingProfile || loadingHousehold) && (
            <Skeleton label={loadingProfile ? "Loading cloud profile" : "Loading household data"} />
          )}
          {needsHousehold && (
            <div className="bootstrap-actions">
              <div className="bootstrap-secondary-actions">
                <Button variant="primary" onClick={() => setHouseholdDialog("create")}>Create household</Button>
                <Button variant="secondary" onClick={() => setHouseholdDialog("join")}>Join with invite</Button>
              </div>
            </div>
          )}
          {failedBootstrap && (
            <div className="bootstrap-actions">
              {deviceRefused
                ? <Button variant="primary" onClick={reloadPage}>Reload Mizan</Button>
                : <Button variant="primary" onClick={retryBootstrap}>Retry household load</Button>}
              <div className="bootstrap-secondary-actions">
                <Button variant="secondary" onClick={() => setHouseholdDialog("create")}>Create new</Button>
                <Button variant="secondary" onClick={() => setHouseholdDialog("join")}>Join another</Button>
                <Button variant="ghost" onClick={handleSignOut}>Sign out</Button>
              </div>
            </div>
          )}
          {(needsHousehold || failedBootstrap) && availableHouseholds.length > 0 && (
            <label className="field household-switcher">
              <span>Existing household</span>
              <select defaultValue="" onChange={(event) => switchHousehold(event.target.value)}>
                <option value="" disabled>Choose household</option>
                {availableHouseholds.map((household) => (
                  <option key={household.householdId} value={household.householdId}>
                    {household.name} ({household.role})
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </section>
    </main>
  );
}

function OnboardingPresentation({ model }: { model: AppPresentationModel }) {
  const { auth, repository, setData, householdMeta, availableHouseholds, syncStatus, handleSignIn } = model.session;
  return (
    <>
      <OnboardingView
        sync={{ auth, mode: repository!.mode, status: syncStatus, household: householdMeta, households: availableHouseholds }}
        onSignIn={handleSignIn}
        onOpenSettings={() => model.ui.setModal({
          kind: "settings",
          target: { tab: "sync", section: "access" },
        })}
        onComplete={(result) => setData((previous) => ({ ...previous, settings: { ...previous.settings, ...result } }))}
      />
      <SettingsOverlays model={model} />
    </>
  );
}

function WorkspaceContent({ model }: { model: AppPresentationModel }) {
  const [booksOpen, setBooksOpen] = useState(false);
  const [catchUpOpen, setCatchUpOpen] = useState(false);
  /** The month being closed, while its workflow is open. */
  const [closingMonth, setClosingMonth] = useState("");
  const {
    data, view, setView, setMonth, privacy, setPrivacy, theme, setTheme, ledgerFilters, setLedgerFilters,
    notice, householdMeta, syncStatus, saveNow, auth, monthlyCloses, saveMonthlyClose, setMonthlyCloses, deviceRefused, reloadPage,
  } = model.session;
  const {
    today, todayMonth, navigationMonths, currentMonth, summary, completedMonthSummaries, efficiency, queue, history, apart, coverageRows, selectedMonthCompleteness, transferCandidates,
    contributionCandidates, incomeCandidateMap, incomeLinkedIds, money, transactionMoney, percent,
  } = model.derived;
  const {
    setModal, setSplitTxn, setIncomeConfirm, setContributionConfirm, setEfficiencyReview,
    setEfficiencyVerification, undoChange, coverageUndoNotice, ledgerUndoNotice,
  } = model.ui;
  const {
    setTransactionCategory, setTransactionBeneficiary, setTransactionKind, setTransactionCounterparty,
    setTransactionAccount, setTransactionHolding, categorizeMerchant, categorizeMerchants, rememberTransactionMerchant,
    undoLastLedgerChange, undoAnnouncedChange, resetTransactionClassification, unlinkCommitment, confirmTransfer, rejectTransfer,
    removeTransaction, saveSplit, undoImportedCoverage,
  } = model.actions.ledger;
  const { markSettled, undoLastSettlement } = model.actions.household;
  const { saveEfficiencyDecision } = model.actions.budget;
  const syncHasError = isSyncProblem(syncStatus);
  const syncLabel = syncChipLabel(syncStatus);
  const hasActivity = summary.monthTransactions.length > 0;
  const summaryFor = (month: string) => completedMonthSummaries.find((item) => item.month === month);
  const closeInput = {
    accounts: data.accounts,
    members: data.settings.members,
    records: monthlyCloses.filter((record) => record.householdId === householdMeta?.id),
    today,
    firstActivityDate: data.transactions.reduce((first, txn) => (!first || txn.date < first ? txn.date : first), ""),
    hasActivity: (month: string) => Boolean(summaryFor(month)?.monthTransactions.length),
    questionCount: (month: string) => (summaryFor(month)?.reviewQueueCount ?? 0) + transferCandidates.length,
  };
  const monthlyClose = monthlyCloseState({ ...closeInput, selectedMonth: currentMonth });
  const closing = closingMonth
    ? { ...closeStateFor(closingMonth, closeInput), nextDate: monthlyClose.nextDate }
    : null;
  const canUndoLastSettlement = auth.status === "signed-in" && householdMeta !== null
    && undoableSettlement(data.settlements, householdMeta.id, currentMonth, auth.user.uid) !== null;
  const openMonthlyClose = () => {
    setClosingMonth(monthlyClose.month);
    setMonth(monthlyClose.month);
    if (window.location.hash !== MONTHLY_CLOSE_HASH) window.history.replaceState(null, "", MONTHLY_CLOSE_HASH);
  };
  const closeMonthlyClose = () => {
    setClosingMonth("");
    if (window.location.hash === MONTHLY_CLOSE_HASH) {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    }
  };
  useEffect(() => {
    if (window.location.hash === MONTHLY_CLOSE_HASH) {
      // The deep link is authoritative while the cloud profile is still
      // applying its last-view preference. Without this, a saved Trend/Sort
      // view can close the route immediately after it opens.
      if (view !== "balance") setView("balance");
      setBooksOpen(false);
      setCatchUpOpen(false);
      if (!closingMonth) openMonthlyClose();
      return;
    }
    if (view !== "balance") {
      setBooksOpen(false);
      setCatchUpOpen(false);
      setClosingMonth("");
    }
  }, [setView, view]);
  useEffect(() => {
    // An import can land on another month; the close stays on its own.
    if (closingMonth && currentMonth !== closingMonth) setMonth(closingMonth);
  }, [closingMonth, currentMonth, setMonth]);
  useEffect(() => handlePhoneBack(() => {
    // Close the top dialog, then the open workflow, then return to Balance; only then leave the app.
    const dialog = [...document.querySelectorAll('[role="dialog"]')].at(-1);
    if (dialog) dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    else if (closingMonth) closeMonthlyClose();
    else if (booksOpen || catchUpOpen) {
      setBooksOpen(false);
      setCatchUpOpen(false);
    } else if (view !== "balance") setView("balance");
    else return false;
    return true;
  }), [booksOpen, catchUpOpen, closingMonth, setView, view]);
  useEffect(() => {
    // The notification is about now, so show Balance rather than wherever Mizan was left.
    if (!model.phone?.status?.openedFromAlert) return;
    closeMonthlyClose();
    setBooksOpen(false);
    setCatchUpOpen(false);
    setView("balance");
  }, [model.phone?.status?.openedFromAlert, setView]);
  // A new page starts at its top instead of wherever the last one was scrolled to.
  useEffect(() => {
    document.documentElement.scrollTop = 0;
  }, [booksOpen, catchUpOpen, closingMonth, view]);
  const openSettings = (target: SettingsTarget = DEFAULT_SETTINGS_TARGET) =>
    setModal({ kind: "settings", target });
  const openModal = (kind: SimpleModalKind) => setModal({ kind });
  const openImport = (accountId?: string) => setModal({ kind: "import", ...(accountId ? { accountId } : {}) });
  const persistMonthlyClose = async (stepsCompleted: MonthlyCloseStep[], sortedCount: number, committedPlanId?: string) => {
    if (auth.status !== "signed-in" || !householdMeta) throw new Error("An active signed-in household is required.");
    const nextRecord: MonthlyCloseRecord = {
      id: closing?.record?.id ?? monthlyCloseId(auth.user.uid, closingMonth),
      householdId: householdMeta.id,
      uid: auth.user.uid,
      month: closingMonth,
      closedAt: stepsCompleted.includes("decide") ? new Date().toISOString() : "",
      stepsCompleted,
      sortedCount,
      ...(committedPlanId ? { committedPlanId } : {}),
    };
    await saveMonthlyClose(nextRecord);
    setMonthlyCloses((records) => [...records.filter((record) => record.id !== nextRecord.id), nextRecord]);
  };
  const goToView = (nextView: View) => {
    setBooksOpen(false);
    setCatchUpOpen(false);
    closeMonthlyClose();
    setView(nextView);
  };
  const homeViewProps: HomeViewProps = {
    summary,
    money,
    percent,
    financialValuesHidden: privacy,
    onOpenSettings: openSettings,
    onOpenImport: () => openImport(),
    onOpenCatchUp: () => setCatchUpOpen(true),
    monthlyClose,
    onOpenMonthlyClose: openMonthlyClose,
    showSettlement: data.settings.showSettlementOnBalance,
    onReviewQueue: () => {
      setLedgerFilters(EMPTY_LEDGER_FILTERS);
      goToView("sort");
    },
    onMarkSettled: markSettled,
    onUndoLastSettlement: undoLastSettlement,
    canUndoLastSettlement,
    incomeCandidates: incomeCandidateMap,
    onConfirmIncome: (item, candidate) => setIncomeConfirm({ item, ...(candidate ? { candidate } : {}) }),
    contributionCandidates: contributionCandidates.filter((candidate) =>
      candidate.expenses.some((expense) => monthOf(expense.date) === currentMonth)),
    members: data.settings.members,
    accounts: data.accounts,
    today,
    coverageRows,
    history: completedMonthSummaries,
    onConfirmContribution: (candidate) => setContributionConfirm({ candidate }),
    efficiency,
    hasActiveEfficiencyPlan: data.efficiencyPlans.some((plan) => plan.state !== "closed"),
    onReviewEfficiency: setEfficiencyReview,
    onVerifyEfficiency: setEfficiencyVerification,
    onOpenTransactions: (filters) => {
      setLedgerFilters({
        category: filters.category ?? "all",
        beneficiary: filters.beneficiary
          ? filters.beneficiary === "household" || filters.beneficiary === "unassigned"
            ? filters.beneficiary
            : `member:${filters.beneficiary}`
          : "all",
        payer: filters.payer
          ? filters.payer === "joint" ? "joint" : `member:${filters.payer}`
          : "all",
        merchant: filters.merchant,
        spendOnly: true,
      });
      goToView("ledger");
    },
  };

  return (
    <div className={`app-shell${booksOpen ? " books-open" : ""}`}>
      <AppRail view={view} sortCount={summary.reviewQueueCount} onChange={goToView} />
      <div className="app-content">
        <section className="workspace">
          <header className="view-control-row">
            <div className="view-control-primary">
              <MonthNavigator
                value={currentMonth}
                months={navigationMonths}
                todayMonth={todayMonth}
                onChange={(month) => {
                  closeMonthlyClose();
                  setMonth(month);
                }}
              />
              {view === "balance" ? (
                <BalanceConfidenceChip
                  rows={coverageRows}
                  hasActivity={hasActivity}
                  completeness={selectedMonthCompleteness}
                  title={syncLabel}
                  onClick={() => openSettings({ tab: "sync", section: "access" })}
                />
              ) : (
                <button
                  type="button"
                  className={`sync-chip ${syncHasError ? "sync-error" : syncStatus.kind === "offline" ? "sync-offline" : ""}`}
                  title={syncStatus.message}
                  onClick={() => openSettings({ tab: "sync", section: "access" })}
                >
                  {syncLabel}
                </button>
              )}
            </div>
            <div className="household-controls">
              <div className="member-avatar-stack" aria-label="Household members">
                {data.settings.members.map((member) => (
                  <span
                    className="member-avatar"
                    style={{ "--person": member.color } as CSSProperties}
                    title={member.name}
                    key={member.id}
                  >
                    {member.name.trim().charAt(0).toUpperCase() || "?"}
                  </span>
                ))}
              </div>
              <span className="view-theme-control">
                <IconButton
                  label={theme === "dark" ? "Use light mode" : "Use dark mode"}
                  icon={theme === "dark" ? Sun : Moon}
                  onClick={() => setTheme((value) => (value === "dark" ? "light" : "dark"))}
                />
              </span>
              <IconButton
                label={privacy ? "Show financial values" : "Hide financial values"}
                icon={privacy ? Eye : EyeOff}
                onClick={() => setPrivacy((value) => !value)}
              />
              <IconButton label="Settings" icon={Settings} onClick={() => openSettings()} />
            </div>
          </header>

          {(view === "ledger" || view === "trend") && (
            <PageHeader
              title={VIEW_TITLES[view]}
              actions={view === "ledger" && (
                <>
                  <Button variant="secondary" aria-label="Import activity" onClick={() => openImport()}>Import</Button>
                  <Button variant="primary" aria-label="Add transaction" onClick={() => openModal("manual")}>Add</Button>
                </>
              )}
            />
          )}

        {deviceRefused && (
          <Alert tone="danger" live className="workspace-alert">
            The security check did not accept this device, so new changes are not being saved.{" "}
            <button type="button" className="link-button" onClick={reloadPage}>Reload Mizan</button>
          </Alert>
        )}
        {syncStatus.unsaved && !deviceRefused && (
          <Alert tone="danger" live className="workspace-alert">
            Your last change is only on this page. {syncStatus.message}{" "}
            <button type="button" className="link-button" onClick={() => void saveNow()}>Try saving again</button>
          </Alert>
        )}
        {syncStatus.kind === "offline" && <Alert live className="workspace-alert">{syncStatus.message}</Alert>}
        {notice && (
          <Alert tone={/failed|could not|error/i.test(notice) ? "danger" : "success"} live className="workspace-alert">
            {notice}
            {notice === coverageUndoNotice && (
              <>{" "}<button type="button" className="link-button" onClick={undoImportedCoverage}>Undo the up-to-date dates</button></>
            )}
            {notice === ledgerUndoNotice && (
              <>{" "}<button type="button" className="link-button" onClick={undoAnnouncedChange}>Undo</button></>
            )}
          </Alert>
        )}
        {view === "balance" && (
          catchUpOpen
            ? <CatchUpView
                accounts={data.accounts}
                members={data.settings.members}
                transactions={data.transactions}
                summary={summary}
                textFills={model.phone?.reading?.fills(currentMonth)}
                onUseTexts={model.actions.ledger.addTexts}
                onOpenImport={openImport}
                onConfirmCoverage={model.actions.ledger.confirmImportedAccountCoverage}
              />
            : closing && currentMonth === closingMonth
              ? <MonthlyClose
                    key={closingMonth}
                    state={closing}
                    home={homeViewProps}
                    catchUpProps={{
                      accounts: data.accounts,
                      members: data.settings.members,
                      transactions: data.transactions,
                      summary,
                      textFills: model.phone?.reading?.fills(closingMonth),
                      onUseTexts: model.actions.ledger.addTexts,
                      onOpenImport: openImport,
                      onConfirmCoverage: model.actions.ledger.confirmImportedAccountCoverage,
                    }}
                    sortProps={{
                      queue,
                      transferCandidates,
                      members: data.settings.members,
                      accounts: data.accounts,
                      allTransactions: data.transactions,
                      money,
                      financialValuesHidden: privacy,
                      undoLabel: undoChange?.householdId === (householdMeta?.id ?? "") ? undoChange.label : "",
                      onCategorizeMerchant: categorizeMerchant,
                      onCategorizeMerchants: categorizeMerchants,
                      onRememberMerchant: rememberTransactionMerchant,
                      onSaveSplit: saveSplit,
                      onAdjustSplit: setSplitTxn,
                      onConfirmTransfer: confirmTransfer,
                      onRejectTransfer: rejectTransfer,
                      onUndo: undoLastLedgerChange,
                    }}
                    phone={model.phone?.reading}
                    onOpenPhone={() => openModal("phone")}
                    plans={data.efficiencyPlans}
                    onSaveEfficiencyDecision={saveEfficiencyDecision}
                    onAnswer={persistMonthlyClose}
                    onBack={closeMonthlyClose}
                  />
              : booksOpen
              ? <BooksView {...homeViewProps} onBack={() => setBooksOpen(false)} />
              : (
                <BalanceView
                  {...homeViewProps}
                  phone={model.phone}
                  onOpenPhone={() => openModal("phone")}
                  cash={{
                    cash: model.cash,
                    householdCurrency: data.settings.currency,
                    money,
                    currencyMoney: model.derived.exactMoney,
                    hidden: privacy,
                    onOpen: (task) => setModal({ kind: "cash", task }),
                    onKept: (row) => model.actions.ledger.cashIn({
                      date: row.date, currency: data.settings.currency, received: row.amount, paid: row.amount, sources: [row],
                    }),
                    onSpent: model.actions.ledger.cashWasSpent,
                  }}
                  onOpenBooks={() => setBooksOpen(true)}
                />
              )
        )}
        {view === "sort" && (
          <SortView
            queue={queue}
            transferCandidates={transferCandidates}
            members={data.settings.members}
            accounts={data.accounts}
            allTransactions={data.transactions}
            money={money}
            financialValuesHidden={privacy}
            undoLabel={undoChange?.householdId === (householdMeta?.id ?? "") ? undoChange.label : ""}
            onCategorizeMerchant={categorizeMerchant}
            onCategorizeMerchants={categorizeMerchants}
            onRememberMerchant={rememberTransactionMerchant}
            onSaveSplit={saveSplit}
            onAdjustSplit={setSplitTxn}
            onConfirmTransfer={confirmTransfer}
            onRejectTransfer={rejectTransfer}
            onUndo={undoLastLedgerChange}
          />
        )}
        {view === "ledger" && (
          <TransactionsView
            summary={summary}
            members={data.settings.members}
            accounts={data.accounts}
            assetHoldings={data.assetHoldings}
            customCategories={data.settings.customCategories}
            counterparties={data.settings.counterparties}
            filters={ledgerFilters}
            onFiltersChange={setLedgerFilters}
            money={money}
            transactionMoney={transactionMoney}
            financialValuesHidden={privacy}
            onSetCategory={setTransactionCategory}
            onSetBeneficiary={setTransactionBeneficiary}
            onSetKind={setTransactionKind}
            onSetCounterparty={setTransactionCounterparty}
            onSetAccount={setTransactionAccount}
            onSetHolding={setTransactionHolding}
            onRememberMerchant={rememberTransactionMerchant}
            onResetClassification={resetTransactionClassification}
            onUnlinkCommitment={unlinkCommitment}
            onSplit={setSplitTxn}
            onRemove={removeTransaction}
            incomeLinkedIds={incomeLinkedIds}
            allTransactions={data.transactions}
            sharedContributions={data.sharedContributions}
            onLinkContribution={(expenseId) => setContributionConfirm({ expenseId })}
            onEditContribution={(contribution) => setContributionConfirm({ contribution })}
            onOpenImport={() => openImport()}
            onAddTransaction={() => openModal("manual")}
          />
        )}
        {view === "trend" && (
          <Suspense fallback={<Skeleton label="Loading history" />}>
            <HistoryView
              rows={history}
              apart={apart}
              currentMonth={currentMonth}
              runningMonth={todayMonth}
              targetSaveRate={summary.targetSaveRate}
              money={money}
              percent={percent}
              financialValuesHidden={privacy}
              efficiencyPlans={data.efficiencyPlans}
              onSelectMonth={setMonth}
            />
          </Suspense>
        )}
        </section>
      </div>
    </div>
  );
}

function WorkspaceModals({ model }: { model: AppPresentationModel }) {
  const { data, setData, privacy, view, setView, setLedgerFilters } = model.session;
  const {
    today, todayMonth, currentMonth, summary, money, currencyMoney, transactionMoney,
  } = model.derived;
  const {
    modal, setModal, csvFile, setCsvFile, statementTable, setStatementTable, statementAccountId, setStatementAccountId,
    splitTxn, setSplitTxn, incomeConfirm, setIncomeConfirm,
    contributionConfirm, setContributionConfirm, efficiencyReview, setEfficiencyReview,
    efficiencyVerification, setEfficiencyVerification,
  } = model.ui;
  const {
    importStatements, mapStatementTable, ingestTransactions, importHeldRows, confirmImportedAccountCoverage,
    undoImportedCoverage, addManual,
    saveSplit, clearSplit, recordIncomeReceipts, removeIncomeConfirmation, unlinkIncomeEvidence,
    saveSharedContribution, removeSharedContribution,
  } = model.actions.ledger;
  const { saveEfficiencyDecision, verifyEfficiencyOutcome } = model.actions.budget;
  const { addOneOffIncome } = model.actions.household;

  return (
    <Suspense fallback={null}>
      {modal?.kind === "import" && (
        <ImportModal
          onImport={importStatements}
          onCsv={(file) => {
            setModal(null);
            setStatementTable(null);
            setStatementAccountId(modal.accountId);
            setCsvFile(file);
          }}
          onMapStatement={mapStatementTable}
          // From Balance the import is one step of closing the month: go back to it, not to the whole queue.
          reviewLabel={view === "balance" ? "Continue" : undefined}
          onReview={() => {
            setModal(null);
            if (view === "balance") return;
            setLedgerFilters(EMPTY_LEDGER_FILTERS);
            setView("sort");
          }}
          onConfirmCoverage={confirmImportedAccountCoverage}
          onUndoCoverage={undoImportedCoverage}
          onImportHeld={importHeldRows}
          householdCurrency={data.settings.currency}
          fxRates={data.settings.fxRates}
          scopedAccountId={modal.accountId}
          scopedAccountLabel={data.accounts.find((account) => account.id === modal.accountId)?.label}
          onClose={() => setModal(null)}
        />
      )}
      {csvFile && (
        <CsvImportModal
          file={csvFile}
          extractedRows={statementTable?.rows}
          layoutSignature={statementTable?.signature}
          presets={data.settings.csvPresets}
          accounts={data.accounts}
          scopedAccountId={statementAccountId}
          householdCurrency={data.settings.currency}
          fxRates={data.settings.fxRates}
          formatAmount={(transaction) =>
            `${transaction.direction === "credit" && !privacy ? "+" : ""}${transactionMoney(transaction, transaction.amount)}`}
          onImport={(transactions, skipped, accountId) => ingestTransactions(transactions, {
            notes: skipped ? [`${skipped} CSV row${skipped === 1 ? "" : "s"} skipped.`] : [],
            scopedAccountId: accountId,
          })}
          onImportHeld={importHeldRows}
          onSavePreset={(signature, mapping) =>
            setData((previous) => ({
              ...previous,
              settings: { ...previous.settings, csvPresets: { ...previous.settings.csvPresets, [signature]: mapping } },
            }))}
          onConfirmCoverage={confirmImportedAccountCoverage}
          onClose={() => {
            setCsvFile(null);
            setStatementTable(null);
            setStatementAccountId(undefined);
          }}
        />
      )}
      {modal?.kind === "cash" && (
        <CashModal
          task={modal.task}
          rows={model.cash.rows}
          members={data.settings.members}
          customCategories={data.settings.customCategories}
          householdCurrency={data.settings.currency}
          money={money}
          currencyMoney={model.derived.exactMoney}
          today={today}
          onCashIn={model.actions.ledger.cashIn}
          onCounted={model.actions.ledger.cashCounted}
          onCashBack={model.actions.ledger.cashBack}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.kind === "phone" && model.phone && (
        <PhoneModal
          phone={model.phone}
          accounts={data.accounts}
          money={money}
          currencyMoney={model.derived.exactMoney}
          hidden={privacy}
          onLink={model.actions.budget.linkPhoneAccount}
          onAdd={model.actions.budget.addPhoneAccount}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.kind === "manual" && (
        <ManualModal
          accounts={data.accounts}
          members={data.settings.members}
          customCategories={data.settings.customCategories}
          counterparties={data.settings.counterparties}
          assetHoldings={data.assetHoldings}
          householdCurrency={data.settings.currency}
          fxRates={data.settings.fxRates}
          onAdd={addManual}
          onForeignCash={() => setModal({ kind: "cash", task: { task: "in" } })}
          onClose={() => setModal(null)}
        />
      )}
      {efficiencyReview && (
        <EfficiencyReviewModal
          opportunity={efficiencyReview}
          existingPlan={efficiencyReview.planId
            ? data.efficiencyPlans.find((plan) => plan.id === efficiencyReview.planId)
            : undefined}
          contextMonth={currentMonth}
          todayMonth={todayMonth}
          money={money}
          onSave={(input) => saveEfficiencyDecision(efficiencyReview, input)}
          onClose={() => setEfficiencyReview(null)}
        />
      )}
      {efficiencyVerification
        && efficiencyVerification.planId
        && data.efficiencyPlans.find((plan) => plan.id === efficiencyVerification.planId) && (
        <EfficiencyOutcomeModal
          opportunity={efficiencyVerification}
          plan={data.efficiencyPlans.find((plan) => plan.id === efficiencyVerification.planId)!}
          money={money}
          onConfirm={(result) => verifyEfficiencyOutcome(efficiencyVerification, result)}
          onClose={() => setEfficiencyVerification(null)}
        />
      )}
      {splitTxn && (
        <SplitModal txn={splitTxn} onSave={saveSplit} onClear={clearSplit} onClose={() => setSplitTxn(null)} />
      )}
      {incomeConfirm && (
        <IncomeConfirmModal
          item={incomeConfirm.item}
          allocationItems={summary.incomeItems.filter((item) => item.memberId === incomeConfirm.item.memberId)}
          candidate={incomeConfirm.candidate}
          linkedTransaction={data.transactions.find((transaction) =>
            transaction.id === (incomeConfirm.item.receipt?.transactionId ?? incomeConfirm.candidate?.transaction.id))}
          alternatives={eligibleCredits(
            incomeConfirm.item.portion,
            incomeConfirm.item.memberId,
            data.transactions,
            data.accounts,
            data.incomeReceipts,
            incomeConfirm.item.month,
          )}
          accounts={data.accounts}
          householdCurrency={data.settings.currency}
          fxRates={data.settings.fxRates}
          locale={data.settings.locale}
          money={money}
          currencyMoney={currencyMoney}
          onSave={recordIncomeReceipts}
          onRemove={() =>
            removeIncomeConfirmation(incomeConfirm.item.month, incomeConfirm.item.memberId, incomeConfirm.item.portion.id)}
          onUnlinkEvidence={unlinkIncomeEvidence}
          onClose={() => setIncomeConfirm(null)}
        />
      )}
      {modal?.kind === "one-off-income" && (
        <OneOffIncomeModal
          members={data.settings.members}
          month={currentMonth}
          householdCurrency={data.settings.currency}
          onSave={addOneOffIncome}
          onClose={() => setModal(null)}
        />
      )}
      {contributionConfirm && (
        <SharedContributionModal
          transactions={data.transactions}
          accounts={data.accounts}
          members={data.settings.members}
          contributions={data.sharedContributions}
          candidate={contributionConfirm.candidate}
          expenseId={contributionConfirm.expenseId}
          contribution={contributionConfirm.contribution}
          money={money}
          onSave={saveSharedContribution}
          onRemove={removeSharedContribution}
          onClose={() => setContributionConfirm(null)}
        />
      )}
    </Suspense>
  );
}

export function AppPresentation({ model }: { model: AppPresentationModel }) {
  const {
    auth, repository, data, notice, handleSignIn, conflict, resolveConflict,
    householdDialog, setHouseholdDialog, createHousehold, joinHousehold,
    willMigrateLegacyData, householdNameSuggestion, bootstrapPhase, copyLock, unlock, abandonCopy,
  } = model.session;
  const content = auth.status !== "signed-in"
    ? <AuthGate auth={auth} notice={notice} onSignIn={handleSignIn} />
    : !repository
      ? bootstrapPhase === "locked" && copyLock
        ? <LockScreen lock={copyLock} onUnlock={unlock} onAbandon={abandonCopy} />
        : <HouseholdGate model={model} />
      : !data.settings.members.length
        ? <OnboardingPresentation model={model} />
        : (
          <main className="app">
            <WorkspaceContent model={model} />
            <WorkspaceModals model={model} />
            <SettingsOverlays model={model} />
          </main>
        );
  return (
    <>
      {content}
      {conflict && <ConflictRecoveryDialog key={conflict.records.map(({ id }) => id).join()} conflict={conflict} onResolve={resolveConflict} />}
      {householdDialog === "create" && (
        <CreateHouseholdDialog
          suggestion={householdNameSuggestion}
          willMigrateLegacyData={willMigrateLegacyData}
          onCreate={createHousehold}
          onClose={() => setHouseholdDialog(null)}
        />
      )}
      {householdDialog === "join" && (
        <JoinHouseholdDialog onJoin={joinHousehold} onClose={() => setHouseholdDialog(null)} />
      )}
    </>
  );
}

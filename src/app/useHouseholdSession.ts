import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { authErrorMessage, signInWithGoogle, signOutUser, useAuthState } from "../auth/authStore";
import { clearTransactionHistory } from "../domain/dataCleanup";
import type { AppData, CategoryKey, MonthlyClose } from "../domain/types";
import { deviceCheckRefused, getFirebaseServices } from "../firebase/client";
import {
  FirestoreHouseholdRepository,
  createFirestoreHousehold,
  joinFirestoreHousehold,
  leaveFirestoreHousehold,
  linkFirestoreAccessMember,
  loadHouseholdMeta,
  loadUserHouseholds,
  loadUserProfile,
  promoteFirestoreHouseholdOwner,
  revokeFirestoreHouseholdAccess,
  rotateFirestoreInvite,
  saveUserProfile,
} from "../household/firestoreRepository";
import { hasLocalFinancialData } from "../household/households";
import { cloudReason, sync, type SyncState } from "./syncState";
import { migrateView, readLocalConvenience, writeLocalConvenience, type PersistedView } from "./localConvenience";
import { EMPTY_LEDGER_FILTERS, useBrowserPreferences } from "./useBrowserPreferences";
import type { HouseholdMeta, UserHouseholdLink } from "../household/types";
import { clearLegacyLocalData, hasLegacyLocalData, loadLegacyLocalData } from "../storage/legacyBrowserData";
import type { DataRepository } from "../storage/repository";
import { useCloudSync } from "./useCloudSync";
import { reloadPage } from "../platform/reload";
import { emptyData } from "../storage/schema";
import { CLEAR_TRANSACTIONS_CONFIRMATION, RESET_CONFIRMATION } from "./destructiveConfirmations";
import type { BeneficiaryFilter, PayerFilter } from "../ui/TransactionsView";

export type View = PersistedView;
export type BootstrapPhase = "idle" | "loading-profile" | "loading-household" | "needs-household" | "ready" | "error";

export type { ConflictResolution, HouseholdConflict } from "./useCloudSync";

export { EMPTY_LEDGER_FILTERS };

const ACTIVE_HOUSEHOLD_KEY = "mizan.activeHouseholdId";
const STARTUP_MARKS = ["auth-start", "auth-ready", "profile-start", "profile-ready", "household-start", "meta-ready", "data-ready", "home-ready"] as const;

interface SessionCallbacks {
  clearUndo: () => void;
  resetTransientState: () => void;
}

function beneficiaryFilterValue(value: string | undefined): BeneficiaryFilter {
  return value === "household" || value === "unassigned" || value?.startsWith("member:")
    ? value as BeneficiaryFilter
    : "all";
}

function payerFilterValue(value: string | undefined): PayerFilter {
  return value === "joint" || value?.startsWith("member:") ? value as PayerFilter : "all";
}

function startupMark(name: (typeof STARTUP_MARKS)[number]) {
  if (!import.meta.env.DEV || typeof performance === "undefined") return;
  performance.mark(`mizan:${name}`);
}

function resetStartupTiming() {
  if (!import.meta.env.DEV || typeof performance === "undefined") return;
  STARTUP_MARKS.forEach((name) => performance.clearMarks(`mizan:${name}`));
  ["auth", "profile", "household-meta", "household-data", "auth-to-home", "total"].forEach((name) =>
    performance.clearMeasures(`mizan:${name}`));
}

function startupMeasure(name: string, start: (typeof STARTUP_MARKS)[number], end: (typeof STARTUP_MARKS)[number]) {
  if (!import.meta.env.DEV || typeof performance === "undefined") return;
  try {
    performance.measure(`mizan:${name}`, `mizan:${start}`, `mizan:${end}`);
  } catch {
    // Direct signed-in test renders do not always include each earlier mark.
  }
}

function reportStartupTiming() {
  if (!import.meta.env.DEV || typeof performance === "undefined") return;
  const rows = ["auth", "profile", "household-meta", "household-data", "auth-to-home", "total"]
    .map((name) => performance.getEntriesByName(`mizan:${name}`, "measure").at(-1))
    .filter((entry): entry is PerformanceMeasure => Boolean(entry))
    .map((entry) => ({ stage: entry.name.replace("mizan:", ""), milliseconds: Math.round(entry.duration) }));
  if (rows.length) console.table(rows);
}

export function useHouseholdSession({ clearUndo, resetTransientState }: SessionCallbacks) {
  const auth = useAuthState();
  const services = useMemo(() => getFirebaseServices(), []);
  const activationVersion = useRef(0);
  const profileLoaded = useRef(false);
  const [repository, setRepository] = useState<DataRepository | null>(null);
  const [data, setData] = useState<AppData>(() => emptyData());
  const [legacyData, setLegacyData] = useState<AppData | null>(() => loadLegacyLocalData());
  const [legacyPresent, setLegacyPresent] = useState(() => hasLegacyLocalData());
  const [view, setView] = useState<View>("balance");
  const [month, setMonth] = useState("");
  const [monthlyCloses, setMonthlyCloses] = useState<MonthlyClose[]>([]);
  const [notice, setNotice] = useState("");
  const [householdMeta, setHouseholdMeta] = useState<HouseholdMeta | null>(null);
  const [availableHouseholds, setAvailableHouseholds] = useState<UserHouseholdLink[]>([]);
  const [syncStatus, setSyncStatus] = useState<SyncState>(sync.idle("Sign in to use Firestore"));
  const [bootstrapPhase, setBootstrapPhase] = useState<BootstrapPhase>("idle");
  const [bootstrapError, setBootstrapError] = useState("");
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);
  const [deviceRefused, setDeviceRefused] = useState(false);
  const [householdDialog, setHouseholdDialog] = useState<"create" | "join" | null>(null);
  const authUid = auth.status === "signed-in" ? auth.user.uid : "";
  const { privacy, setPrivacy, theme, setTheme, ledgerFilters, setLedgerFilters } = useBrowserPreferences(data, bootstrapPhase);

  const checkDevice = useCallback(async () => {
    const refused = await deviceCheckRefused(services);
    if (refused) setDeviceRefused(true);
    return refused;
  }, [services]);

  const onAccessRemoved = useCallback(() => {
    const removedId = householdMeta?.id ?? "";
    setRepository(null);
    setHouseholdMeta(null);
    setData(emptyData());
    setMonthlyCloses([]);
    writeLocalConvenience(ACTIVE_HOUSEHOLD_KEY, "");
    setAvailableHouseholds((current) => current.filter((item) => item.householdId !== removedId));
    setBootstrapPhase("needs-household");
    setNotice("Your access to this household was removed.");
  }, [householdMeta?.id]);

  const {
    conflict,
    resolveConflict,
    resetConflict,
    adoptLoadedData,
    flushPendingAutosave,
    saveAuthoritativeSnapshot,
    saveMonthlyClose: writeMonthlyClose,
    saveSettlement: writeSettlement,
  } = useCloudSync({ repository, data, setData, clearUndo, setSyncStatus, onAccessRemoved, checkDevice });

  useEffect(() => {
    if (auth.status === "loading") {
      resetStartupTiming();
      startupMark("auth-start");
      return;
    }
    startupMark("auth-ready");
    startupMeasure("auth", "auth-start", "auth-ready");
  }, [auth.status]);

  useEffect(() => {
    if (!authUid || !services) {
      setAvailableHouseholds([]);
      return;
    }
    loadUserHouseholds(services.db, authUid)
      .then(setAvailableHouseholds)
      .catch((error) => setSyncStatus(sync.error(`Could not load households: ${(error as Error).message}`)));
  }, [authUid, services, bootstrapAttempt]);

  useEffect(() => {
    if (!authUid || auth.status !== "signed-in" || !services) {
      profileLoaded.current = false;
      setBootstrapPhase("idle");
      setBootstrapError("");
      return;
    }
    let cancelled = false;
    profileLoaded.current = false;
    resetConflict();
    setHouseholdDialog(null);
    setRepository(null);
    setHouseholdMeta(null);
    setData(emptyData());
    setMonthlyCloses([]);
    setBootstrapPhase("loading-profile");
    setBootstrapError("");
    setSyncStatus(sync.syncing("Loading cloud profile"));
    startupMark("profile-start");

    const activation = ++activationVersion.current;
    void (async () => {
      try {
        const profile = await loadUserProfile(services.db, authUid);
        if (cancelled) return;
        startupMark("profile-ready");
        startupMeasure("profile", "profile-start", "profile-ready");
        setPrivacy(profile.privacy);
        if (profile.theme) setTheme(profile.theme);
        setView(migrateView(profile.lastView));
        if (profile.lastMonth) setMonth(profile.lastMonth);
        setLedgerFilters({
          category: (profile.categoryFilter || "all") as CategoryKey | "all",
          beneficiary: beneficiaryFilterValue(profile.beneficiaryFilter),
          payer: payerFilterValue(profile.payerFilter),
        });

        const householdId = profile.activeHouseholdId || readLocalConvenience(ACTIVE_HOUSEHOLD_KEY);
        if (!householdId) {
          profileLoaded.current = true;
          setBootstrapPhase("needs-household");
          setSyncStatus(sync.idle("Create or join a Firestore household"));
          return;
        }

        setBootstrapPhase("loading-household");
        setSyncStatus(sync.syncing("Loading household data"));
        startupMark("household-start");
        const repo = new FirestoreHouseholdRepository(services.db, householdId, authUid);
        const metaRequest = loadHouseholdMeta(services.db, householdId).then((meta) => {
          startupMark("meta-ready");
          startupMeasure("household-meta", "household-start", "meta-ready");
          return meta;
        });
        const dataRequest = repo.load().then((cloudData) => {
          startupMark("data-ready");
          startupMeasure("household-data", "household-start", "data-ready");
          return cloudData;
        });
        const monthlyClosesRequest = repo.loadMonthlyCloses?.() ?? Promise.resolve([]);
        const [meta, cloudData, loadedMonthlyCloses] = await Promise.all([metaRequest, dataRequest, monthlyClosesRequest]);
        if (cancelled) return;
        const activated = await activateHousehold(
          meta,
          {
            persistSelection: profile.activeHouseholdId !== householdId,
            preserveViewState: true,
            activation,
            isCancelled: () => cancelled,
            rethrow: true,
          },
          { repo, cloudData, monthlyCloses: loadedMonthlyCloses },
        );
        if (!cancelled && activated) profileLoaded.current = true;
      } catch (error) {
        if (cancelled) return;
        const message = (error as Error).message;
        if (/permission/i.test(message)) await checkDevice();
        if (cancelled) return;
        setBootstrapError(cloudReason(message));
        setBootstrapPhase("error");
        setSyncStatus(sync.error(`Could not load household: ${cloudReason(message)}`));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authUid, checkDevice, services, bootstrapAttempt]);

  useEffect(() => {
    if (auth.status !== "signed-in" || !services || !profileLoaded.current) return undefined;
    const timer = window.setTimeout(() => {
      saveUserProfile(services.db, auth.user.uid, {
        activeHouseholdId: householdMeta?.id ?? "",
        privacy,
        theme,
        lastView: view,
        lastMonth: month,
        categoryFilter: ledgerFilters.category,
        beneficiaryFilter: ledgerFilters.beneficiary,
        payerFilter: ledgerFilters.payer,
      }).catch((error) => setSyncStatus(sync.error(`Could not save cloud profile: ${(error as Error).message}`)));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [auth, services, householdMeta?.id, privacy, theme, view, month, ledgerFilters]);

  useEffect(() => {
    if (!repository || bootstrapPhase !== "ready") return;
    startupMark("home-ready");
    startupMeasure("auth-to-home", "auth-ready", "home-ready");
    startupMeasure("total", "auth-start", "home-ready");
    reportStartupTiming();
  }, [repository, bootstrapPhase]);

  function finishLegacyMigration() {
    clearLegacyLocalData();
    setLegacyData(null);
    setLegacyPresent(false);
  }

  async function clearActiveHouseholdTransactions(confirmation: string): Promise<void> {
    if (confirmation !== CLEAR_TRANSACTIONS_CONFIRMATION) {
      throw new Error(`Type ${CLEAR_TRANSACTIONS_CONFIRMATION} exactly to continue.`);
    }
    if (auth.status !== "signed-in" || !repository || !householdMeta) {
      throw new Error("An active Firestore household is required.");
    }
    if (householdMeta.membersByUid[auth.user.uid]?.role !== "owner") {
      throw new Error("Only the household owner can clear its transactions.");
    }
    if (!data.transactions.length) {
      resetTransientState();
      setNotice("There are no household transactions to clear.");
      return;
    }
    const transactionCount = data.transactions.length;
    setSyncStatus(sync.syncing("Clearing household transactions"));
    try {
      await saveAuthoritativeSnapshot(repository, clearTransactionHistory(data));
      clearUndo();
      resetTransientState();
      setLedgerFilters(EMPTY_LEDGER_FILTERS);
      setSyncStatus(sync.synced(`Transactions cleared from ${householdMeta.name}`));
      setNotice(`${transactionCount} transaction${transactionCount === 1 ? "" : "s"} cleared. Accounts and household members were kept.`);
    } catch (error) {
      const message = (error as Error).message;
      setSyncStatus(sync.error(`Transaction clear failed: ${message}`));
      throw new Error(`Could not clear transactions from ${householdMeta.name}: ${message}`);
    }
  }

  async function resetActiveHousehold(confirmation: string): Promise<void> {
    if (confirmation !== RESET_CONFIRMATION) throw new Error(`Type ${RESET_CONFIRMATION} exactly to continue.`);
    if (auth.status !== "signed-in" || !repository || !householdMeta) {
      throw new Error("An active Firestore household is required.");
    }
    if (householdMeta.membersByUid[auth.user.uid]?.role !== "owner") throw new Error("Only a household owner can reset its data.");
    setSyncStatus(sync.syncing("Resetting household data"));
    try {
      await saveAuthoritativeSnapshot(repository, emptyData());
      clearUndo();
      resetTransientState();
      setMonth("");
      setLedgerFilters(EMPTY_LEDGER_FILTERS);
      setView("balance");
      if (legacyPresent || hasLegacyLocalData()) finishLegacyMigration();
      setSyncStatus(sync.synced(`Household reset. Ready to set up ${householdMeta.name}`));
      setNotice(`${householdMeta.name} was reset. The household and invite are still active.`);
    } catch (error) {
      const message = (error as Error).message;
      setSyncStatus(sync.error(`Reset failed: ${message}`));
      throw new Error(`Could not reset ${householdMeta.name}: ${message}`);
    }
  }

  async function activateHousehold(
    meta: HouseholdMeta,
    options: {
      persistSelection?: boolean;
      preserveViewState?: boolean;
      activation?: number;
      isCancelled?: () => boolean;
      rethrow?: boolean;
    },
    prepared?: { repo: FirestoreHouseholdRepository; cloudData: AppData; monthlyCloses?: MonthlyClose[] },
  ) {
    if (auth.status !== "signed-in" || !services) return false;
    const activation = options.activation ?? ++activationVersion.current;
    const isCancelled = () => activation !== activationVersion.current || options.isCancelled?.() === true;
    try {
      const repo = prepared?.repo ?? new FirestoreHouseholdRepository(services.db, meta.id, auth.user.uid);
      const cloudData = prepared?.cloudData ?? await repo.load();
      const loadedMonthlyCloses = prepared?.monthlyCloses ?? await repo.loadMonthlyCloses?.() ?? [];
      if (isCancelled()) return false;
      adoptLoadedData(cloudData);
      setMonthlyCloses(loadedMonthlyCloses);
      clearUndo();
      resetTransientState();
      if (!options.preserveViewState) {
        setMonth("");
        setLedgerFilters(EMPTY_LEDGER_FILTERS);
      }
      setRepository(repo);
      setHouseholdMeta(meta);
      writeLocalConvenience(ACTIVE_HOUSEHOLD_KEY, meta.id);
      setBootstrapError("");
      setBootstrapPhase("ready");
      setSyncStatus(sync.synced(`Synced with ${meta.name}`));
      // Worth saying after a switch; on every ordinary open it only pushes the next step down.
      setNotice(options.preserveViewState ? "" : `Using household: ${meta.name}.`);
      if (options.persistSelection === true) {
        void saveUserProfile(services.db, auth.user.uid, { activeHouseholdId: meta.id })
          .catch((error) => setSyncStatus(sync.error(`Could not save cloud profile: ${(error as Error).message}`)));
      }
      return true;
    } catch (error) {
      setNotice((error as Error).message);
      if (options.rethrow) throw error;
      return false;
    }
  }

  // Whether creating a household will migrate this browser's legacy Mizan data,
  // and a suggested name — both surfaced in the create dialog so the user makes
  // an informed choice instead of confirming a native prompt.
  const willMigrateLegacyData = Boolean(legacyData && hasLocalFinancialData(legacyData));
  const householdNameSuggestion =
    (willMigrateLegacyData ? legacyData!.settings.members.map((member) => member.name).join(" + ") : "") || "Household";

  // Errors propagate so the dialog can show them inline and stay open; the
  // caller closes the dialog only on success.
  async function createHousehold(name: string) {
    if (auth.status !== "signed-in" || !services) {
      throw new Error("Sign in with Google before creating a household.");
    }
    const initialData = willMigrateLegacyData ? legacyData! : emptyData();
    const activation = ++activationVersion.current;
    await flushPendingAutosave();
    const meta = await createFirestoreHousehold(services.db, auth.user, name, initialData);
    const repo = new FirestoreHouseholdRepository(services.db, meta.id, auth.user.uid);
    if (activation !== activationVersion.current) return;
    const activated = await activateHousehold(meta, { activation }, { repo, cloudData: initialData });
    if (activated && willMigrateLegacyData) finishLegacyMigration();
    void loadUserHouseholds(services.db, auth.user.uid).then(setAvailableHouseholds).catch(() => undefined);
    setNotice(`Household created. Invite code: ${meta.inviteCode}`);
  }

  async function joinHousehold(inviteCode: string) {
    if (auth.status !== "signed-in" || !services) {
      throw new Error("Sign in with Google before joining a household.");
    }
    const activation = ++activationVersion.current;
    await flushPendingAutosave();
    const meta = await joinFirestoreHousehold(services.db, auth.user, inviteCode);
    if (activation !== activationVersion.current) return;
    await activateHousehold(meta, { activation });
    void loadUserHouseholds(services.db, auth.user.uid).then(setAvailableHouseholds).catch(() => undefined);
  }

  async function switchHousehold(householdId: string) {
    if (auth.status !== "signed-in" || !services || !householdId) return;
    const activation = ++activationVersion.current;
    try {
      await flushPendingAutosave();
      const meta = await loadHouseholdMeta(services.db, householdId);
      if (activation !== activationVersion.current) return;
      await activateHousehold(meta, { activation });
    } catch (error) {
      setNotice((error as Error).message);
    }
  }

  async function rotateInvite() {
    if (!householdMeta || !services) return;
    try {
      const meta = await rotateFirestoreInvite(services.db, householdMeta.id);
      setHouseholdMeta(meta);
      setNotice(`New invite code: ${meta.inviteCode}`);
    } catch (error) {
      setNotice((error as Error).message);
    }
  }

  async function linkAccessMember(uid: string, memberId: string) {
    if (!householdMeta || !services) return;
    try {
      const next = await linkFirestoreAccessMember(services.db, householdMeta.id, uid, memberId);
      setHouseholdMeta(next);
      setNotice(memberId ? "Access user linked to a budget member." : "Budget-member link removed.");
    } catch (error) {
      setNotice(`Could not update the access link: ${(error as Error).message}`);
    }
  }

  async function promoteOwner(uid: string, makePrimary = false) {
    if (!householdMeta || !services) return;
    try {
      const next = await promoteFirestoreHouseholdOwner(services.db, householdMeta.id, uid, makePrimary);
      setHouseholdMeta(next);
      void loadUserHouseholds(services.db, authUid).then(setAvailableHouseholds).catch(() => undefined);
      setNotice(makePrimary ? "Primary ownership transferred." : "Recovery owner added.");
    } catch (error) {
      setNotice(`Could not change household ownership: ${(error as Error).message}`);
    }
  }

  async function revokeAccess(uid: string) {
    if (!householdMeta || !services) return;
    try {
      const next = await revokeFirestoreHouseholdAccess(services.db, householdMeta.id, uid);
      setHouseholdMeta(next);
      setNotice("Household access revoked. The invite code was rotated.");
    } catch (error) {
      setNotice(`Could not revoke household access: ${(error as Error).message}`);
    }
  }

  async function leaveHousehold() {
    if (auth.status !== "signed-in" || !householdMeta || !services) return;
    try {
      await flushPendingAutosave();
      const leavingId = householdMeta.id;
      await leaveFirestoreHousehold(services.db, leavingId, auth.user.uid);
      activationVersion.current += 1;
      setRepository(null);
      setHouseholdMeta(null);
      setData(emptyData());
      setMonthlyCloses([]);
      writeLocalConvenience(ACTIVE_HOUSEHOLD_KEY, "");
      setAvailableHouseholds((current) => current.filter((item) => item.householdId !== leavingId));
      setBootstrapPhase("needs-household");
      setSyncStatus(sync.idle("Choose or join a Firestore household"));
      await saveUserProfile(services.db, auth.user.uid, { activeHouseholdId: "" }).catch(() => undefined);
      setNotice("You left the household. Its financial history was not changed.");
    } catch (error) {
      setNotice(`Could not leave the household: ${(error as Error).message}`);
    }
  }

  async function handleSignIn() {
    setNotice("");
    try {
      await signInWithGoogle();
      setNotice("Signed in with Google.");
    } catch (error) {
      setNotice(authErrorMessage(error));
    }
  }

  async function handleSignOut() {
    try {
      await flushPendingAutosave();
    } catch (error) {
      setNotice(`Could not sign out because the latest household edit was not saved: ${(error as Error).message}`);
      return;
    }
    activationVersion.current += 1;
    await signOutUser();
    setRepository(null);
    setHouseholdMeta(null);
    setAvailableHouseholds([]);
    setData(emptyData());
    setMonthlyCloses([]);
    setMonth("");
    setView("balance");
    setLedgerFilters(EMPTY_LEDGER_FILTERS);
    clearUndo();
    resetTransientState();
    resetConflict();
    setHouseholdDialog(null);
    profileLoaded.current = false;
    setBootstrapPhase("idle");
    setBootstrapError("");
    setSyncStatus(sync.idle("Signed out"));
  }

  return {
    auth,
    repository,
    data,
    setData,
    legacyPresent,
    finishLegacyMigration,
    view,
    setView,
    month,
    setMonth,
    privacy,
    setPrivacy,
    theme,
    setTheme,
    ledgerFilters,
    setLedgerFilters,
    monthlyCloses,
    setMonthlyCloses,
    saveMonthlyClose: writeMonthlyClose,
    saveSettlement: writeSettlement,
    notice,
    setNotice,
    householdMeta,
    availableHouseholds,
    syncStatus,
    conflict,
    resolveConflict,
    bootstrapPhase,
    bootstrapError,
    deviceRefused,
    reloadPage,
    retryBootstrap: () => setBootstrapAttempt((attempt) => attempt + 1),
    saveAuthoritativeSnapshot,
    clearActiveHouseholdTransactions,
    resetActiveHousehold,
    createHousehold,
    joinHousehold,
    householdDialog,
    setHouseholdDialog,
    willMigrateLegacyData,
    householdNameSuggestion,
    switchHousehold,
    rotateInvite,
    linkAccessMember,
    promoteOwner,
    revokeAccess,
    leaveHousehold,
    handleSignIn,
    handleSignOut,
  };
}

export type HouseholdSession = ReturnType<typeof useHouseholdSession>;

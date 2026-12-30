import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { AppData, Settlement, MonthlyClose } from "../domain/types";
import { CHANGED_ELSEWHERE, failureText, saveAuthoritativeData, type DataRepository } from "../storage/repository";
import type { Clash } from "../household/combineEdits";
import { cloudReason, cloudUnreachable, OFFLINE, sync, type SyncState } from "./syncState";

export type ConflictResolution = "keep-local" | "keep-remote";

/**
 * Two people changed the same record while neither could see the other. Both
 * versions already contain everyone's other edits; they differ only in the
 * records in dispute, so either choice loses nothing else.
 */
export interface HouseholdConflict {
  local: AppData;
  remote: AppData;
  /** The records they disagree about. */
  records: Clash[];
  basis: AppData;
}

/** What the page holds: the cloud's last confirmed state, and the edits it has not confirmed. */
export interface HeldHousehold {
  basis: AppData;
  mine: AppData | null;
  /** When the cloud last answered. */
  asOf: string;
}

interface CloudSyncOptions {
  repository: DataRepository | null;
  data: AppData;
  setData: Dispatch<SetStateAction<AppData>>;
  clearUndo: () => void;
  setSyncStatus: (state: SyncState) => void;
  /** Tear down the active household when the subscription reports lost access. */
  onAccessRemoved: () => void;
  /** Resolves true when App Check, not the household's rules, is behind a refusal. */
  checkDevice: () => Promise<boolean>;
  /** Store the held household on this device. Resolves false when nothing is kept here. */
  keep: (held: HeldHousehold) => Promise<boolean>;
  /** The cloud is answering, for the first time or again. */
  onReached: () => void;
}

/** Firestore words a lost membership and a refused security check the same way. */
const REFUSED = /permission|insufficient|access/i;
const SAVE_DELAY = 250;
const FIRST_RETRY = 30_000;
const LAST_RETRY = 15 * 60_000;
/**
 * On a slow connection Firestore takes seconds to open its live link, and says until then that it
 * has not heard from the cloud. This is as long as it waits itself before calling that a failure.
 */
const LOST_DELAY = 10_000;
/** Losing this many races in a row to other devices means something else is wrong. */
const MAX_RACES = 6;

/**
 * Owns everything that reconciles the in-memory {@link AppData} with the cloud:
 * autosave, the edits waiting for a connection, the live subscription, and the
 * authoritative-snapshot path used by destructive commands.
 *
 * An edit is unsent exactly while the page's data is not `basis`, the state the
 * cloud last confirmed. Every save names its basis, so an edit that began on an
 * older state is combined with the newer one instead of overwriting it.
 */
export function useCloudSync({
  repository, data, setData, clearUndo, setSyncStatus, onAccessRemoved, checkDevice, keep, onReached,
}: CloudSyncOptions) {
  const latest = useRef(data);
  const basis = useRef<AppData | null>(null);
  const asOf = useRef("");
  const reached = useRef<boolean | null>(null);
  const whyLost = useRef(OFFLINE);
  const listening = useRef(false);
  /** What the copy on this device holds. `mine` is the very edit it has, so a newer one does not count as kept. */
  const kept = useRef<{ here: boolean; mine: AppData | null }>({ here: false, mine: null });
  const saveTimer = useRef<number | null>(null);
  const lostTimer = useRef<number | null>(null);
  const retryTimer = useRef<number | null>(null);
  const retryWait = useRef(FIRST_RETRY);
  const sending = useRef<Promise<Error | null> | null>(null);
  const recordQueue = useRef<Promise<unknown>>(Promise.resolve());
  const repositoryRef = useRef<DataRepository | null>(null);
  const [listenAttempt, setListenAttempt] = useState(0);
  const [conflict, setConflict] = useState<HouseholdConflict | null>(null);
  const conflictRef = useRef<HouseholdConflict | null>(null);

  const showConflict = useCallback((next: HouseholdConflict | null) => {
    conflictRef.current = next;
    setConflict(next);
  }, []);

  const held = useCallback((): HeldHousehold | null => basis.current && {
    basis: basis.current,
    mine: latest.current === basis.current ? null : latest.current,
    // While the cloud is answering, what the page holds is current.
    asOf: reached.current ? new Date().toISOString() : asOf.current,
  }, []);

  const keepNow = useCallback(async (): Promise<void> => {
    const current = held();
    const here = current ? await keep(current) : false;
    kept.current = { here, mine: here && current ? current.mine : null };
  }, [held, keep]);

  const cancelTimer = (timer: { current: number | null }) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };

  /** Say what being cut off means right now: kept here and waiting, or at risk. */
  const showUnreached = useCallback((message: string) => {
    const why = cloudReason(message);
    if (latest.current === basis.current) {
      const since = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })
        .format(new Date(asOf.current || Date.now()));
      setSyncStatus(sync.offline(kept.current.here
        ? `${why} Showing your copy from ${since}.`
        : `${why} A change made now is not safe until the cloud answers.`));
    } else if (kept.current.mine) {
      setSyncStatus(sync.offline(`${why} Your changes are kept on this device and go out by themselves when the cloud answers.`));
    } else {
      setSyncStatus(sync.unsaved(`Save failed: ${why}`));
    }
  }, [setSyncStatus]);

  /** Put what the page holds together with the newest state the repository has seen. */
  const absorb = useCallback((repo: DataRepository): void => {
    const from = basis.current;
    if (!from) return;
    const mine = latest.current;
    const combined = repo.combine(mine, from);
    if (combined.clashes.length) {
      showConflict({ local: combined.ours, remote: combined.theirs, records: combined.clashes, basis: combined.basis });
      setSyncStatus(sync.conflict("Your edit conflicts with a newer change"));
      return;
    }
    basis.current = combined.basis;
    latest.current = combined.ours;
    if (combined.ours === mine) return;
    clearUndo();
    // An edit made in this very moment has not reached `mine` yet, so it is combined on its own.
    setData((current) => (current === mine ? combined.ours : repo.combine(current, from).ours));
  }, [clearUndo, setData, setSyncStatus, showConflict]);

  const listenAgain = useCallback(() => {
    if (!listening.current) setListenAttempt((attempt) => attempt + 1);
  }, []);

  /** Each wait is twice the last, so an allowance that is used up is not spent on asking. */
  const retryLater = useCallback((again: () => void) => {
    retryTimer.current ??= window.setTimeout(() => {
      retryTimer.current = null;
      retryWait.current = Math.min(retryWait.current * 2, LAST_RETRY);
      listenAgain();
      again();
    }, retryWait.current);
  }, [listenAgain]);

  /** Send every waiting edit, one save at a time. Resolves to what stopped it, or null when nothing waits. */
  const send = useCallback((): Promise<Error | null> => {
    const repo = repositoryRef.current;
    const run = async (): Promise<Error | null> => {
      let races = 0;
      // Lets the caller note this run as under way before it can finish.
      await null;
      try {
        while (repo && repositoryRef.current === repo && latest.current !== basis.current && !conflictRef.current) {
          const mine = latest.current;
          await keepNow();
          if (!navigator.onLine) throw new Error(OFFLINE);
          // Firestore tries for some twenty seconds before it gives up. Known to be cut off, say at once where the edit is.
          if (reached.current === false && kept.current.mine) showUnreached(whyLost.current);
          else setSyncStatus(sync.syncing("Saving to Firestore"));
          try {
            await repo.save(mine, basis.current!);
            if (repositoryRef.current !== repo) return null;
            basis.current = mine;
          } catch (error) {
            if (!(error as Error).message.includes(CHANGED_ELSEWHERE) || (races += 1) > MAX_RACES) throw error;
            await repo.load();
            if (repositoryRef.current !== repo) return null;
            absorb(repo);
          }
          asOf.current = new Date().toISOString();
          await keepNow();
          if (latest.current === basis.current) {
            cancelTimer(retryTimer);
            retryWait.current = FIRST_RETRY;
            setSyncStatus(sync.synced("Synced to Firestore"));
          }
        }
        return null;
      } catch (error) {
        if (repositoryRef.current !== repo) return null;
        const message = failureText(error);
        if (cloudUnreachable(message)) {
          showUnreached(message);
          retryLater(() => void send());
        } else {
          if (REFUSED.test(message)) void checkDevice();
          setSyncStatus((kept.current.mine ? sync.error : sync.unsaved)(`Save failed: ${cloudReason(message)}`));
        }
        return error as Error;
      } finally {
        sending.current = null;
      }
    };
    sending.current ??= run();
    return sending.current;
  }, [absorb, checkDevice, keepNow, retryLater, setSyncStatus, showUnreached]);

  useEffect(() => {
    repositoryRef.current = repository;
    reached.current = null;
    retryWait.current = FIRST_RETRY;
    if (repository) void keepNow();
    return () => [saveTimer, lostTimer, retryTimer].forEach(cancelTimer);
  }, [keepNow, repository]);

  useEffect(() => {
    latest.current = data;
    // While a conflict is open the choice decides what happens to the edit.
    if (!repository || conflictRef.current) return undefined;
    if (data === basis.current) {
      // An undone edit must not come back from the copy on this device.
      if (kept.current.mine) void keepNow();
      return undefined;
    }
    const timer = window.setTimeout(() => {
      saveTimer.current = null;
      void send();
    }, SAVE_DELAY);
    saveTimer.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (saveTimer.current === timer) saveTimer.current = null;
    };
  }, [data, keepNow, repository, send]);

  useEffect(() => {
    if (!repository?.subscribe) return undefined;
    const lose = (message: string) => {
      if (reached.current) asOf.current = new Date().toISOString();
      reached.current = false;
      whyLost.current = message;
      if (!conflictRef.current) showUnreached(message);
    };
    const reach = (answering: boolean) => {
      cancelTimer(lostTimer);
      if (!answering) {
        if (reached.current !== false) lostTimer.current = window.setTimeout(() => lose(OFFLINE), LOST_DELAY);
        return;
      }
      const returned = reached.current !== true;
      reached.current = true;
      if (!returned) return;
      asOf.current = new Date().toISOString();
      onReached();
      if (conflictRef.current) return;
      if (latest.current !== basis.current) {
        void send();
      } else {
        setSyncStatus(sync.synced("Synced to Firestore"));
        void keepNow();
      }
    };
    const goOffline = () => { cancelTimer(lostTimer); lose(OFFLINE); };
    const goOnline = () => {
      retryWait.current = FIRST_RETRY;
      listenAgain();
      if (latest.current !== basis.current) void send();
    };
    /** A page that is put away or closed stops its timers, so an edit still waiting for its turn goes out now. */
    const sendFresh = () => {
      if (saveTimer.current === null) return;
      cancelTimer(saveTimer);
      void send();
    };
    const look = () => {
      // A phone held in a pocket stops every timer, so waiting edits go out as soon as it is looked at again.
      if (document.visibilityState === "visible") {
        if (retryTimer.current !== null) goOnline();
      } else {
        void keepNow();
        sendFresh();
      }
    };
    const leave = (event: BeforeUnloadEvent) => {
      if (latest.current === basis.current || kept.current.mine === latest.current) return;
      sendFresh();
      // The browser asks before it closes a page whose edit is neither in the cloud nor on this device.
      event.preventDefault();
    };

    listening.current = true;
    if (!navigator.onLine) goOffline();
    else if (listenAttempt === 0) setSyncStatus(sync.synced("Listening for household changes"));
    const stop = repository.subscribe(
      () => {
        // A pending conflict already holds a state for the person's decision; what came since is combined after it.
        if (conflictRef.current) return;
        asOf.current = new Date().toISOString();
        absorb(repository);
        void keepNow();
        if (latest.current === basis.current) setSyncStatus(sync.synced("Synced to Firestore"));
      },
      (message) => {
        listening.current = false;
        if (REFUSED.test(message)) {
          void checkDevice().then((deviceRefused) => {
            if (repositoryRef.current !== repository) return;
            if (deviceRefused) {
              setSyncStatus(sync.error("The security check refused this device"));
              return;
            }
            onAccessRemoved();
            setSyncStatus(sync.error("Household access removed"));
          });
          return;
        }
        cancelTimer(lostTimer);
        if (cloudUnreachable(message)) lose(message);
        else setSyncStatus(sync.error(`Sync failed: ${cloudReason(message)}`));
        retryLater(() => void send());
      },
      { skipInitial: true, onReach: reach },
    );
    window.addEventListener("offline", goOffline);
    window.addEventListener("online", goOnline);
    window.addEventListener("beforeunload", leave);
    document.addEventListener("visibilitychange", look);
    return () => {
      listening.current = false;
      cancelTimer(lostTimer);
      window.removeEventListener("offline", goOffline);
      window.removeEventListener("online", goOnline);
      window.removeEventListener("beforeunload", leave);
      document.removeEventListener("visibilitychange", look);
      stop();
    };
  }, [absorb, checkDevice, keepNow, listenAgain, listenAttempt, onAccessRemoved, onReached, repository, retryLater, send, setSyncStatus, showUnreached]);

  const resolveConflict = useCallback((choice: ConflictResolution) => {
    const current = conflictRef.current;
    if (!current) return;
    showConflict(null);
    clearUndo();
    // Both versions can hold edits the cloud lacks, so either is saved like any other edit.
    basis.current = current.basis;
    latest.current = choice === "keep-local" ? current.local : current.remote;
    setData(latest.current);
    void send();
  }, [clearUndo, send, setData, showConflict]);

  const resetConflict = useCallback(() => showConflict(null), [showConflict]);

  async function flushPendingAutosave(): Promise<void> {
    if (!repository) return;
    cancelTimer(saveTimer);
    const stopped = await send();
    if (stopped) throw new Error(cloudReason(failureText(stopped)));
    if (conflictRef.current) throw new Error("Choose which version to keep first.");
  }

  /** Show `next` without treating it as an edit. A copy opened from this device brings its unsent edits along. */
  function adoptLoadedData(next: AppData, copy?: { mine: AppData | null; asOf: string }) {
    basis.current = next;
    latest.current = copy?.mine ?? next;
    asOf.current = copy?.asOf ?? new Date().toISOString();
    if (copy) kept.current = { here: true, mine: copy.mine };
    setData(latest.current);
  }

  /** `replacement` is asked once every waiting edit is in, so it starts from what the household holds by then. */
  async function saveAuthoritativeSnapshot(
    activeRepository: DataRepository, replacement: (household: AppData) => AppData,
  ): Promise<void> {
    if (repositoryRef.current !== activeRepository) {
      throw new Error("The active household changed before this operation could start. Nothing was replaced.");
    }
    await flushPendingAutosave();
    const operation = saveAuthoritativeData(activeRepository, replacement(latest.current), (snapshot) => {
      if (repositoryRef.current === activeRepository) adoptLoadedData(snapshot);
    });
    // Holds the place of an ordinary save, so an edit made meanwhile waits for this to finish.
    sending.current = operation.then(() => null, (error: Error) => error).finally(() => { sending.current = null; });
    try {
      await operation;
    } finally {
      await keepNow();
    }
  }

  /** Records that live beside the household are written at once or not at all; they do not wait for a connection. */
  const writeRecord = useCallback(async <T,>(label: string, write: (repo: DataRepository) => Promise<T>): Promise<T> => {
    const activeRepository = repositoryRef.current;
    if (!activeRepository) throw new Error(`The active household cannot save a ${label.toLowerCase()}.`);
    if (!navigator.onLine || reached.current === false) {
      throw new Error(`A ${label.toLowerCase()} needs the internet. Try again when Mizan is back online.`);
    }
    setSyncStatus(sync.syncing(`Saving ${label.toLowerCase()}`));
    const queued = recordQueue.current.catch(() => undefined).then(() => write(activeRepository));
    recordQueue.current = queued;
    try {
      const result = await queued;
      if (repositoryRef.current === activeRepository) {
        setSyncStatus(sync.synced(result === false ? "Synced to Firestore" : `${label} saved`));
      }
      return result;
    } catch (error) {
      if (repositoryRef.current === activeRepository) {
        setSyncStatus(sync.error(`${label} save failed: ${cloudReason(failureText(error))}`));
      }
      throw error;
    }
  }, [setSyncStatus]);

  const saveMonthlyClose = useCallback((record: MonthlyClose): Promise<void> => writeRecord("Monthly close", async (repo) => {
    if (!repo.saveMonthlyClose) throw new Error("The active household cannot save monthly close records.");
    await repo.saveMonthlyClose(record);
  }), [writeRecord]);

  /**
   * `propose` is asked again whenever the household turns out to be newer, so a second press, or
   * the other person settling at the same moment, is judged on what is owed by then. Resolves to
   * whether anything was recorded.
   */
  const saveSettlement = useCallback((propose: (household: AppData) => Settlement | null): Promise<boolean> => writeRecord("Settlement", async (repo) => {
    cancelTimer(saveTimer);
    const stopped = await send();
    if (stopped) throw stopped;
    const append = async (): Promise<boolean> => {
      if (!repo.appendSettlement || repositoryRef.current !== repo) throw new Error("The active household cannot save settlement records.");
      if (conflictRef.current) throw new Error("Choose which version to keep first.");
      const record = propose(latest.current);
      if (!record) return false;
      await repo.appendSettlement(record);
      return true;
    };
    let recorded: boolean;
    try {
      recorded = await append();
    } catch (error) {
      if (!(error as Error).message.includes(CHANGED_ELSEWHERE)) throw error;
      // Nothing was written: take in the newer state and ask again.
      await repo.load();
      if (repositoryRef.current === repo) absorb(repo);
      recorded = await append();
    }
    if (repositoryRef.current !== repo) return recorded;
    absorb(repo);
    await keepNow();
    return recorded;
  }), [absorb, keepNow, send, writeRecord]);

  return {
    conflict,
    resolveConflict,
    resetConflict,
    adoptLoadedData,
    flushPendingAutosave,
    saveNow: send,
    held,
    keepNow,
    saveAuthoritativeSnapshot,
    saveMonthlyClose,
    saveSettlement,
  };
}

/**
 * Typed cloud-sync feedback. The session emits a {@link SyncState} carrying an
 * explicit `kind` plus a human message, so the UI can pick severity and labels
 * by switching on the kind instead of pattern-matching display strings.
 */

type SyncKind = "idle" | "syncing" | "synced" | "offline" | "conflict" | "error";

export interface SyncState {
  kind: SyncKind;
  /** Human-readable detail for tooltips and the settings panel. */
  message: string;
  /** The latest edit exists only on this page, so the person must not close it unwarned. */
  unsaved?: true;
}

export const sync = {
  idle: (message: string): SyncState => ({ kind: "idle", message }),
  syncing: (message: string): SyncState => ({ kind: "syncing", message }),
  synced: (message: string): SyncState => ({ kind: "synced", message }),
  /** The cloud is out of reach, and nothing is lost by it. */
  offline: (message: string): SyncState => ({ kind: "offline", message }),
  conflict: (message: string): SyncState => ({ kind: "conflict", message }),
  error: (message: string): SyncState => ({ kind: "error", message }),
  unsaved: (message: string): SyncState => ({ kind: "error", message, unsaved: true }),
};

/** Firestore's free allowance is daily and starts again at midnight in California. */
function allowanceReturnsAt(now: Date): string {
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => Number(clock.find((item) => item.type === type)?.value ?? 0);
  const left = 86_400 - (part("hour") * 3_600 + part("minute") * 60 + part("second"));
  const back = new Date(Math.round((now.getTime() + left * 1_000) / 60_000) * 60_000);
  return new Intl.DateTimeFormat(undefined, { weekday: "long", hour: "numeric", minute: "2-digit" }).format(back);
}

export const OFFLINE = "No internet connection.";

const ALLOWANCE = /quota|resource.exhausted/i;
/** Firestore's words for a request that never got an answer. "from server" is a read refused while offline. */
const NO_ANSWER = /unavailable|offline|network|no internet|deadline|timed? ?out|from server|failed to fetch/i;

/** True when trying again later can help, as opposed to a refusal. */
export function cloudUnreachable(message: string): boolean {
  return ALLOWANCE.test(message) || NO_ANSWER.test(message);
}

/** Say what a cloud failure means for the person, not what Firestore calls it. */
export function cloudReason(message: string, now = new Date()): string {
  if (ALLOWANCE.test(message)) return `Today's free cloud allowance is used up. It starts again on ${allowanceReturnsAt(now)}.`;
  if (NO_ANSWER.test(message)) return navigator.onLine ? "The cloud is not answering." : OFFLINE;
  return message;
}

/** A conflict or failure the user should notice. */
export function isSyncProblem(state: SyncState): boolean {
  return state.kind === "error" || state.kind === "conflict";
}

/** Compact label for the top-bar sync chip. */
export function syncChipLabel(state: SyncState): string {
  switch (state.kind) {
    case "error":
      return "Sync issue";
    case "conflict":
      return "Conflict";
    case "synced":
      return "Synced";
    case "syncing":
      return "Syncing";
    case "offline":
      return "Offline";
    case "idle":
      return "Firestore";
  }
}

export type SyncTone = "danger" | "warning" | "success";

/** Badge tone for the settings sync summary. */
export function syncBadgeTone(state: SyncState): SyncTone {
  switch (state.kind) {
    case "error":
    case "conflict":
      return "danger";
    case "offline":
    case "syncing":
      return "warning";
    case "synced":
    case "idle":
      return "success";
  }
}

/** Badge label for the settings sync summary. */
export function syncBadgeLabel(state: SyncState): string {
  switch (state.kind) {
    case "error":
      return "Sync issue";
    case "conflict":
      return "Conflict";
    case "offline":
      return "Offline";
    case "syncing":
      return "Saving";
    case "synced":
    case "idle":
      return "Saved";
  }
}

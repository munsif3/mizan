import type { AppData, Settlement, MonthlyClose } from "../domain/types";
import type { CombinedEdits } from "../household/combineEdits";

/** Part of every refusal to save over a state this device has not seen. */
export const CHANGED_ELSEWHERE = "changed on another device";

/**
 * What went wrong, as text. A dropped request reads only "Connection failed.",
 * so the code that says it may be tried again is added to it.
 */
export function failureText(error: unknown): string {
  const { code = "", message } = error as { code?: string; message: string };
  return /^(unavailable|deadline-exceeded|resource-exhausted)$/.test(code) && !message.includes(code) ? `${message} [code=${code}]` : message;
}

export type RepositoryMode = "cloud" | "none";

export interface RepositorySubscriptionOptions {
  /** Skip the first snapshot only when it represents the data returned by load(). */
  skipInitial?: boolean;
  /** Told whether the cloud is answering, each time that may have changed. */
  onReach?: (reached: boolean) => void;
}

/** Our edit and the newest state of the cloud, put together. */
export interface CombinedHousehold extends CombinedEdits {
  /** The newest state itself: what the next save has to start from. */
  basis: AppData;
}

export interface DataRepository {
  mode: "cloud";
  load(): Promise<AppData>;
  /** Refused as "changed on another device" when `basis`, the copy the edit started from, is no longer the newest. */
  save(data: AppData, basis?: AppData): Promise<void>;
  /** Put an edit that started from `basis` together with the newest state this device has seen. */
  combine(mine: AppData, basis: AppData): CombinedHousehold;
  /** Append immutable settlement evidence without rewriting the household snapshot. */
  appendSettlement?(record: Settlement): Promise<AppData>;
  subscribe?(
    onData: (data: AppData) => void,
    onError: (message: string) => void,
    options?: RepositorySubscriptionOptions,
  ): () => void;
  /** Per-user close records live beside the authoritative household snapshot. */
  loadMonthlyCloses?(): Promise<MonthlyClose[]>;
  saveMonthlyClose?(record: MonthlyClose): Promise<void>;
}

/** Replace the whole household and show only a state the server confirmed. Callers must send waiting edits first. */
export async function saveAuthoritativeData(
  repository: DataRepository,
  nextData: AppData,
  acceptSnapshot: (data: AppData) => void,
): Promise<void> {
  try {
    await repository.save(nextData);
    acceptSnapshot(nextData);
  } catch (error) {
    try {
      acceptSnapshot(await repository.load());
    } catch {
      // Keep the caller's local state if Firestore cannot provide a recovery snapshot.
    }
    throw error;
  }
}

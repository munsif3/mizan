import type { AppData, MonthlyClose } from "../domain/types";
import type { StoredHousehold } from "../household/firestoreRepository";
import { canPack, packJson, unpackJson } from "../household/snapshotPack";
import type { HouseholdMeta, UserProfile } from "../household/types";
import { bestLock, forgetLock, LockError, makeLock, openLock, type DeviceLock, type LockKind } from "../platform/deviceLock";
import { importKey, seal, unseal, type Sealed } from "../security/sealing";

/**
 * The household as this device last saw it, kept encrypted so Mizan opens and
 * takes edits without the cloud. Firestore stays the authority: this holds the
 * state it last confirmed, plus any edit it has not confirmed yet.
 */
export interface KeptHousehold {
  meta: HouseholdMeta;
  monthlyCloses: MonthlyClose[];
  profile: Partial<UserProfile>;
  /** What the cloud last confirmed. */
  base: StoredHousehold;
  /** The household with edits the cloud has not confirmed, or null when there are none. */
  mine: AppData | null;
  /** When the cloud last answered. */
  asOf: string;
}

interface CopyRecord {
  uid: string;
  lock: DeviceLock;
  copy: Sealed;
}

const FORMAT = 1;
const DATABASE = "mizan-device-copy";
const STORE = "copies";
const purposeOf = (uid: string) => `mizan-device-copy-v${FORMAT}|${uid}`;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, FORMAT);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "uid" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function inStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      // "strict" answers once the bytes are on the disk, so a kept edit survives a power cut.
      const transaction = database.transaction(STORE, mode, { durability: "strict" });
      const request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

/** Two tabs writing one copy would erase each other's unsent edits, so only one may have it open. */
async function claim(uid: string): Promise<() => void> {
  return new Promise((resolve, reject) => {
    void navigator.locks.request(`mizan-device-copy|${uid}`, { ifAvailable: true }, (held) => {
      if (!held) {
        reject(new Error("Mizan is already open in another tab. Use that one, or close it and try again."));
        return undefined;
      }
      return new Promise<void>((release) => resolve(release));
    }).catch(reject);
  });
}

/** An open, unlocked copy. Its key lives only in this object, so a reload forgets it. */
export class DeviceCopy {
  private waiting: KeptHousehold | null = null;
  private writing: Promise<void> | null = null;
  private closed = false;
  private stored = false;

  private constructor(
    private readonly uid: string,
    private readonly lock: DeviceLock,
    private readonly key: CryptoKey,
    private readonly release: () => void,
  ) {}

  get kind(): LockKind {
    return this.lock.kind;
  }

  /** The lock this device would use, or a {@link LockError} saying what is in the way. */
  static async available(): Promise<LockKind> {
    if (typeof indexedDB === "undefined" || !navigator.locks || !canPack()) {
      throw new LockError("unsupported", "This browser is too old to keep a protected copy.");
    }
    return bestLock();
  }

  /** What opens the copy kept here for this person, or null when none is kept. */
  static async find(uid: string): Promise<LockKind | null> {
    if (typeof indexedDB === "undefined") return null;
    const record = await inStore<CopyRecord | undefined>("readonly", (store) => store.get(uid));
    return record?.lock.kind ?? null;
  }

  static async create(uid: string, kind: LockKind, words: string, household: KeptHousehold): Promise<DeviceCopy> {
    const release = await claim(uid);
    let made: DeviceLock | null = null;
    try {
      const { lock, secret } = await makeLock(kind, uid, words);
      made = lock;
      const copy = new DeviceCopy(uid, lock, await importKey(secret), release);
      secret.fill(0);
      await copy.write(household);
      // Asks the browser not to clear this when the disk is full. A refusal only loses what the cloud still has.
      await navigator.storage?.persist?.().catch(() => false);
      return copy;
    } catch (error) {
      if (made) forgetLock(made);
      release();
      throw error;
    }
  }

  static async unlock(uid: string, words = ""): Promise<{ copy: DeviceCopy; household: KeptHousehold }> {
    const release = await claim(uid);
    try {
      const record = await inStore<CopyRecord | undefined>("readonly", (store) => store.get(uid));
      if (!record) throw new LockError("lost", "There is no copy on this device.");
      const secret = await openLock(record.lock, uid, words);
      const key = await importKey(secret);
      secret.fill(0);
      const household = await unseal(key, record.copy, purposeOf(uid)).then(unpackJson).catch(() => {
        throw new LockError("lost", "The copy on this device is damaged or was changed, so Mizan will not open it.");
      }) as KeptHousehold;
      const copy = new DeviceCopy(uid, record.lock, key, release);
      copy.stored = true;
      return { copy, household };
    } catch (error) {
      release();
      throw error;
    }
  }

  /** Remove the copy without opening it, for a lock that can no longer be opened. */
  static async forget(uid: string): Promise<void> {
    const record = await inStore<CopyRecord | undefined>("readonly", (store) => store.get(uid));
    await inStore("readwrite", (store) => store.delete(uid));
    if (record) forgetLock(record.lock);
  }

  /** Resolves once this household, or a newer one handed over meanwhile, is safely stored. */
  write(household: KeptHousehold): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.waiting = household;
    this.writing ??= this.writeWaiting();
    return this.writing;
  }

  private async writeWaiting(): Promise<void> {
    try {
      while (this.waiting && !this.closed) {
        const household = this.waiting;
        this.waiting = null;
        // The invite code would let whoever read it join the household, and nothing offline needs it.
        const copy = await seal(this.key, await packJson({ ...household, meta: { ...household.meta, inviteCode: "" } }), purposeOf(this.uid));
        if (this.closed) return;
        await this.store({ uid: this.uid, lock: this.lock, copy });
      }
    } finally {
      // In the same step as the check above, so a household handed over right after starts a new round.
      this.writing = null;
    }
  }

  /** Signing out in another tab removes the copy, and this one must not bring it back. */
  private async store(record: CopyRecord): Promise<void> {
    let gone = false;
    await inStore("readwrite", (store) => {
      const found = store.get(this.uid) as IDBRequest<CopyRecord | undefined>;
      found.onsuccess = () => {
        gone = this.stored && !found.result;
        if (!gone) store.put(record);
      };
      return found;
    });
    if (gone) throw new Error("The copy on this device was removed.");
    this.stored = true;
  }

  /** Stop using the copy and leave it locked on the device. */
  close(): void {
    this.closed = true;
    this.waiting = null;
    this.release();
  }

  async erase(): Promise<void> {
    this.closed = true;
    this.waiting = null;
    await this.writing?.catch(() => undefined);
    await DeviceCopy.forget(this.uid);
    this.release();
  }
}

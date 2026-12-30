import {
  Bytes,
  collection,
  deleteField,
  deleteDoc,
  doc,
  // Always the server's answer: offline, the plain versions report an empty household instead of failing.
  getDocFromServer as getDoc,
  getDocsFromServer as getDocs,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  query,
  where,
  writeBatch,
  type DocumentData,
  type Firestore,
  type Transaction as FirestoreTransaction,
} from "firebase/firestore";
import type { AuthUser } from "../auth/authStore";
import { onTopOf } from "../domain/mergeEdit";
import { restoredSettlements } from "../domain/settlements";
import type { AppData, Settlement, MonthlyClose } from "../domain/types";
import { CHANGED_ELSEWHERE, failureText, type CombinedHousehold, type DataRepository, type RepositorySubscriptionOptions } from "../storage/repository";
import { normalizeMonthlyClose } from "../domain/monthlyClose";
import {
  appDataToCloudCollections,
  createCloudSnapshotManifest,
  createHouseholdMeta,
  householdIdFromInvite,
  makeInviteCode,
} from "./households";
import {
  appDataFromDocs,
  changedDocs,
  cleanForFirestore,
  documentCount,
  householdDocs,
  isDocumentPath,
  keepUnshown,
  ORDER_FIELD,
  SNAPSHOT_DATA_COLLECTIONS,
  type ConfirmedHousehold,
  type DataCollection,
  type HouseholdDocs,
} from "./householdDocs";
import { combineEdits } from "./combineEdits";
import type {
  CloudChange,
  CloudSnapshotManifest,
  CloudSettings,
  HouseholdMeta,
  UserHouseholdLink,
  UserProfile,
} from "./types";
import { loadLegacyManifestlessHousehold } from "./legacyManifestlessFirestoreAdapter";
import { reportDiagnostic } from "../platform/diagnostics";
import { appendChange, changesSince, readChanges, type StoredDocs } from "./syncPlan";
import { canPack, packDocs, shouldRepack, unpackDocs, type PackDebt } from "./snapshotPack";

const META_DOC = "current";
const SETTINGS_DOC = "current";
const SNAPSHOT_MANIFEST_DOC = "current";
const PROFILE_DOC = "current";
const BATCH_LIMIT = 450;
// firestore.rules looks up each copied settlement, and Firebase allows 20 lookups per batch.
const SETTLEMENT_BATCH_LIMIT = 8;

/** Settlements are evidence nobody may rewrite, so they are always read from their own documents. */
const PACKED_COLLECTIONS = SNAPSHOT_DATA_COLLECTIONS.filter((name) => name !== "settlements");
const PACK_COLLECTION = "pack";

const EDIT_REFUSED = `This household ${CHANGED_ELSEWHERE}. Reload before saving your edit.`;

// Obsolete revisions younger than this are left alone so cleanup never races an
// in-flight publish from another device.
const SNAPSHOT_RETENTION_GRACE_MS = 60 * 60 * 1000;

type BatchJob = (batch: FirestoreTransaction) => void;

/** One device's last confirmed copy of the household, as plain JSON. */
export interface StoredHousehold extends Omit<ConfirmedHousehold, "docs"> {
  docs: Record<DataCollection, Array<[string, DocumentData]>>;
  /** The save the cloud's packed copy holds, so it is not written again for nothing. */
  packed: string;
}

function metaRef(db: Firestore, householdId: string) {
  return doc(db, "households", householdId, "meta", META_DOC);
}

function joinRequestRef(db: Firestore, householdId: string, uid: string) {
  return doc(db, "households", householdId, "joinRequests", uid);
}

function settingsRef(db: Firestore, householdId: string) {
  return doc(db, "households", householdId, "settings", SETTINGS_DOC);
}

function snapshotManifestRef(db: Firestore, householdId: string) {
  return doc(db, "households", householdId, "snapshotManifest", SNAPSHOT_MANIFEST_DOC);
}

function snapshotRef(db: Firestore, householdId: string, revision: string) {
  return doc(db, "households", householdId, "snapshots", revision);
}

function userHouseholdRef(db: Firestore, uid: string, householdId: string) {
  return doc(db, "users", uid, "households", householdId);
}

function userProfileRef(db: Firestore, uid: string) {
  return doc(db, "users", uid, "profile", PROFILE_DOC);
}

function householdCollection(db: Firestore, householdId: string, name: string) {
  return collection(db, "households", householdId, name);
}

function snapshotCollection(db: Firestore, householdId: string, revision: string, name: string) {
  return collection(db, "households", householdId, "snapshots", revision, name);
}

function snapshotsRootCollection(db: Firestore, householdId: string) {
  return collection(db, "households", householdId, "snapshots");
}

function monthlyClosesCollection(db: Firestore, householdId: string) {
  return collection(db, "households", householdId, "monthlyCloses");
}

function makeRevision(): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().replace(/-/g, "")
    : `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  return `rev_${random.slice(0, 24)}`;
}

function manifestVersion(manifest: Partial<CloudSnapshotManifest>): string {
  return typeof manifest.versionToken === "string" && manifest.versionToken
    ? manifest.versionToken
    : `${manifest.activeRevision ?? ""}|${manifest.updatedAt ?? ""}`;
}

function linkFromMeta(meta: HouseholdMeta, uid: string): UserHouseholdLink {
  return {
    householdId: meta.id,
    name: meta.name,
    role: meta.membersByUid[uid]?.role ?? "member",
    joinedAt: meta.membersByUid[uid]?.joinedAt ?? meta.createdAt,
    updatedAt: meta.updatedAt,
  };
}

function assertMeta(value: unknown): HouseholdMeta {
  const raw = value as Partial<HouseholdMeta>;
  if (!raw || typeof raw.id !== "string" || typeof raw.inviteCode !== "string" || !raw.membersByUid) {
    throw new Error("This household record is not readable.");
  }
  return raw as HouseholdMeta;
}

function emptyProfile(): UserProfile {
  return {
    activeHouseholdId: "",
    privacy: false,
    lastView: "balance",
    lastMonth: "",
    categoryFilter: "all",
    beneficiaryFilter: "all",
    payerFilter: "all",
    updatedAt: "",
  };
}

function coerceProfile(value: unknown): UserProfile {
  const raw = (value && typeof value === "object" ? value : {}) as Partial<UserProfile>;
  return {
    activeHouseholdId: typeof raw.activeHouseholdId === "string" ? raw.activeHouseholdId : "",
    privacy: raw.privacy === true,
    theme: raw.theme === "light" || raw.theme === "dark" ? raw.theme : undefined,
    lastView: typeof raw.lastView === "string" ? raw.lastView : "balance",
    lastMonth: typeof raw.lastMonth === "string" ? raw.lastMonth : "",
    categoryFilter: typeof raw.categoryFilter === "string" ? raw.categoryFilter : "all",
    // The old ownerFilter mixed account ownership with personal-category
    // membership. It has no honest v12 equivalent, so start both explicit
    // dimensions unfiltered when the new fields are absent.
    beneficiaryFilter: typeof raw.beneficiaryFilter === "string" ? raw.beneficiaryFilter : "all",
    payerFilter: typeof raw.payerFilter === "string" ? raw.payerFilter : "all",
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
}

/**
 * In transactions, because those fail when the cloud does not answer or the day's allowance is
 * used up. A plain batch waits for as long as that lasts, and every later save behind it.
 */
async function commitJobs(db: Firestore, jobs: BatchJob[], limit = BATCH_LIMIT): Promise<void> {
  for (let index = 0; index < jobs.length; index += limit) {
    await runTransaction(db, async (transaction) => {
      for (const job of jobs.slice(index, index + limit)) job(transaction);
    });
  }
}

type FirestoreCollectionRef = ReturnType<typeof collection>;

async function readCollection(ref: FirestoreCollectionRef): Promise<StoredDocs> {
  const snapshot = await getDocs(ref);
  return new Map(snapshot.docs.map((item) => [item.id, item.data()]));
}

export async function loadUserHouseholds(db: Firestore, uid: string): Promise<UserHouseholdLink[]> {
  const snapshot = await getDocs(collection(db, "users", uid, "households"));
  return snapshot.docs
    .map((item) => item.data() as UserHouseholdLink)
    .filter((item) => typeof item.householdId === "string")
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function loadUserProfile(db: Firestore, uid: string): Promise<UserProfile> {
  const snapshot = await getDoc(userProfileRef(db, uid));
  return snapshot.exists() ? coerceProfile(snapshot.data()) : emptyProfile();
}

export async function saveUserProfile(db: Firestore, uid: string, patch: Partial<UserProfile>): Promise<void> {
  await setDoc(userProfileRef(db, uid), cleanForFirestore({ ...patch, updatedAt: new Date().toISOString() }), { merge: true });
}

export async function loadHouseholdMeta(db: Firestore, householdId: string): Promise<HouseholdMeta> {
  const snapshot = await getDoc(metaRef(db, householdId));
  if (!snapshot.exists()) throw new Error("Household not found.");
  return assertMeta(snapshot.data());
}

export async function createFirestoreHousehold(
  db: Firestore,
  owner: AuthUser,
  name: string,
  appData: AppData,
): Promise<HouseholdMeta> {
  const meta = createHouseholdMeta(owner, name);
  await commitJobs(db, [
    (batch) => batch.set(metaRef(db, meta.id), cleanForFirestore(meta)),
    (batch) => batch.set(userHouseholdRef(db, owner.uid, meta.id), cleanForFirestore(linkFromMeta(meta, owner.uid))),
  ]);
  await new FirestoreHouseholdRepository(db, meta.id, owner.uid).save({
    ...appData, settlements: restoredSettlements(appData.settlements, [], meta.id, owner.uid),
  });
  return meta;
}

export async function joinFirestoreHousehold(db: Firestore, user: AuthUser, inviteCode: string): Promise<HouseholdMeta> {
  const householdId = householdIdFromInvite(inviteCode);
  if (!householdId) throw new Error("Invite code is not in a format Mizan recognizes.");
  const now = new Date().toISOString();
  try {
    await commitJobs(db, [
      (batch) => batch.set(joinRequestRef(db, householdId, user.uid), {
        uid: user.uid,
        inviteCode: inviteCode.trim(),
        createdAt: serverTimestamp(),
      }),
      (batch) => batch.update(metaRef(db, householdId), {
        [`membersByUid.${user.uid}`]: {
          role: "member",
          displayName: user.displayName,
          email: user.email,
          joinedAt: now,
        },
        updatedAt: now,
      }),
    ]);
  } catch (joinError) {
    try {
      const existing = await loadHouseholdMeta(db, householdId);
      if (!existing.membersByUid[user.uid]) throw joinError;
    } catch {
      throw new Error("Invite code does not match an accessible household.");
    }
  }

  const nextMeta = await loadHouseholdMeta(db, householdId);
  await setDoc(userHouseholdRef(db, user.uid, householdId), cleanForFirestore(linkFromMeta(nextMeta, user.uid)));
  await deleteDoc(joinRequestRef(db, householdId, user.uid)).catch(() => undefined);
  return nextMeta;
}

export async function rotateFirestoreInvite(db: Firestore, householdId: string): Promise<HouseholdMeta> {
  const meta = await loadHouseholdMeta(db, householdId);
  const nextMeta = { ...meta, inviteCode: makeInviteCode(householdId), updatedAt: new Date().toISOString() };
  await updateDoc(metaRef(db, householdId), { inviteCode: nextMeta.inviteCode, updatedAt: nextMeta.updatedAt });
  return nextMeta;
}

/** Link a signed-in access identity to the budget profile it represents. Owner-only by rules. */
export async function linkFirestoreAccessMember(
  db: Firestore,
  householdId: string,
  uid: string,
  memberId: string,
): Promise<HouseholdMeta> {
  const meta = await loadHouseholdMeta(db, householdId);
  if (!meta.membersByUid[uid]) throw new Error("That user no longer has household access.");
  const now = new Date().toISOString();
  await updateDoc(metaRef(db, householdId), {
    [`membersByUid.${uid}.memberId`]: memberId || deleteField(),
    updatedAt: now,
  });
  return loadHouseholdMeta(db, householdId);
}

/** Promote an existing access user to recovery owner, optionally making them primary. */
export async function promoteFirestoreHouseholdOwner(
  db: Firestore,
  householdId: string,
  uid: string,
  makePrimary = false,
): Promise<HouseholdMeta> {
  const meta = await loadHouseholdMeta(db, householdId);
  if (!meta.membersByUid[uid]) throw new Error("Only an existing household user can become an owner.");
  const now = new Date().toISOString();
  const batch = writeBatch(db);
  batch.update(metaRef(db, householdId), {
    [`membersByUid.${uid}.role`]: "owner",
    ...(makePrimary ? { ownerUid: uid } : {}),
    updatedAt: now,
  });
  batch.set(userHouseholdRef(db, uid, householdId), cleanForFirestore({
    ...linkFromMeta(meta, uid),
    role: "owner",
    updatedAt: now,
  }), { merge: true });
  await batch.commit();
  return loadHouseholdMeta(db, householdId);
}

/** Revoke a user's access without touching their budget-member history. */
export async function revokeFirestoreHouseholdAccess(
  db: Firestore,
  householdId: string,
  uid: string,
): Promise<HouseholdMeta> {
  const meta = await loadHouseholdMeta(db, householdId);
  if (!meta.membersByUid[uid]) return meta;
  if (meta.ownerUid === uid) throw new Error("Transfer primary ownership before revoking this owner.");
  const now = new Date().toISOString();
  const inviteCode = makeInviteCode(householdId);
  const batch = writeBatch(db);
  batch.update(metaRef(db, householdId), {
    [`membersByUid.${uid}`]: deleteField(),
    inviteCode,
    updatedAt: now,
  });
  batch.delete(userHouseholdRef(db, uid, householdId));
  await batch.commit();
  return loadHouseholdMeta(db, householdId);
}

/** Leave the access group. Financial participation is deliberately unchanged. */
export async function leaveFirestoreHousehold(
  db: Firestore,
  householdId: string,
  uid: string,
): Promise<void> {
  const meta = await loadHouseholdMeta(db, householdId);
  if (!meta.membersByUid[uid]) return;
  if (meta.ownerUid === uid) throw new Error("Transfer primary ownership before leaving this household.");
  const batch = writeBatch(db);
  batch.update(metaRef(db, householdId), {
    [`membersByUid.${uid}`]: deleteField(),
    updatedAt: new Date().toISOString(),
  });
  batch.delete(userHouseholdRef(db, uid, householdId));
  await batch.commit();
}

export class FirestoreHouseholdRepository implements DataRepository {
  readonly mode = "cloud" as const;
  /** The newest state of the cloud this device has seen. */
  private confirmed: ConfirmedHousehold | null = null;
  /** What the page was given or saved, and the state of the cloud it belongs to. */
  private readonly states = new WeakMap<AppData, ConfirmedHousehold>();
  private shown: AppData | null = null;
  /** The save the packed copy holds, as far as this device knows. */
  private packedVersion = "";
  private packFailed = false;
  private packing: Promise<void> = Promise.resolve();
  private turn: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly db: Firestore,
    private readonly householdId: string,
    private readonly uid: string,
  ) {}

  async loadMonthlyCloses(): Promise<MonthlyClose[]> {
    const snapshot = await getDocs(query(
      monthlyClosesCollection(this.db, this.householdId),
      where("uid", "==", this.uid),
    ));
    return snapshot.docs
      .map((item) => normalizeMonthlyClose(item.data(), item.id))
      .filter((record): record is MonthlyClose => record !== null);
  }

  async saveMonthlyClose(record: MonthlyClose): Promise<void> {
    if (record.householdId !== this.householdId || record.uid !== this.uid) {
      throw new Error("That monthly close does not belong to the active household user.");
    }
    await setDoc(doc(monthlyClosesCollection(this.db, this.householdId), record.id), cleanForFirestore(record));
  }

  /** Loads, saves and catch-ups each read and replace the confirmed copy, so they take turns. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.turn.catch(() => undefined).then(work);
    this.turn = next;
    return next;
  }

  private async readDocs(collectionFor: (name: DataCollection) => FirestoreCollectionRef): Promise<HouseholdDocs> {
    return Object.fromEntries(await Promise.all(
      SNAPSHOT_DATA_COLLECTIONS.map(async (name) => [name, await readCollection(collectionFor(name))] as const),
    )) as HouseholdDocs;
  }

  load(): Promise<AppData> {
    return this.inTurn(() => this.loadCurrent());
  }

  private confirm(next: ConfirmedHousehold, data = appDataFromDocs(next.settings, next.docs)): AppData {
    this.states.set(data, next);
    this.confirmed = next;
    this.shown = data;
    return data;
  }

  /** Put an edit that started from `basis` together with the newest state of the cloud. Nothing is sent. */
  combine(mine: AppData, basis: AppData): CombinedHousehold {
    const { confirmed, shown } = this;
    if (!confirmed || !shown) return { ours: mine, theirs: basis, clashes: [], basis };
    if (mine === basis) return { ours: shown, theirs: shown, clashes: [], basis: shown };
    const before = this.states.get(basis);
    if (!before) throw new Error("This edit does not belong to the open household.");
    if (before === confirmed) return { ours: mine, theirs: shown, clashes: [], basis: shown };
    return { ...combineEdits(mine, basis, before, confirmed), basis: shown };
  }

  /** The state behind `basis` as plain JSON, for a copy kept on this device. */
  stateOf(basis: AppData): StoredHousehold | null {
    const state = this.states.get(basis);
    if (!state) return null;
    const docs = Object.fromEntries(SNAPSHOT_DATA_COLLECTIONS.map((name) => [name, [...state.docs[name]]]));
    return { ...state, docs: docs as StoredHousehold["docs"], packed: this.packedVersion };
  }

  /** Carry on from a copy kept on this device, exactly where that device left off. */
  restore({ packed, docs, ...stored }: StoredHousehold): AppData {
    this.packedVersion = packed;
    return this.confirm({
      ...stored,
      docs: Object.fromEntries(SNAPSHOT_DATA_COLLECTIONS.map((name) => [name, new Map(docs[name])])) as HouseholdDocs,
    });
  }

  private async loadCurrent(): Promise<AppData> {
    const manifestSnapshot = await getDoc(snapshotManifestRef(this.db, this.householdId));
    if (manifestSnapshot.exists()) {
      const manifest = manifestSnapshot.data() as Partial<CloudSnapshotManifest>;
      if (manifest.schemaVersion !== 1 || typeof manifest.activeRevision !== "string" || !manifest.activeRevision) {
        throw new Error("This household snapshot manifest is not readable.");
      }
      return await this.catchUp(manifest) ?? await this.loadRevision(manifest, manifest.activeRevision);
    }

    this.confirmed = null;
    this.shown = null;
    return loadLegacyManifestlessHousehold(
      async () => {
        const settings = await getDoc(settingsRef(this.db, this.householdId));
        return settings.exists() ? settings.data() as CloudSettings : null;
      },
      async (cloudSettings) => appDataFromDocs(
        cloudSettings,
        await this.readDocs((name) => householdCollection(this.db, this.householdId, name)),
      ),
    );
  }

  /** Read a whole revision: from its packed copy when that can be brought up to date, otherwise document by document. */
  private async loadRevision(manifest: Partial<CloudSnapshotManifest>, revision: string): Promise<AppData> {
    const data = await this.loadPacked(manifest, revision) ?? await this.loadEveryDocument(manifest, revision);
    this.packFailed = false;
    this.repackLater();
    return data;
  }

  /** The packed copy plus whatever changed since it was made, or null when it cannot be trusted to be complete. */
  private async loadPacked(manifest: Partial<CloudSnapshotManifest>, revision: string): Promise<AppData | null> {
    if (!canPack()) return null;
    try {
      const stored = await getDocs(snapshotCollection(this.db, this.householdId, revision, PACK_COLLECTION));
      if (!stored.docs.length) return null;
      const packed = await unpackDocs(stored.docs.map((item) => {
        const { version, part, parts, data } = item.data() as { version: string; part: number; parts: number; data: Bytes };
        return { version, part, parts, bytes: data.toUint8Array() };
      }), PACKED_COLLECTIONS);
      if (!packed) return null;
      const [settings, settlements] = await Promise.all([
        getDoc(snapshotRef(this.db, this.householdId, revision)),
        readCollection(snapshotCollection(this.db, this.householdId, revision, "settlements")),
      ]);
      if (!settings.exists()) return null;
      const copy: ConfirmedHousehold = {
        revision,
        version: packed.version,
        settings: settings.data() as CloudSettings,
        docs: { ...packed.docs, settlements } as HouseholdDocs,
        changes: readChanges(manifest.changes),
      };
      let next = await this.advance(copy, manifest);
      if (!next) {
        // Another device may have packed a save newer than the marker this load began with.
        const latest = await getDoc(snapshotManifestRef(this.db, this.householdId));
        const newer = (latest.data() ?? {}) as Partial<CloudSnapshotManifest>;
        next = await this.advance({ ...copy, changes: readChanges(newer.changes) }, newer);
      }
      if (!next) return null;
      const data = this.confirm(next);
      this.packedVersion = packed.version;
      return data;
    } catch (error) {
      // The documents are still there to read one by one, which also reports a real refusal.
      reportDiagnostic("snapshot-pack-read", error);
      return null;
    }
  }

  /** One Firestore read for every document in the household. */
  private async loadEveryDocument(manifest: Partial<CloudSnapshotManifest>, revision: string): Promise<AppData> {
    const revisionSnapshot = await getDoc(snapshotRef(this.db, this.householdId, revision));
    if (!revisionSnapshot.exists()) throw new Error("The active household snapshot is incomplete.");
    const settings = revisionSnapshot.data() as CloudSettings;
    const docs = await this.readDocs((name) => snapshotCollection(this.db, this.householdId, revision, name));
    const data = this.confirm({ revision, version: manifestVersion(manifest), settings, docs, changes: readChanges(manifest.changes) });
    this.packedVersion = "";
    return data;
  }

  /** What opening would have to fetch on top of the packed copy this device knows about. */
  private packDebt(confirmed: ConfirmedHousehold): PackDebt | null {
    if (!this.packedVersion) return null;
    if (this.packedVersion === confirmed.version) return { docs: 0, saves: 0 };
    const docs = changesSince(confirmed.changes, this.packedVersion, confirmed.version);
    if (!docs) return null;
    return {
      docs: docs.length,
      saves: confirmed.changes.length - confirmed.changes.findIndex((change) => change.from === this.packedVersion),
    };
  }

  /** Refresh the packed copy once the work in hand is done. Nobody waits for it and a failure only costs reads later. */
  private repackLater(): void {
    this.packing = this.packing.then(() => this.repack()).catch((error) => {
      this.packFailed = true;
      reportDiagnostic("snapshot-pack-write", error);
    });
  }

  private async repack(): Promise<void> {
    const copy = await this.inTurn(async () => {
      const { confirmed } = this;
      if (!confirmed || this.packFailed || !canPack()) return null;
      if (!shouldRepack(documentCount(confirmed.docs), this.packDebt(confirmed))) return null;
      const docs = Object.fromEntries(PACKED_COLLECTIONS.map((name) => [name, confirmed.docs[name]]));
      const { revision, version } = confirmed;
      return { revision, version, parts: await packDocs(docs, version) };
    });
    if (!copy) return;
    // Sent outside the queue, so a slow or refused copy never holds up a save. A transaction,
    // because a plain batch is retried for ever while offline or out of allowance.
    const now = new Date().toISOString();
    await runTransaction(this.db, async (transaction) => {
      for (const { bytes, ...part } of copy.parts) {
        transaction.set(doc(snapshotCollection(this.db, this.householdId, copy.revision, PACK_COLLECTION), String(part.part)), {
          ...part, data: Bytes.fromUint8Array(bytes), updatedAt: now, updatedBy: this.uid,
        });
      }
    });
    this.packedVersion = copy.version;
  }

  /** Bring the confirmed copy up to `manifest`, or null when the whole revision has to be read. */
  private async catchUp(manifest: Partial<CloudSnapshotManifest>): Promise<AppData | null> {
    const { confirmed } = this;
    const next = confirmed && await this.advance(confirmed, manifest);
    if (!next) return null;
    return next === confirmed && this.shown ? this.shown : this.confirm(next);
  }

  /**
   * `from` brought up to `manifest` by reading only the documents its change log
   * names. Null means the log cannot vouch for every change since `from` was made.
   */
  private async advance(from: ConfirmedHousehold, manifest: Partial<CloudSnapshotManifest>): Promise<ConfirmedHousehold | null> {
    if (manifest.activeRevision !== from.revision) return null;
    const version = manifestVersion(manifest);
    if (version === from.version) return from;
    const changes = readChanges(manifest.changes);
    const paths = changesSince(changes, from.version, version);
    if (!paths || paths.length >= documentCount(from.docs) || !paths.every(isDocumentPath)) return null;

    const root = snapshotRef(this.db, this.householdId, from.revision);
    const [settings, ...changed] = await Promise.all([
      getDoc(root),
      ...paths.map((path) => getDoc(doc(root, path))),
    ]);
    if (!settings!.exists()) return null;
    const docs = Object.fromEntries(
      SNAPSHOT_DATA_COLLECTIONS.map((name) => [name, new Map(from.docs[name])]),
    ) as HouseholdDocs;
    for (const [index, path] of paths.entries()) {
      const [name, id] = path.split("/") as [DataCollection, string];
      const snapshot = changed[index]!;
      if (snapshot.exists()) docs[name].set(id, snapshot.data()!);
      else docs[name].delete(id);
    }
    return { revision: from.revision, version, settings: settings!.data() as CloudSettings, docs, changes };
  }

  /** Write only if no other device has saved since this copy was confirmed. */
  private async commitAgainstLoadedManifest(
    applyWrites: (transaction: FirestoreTransaction) => void,
    conflictMessage = EDIT_REFUSED,
  ): Promise<void> {
    const expected = this.confirmed;
    await runTransaction(this.db, async (transaction) => {
      const currentSnapshot = await transaction.get(snapshotManifestRef(this.db, this.householdId));
      const current = currentSnapshot.exists() ? currentSnapshot.data() as Partial<CloudSnapshotManifest> : null;
      const unchanged = expected
        ? current?.activeRevision === expected.revision && manifestVersion(current ?? {}) === expected.version
        : current === null;
      if (!unchanged) throw new Error(conflictMessage);
      applyWrites(transaction);
    });
  }

  /**
   * `basis` is the copy the edit started from. If this device has since learned of a
   * newer one, writing the edit as it stands would undo what that newer copy added.
   * Without a basis `data` is not an edit but everything the household should hold.
   */
  save(data: AppData, basis?: AppData): Promise<void> {
    return this.inTurn(async () => {
      if (basis && (this.states.get(basis) ?? null) !== this.confirmed) throw new Error(EDIT_REFUSED);
      await this.saveCurrent(data, basis);
    });
  }

  private async saveCurrent(data: AppData, basis?: AppData): Promise<void> {
    const now = new Date().toISOString();
    const cloud = appDataToCloudCollections(data, this.uid, now);
    const { confirmed } = this;
    let settings = cleanForFirestore(cloud.settings) as CloudSettings;
    let docs = householdDocs(cloud, confirmed?.docs);
    // Records of an earlier version are written over in the current form instead.
    if (confirmed && basis && confirmed.settings.schemaVersion === settings.schemaVersion) {
      const shown = appDataToCloudCollections(basis, this.uid, now);
      settings = onTopOf(settings, cleanForFirestore(shown.settings) as CloudSettings, confirmed.settings, true);
      docs = keepUnshown(docs, householdDocs(shown, confirmed.docs), confirmed.docs);
    }
    // An edit never takes a settlement away; replacing the household leaves only the ones it is given.
    if (!basis) {
      const given = new Set(data.settlements.map((settlement) => settlement.id));
      docs.settlements = new Map([...docs.settlements].filter(([id]) => given.has(id)));
    }
    const changed = confirmed && changedDocs(confirmed.docs, docs);
    if (!confirmed || !changed || changed.length + 2 > BATCH_LIMIT) {
      await this.publishFullSnapshot(data, settings, docs, now);
      return;
    }

    const root = snapshotRef(this.db, this.householdId, confirmed.revision);
    const manifest = this.nextManifest(confirmed, changed.map(({ name, id }) => `${name}/${id}`), now);
    await this.commitAgainstLoadedManifest((transaction) => {
      for (const { name, id, next } of changed) {
        const ref = doc(root, name, id);
        if (next) transaction.set(ref, next);
        else transaction.delete(ref);
      }
      transaction.set(root, settings);
      transaction.set(snapshotManifestRef(this.db, this.householdId), cleanForFirestore(manifest));
    });
    this.confirm({ revision: confirmed.revision, version: manifest.versionToken, settings, docs, changes: manifest.changes ?? [] }, data);
    this.repackLater();
  }

  /** The manifest for one more save on the active revision, naming the documents it touched. */
  private nextManifest(confirmed: ConfirmedHousehold, docs: string[], now?: string): CloudSnapshotManifest {
    const manifest = createCloudSnapshotManifest(confirmed.revision, makeRevision(), this.uid, now);
    const change: CloudChange = { from: confirmed.version, to: manifest.versionToken, docs };
    return { ...manifest, changes: appendChange(confirmed.changes, change) };
  }

  private async publishFullSnapshot(data: AppData, settings: CloudSettings, docs: HouseholdDocs, now: string): Promise<void> {
    const supersededRevision = this.confirmed?.revision ?? "";
    const revision = makeRevision();
    // A rule or a preset names its writer, and only this person may write as themselves.
    const stamp = { updatedAt: now, updatedBy: this.uid };
    for (const name of ["merchantRules", "csvPresets"] as const) {
      docs[name] = new Map([...docs[name]].map(([id, item]) => [id, { ...item, ...stamp }]));
    }
    const jobsFor = (names: readonly DataCollection[]) => names.flatMap((name) => [...docs[name]].map(
      ([id, data]): BatchJob => (batch) => batch.set(doc(snapshotCollection(this.db, this.householdId, revision, name), id), data),
    ));
    await commitJobs(this.db, [
      (batch) => batch.set(snapshotRef(this.db, this.householdId, revision), settings),
      ...jobsFor(SNAPSHOT_DATA_COLLECTIONS.filter((name) => name !== "settlements")),
    ]);
    await commitJobs(this.db, jobsFor(["settlements"]), SETTLEMENT_BATCH_LIMIT);
    const manifest = createCloudSnapshotManifest(revision, makeRevision(), this.uid, now);
    await this.commitAgainstLoadedManifest((transaction) => {
      transaction.set(snapshotManifestRef(this.db, this.householdId), cleanForFirestore(manifest));
    });
    this.confirm({ revision, version: manifest.versionToken, settings, docs, changes: [] }, data);
    this.packedVersion = "";
    this.repackLater();
    // Best-effort GC of obsolete/abandoned revisions. Awaited so it is
    // deterministic, but never allowed to fail the save.
    await this.pruneStaleRevisions(new Set([revision, supersededRevision].filter(Boolean)))
      .catch((error) => reportDiagnostic("snapshot-cleanup", error));
  }

  /** Append one settlement without rewriting transactions or any existing settlement. Resolves to the household with it. */
  appendSettlement(record: Settlement): Promise<AppData> {
    return this.inTurn(() => this.appendSettlementNow(record));
  }

  private async appendSettlementNow(record: Settlement): Promise<AppData> {
    if (record.householdId !== this.householdId || record.settledByUid !== this.uid) {
      throw new Error("That settlement does not belong to the active household user.");
    }
    const next = cleanForFirestore({
      ...record,
      [ORDER_FIELD]: Number.isFinite(Date.parse(record.settledAt)) ? Date.parse(record.settledAt) : Date.now(),
    });
    const { confirmed } = this;
    if (!confirmed) {
      await setDoc(doc(householdCollection(this.db, this.householdId, "settlements"), record.id), next);
      return this.loadCurrent();
    }

    const manifest = this.nextManifest(confirmed, [`settlements/${record.id}`]);
    await this.commitAgainstLoadedManifest((transaction) => {
      transaction.set(
        doc(snapshotCollection(this.db, this.householdId, confirmed.revision, "settlements"), record.id),
        next,
      );
      transaction.set(snapshotManifestRef(this.db, this.householdId), cleanForFirestore(manifest));
    }, `This household ${CHANGED_ELSEWHERE}. Reload before saving the settlement.`);
    return this.confirm({
      ...confirmed,
      version: manifest.versionToken,
      docs: { ...confirmed.docs, settlements: new Map(confirmed.docs.settlements).set(record.id, next) },
      changes: manifest.changes ?? [],
    });
  }

  /** Delete every obsolete revision root and its subcollections, keeping `keep`. */
  private async pruneStaleRevisions(keep: Set<string>): Promise<void> {
    const cutoff = Date.now() - SNAPSHOT_RETENTION_GRACE_MS;
    const roots = await getDocs(snapshotsRootCollection(this.db, this.householdId));
    const staleRevisions = (roots?.docs ?? [])
      .filter((docSnap) => {
        if (keep.has(docSnap.id)) return false;
        const updatedAt = Date.parse((docSnap.data() as Partial<CloudSettings>)?.updatedAt ?? "");
        // Skip missing or unparseable timestamps to avoid deleting a revision a
        // concurrent publish may still be assembling.
        return Number.isFinite(updatedAt) && updatedAt < cutoff;
      })
      .map((docSnap) => docSnap.id);
    for (const revision of staleRevisions) await this.deleteRevision(revision);
  }

  private async deleteRevision(revision: string): Promise<void> {
    const jobs: BatchJob[] = [];
    for (const name of [...SNAPSHOT_DATA_COLLECTIONS, PACK_COLLECTION]) {
      const ref = snapshotCollection(this.db, this.householdId, revision, name);
      const snapshot = await getDocs(ref);
      for (const docSnapshot of snapshot?.docs ?? []) jobs.push((batch) => batch.delete(doc(ref, docSnapshot.id)));
    }
    jobs.push((batch) => batch.delete(snapshotRef(this.db, this.householdId, revision)));
    await commitJobs(this.db, jobs);
  }

  subscribe(
    onData: (data: AppData) => void,
    onError: (message: string) => void,
    options: RepositorySubscriptionOptions = {},
  ): () => void {
    let active = true;
    let firstSnapshot = true;
    const unsubscribe = onSnapshot(
      snapshotManifestRef(this.db, this.householdId),
      // Also told when the connection drops or returns, not only when the household changes.
      { includeMetadataChanges: true },
      (snapshot) => {
        options.onReach?.(!snapshot.metadata.fromCache);
        if (!snapshot.exists()) return;
        const manifest = snapshot.data() as Partial<CloudSnapshotManifest>;
        const wanted = firstSnapshot && !options.skipInitial;
        firstSnapshot = false;
        // Waiting for a turn lets our own save finish first, so its echo is
        // recognised here instead of reloading what we just wrote.
        this.inTurn(async () => {
          if (!active || (!wanted && manifestVersion(manifest) === this.confirmed?.version)) return null;
          return await this.catchUp(manifest) ?? this.loadCurrent();
        })
          .then((data) => active && data && onData(data))
          .catch((error) => active && onError(failureText(error)));
      },
      (error) => active && onError(failureText(error)),
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }
}

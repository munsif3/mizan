import {
  Bytes,
  collection,
  deleteField,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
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
  type WriteBatch,
} from "firebase/firestore";
import type { AuthUser } from "../auth/authStore";
import type { Account, AppData, AssetHolding, Counterparty, CustomCategory, EfficiencyPlan, FixedCost, IncomeReceipt, Member, SharedContribution, Settlement, Transaction, MonthlyClose } from "../domain/types";
import type { DataRepository, RepositorySubscriptionOptions } from "../storage/repository";
import { normalizeMonthlyClose } from "../domain/monthlyClose";
import {
  appDataToCloudCollections,
  cloudCollectionsToAppData,
  createCloudSnapshotManifest,
  createHouseholdMeta,
  householdIdFromInvite,
  makeInviteCode,
  safeDocId,
} from "./households";
import type {
  CloudChange,
  CloudCollections,
  CloudCsvPreset,
  CloudMerchantRule,
  CloudSnapshotManifest,
  CloudSettings,
  HouseholdMeta,
  UserHouseholdLink,
  UserProfile,
} from "./types";
import { loadLegacyManifestlessHousehold } from "./legacyManifestlessFirestoreAdapter";
import { reportDiagnostic } from "../platform/diagnostics";
import { appendChange, changesSince, planOrder, readChanges, sameDocument, type StoredDocs } from "./syncPlan";
import { canPack, packDocs, shouldRepack, unpackDocs, type PackDebt } from "./snapshotPack";

const META_DOC = "current";
const SETTINGS_DOC = "current";
const SNAPSHOT_MANIFEST_DOC = "current";
const PROFILE_DOC = "current";
const ORDER_FIELD = "__order";
const BATCH_LIMIT = 450;
// firestore.rules looks up each copied settlement, and Firebase allows 20 lookups per batch.
const SETTLEMENT_BATCH_LIMIT = 8;

/** The subcollections that make up one snapshot revision. */
const SNAPSHOT_DATA_COLLECTIONS = [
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

/** Settlements are evidence nobody may rewrite, so they are always read from their own documents. */
const PACKED_COLLECTIONS = SNAPSHOT_DATA_COLLECTIONS.filter((name) => name !== "settlements");
const PACK_COLLECTION = "pack";

// Obsolete revisions younger than this are left alone so cleanup never races an
// in-flight publish from another device.
const SNAPSHOT_RETENTION_GRACE_MS = 60 * 60 * 1000;

type BatchJob = (batch: WriteBatch) => void;
type DataCollection = (typeof SNAPSHOT_DATA_COLLECTIONS)[number];
type HouseholdDocs = Record<DataCollection, StoredDocs>;

/** One document a save has to write, or delete when `next` is null. */
interface DocumentChange {
  name: DataCollection;
  id: string;
  next: DocumentData | null;
}

/** The household exactly as Firestore last confirmed it, so a save compares without reading it all again. */
interface ConfirmedHousehold {
  settings: CloudSettings;
  docs: HouseholdDocs;
  changes: CloudChange[];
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

function cleanForFirestore(value: unknown): DocumentData {
  return JSON.parse(JSON.stringify(value)) as DocumentData;
}

function withoutWriteMetadata(value: DocumentData): DocumentData {
  const { updatedAt: _updatedAt, updatedBy: _updatedBy, ...rest } = value;
  return rest;
}

function stripOrder<T>(data: DocumentData): T {
  const { [ORDER_FIELD]: _order, ...rest } = data;
  return rest as T;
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

async function commitJobs(db: Firestore, jobs: BatchJob[], limit = BATCH_LIMIT): Promise<void> {
  for (let index = 0; index < jobs.length; index += limit) {
    const batch = writeBatch(db);
    for (const job of jobs.slice(index, index + limit)) job(batch);
    await batch.commit();
  }
}

type FirestoreCollectionRef = ReturnType<typeof collection>;

async function readCollection(ref: FirestoreCollectionRef): Promise<StoredDocs> {
  const snapshot = await getDocs(ref);
  return new Map(snapshot.docs.map((item) => [item.id, item.data()]));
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

function appDataFromDocs(settings: CloudSettings, docs: HouseholdDocs): AppData {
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
function householdDocs(cloud: CloudCollections, stored?: HouseholdDocs): HouseholdDocs {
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

function changedDocs(stored: HouseholdDocs, next: HouseholdDocs): DocumentChange[] {
  return SNAPSHOT_DATA_COLLECTIONS.flatMap((name): DocumentChange[] => [
    ...[...stored[name].keys()].filter((id) => !next[name].has(id)).map((id) => ({ name, id, next: null })),
    ...[...next[name]].filter(([id, data]) => stored[name].get(id) !== data).map(([id, data]) => ({ name, id, next: data })),
  ]);
}

/** A change log entry this version understands: a known collection and one document id. */
function isDocumentPath(path: string): boolean {
  const [name, id, ...rest] = path.split("/");
  return Boolean(id) && rest.length === 0 && (SNAPSHOT_DATA_COLLECTIONS as readonly string[]).includes(name!);
}

function documentCount(docs: HouseholdDocs): number {
  return SNAPSHOT_DATA_COLLECTIONS.reduce((total, name) => total + docs[name].size, 0);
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
  await new FirestoreHouseholdRepository(db, meta.id, owner.uid).save(appData);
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
  private activeRevision = "";
  private loadedManifestVersion = "";
  private confirmed: ConfirmedHousehold | null = null;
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

  private async loadCurrent(): Promise<AppData> {
    const manifestSnapshot = await getDoc(snapshotManifestRef(this.db, this.householdId));
    if (manifestSnapshot.exists()) {
      const manifest = manifestSnapshot.data() as Partial<CloudSnapshotManifest>;
      if (manifest.schemaVersion !== 1 || typeof manifest.activeRevision !== "string" || !manifest.activeRevision) {
        throw new Error("This household snapshot manifest is not readable.");
      }
      return await this.catchUp(manifest) ?? await this.loadRevision(manifest, manifest.activeRevision);
    }

    this.activeRevision = "";
    this.loadedManifestVersion = "";
    this.confirmed = null;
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
    const before = { revision: this.activeRevision, version: this.loadedManifestVersion, confirmed: this.confirmed, packed: this.packedVersion };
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
      this.activeRevision = revision;
      this.loadedManifestVersion = packed.version;
      this.packedVersion = packed.version;
      this.confirmed = {
        settings: settings.data() as CloudSettings,
        docs: { ...packed.docs, settlements } as HouseholdDocs,
        changes: readChanges(manifest.changes),
      };
      const data = await this.catchUp(manifest);
      if (data) return data;
      // Another device may have packed a save newer than the marker this load began with.
      const latest = await getDoc(snapshotManifestRef(this.db, this.householdId));
      const newer = (latest.data() ?? {}) as Partial<CloudSnapshotManifest>;
      this.confirmed.changes = readChanges(newer.changes);
      const caughtUp = await this.catchUp(newer);
      if (caughtUp) return caughtUp;
    } catch (error) {
      // The documents are still there to read one by one, which also reports a real refusal.
      reportDiagnostic("snapshot-pack-read", error);
    }
    this.activeRevision = before.revision;
    this.loadedManifestVersion = before.version;
    this.confirmed = before.confirmed;
    this.packedVersion = before.packed;
    return null;
  }

  /** One Firestore read for every document in the household. */
  private async loadEveryDocument(manifest: Partial<CloudSnapshotManifest>, revision: string): Promise<AppData> {
    const revisionSnapshot = await getDoc(snapshotRef(this.db, this.householdId, revision));
    if (!revisionSnapshot.exists()) throw new Error("The active household snapshot is incomplete.");
    const settings = revisionSnapshot.data() as CloudSettings;
    const docs = await this.readDocs((name) => snapshotCollection(this.db, this.householdId, revision, name));
    const data = appDataFromDocs(settings, docs);
    this.activeRevision = revision;
    this.loadedManifestVersion = manifestVersion(manifest);
    this.confirmed = { settings, docs, changes: readChanges(manifest.changes) };
    this.packedVersion = "";
    return data;
  }

  /** What opening would have to fetch on top of the packed copy this device knows about. */
  private packDebt(confirmed: ConfirmedHousehold): PackDebt | null {
    if (!this.packedVersion) return null;
    if (this.packedVersion === this.loadedManifestVersion) return { docs: 0, saves: 0 };
    const docs = changesSince(confirmed.changes, this.packedVersion, this.loadedManifestVersion);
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
      const { confirmed, activeRevision: revision, loadedManifestVersion: version } = this;
      if (!confirmed || !revision || this.packFailed || !canPack()) return null;
      if (!shouldRepack(documentCount(confirmed.docs), this.packDebt(confirmed))) return null;
      const docs = Object.fromEntries(PACKED_COLLECTIONS.map((name) => [name, confirmed.docs[name]]));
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

  /**
   * Bring the confirmed copy up to `manifest` by reading only the documents its
   * change log names. Null means the log cannot vouch for every change since the
   * copy was made, so the caller has to read the whole revision.
   */
  private async catchUp(manifest: Partial<CloudSnapshotManifest>): Promise<AppData | null> {
    const { confirmed } = this;
    if (!confirmed || manifest.activeRevision !== this.activeRevision) return null;
    const version = manifestVersion(manifest);
    if (version === this.loadedManifestVersion) return appDataFromDocs(confirmed.settings, confirmed.docs);
    const changes = readChanges(manifest.changes);
    const paths = changesSince(changes, this.loadedManifestVersion, version);
    if (!paths || paths.length >= documentCount(confirmed.docs) || !paths.every(isDocumentPath)) return null;

    const root = snapshotRef(this.db, this.householdId, this.activeRevision);
    const [settings, ...changed] = await Promise.all([
      getDoc(root),
      ...paths.map((path) => getDoc(doc(root, path))),
    ]);
    if (!settings!.exists()) return null;
    const docs = Object.fromEntries(
      SNAPSHOT_DATA_COLLECTIONS.map((name) => [name, new Map(confirmed.docs[name])]),
    ) as HouseholdDocs;
    for (const [index, path] of paths.entries()) {
      const [name, id] = path.split("/") as [DataCollection, string];
      const snapshot = changed[index]!;
      if (snapshot.exists()) docs[name].set(id, snapshot.data()!);
      else docs[name].delete(id);
    }
    const next = { settings: settings!.data() as CloudSettings, docs, changes };
    const data = appDataFromDocs(next.settings, docs);
    this.confirmed = next;
    this.loadedManifestVersion = version;
    return data;
  }

  /** Write only if no other device has saved since this copy was confirmed. */
  private async commitAgainstLoadedManifest(
    applyWrites: (transaction: FirestoreTransaction) => void,
    conflictMessage = "This household changed on another device. Reload before saving your edit.",
  ): Promise<void> {
    const expectedRevision = this.activeRevision;
    const expectedVersion = this.loadedManifestVersion;
    await runTransaction(this.db, async (transaction) => {
      const currentSnapshot = await transaction.get(snapshotManifestRef(this.db, this.householdId));
      const current = currentSnapshot.exists() ? currentSnapshot.data() as Partial<CloudSnapshotManifest> : null;
      const unchanged = expectedRevision
        ? current?.activeRevision === expectedRevision && manifestVersion(current ?? {}) === expectedVersion
        : current === null;
      if (!unchanged) throw new Error(conflictMessage);
      applyWrites(transaction);
    });
  }

  save(data: AppData): Promise<void> {
    return this.inTurn(() => this.saveCurrent(data));
  }

  private async saveCurrent(data: AppData): Promise<void> {
    const now = new Date().toISOString();
    const cloud = appDataToCloudCollections(data, this.uid, now);
    const { confirmed } = this;
    if (!this.activeRevision || !confirmed) {
      await this.publishFullSnapshot(cloud, now);
      return;
    }

    const docs = householdDocs(cloud, confirmed.docs);
    const changed = changedDocs(confirmed.docs, docs);
    if (changed.length + 2 > BATCH_LIMIT) {
      await this.publishFullSnapshot(cloud, now);
      return;
    }

    const root = snapshotRef(this.db, this.householdId, this.activeRevision);
    const settings = cleanForFirestore(cloud.settings) as CloudSettings;
    const manifest = this.nextManifest(changed.map(({ name, id }) => `${name}/${id}`), now);
    await this.commitAgainstLoadedManifest((transaction) => {
      for (const { name, id, next } of changed) {
        const ref = doc(root, name, id);
        if (next) transaction.set(ref, next);
        else transaction.delete(ref);
      }
      transaction.set(root, settings);
      transaction.set(snapshotManifestRef(this.db, this.householdId), cleanForFirestore(manifest));
    });
    this.loadedManifestVersion = manifest.versionToken;
    this.confirmed = { settings, docs, changes: manifest.changes ?? [] };
    this.repackLater();
  }

  /** The manifest for one more save on the active revision, naming the documents it touched. */
  private nextManifest(docs: string[], now?: string): CloudSnapshotManifest {
    const manifest = createCloudSnapshotManifest(this.activeRevision, makeRevision(), this.uid, now);
    const change: CloudChange = { from: this.loadedManifestVersion, to: manifest.versionToken, docs };
    return { ...manifest, changes: appendChange(this.confirmed?.changes ?? [], change) };
  }

  private async publishFullSnapshot(cloud: CloudCollections, now: string): Promise<void> {
    const supersededRevision = this.activeRevision;
    const revision = makeRevision();
    const settings = cleanForFirestore(cloud.settings) as CloudSettings;
    const docs = householdDocs(cloud);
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
    this.activeRevision = revision;
    this.loadedManifestVersion = manifest.versionToken;
    this.confirmed = { settings, docs, changes: [] };
    this.packedVersion = "";
    this.repackLater();
    // Best-effort GC of obsolete/abandoned revisions. Awaited so it is
    // deterministic, but never allowed to fail the save.
    await this.pruneStaleRevisions(new Set([revision, supersededRevision].filter(Boolean)))
      .catch((error) => reportDiagnostic("snapshot-cleanup", error));
  }

  /** Append one settlement without rewriting transactions or any existing settlement. */
  appendSettlement(record: Settlement): Promise<void> {
    return this.inTurn(() => this.appendSettlementNow(record));
  }

  private async appendSettlementNow(record: Settlement): Promise<void> {
    if (record.householdId !== this.householdId || record.settledByUid !== this.uid) {
      throw new Error("That settlement does not belong to the active household user.");
    }
    const next = cleanForFirestore({
      ...record,
      [ORDER_FIELD]: Number.isFinite(Date.parse(record.settledAt)) ? Date.parse(record.settledAt) : Date.now(),
    });
    const { confirmed } = this;
    if (!this.activeRevision || !confirmed) {
      await setDoc(doc(householdCollection(this.db, this.householdId, "settlements"), record.id), next);
      return;
    }

    const manifest = this.nextManifest([`settlements/${record.id}`]);
    await this.commitAgainstLoadedManifest((transaction) => {
      transaction.set(
        doc(snapshotCollection(this.db, this.householdId, this.activeRevision, "settlements"), record.id),
        next,
      );
      transaction.set(snapshotManifestRef(this.db, this.householdId), cleanForFirestore(manifest));
    }, "This household changed on another device. Reload before saving the settlement.");
    this.loadedManifestVersion = manifest.versionToken;
    this.confirmed = {
      settings: confirmed.settings,
      docs: { ...confirmed.docs, settlements: new Map(confirmed.docs.settlements).set(record.id, next) },
      changes: manifest.changes ?? [],
    };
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
      (snapshot) => {
        if (!snapshot.exists()) return;
        const manifest = snapshot.data() as Partial<CloudSnapshotManifest>;
        const wanted = firstSnapshot && !options.skipInitial;
        firstSnapshot = false;
        // Waiting for a turn lets our own save finish first, so its echo is
        // recognised here instead of reloading what we just wrote.
        this.inTurn(async () => {
          if (!active || (!wanted && manifestVersion(manifest) === this.loadedManifestVersion)) return null;
          return await this.catchUp(manifest) ?? this.loadCurrent();
        })
          .then((data) => active && data && onData(data))
          .catch((error) => active && onError((error as Error).message));
      },
      (error) => active && onError(error.message),
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }
}

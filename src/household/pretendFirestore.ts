import { vi } from "vitest";

/**
 * An in-memory Firestore for tests, shared by every device in one test. It bills
 * like the real one, one read or write per document, and each device can lose and
 * regain its connection. A "device" is whatever object was passed as the database.
 */
type Doc = Record<string, unknown>;
export interface Connection { offline?: boolean }
interface Ref { path: string; db: Connection }
interface Listener { path: string; db: Connection; notify: () => void; lose: () => void }

class FakeBytes {
  constructor(readonly value: Uint8Array) {}
  static fromUint8Array(value: Uint8Array) { return new FakeBytes(value.slice()); }
  toUint8Array() { return this.value.slice(); }
}

// Firestore hands fields back in its own order, never the order they were written in.
const copy = (value: unknown): unknown => value instanceof FakeBytes ? value : Array.isArray(value)
  ? value.map(copy)
  : value && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => b.localeCompare(a)).map(([key, item]) => [key, copy(item)]))
    : value;

const docs = new Map<string, Doc>();
const listeners = new Set<Listener>();
const bill = { reads: 0, writes: 0, deletes: 0 };
const state = { failNextCommit: false, refusePack: false, stallPack: null as Promise<void> | null };

const snapshot = (path: string) => {
  const data = docs.get(path);
  return { id: path.split("/").at(-1)!, ref: { path }, exists: () => Boolean(data), data: () => (data ? copy(data) : undefined) };
};

function commit(writes: Array<{ path: string; data: Doc | null }>) {
  if (state.failNextCommit) {
    state.failNextCommit = false;
    throw new Error("Quota exceeded.");
  }
  if (state.refusePack && writes.some(({ path }) => path.includes("/pack/"))) throw new Error("Missing or insufficient permissions.");
  for (const { path, data } of writes) {
    if (data) { docs.set(path, copy(data) as Doc); bill.writes += 1; }
    else { docs.delete(path); bill.deletes += 1; }
  }
  for (const { path, db, notify } of [...listeners]) if (!db.offline && writes.some((write) => write.path === path)) notify();
}

export const store = { docs, bill, listeners, state, snapshot, commit, FakeBytes };

/** Cut one device off, or bring it back, the way Firestore tells its listeners. */
export function connect(db: Connection, online: boolean): void {
  db.offline = !online;
  for (const listener of [...listeners]) if (listener.db === db) (online ? listener.notify : listener.lose)();
}

const ref = (base: Partial<Ref> & Connection, ...parts: string[]): Ref =>
  ({ path: [base.path, ...parts].filter(Boolean).join("/"), db: base.db ?? base });
const answerOnly = (db: Connection) => {
  // Word for word what Firestore says when a request is dropped: only the code tells what it was.
  if (db.offline) throw Object.assign(new Error("Connection failed."), { code: "unavailable" });
};
const getDoc = async (target: Ref) => {
  answerOnly(target.db);
  bill.reads += 1;
  return snapshot(target.path);
};
const collecting = () => {
  const writes: Array<{ path: string; data: Doc | null }> = [];
  return {
    writes,
    set: (target: Ref, data: Doc) => { writes.push({ path: target.path, data }); },
    delete: (target: Ref) => { writes.push({ path: target.path, data: null }); },
  };
};

export const firestoreModule = {
  Bytes: FakeBytes, collection: ref, doc: ref, getDocFromServer: getDoc,
  getDocsFromServer: async (target: Ref) => {
    answerOnly(target.db);
    const found = [...docs.keys()]
      .filter((path) => path.startsWith(`${target.path}/`) && !path.slice(target.path.length + 1).includes("/"))
      .map(snapshot);
    bill.reads += Math.max(1, found.length);
    return { docs: found };
  },
  onSnapshot: (target: Ref, _options: unknown, onData: (value: unknown) => void) => {
    let last: { data: unknown } | null = null;
    const tell = (fromCache: boolean) => {
      const seen = last;
      queueMicrotask(() => onData({ metadata: { fromCache }, exists: () => Boolean(seen?.data), data: () => seen?.data }));
    };
    const listener: Listener = {
      path: target.path,
      db: target.db,
      notify: () => { bill.reads += 1; last = { data: snapshot(target.path).data() }; tell(false); },
      lose: () => tell(true),
    };
    listeners.add(listener);
    if (target.db.offline) listener.lose();
    else listener.notify();
    return () => listeners.delete(listener);
  },
  runTransaction: async (db: Connection, update: (transaction: unknown) => Promise<unknown>) => {
    answerOnly(db);
    // Like the real one: start over when something it read was changed before it could write.
    for (;;) {
      const writes = collecting();
      const read = new Map<string, Doc | undefined>();
      await update({ ...writes, get: (target: Ref) => { read.set(target.path, docs.get(target.path)); return getDoc(target); } });
      if (writes.writes.some(({ path }) => path.includes("/pack/"))) await state.stallPack;
      if ([...read].some(([path, seen]) => docs.get(path) !== seen)) continue;
      commit(writes.writes);
      return;
    }
  },
  writeBatch: (db: Connection) => {
    const writes = collecting();
    // Cut off, the real one says nothing and waits.
    return { ...writes, commit: async () => { if (db.offline) await new Promise(() => {}); commit(writes.writes); } };
  },
  setDoc: vi.fn(), deleteDoc: vi.fn(), updateDoc: vi.fn(), deleteField: vi.fn(), serverTimestamp: vi.fn(), query: vi.fn(), where: vi.fn(),
};

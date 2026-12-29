import type { Firestore } from "firebase/firestore";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppData, Transaction } from "../domain/types";
import { emptyData } from "../storage/schema";

/** An in-memory Firestore that bills like the real one: one read or write per document. */
const store = vi.hoisted(() => {
  type Doc = Record<string, unknown>;
  const docs = new Map<string, Doc>();
  const listeners = new Set<{ path: string; notify: () => void }>();
  const bill = { reads: 0, writes: 0, deletes: 0 };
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
  const snapshot = (path: string) => {
    const data = docs.get(path);
    return { id: path.split("/").at(-1)!, ref: { path }, exists: () => Boolean(data), data: () => (data ? copy(data) : undefined) };
  };
  const state = { failNextCommit: false, refusePack: false, stallPack: null as Promise<void> | null };
  return {
    docs, bill, listeners, state, snapshot, copy, FakeBytes,
    commit(writes: Array<{ path: string; data: Doc | null }>) {
      if (state.failNextCommit) {
        state.failNextCommit = false;
        throw new Error("Quota exceeded.");
      }
      if (state.refusePack && writes.some(({ path }) => path.includes("/pack/"))) throw new Error("Missing or insufficient permissions.");
      for (const { path, data } of writes) {
        if (data) { docs.set(path, copy(data) as Doc); bill.writes += 1; }
        else { docs.delete(path); bill.deletes += 1; }
      }
      for (const { path, notify } of [...listeners]) if (writes.some((write) => write.path === path)) notify();
    },
  };
});

vi.mock("firebase/firestore", () => {
  const ref = (base: { path?: string }, ...parts: string[]) => ({ path: [base?.path, ...parts].filter(Boolean).join("/") });
  const collecting = () => {
    const writes: Array<{ path: string; data: Record<string, unknown> | null }> = [];
    return {
      writes,
      set: (target: { path: string }, data: Record<string, unknown>) => { writes.push({ path: target.path, data }); },
      delete: (target: { path: string }) => { writes.push({ path: target.path, data: null }); },
    };
  };
  const getDoc = async (target: { path: string }) => {
    store.bill.reads += 1;
    return store.snapshot(target.path);
  };
  return {
    Bytes: store.FakeBytes, collection: ref, doc: ref, getDoc,
    getDocs: async (target: { path: string }) => {
      const docs = [...store.docs.keys()]
        .filter((path) => path.startsWith(`${target.path}/`) && !path.slice(target.path.length + 1).includes("/"))
        .map(store.snapshot);
      store.bill.reads += Math.max(1, docs.length);
      return { docs };
    },
    onSnapshot: (target: { path: string }, onData: (value: unknown) => void) => {
      const notify = () => {
        store.bill.reads += 1;
        const value = store.snapshot(target.path);
        const frozen = value.data();
        queueMicrotask(() => onData({ ...value, data: () => frozen }));
      };
      const listener = { path: target.path, notify };
      store.listeners.add(listener);
      notify();
      return () => store.listeners.delete(listener);
    },
    runTransaction: async (_db: unknown, update: (transaction: unknown) => Promise<unknown>) => {
      const writes = collecting();
      await update({ ...writes, get: getDoc });
      if (writes.writes.some(({ path }) => path.includes("/pack/"))) await store.state.stallPack;
      store.commit(writes.writes);
    },
    writeBatch: () => {
      const writes = collecting();
      return { ...writes, commit: async () => store.commit(writes.writes) };
    },
    setDoc: vi.fn(), deleteDoc: vi.fn(), updateDoc: vi.fn(), deleteField: vi.fn(), serverTimestamp: vi.fn(), query: vi.fn(), where: vi.fn(),
  };
});

const { FirestoreHouseholdRepository } = await import("./firestoreRepository");

const MANIFEST = "households/home/snapshotManifest/current";
const device = (uid = "munsif") => new FirestoreHouseholdRepository({} as Firestore, "home", uid);

function row(id: string, date: string, amount = 100): Transaction {
  return {
    id, date, description: `ROW ${id}`, amount, category: "uncategorized", beneficiary: { type: "unassigned" },
    account: "TEST 0001", note: "", source: "imported", direction: "debit", kind: "expense",
  };
}

function year(count: number): AppData {
  const data = emptyData();
  data.transactions = Array.from({ length: count }, (_, index) =>
    row(`t${index}`, `2026-${String(1 + Math.floor((index * 12) / count)).padStart(2, "0")}-15`));
  return data;
}

const withRow = (data: AppData, added: Transaction): AppData => ({
  ...data, transactions: [...data.transactions, added].sort((a, b) => a.date.localeCompare(b.date)),
});
const sorted = (data: AppData, id: string, category: Transaction["category"]): AppData => ({
  ...data, transactions: data.transactions.map((item) => (item.id === id ? { ...item, category } : item)),
});
const resetBill = () => Object.assign(store.bill, { reads: 0, writes: 0, deletes: 0 });
const settle = async () => { for (let turn = 0; turn < 40; turn += 1) await Promise.resolve(); };

/** The current revision's; a device left open by an earlier test may still be packing an old one. */
const packPaths = () => [...store.docs.keys()].filter((path) =>
  path.startsWith(`households/home/snapshots/${String(store.docs.get(MANIFEST)?.activeRevision)}/pack/`));
const packVersion = () => store.docs.get(packPaths()[0] ?? "")?.version;
const savedVersion = () => store.docs.get(MANIFEST)?.versionToken;
/** The packed copy is written after the work it follows, with real compression, so give it a moment. */
const packedUpToDate = () => vi.waitFor(() => expect(packVersion()).toBe(savedVersion()), { timeout: 5_000 });

/** What the household's own documents say, with no help from the packed copy. */
async function rowByRow(): Promise<AppData> {
  vi.stubGlobal("CompressionStream", undefined);
  try {
    return await device().load();
  } finally {
    vi.unstubAllGlobals();
  }
}

/** A second device that is open and listening, holding whatever it was last given. */
async function openWindow(uid: string) {
  const repository = device(uid);
  const window = { repository, data: await repository.load(), updates: 0, errors: [] as string[], close: () => undefined as void };
  window.close = repository.subscribe(
    (data) => { window.data = data; window.updates += 1; },
    (message) => { window.errors.push(message); },
    { skipInitial: true },
  );
  await settle();
  return window;
}

describe("what a household edit costs", () => {
  beforeEach(async () => {
    store.docs.clear();
    store.listeners.clear();
    await device().save(year(1800));
    await packedUpToDate();
    resetBill();
  });

  it("opens 1,800 rows for a handful of reads", async () => {
    const opened = await device().load();
    // The version marker, one packed part, the settings, and a look for settlements.
    expect(store.bill.reads).toBe(4);
    expect(opened).toEqual(await rowByRow());
    expect(store.bill.reads).toBeGreaterThan(1800);
  });

  it("adds only what changed since the packed copy when it opens", async () => {
    const here = await openWindow("munsif");
    await here.repository.save(sorted(sorted(here.data, "t1", "food"), "t2", "transport"));
    expect(packVersion()).not.toBe(savedVersion());
    resetBill();
    const opened = await device("sara").load();
    expect(store.bill.reads).toBe(7);
    expect(opened).toEqual(await rowByRow());
  });

  it("refreshes the packed copy before catching up gets expensive", async () => {
    const here = await openWindow("munsif");
    let data = here.data;
    for (let index = 0; index < 160; index += 1) data = sorted(data, `t${index}`, "food");
    await here.repository.save(data);
    await packedUpToDate();
    for (let index = 200; index < 245; index += 1) {
      data = sorted(data, `t${index}`, "transport");
      await here.repository.save(data);
    }
    await settle();
    resetBill();
    const opened = await device("sara").load();
    expect(store.bill.reads).toBeLessThan(60);
    expect(opened).toEqual(await rowByRow());
  });

  it("reads the rows themselves when the packed copy is damaged, then replaces it", async () => {
    const path = packPaths()[0]!;
    store.docs.set(path, { ...store.docs.get(path)!, data: new store.FakeBytes(new Uint8Array([1, 2, 3])) });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const opened = await device().load();
    quiet.mockRestore();
    expect(store.bill.reads).toBeGreaterThan(1800);
    expect(opened.transactions).toHaveLength(1800);
    await vi.waitFor(() => expect((store.docs.get(path)!.data as InstanceType<typeof store.FakeBytes>).value.length).toBeGreaterThan(3));
    resetBill();
    expect(await device().load()).toEqual(opened);
    expect(store.bill.reads).toBe(4);
  });

  it("does not trust a packed copy the change list cannot bring up to date", async () => {
    const path = packPaths()[0]!;
    store.docs.set(path, { ...store.docs.get(path)!, version: "from_long_ago" });
    const opened = await device().load();
    expect(store.bill.reads).toBeGreaterThan(1800);
    expect(opened).toEqual(await rowByRow());
  });

  it("opens from a packed copy newer than the marker it started with", async () => {
    const here = await openWindow("munsif");
    const old = store.docs.get(MANIFEST)!;
    let data = here.data;
    for (let index = 0; index < 160; index += 1) data = sorted(data, `t${index}`, "food");
    await here.repository.save(data);
    await packedUpToDate();
    const latest = store.docs.get(MANIFEST)!;
    store.docs.set(MANIFEST, old);
    resetBill();
    const opening = device("sara").load();
    store.docs.set(MANIFEST, latest);
    expect((await opening).transactions.filter((item) => item.category === "food")).toHaveLength(160);
    expect(store.bill.reads).toBeLessThan(10);
  });

  it("keeps saving when the packed copy is refused, without trying again on every edit", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const path of packPaths()) store.docs.delete(path);
    store.state.refusePack = true;
    const here = await openWindow("munsif");
    await vi.waitFor(() => expect(quiet).toHaveBeenCalledTimes(1));
    let data = here.data;
    for (let index = 0; index < 5; index += 1) {
      data = sorted(data, `t${index}`, "food");
      await here.repository.save(data);
    }
    await settle();
    expect(quiet).toHaveBeenCalledTimes(1);
    store.state.refusePack = false;
    quiet.mockRestore();
    expect((await rowByRow()).transactions.filter((item) => item.category === "food")).toHaveLength(5);
  });

  it("does not hold up a save while the packed copy is still being sent", async () => {
    for (const path of packPaths()) store.docs.delete(path);
    let finish = () => {};
    store.state.stallPack = new Promise((resolve) => { finish = resolve; });
    const here = await openWindow("munsif");
    await settle();
    await here.repository.save(sorted(here.data, "t3", "food"));
    expect(packPaths()).toHaveLength(0);
    expect((await rowByRow()).transactions.find((item) => item.id === "t3")?.category).toBe("food");
    finish();
    store.state.stallPack = null;
    await vi.waitFor(() => expect(packPaths()).toHaveLength(1));
    expect(await device("sara").load()).toEqual(await rowByRow());
  });

  it("sorts one row without reading or rewriting the other 1,800", async () => {
    const here = await openWindow("munsif");
    resetBill();

    await here.repository.save(sorted(here.data, "t900", "food"));
    await settle();

    // The version marker once to save and once as its own echo; the row, settings and marker written.
    expect(store.bill).toEqual({ reads: 2, writes: 3, deletes: 0 });
    expect(here.updates).toBe(0);
  });

  it("sends another open device only the row that changed", async () => {
    const here = await openWindow("munsif");
    const there = await openWindow("sara");
    resetBill();

    await here.repository.save(sorted(here.data, "t900", "food"));
    await vi.waitFor(() => expect(there.updates).toBe(1));

    expect(there.data.transactions.find((item) => item.id === "t900")?.category).toBe("food");
    expect(there.data.transactions).toHaveLength(1800);
    expect(store.bill.reads).toBeLessThanOrEqual(6);
  });

  it("adds an early row without rewriting the later ones, and every device sees the same order", async () => {
    const here = await openWindow("munsif");
    const there = await openWindow("sara");
    resetBill();

    const next = withRow(here.data, row("late-find", "2026-01-15"));
    await here.repository.save(next);
    await vi.waitFor(() => expect(there.updates).toBe(1));

    expect(store.bill.writes).toBe(3);
    const order = next.transactions.map((item) => item.id);
    expect(there.data.transactions.map((item) => item.id)).toEqual(order);
    expect((await device().load()).transactions.map((item) => item.id)).toEqual(order);
  });

  it("removes a deleted row everywhere", async () => {
    const here = await openWindow("munsif");
    const there = await openWindow("sara");
    await here.repository.save({ ...here.data, transactions: here.data.transactions.filter((item) => item.id !== "t5") });
    await vi.waitFor(() => expect(there.updates).toBe(1));
    expect(there.data.transactions.some((item) => item.id === "t5")).toBe(false);
    expect(there.data.transactions).toHaveLength(1799);
  });

  it("lets a device that slept through several saves fetch just those", async () => {
    const here = await openWindow("munsif");
    const sleeping = await openWindow("sara");
    sleeping.close();
    let data = here.data;
    for (let index = 0; index < 20; index += 1) {
      data = sorted(data, `t${index}`, "food");
      await here.repository.save(data);
    }
    resetBill();

    const woken = await sleeping.repository.load();
    expect(woken).toEqual(await device().load());
    expect(woken.transactions.filter((item) => item.category === "food")).toHaveLength(20);
  });

  it("wakes for the price of the missed rows", async () => {
    const here = await openWindow("munsif");
    const sleeping = await openWindow("sara");
    sleeping.close();
    await here.repository.save(sorted(here.data, "t1", "food"));
    resetBill();
    await sleeping.repository.load();
    expect(store.bill.reads).toBe(3);
  });

  it("reloads everything when an older version of Mizan saved without a change list", async () => {
    const there = await openWindow("sara");
    const manifest = store.docs.get(MANIFEST)!;
    const root = `households/home/snapshots/${String(manifest.activeRevision)}`;
    const { changes: _changes, ...old } = manifest;
    store.commit([
      { path: `${root}/transactions/t7`, data: { ...store.docs.get(`${root}/transactions/t7`)!, category: "transport" } },
      { path: MANIFEST, data: { ...old, versionToken: "from_an_old_page" } },
    ]);
    await vi.waitFor(() => expect(there.updates).toBe(1));
    expect(there.data.transactions.find((item) => item.id === "t7")?.category).toBe("transport");
  });

  it("still refuses an edit made on top of an outdated copy, then lets the household choose", async () => {
    const here = device("munsif");
    const there = device("sara");
    const mine = await here.load();
    await there.save(sorted(await there.load(), "t1", "food"));

    await expect(here.save(sorted(mine, "t2", "transport"))).rejects.toThrow(/changed on another device/);
    const latest = await here.load();
    expect(latest.transactions.find((item) => item.id === "t1")?.category).toBe("food");
    await here.save(sorted(latest, "t2", "transport"));
    const final = await device().load();
    expect(final.transactions.filter((item) => item.category !== "uncategorized").map((item) => item.id)).toEqual(["t1", "t2"]);
  });

  it("does not mistake a refused save for a saved one", async () => {
    const here = await openWindow("munsif");
    const edited = sorted(here.data, "t3", "food");
    store.state.failNextCommit = true;
    await expect(here.repository.save(edited)).rejects.toThrow("Quota exceeded.");
    expect((await device().load()).transactions.find((item) => item.id === "t3")?.category).toBe("uncategorized");

    await here.repository.save(edited);
    expect((await device().load()).transactions.find((item) => item.id === "t3")?.category).toBe("food");
  });

  it("keeps settlements through later saves on either device", async () => {
    const here = await openWindow("munsif");
    const there = await openWindow("sara");
    await here.repository.appendSettlement({
      id: "s1", householdId: "home", month: "2026-07", fromMemberId: "a", toMemberId: "b", amount: 10,
      settledAt: "2026-07-31T10:00:00.000Z", settledByUid: "munsif",
    });
    await vi.waitFor(() => expect(there.data.settlements).toHaveLength(1));
    await there.repository.save(sorted(there.data, "t4", "food"));
    await vi.waitFor(() => expect(here.updates).toBe(1));
    expect(here.data.settlements).toHaveLength(1);
    expect((await device().load()).settlements).toHaveLength(1);
    expect((await rowByRow()).settlements).toHaveLength(1);
  });

  it("ends up identical everywhere after hundreds of mixed edits from two devices", async () => {
    let seed = 20261229;
    const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    store.docs.clear();
    await device().save(year(240));
    await packedUpToDate();
    const windows = [await openWindow("munsif"), await openWindow("sara")];
    for (let round = 0; round < 250; round += 1) {
      const mine = windows[random() < 0.5 ? 0 : 1]!;
      const pick = mine.data.transactions[Math.floor(random() * mine.data.transactions.length)]!;
      const roll = random();
      let next: AppData;
      if (roll < 0.45) next = sorted(mine.data, pick.id, random() < 0.5 ? "food" : "transport");
      else if (roll < 0.7) next = withRow(mine.data, row(`n${round}`, `2026-${String(1 + Math.floor(random() * 12)).padStart(2, "0")}-${String(1 + Math.floor(random() * 28)).padStart(2, "0")}`, round));
      else if (roll < 0.85) next = { ...mine.data, transactions: mine.data.transactions.filter((item) => item.id !== pick.id) };
      else if (roll < 0.95) next = { ...mine.data, merchantRules: { ...mine.data.merchantRules, [`SHOP ${round % 7}`]: { category: "food" } as AppData["merchantRules"][string] } };
      else next = { ...mine.data, transactions: [...mine.data.transactions].reverse() };
      try {
        await mine.repository.save(next);
        mine.data = next;
      } catch (error) {
        expect((error as Error).message).toMatch(/changed on another device/);
        mine.data = await mine.repository.load();
      }
      if (random() < 0.7) await settle();
      if (round % 25 === 24) expect(await device().load()).toEqual(await rowByRow());
    }
    await settle();
    const truth = await rowByRow();
    expect(await device().load()).toEqual(truth);
    for (const window of windows) {
      expect(window.errors).toEqual([]);
      expect(await window.repository.load()).toEqual(truth);
      expect(window.data.transactions).toEqual(truth.transactions);
    }
  });
});

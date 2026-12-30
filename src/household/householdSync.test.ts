import type { Firestore } from "firebase/firestore";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppData, Transaction } from "../domain/types";
import { emptyData } from "../storage/schema";
import { store } from "./pretendFirestore";

vi.mock("firebase/firestore", async () => (await import("./pretendFirestore")).firestoreModule);

const { FirestoreHouseholdRepository } = await import("./firestoreRepository");

const MANIFEST = "households/home/snapshotManifest/current";
const device = (uid = "alex") => new FirestoreHouseholdRepository({} as Firestore, "home", uid);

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
    const here = await openWindow("alex");
    await here.repository.save(sorted(sorted(here.data, "t1", "food"), "t2", "transport"));
    expect(packVersion()).not.toBe(savedVersion());
    resetBill();
    const opened = await device("robin").load();
    expect(store.bill.reads).toBe(7);
    expect(opened).toEqual(await rowByRow());
  });

  it("refreshes the packed copy before catching up gets expensive", async () => {
    const here = await openWindow("alex");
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
    const opened = await device("robin").load();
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
    const here = await openWindow("alex");
    const old = store.docs.get(MANIFEST)!;
    let data = here.data;
    for (let index = 0; index < 160; index += 1) data = sorted(data, `t${index}`, "food");
    await here.repository.save(data);
    await packedUpToDate();
    const latest = store.docs.get(MANIFEST)!;
    store.docs.set(MANIFEST, old);
    resetBill();
    const opening = device("robin").load();
    store.docs.set(MANIFEST, latest);
    expect((await opening).transactions.filter((item) => item.category === "food")).toHaveLength(160);
    expect(store.bill.reads).toBeLessThan(10);
  });

  it("keeps saving when the packed copy is refused, without trying again on every edit", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const path of packPaths()) store.docs.delete(path);
    store.state.refusePack = true;
    const here = await openWindow("alex");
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
    const here = await openWindow("alex");
    await settle();
    await here.repository.save(sorted(here.data, "t3", "food"));
    expect(packPaths()).toHaveLength(0);
    expect((await rowByRow()).transactions.find((item) => item.id === "t3")?.category).toBe("food");
    finish();
    store.state.stallPack = null;
    await vi.waitFor(() => expect(packPaths()).toHaveLength(1));
    expect(await device("robin").load()).toEqual(await rowByRow());
  });

  it("sorts one row without reading or rewriting the other 1,800", async () => {
    const here = await openWindow("alex");
    resetBill();

    await here.repository.save(sorted(here.data, "t900", "food"));
    await settle();

    // The version marker once to save and once as its own echo; the row, settings and marker written.
    expect(store.bill).toEqual({ reads: 2, writes: 3, deletes: 0 });
    expect(here.updates).toBe(0);
  });

  it("sends another open device only the row that changed", async () => {
    const here = await openWindow("alex");
    const there = await openWindow("robin");
    resetBill();

    await here.repository.save(sorted(here.data, "t900", "food"));
    await vi.waitFor(() => expect(there.updates).toBe(1));

    expect(there.data.transactions.find((item) => item.id === "t900")?.category).toBe("food");
    expect(there.data.transactions).toHaveLength(1800);
    expect(store.bill.reads).toBeLessThanOrEqual(6);
  });

  it("adds an early row without rewriting the later ones, and every device sees the same order", async () => {
    const here = await openWindow("alex");
    const there = await openWindow("robin");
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
    const here = await openWindow("alex");
    const there = await openWindow("robin");
    await here.repository.save({ ...here.data, transactions: here.data.transactions.filter((item) => item.id !== "t5") });
    await vi.waitFor(() => expect(there.updates).toBe(1));
    expect(there.data.transactions.some((item) => item.id === "t5")).toBe(false);
    expect(there.data.transactions).toHaveLength(1799);
  });

  it("lets a device that slept through several saves fetch just those", async () => {
    const here = await openWindow("alex");
    const sleeping = await openWindow("robin");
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
    const here = await openWindow("alex");
    const sleeping = await openWindow("robin");
    sleeping.close();
    await here.repository.save(sorted(here.data, "t1", "food"));
    resetBill();
    await sleeping.repository.load();
    expect(store.bill.reads).toBe(3);
  });

  it("reloads everything when an older version of Mizan saved without a change list", async () => {
    const there = await openWindow("robin");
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
    const here = device("alex");
    const there = device("robin");
    const mine = await here.load();
    await there.save(sorted(await there.load(), "t1", "food"));

    await expect(here.save(sorted(mine, "t2", "transport"))).rejects.toThrow(/changed on another device/);
    const latest = await here.load();
    expect(latest.transactions.find((item) => item.id === "t1")?.category).toBe("food");
    await here.save(sorted(latest, "t2", "transport"));
    const final = await device().load();
    expect(final.transactions.filter((item) => item.category !== "uncategorized").map((item) => item.id)).toEqual(["t1", "t2"]);
  });

  it("never undoes another device's change with an edit that began before it arrived", async () => {
    const here = await openWindow("alex");
    const there = await openWindow("robin");
    const basis = here.data;
    const mine = sorted(basis, "t2", "transport");
    await there.repository.save(withRow(sorted(there.data, "t1", "food"), row("new", "2026-06-01")));
    await vi.waitFor(() => expect(here.updates).toBe(1));

    // This device already knows the newer copy, so only the starting point gives the late edit away.
    await expect(here.repository.save(mine, basis)).rejects.toThrow(/changed on another device/);
    const combined = here.repository.combine(mine, basis);
    expect(combined.clashes).toEqual([]);
    await here.repository.save(combined.ours, combined.basis);
    const final = await rowByRow();
    expect(final.transactions.filter((item) => item.category !== "uncategorized").map((item) => item.id)).toEqual(["t1", "t2"]);
    expect(final.transactions.some((item) => item.id === "new")).toBe(true);
  });

  it("carries on from a copy kept on this device for the price of what it missed", async () => {
    const before = await openWindow("alex");
    before.close();
    const kept = JSON.parse(JSON.stringify(before.repository.stateOf(before.data)));
    const offlineEdit = sorted(before.data, "t9", "dining");
    const there = await openWindow("robin");
    await there.repository.save(sorted(there.data, "t1", "food"));
    there.close();
    resetBill();

    const later = device("alex");
    const basis = later.restore(kept);
    expect(basis).toEqual(before.data);
    expect(store.bill.reads).toBe(0);
    await expect(later.save(offlineEdit, basis)).rejects.toThrow(/changed on another device/);
    await later.load();
    const combined = later.combine(offlineEdit, basis);
    await later.save(combined.ours, combined.basis);
    await settle();
    // The marker for the refused save, then marker, settings and the missed row, then the marker again.
    expect(store.bill.reads).toBe(5);
    expect(packVersion()).not.toBe(savedVersion());
    expect((await rowByRow()).transactions.filter((item) => item.category !== "uncategorized").map((item) => item.id)).toEqual(["t1", "t9"]);
  });

  it("does not mistake a refused save for a saved one", async () => {
    const here = await openWindow("alex");
    const edited = sorted(here.data, "t3", "food");
    store.state.failNextCommit = true;
    await expect(here.repository.save(edited)).rejects.toThrow("Quota exceeded.");
    expect((await device().load()).transactions.find((item) => item.id === "t3")?.category).toBe("uncategorized");

    await here.repository.save(edited);
    expect((await device().load()).transactions.find((item) => item.id === "t3")?.category).toBe("food");
  });

  it("keeps settlements through later saves on either device", async () => {
    const here = await openWindow("alex");
    const there = await openWindow("robin");
    await here.repository.appendSettlement({
      id: "s1", householdId: "home", month: "2026-07", fromMemberId: "a", toMemberId: "b", amount: 10,
      settledAt: "2026-07-31T10:00:00.000Z", settledByUid: "alex",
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
    const windows = [await openWindow("alex"), await openWindow("robin")];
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

describe("a page older than the version that wrote a record", () => {
  const stored = (id: string) => [...store.docs].find(([path]) => path.includes("/snapshots/") && path.endsWith(`/${id}`))?.[1];
  /** What a later version of Mizan might write without raising the version. */
  const later = (id: string, patch: Record<string, unknown>) => {
    const [path, value] = [...store.docs].find(([key]) => key.endsWith(`/${id}`))!;
    store.docs.set(path, { ...value, ...patch });
  };

  async function olderPage(rows = 5) {
    store.docs.clear();
    store.listeners.clear();
    const start = year(rows);
    start.settings.members = [{
      id: "alex", name: "Alex", color: "#111111",
      portions: [{ id: "pay", label: "Pay", amount: 1, currency: "", taxRate: 0, taxWithheld: true, window: null, schedule: { frequency: "monthly" }, budgetTreatment: "ordinary" }],
    }];
    start.merchantRules = { KEELLS: { category: "food", kind: "expense", beneficiary: { type: "household" } } };
    vi.stubGlobal("CompressionStream", undefined);
    await device().save(start);
    later("t1", { receiptRef: "kept" });
    later("t2", { date: "2026-06-15T10:00" });
    later("t3", { kind: "fee_refund" });
    const alex = stored("alex") as { portions: object[] };
    later("alex", { nickname: "Al", portions: [{ ...alex.portions[0], grade: 7 }, { id: "tips", grade: 1 }] });
    const page = device("robin");
    return { page, seen: await page.load() };
  }

  it("leaves alone what it was not shown when it saves something else", async () => {
    const { page, seen } = await olderPage();
    expect(seen.transactions.map((item) => item.id)).not.toContain("t2");
    resetBill();
    await page.save(sorted(seen, "t0", "food"), seen);
    // The row, the settings and the version marker.
    expect(store.bill).toMatchObject({ writes: 3, deletes: 0 });
    expect([stored("t1"), stored("t2"), stored("t3")]).toMatchObject([{ receiptRef: "kept" }, { date: "2026-06-15T10:00" }, { kind: "fee_refund" }]);
    vi.unstubAllGlobals();
  });

  it("keeps the unknown part of a record it does change, and of the edits after that", async () => {
    const { page, seen } = await olderPage();
    const first = {
      ...sorted(seen, "t1", "food"),
      settings: { ...seen.settings, members: seen.settings.members.map((member) => ({ ...member, name: "Alexis" })) },
    };
    await page.save(first, seen);
    await page.save(sorted(first, "t1", "transport"), first);
    expect(stored("t1")).toMatchObject({ category: "transport", receiptRef: "kept" });
    expect(stored("alex")).toMatchObject({ name: "Alexis", nickname: "Al", portions: [{ id: "pay", grade: 7 }, { id: "tips", grade: 1 }] });
    vi.unstubAllGlobals();
  });

  it("keeps one copy of a pay confirmation that was stored under another id", async () => {
    const { page, seen } = await olderPage();
    const paid = { id: "rcpt_2026-06_alex_pay", month: "2026-06", memberId: "alex", portionId: "pay", amount: 900 };
    const confirmed = { ...seen, incomeReceipts: [paid] };
    await page.save(confirmed, seen);
    const [path, value] = [...store.docs].find(([key]) => key.endsWith(`/${paid.id}`))!;
    store.docs.delete(path);
    store.docs.set(path.replace(paid.id, "old-id"), { ...value, id: "old-id" });
    const next = device("robin");
    const shown = await next.load();
    expect(shown.incomeReceipts).toHaveLength(1);
    await next.save(sorted(shown, "t0", "food"), shown);
    expect([...store.docs.keys()].filter((key) => key.includes("/incomeReceipts/"))).toEqual([path]);
    vi.unstubAllGlobals();
  });

  it("still deletes what it was shown, and everything when the household is replaced", async () => {
    const { page, seen } = await olderPage();
    const fewer = { ...seen, transactions: seen.transactions.filter((item) => item.id !== "t1"), merchantRules: {} };
    await page.save(fewer, seen);
    expect(stored("t1")).toBeUndefined();
    expect([...store.docs.keys()].some((path) => path.includes("/merchantRules/"))).toBe(false);
    await page.save(emptyData());
    expect([...store.docs.keys()].some((path) => path.includes("/transactions/"))).toBe(false);
    vi.unstubAllGlobals();
  });

  it("carries it into a full rewrite too, each rule signed by whoever writes it", async () => {
    const { page, seen } = await olderPage(500);
    await page.save({ ...seen, transactions: seen.transactions.map((item) => ({ ...item, note: "checked" })) }, seen);
    const revision = String(store.docs.get(MANIFEST)?.activeRevision);
    const active = [...store.docs].filter(([path]) => path.includes(`/snapshots/${revision}/`));
    const find = (id: string) => active.find(([path]) => path.endsWith(`/${id}`))?.[1];
    expect(find("t1")).toMatchObject({ note: "checked", receiptRef: "kept" });
    expect(find("t2")).toMatchObject({ date: "2026-06-15T10:00" });
    expect(active.find(([path]) => path.includes("/merchantRules/"))?.[1]).toMatchObject({ updatedBy: "robin" });
    vi.unstubAllGlobals();
  });
});

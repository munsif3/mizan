import { act, useState } from "react";
import type { Firestore } from "firebase/firestore";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { stillOwed } from "../domain/settlements";
import { computeSpendingAttribution } from "../domain/summary";
import type { AppData, Transaction } from "../domain/types";
import { connect, store, type Connection } from "../household/pretendFirestore";
import { emptyData, migrate } from "../storage/schema";
import type { SyncState } from "./syncState";
import type { HeldHousehold } from "./useCloudSync";

vi.mock("firebase/firestore", async () => (await import("../household/pretendFirestore")).firestoreModule);

const { FirestoreHouseholdRepository } = await import("../household/firestoreRepository");
const { useCloudSync } = await import("./useCloudSync");
type Repository = InstanceType<typeof FirestoreHouseholdRepository>;

const noop = () => undefined;
const notRefused = async () => false;

function row(id: string, patch: Partial<Transaction> = {}): Transaction {
  return {
    id, date: "2026-03-10", description: `ROW ${id}`, amount: 100, category: "uncategorized", beneficiary: { type: "unassigned" },
    account: "TEST 0001", note: "", source: "imported", direction: "debit", kind: "expense", ...patch,
  };
}

const change = (id: string, patch: Partial<Transaction>) => (data: AppData): AppData => ({
  ...data, transactions: data.transactions.map((item) => (item.id === id ? { ...item, ...patch } : item)),
});
const add = (item: Transaction) => (data: AppData): AppData => ({ ...data, transactions: [...data.transactions, item] });
const remove = (id: string) => (data: AppData): AppData => ({ ...data, transactions: data.transactions.filter((item) => item.id !== id) });
const find = (data: AppData, id: string) => data.transactions.find((item) => item.id === id);
const byId = (data: AppData) => [...data.transactions].sort((a, b) => a.id.localeCompare(b.id));

/** One person's Mizan: the real saving code on its own connection, with a copy on the device when asked for. */
class Person {
  readonly db: Connection = {};
  data = emptyData();
  states: SyncState[] = [];
  /** What the device has stored, as the text it would be before encryption. */
  disk = "";
  accessRemoved = 0;
  private root: Root | null = null;
  private edit: (next: (data: AppData) => AppData) => void = noop;
  private sync!: ReturnType<typeof useCloudSync>;
  private repository: Repository | null = null;

  constructor(readonly name: string, private readonly keeps = true) {}

  get status() { return this.states.at(-1)!; }
  get conflict() { return this.sync.conflict; }

  private readonly keep = async ({ basis, mine, asOf }: HeldHousehold) => {
    const base = this.repository?.stateOf(basis);
    if (!this.keeps || !base) return false;
    this.disk = JSON.stringify({ base, mine, asOf });
    return true;
  };

  private readonly View = ({ repository }: { repository: Repository | null }) => {
    const [data, setData] = useState(emptyData);
    this.data = data;
    this.edit = (next) => setData(next);
    this.sync = useCloudSync({
      repository, data, setData, clearUndo: noop, checkDevice: notRefused, keep: this.keep, onReached: noop,
      setSyncStatus: this.show, onAccessRemoved: this.lostAccess,
    });
    return null;
  };

  private readonly show = (state: SyncState) => { this.states.push(state); };
  private readonly lostAccess = () => { this.accessRemoved += 1; };

  /** Open Mizan: from the copy on this device when there is one, otherwise from the cloud. */
  async open() {
    this.root = createRoot(document.createElement("div"));
    const repository = new FirestoreHouseholdRepository(this.db as Firestore, "home", this.name);
    this.repository = repository;
    const kept = this.disk ? JSON.parse(this.disk) as { base: ReturnType<Repository["stateOf"]>; mine: unknown; asOf: string } : null;
    const basis = kept ? repository.restore(kept.base!) : await repository.load();
    await act(async () => this.root!.render(<this.View repository={null} />));
    await act(async () => this.sync.adoptLoadedData(basis, kept ? { mine: kept.mine ? migrate(kept.mine) : null, asOf: kept.asOf } : undefined));
    await act(async () => this.root!.render(<this.View repository={repository} />));
    await this.wait();
    return this;
  }

  async close() {
    const { root } = this;
    this.root = null;
    if (root) await act(async () => root.unmount());
  }

  async reload() {
    await this.close();
    await this.open();
  }

  /** Reaches only this person: the other one's timers stay where they are until their own turn. */
  async wait(ms = 400) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
  /** An edit whose save has not started yet. */
  type(next: (data: AppData) => AppData) { return act(async () => this.edit(next)); }
  async change(next: (data: AppData) => AppData) {
    await act(async () => this.edit(next));
    await this.wait();
  }
  async online(yes: boolean) {
    await act(async () => connect(this.db, yes));
    await this.wait(11_000);
  }
  async choose(choice: "keep-local" | "keep-remote") {
    await act(async () => this.sync.resolveConflict(choice));
    await this.wait();
  }
  /** Edit and close the page at once. Resolves to whether the browser asks first; no timer runs any more. */
  async leave(next: (data: AppData) => AppData) {
    await act(async () => this.edit(next));
    const closing = new Event("beforeunload", { cancelable: true });
    await act(async () => { window.dispatchEvent(closing); });
    return closing.defaultPrevented;
  }
  async putAway(next: (data: AppData) => AppData) {
    await act(async () => this.edit(next));
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    visibility.mockRestore();
  }
  press(...args: Parameters<ReturnType<typeof useCloudSync>["saveSettlement"]>) { return this.sync.saveSettlement(...args); }
  settle(...args: Parameters<Person["press"]>) { return act(async () => this.press(...args)); }
  replace(next: (household: AppData) => AppData) { return act(async () => this.sync.saveAuthoritativeSnapshot(this.repository!, next)); }
}

const cloud = () => new FirestoreHouseholdRepository({} as Firestore, "home", "reader").load();

describe("working without the internet", () => {
  const people: Person[] = [];
  const person = async (name: string, keeps = true) => {
    const next = new Person(name, keeps);
    people.push(next);
    return next.open();
  };

  beforeAll(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(async () => {
    vi.useFakeTimers();
    store.docs.clear();
    store.listeners.clear();
    const start = emptyData();
    start.transactions = ["a", "b", "c", "d"].map((id) => row(id));
    await new FirestoreHouseholdRepository({} as Firestore, "home", "setup").save(start);
  });

  afterEach(async () => {
    for (const one of people.splice(0)) await one.close();
    vi.useRealTimers();
  });

  it("keeps edits through a reload with no connection, and sends them once it is back", async () => {
    const alex = await person("alex");
    await alex.online(false);
    expect(alex.status).toMatchObject({ kind: "offline", message: expect.stringMatching(/Showing your copy from/) as string });
    await alex.change(change("a", { category: "food" }));
    expect(alex.status).toMatchObject({ kind: "offline", message: expect.stringMatching(/kept on this device/) as string });
    expect(alex.status.unsaved).toBeUndefined();

    await alex.reload();
    expect(find(alex.data, "a")?.category).toBe("food");
    await alex.change(change("b", { category: "dining" }));
    await alex.reload();
    expect((await cloud()).transactions.every((item) => item.category === "uncategorized")).toBe(true);

    await alex.online(true);
    expect(alex.status).toEqual({ kind: "synced", message: "Synced to Firestore" });
    expect((await cloud()).transactions.map((item) => item.category)).toEqual(["food", "dining", "uncategorized", "uncategorized"]);
    expect((JSON.parse(alex.disk) as { mine: unknown }).mine).toBeNull();
  });

  it("combines what both did while apart, without asking when they touched different payments", async () => {
    const [alex, robin] = [await person("alex"), await person("robin")];
    await alex.online(false);
    await alex.change(change("a", { category: "food" }));
    await alex.change(add(row("cash", { source: "manual" })));
    await robin.change(change("b", { category: "transport" }));
    await robin.change(remove("d"));
    await alex.online(true);
    expect(alex.conflict).toBeNull();
    const final = await cloud();
    expect(byId(final).map((item) => [item.id, item.category])).toEqual([
      ["a", "food"], ["b", "transport"], ["c", "uncategorized"], ["cash", "uncategorized"],
    ]);
    await robin.wait();
    expect(byId(alex.data)).toEqual(byId(final));
    expect(byId(robin.data)).toEqual(byId(final));
  });

  it.each([["keep-local", "food"], ["keep-remote", "dining"]] as const)(
    "asks only when both changed the same payment, and %s keeps the rest of both", async (choice, category) => {
      const [alex, robin] = [await person("alex"), await person("robin")];
      await alex.online(false);
      await alex.change(change("a", { category: "food" }));
      await alex.change(change("b", { note: "mine" }));
      await robin.change(change("a", { category: "dining" }));
      await robin.change(change("c", { note: "theirs" }));
      await alex.online(true);
      expect(alex.conflict).toMatchObject({ records: [{ collection: "transactions", id: "a" }] });
      expect(alex.status.kind).toBe("conflict");
      await alex.choose(choice);
      expect(alex.conflict).toBeNull();
      const final = await cloud();
      expect([find(final, "a")?.category, find(final, "b")?.note, find(final, "c")?.note]).toEqual([category, "mine", "theirs"]);
      expect(byId(alex.data)).toEqual(byId(final));
      expect(byId(robin.data)).toEqual(byId(final));
    },
  );

  it("still asks after a reload that happened while the question was open", async () => {
    const [alex, robin] = [await person("alex"), await person("robin")];
    await alex.online(false);
    await alex.change(change("a", { category: "food" }));
    await robin.change(change("a", { category: "dining" }));
    await alex.online(true);
    expect(alex.conflict).not.toBeNull();
    await alex.reload();
    await alex.wait();
    expect(alex.conflict).toMatchObject({ records: [{ collection: "transactions", id: "a" }] });
    await alex.choose("keep-local");
    expect(find(await cloud(), "a")?.category).toBe("food");
  });

  it("says nothing about a connection that is only slow to open or briefly lost", async () => {
    const alex = await person("alex");
    await alex.close();
    connect(alex.db, false);
    alex.states.length = 0;
    await alex.open();
    await alex.wait(7_000);
    await act(async () => connect(alex.db, true));
    await alex.wait(11_000);
    await act(async () => connect(alex.db, false));
    await alex.wait(7_000);
    await act(async () => connect(alex.db, true));
    await alex.wait(11_000);
    expect(alex.states.map(({ kind }) => kind)).not.toContain("offline");
    expect(alex.status.kind).toBe("synced");
    await alex.online(false);
    expect(alex.status.kind).toBe("offline");
  });

  it("lets an edit be undone offline without it returning from the copy", async () => {
    const alex = await person("alex");
    await alex.online(false);
    const before = alex.data;
    await alex.change(change("a", { category: "food" }));
    await alex.change(() => before);
    await alex.reload();
    expect(find(alex.data, "a")?.category).toBe("uncategorized");
  });

  it("warns that an edit is at risk when no copy is kept, and still sends it later", async () => {
    const alex = await person("alex", false);
    await alex.online(false);
    expect(alex.status).toMatchObject({ kind: "offline", message: expect.stringMatching(/not safe until/) as string });
    await alex.change(change("a", { category: "food" }));
    expect(alex.status).toMatchObject({ kind: "error", unsaved: true });
    await alex.online(true);
    expect(alex.status.kind).toBe("synced");
    expect(find(await cloud(), "a")?.category).toBe("food");
  });

  it("sends an edit made just before the page closes, and asks first when it is kept nowhere", async () => {
    const alex = await person("alex", false);
    expect(await alex.leave(change("a", { category: "food" }))).toBe(true);
    expect(find(await cloud(), "a")?.category).toBe("food");
    await alex.wait();
    expect(await alex.leave((data) => data)).toBe(false);

    await alex.online(false);
    await alex.change(change("a", { note: "only here" }));
    expect(await alex.leave((data) => data)).toBe(true);
  });

  it("closes without a question when the edit is kept on this device", async () => {
    const alex = await person("alex");
    await alex.online(false);
    await alex.change(change("a", { note: "kept" }));
    expect(await alex.leave((data) => data)).toBe(false);
    // The copy holds the earlier edit, not this one.
    expect(await alex.leave(change("a", { note: "newer" }))).toBe(true);
    expect(await alex.leave((data) => data)).toBe(false);
  });

  it("sends a waiting edit as soon as the page is put away, as phones do", async () => {
    const alex = await person("alex", false);
    await alex.putAway(change("a", { category: "food" }));
    expect(find(await cloud(), "a")?.category).toBe("food");
  });

  it("does not hang on a very large edit while cut off, and sends it later", async () => {
    const alex = await person("alex");
    await alex.online(false);
    await alex.change((data) => ({ ...data, transactions: Array.from({ length: 500 }, (_, index) => row(`new${index}`)) }));
    expect(alex.status).toMatchObject({ kind: "offline", message: expect.stringMatching(/kept on this device/) as string });
    await alex.online(true);
    await alex.wait(60_000);
    expect(alex.status.kind).toBe("synced");
    expect((await cloud()).transactions).toHaveLength(500);
  });

  it("waits out a used-up allowance, asking less and less often", async () => {
    const alex = await person("alex");
    const refuse = vi.spyOn(store.docs, "get").mockImplementation(() => { throw new Error("Quota exceeded."); });
    await alex.change(change("a", { category: "food" }));
    expect(alex.status).toMatchObject({ kind: "offline", message: expect.stringMatching(/allowance is used up.*kept on this device/s) as string });
    refuse.mockClear();
    await alex.wait(60 * 60_000);
    expect(refuse.mock.calls.length).toBeLessThan(20);
    refuse.mockRestore();
    await alex.wait(16 * 60_000);
    expect(alex.status.kind).toBe("synced");
    expect(find(await cloud(), "a")?.category).toBe("food");
  });

  it("refuses to settle up or replace the household while offline, and loses nothing", async () => {
    const alex = await person("alex");
    await alex.online(false);
    await alex.change(change("a", { category: "food" }));
    const record = { id: "s1", householdId: "home", month: "2026-03", fromMemberId: "x", toMemberId: "y", amount: 5, settledAt: "2026-03-11T00:00:00.000Z", settledByUid: "alex" };
    await expect(alex.settle(() => record)).rejects.toThrow(/needs the internet/);
    await expect(alex.replace(() => emptyData())).rejects.toThrow(/not answering|No internet/);
    expect(find(alex.data, "a")?.category).toBe("food");
    await alex.online(true);
    await alex.settle(() => record);
    expect(alex.data.settlements.map((item) => item.id)).toEqual(["s1"]);
    expect(find(await cloud(), "a")?.category).toBe("food");
  });

  it("replaces the household from what it holds by then, so a settlement just recorded stays", async () => {
    const [alex, robin] = [await person("alex"), await person("robin")];
    // The news of it is still on its way to Alex.
    alex.db.offline = true;
    await robin.settle(() => ({ id: "s1", householdId: "home", month: "2026-03", fromMemberId: "x", toMemberId: "y", amount: 5, settledAt: "2026-03-11T00:00:00.000Z", settledByUid: "robin" }));
    expect(alex.data.settlements).toEqual([]);
    await alex.type(change("a", { category: "food" }));
    alex.db.offline = false;
    await alex.replace((household) => ({ ...household, transactions: [] }));
    expect((await cloud()).transactions).toEqual([]);
    expect((await cloud()).settlements.map((item) => item.id)).toEqual(["s1"]);
  });

  it("settles a debt once, however often it is pressed and whoever presses it", async () => {
    const owed = emptyData();
    owed.settings.members = [{ id: "alex", name: "Alex", color: "#111111", portions: [] }, { id: "robin", name: "Robin", color: "#222222", portions: [] }];
    owed.accounts = [{ id: "visa", label: "Alex Visa", owner: "alex", beneficiaryDefault: "review", match: [] }];
    owed.transactions = [row("dinner", { amount: 1000, category: "dining", beneficiary: { type: "household" }, account: "Alex Visa", accountId: "visa" })];
    store.docs.clear();
    await new FirestoreHouseholdRepository({} as Firestore, "home", "setup").save(owed);
    const [alex, robin] = [await person("alex"), await person("robin")];
    const transfers = (data: AppData) => computeSpendingAttribution(data, "2026-03").transfers;
    const debt = transfers(alex.data)[0]!;
    expect(debt).toMatchObject({ fromId: "robin", toId: "alex", amount: 500 });
    let made = 0;
    const press = (who: Person) => who.press((data) => stillOwed(data, "2026-03", debt) ? {
      id: `s${made += 1}`, householdId: "home", month: "2026-03", fromMemberId: "robin", toMemberId: "alex", amount: 500,
      settledAt: "2026-03-20T00:00:00.000Z", settledByUid: who.name,
    } : null);

    // Robin presses before hearing of Alex's two presses.
    await act(async () => { await Promise.all([press(alex), press(alex), press(robin)]); });
    expect(made).toBe(2);
    for (const who of [alex, robin]) await who.wait();
    for (const data of [alex.data, robin.data, await cloud()]) {
      expect(data.settlements).toHaveLength(1);
      expect(transfers(data)).toEqual([]);
    }
  });

  it("ends with every edit from both people after a hundred random losses of connection", async () => {
    let seed = 291226;
    const random = (limit: number) => { seed = (seed * 48271) % 2147483647; return seed % limit; };
    const [alex, robin] = [await person("alex"), await person("robin")];
    // Each person sorts only their own payments, so nothing here may ever need a question.
    const expected = new Map<string, string>();
    for (let round = 0; round < 100; round += 1) {
      const [one, own] = random(2) ? [alex, "ab"] as const : [robin, "cd"] as const;
      const doing = random(6);
      if (doing === 0) await one.online(Boolean(one.db.offline));
      else if (doing === 1) await one.reload();
      else if (doing === 2) {
        const id = `${one.name}${round}`;
        await one.change(add(row(id, { note: id })));
        expected.set(id, id);
      } else {
        const id = own[random(2)]!;
        await one.change(change(id, { note: `round ${round}` }));
        expected.set(id, `round ${round}`);
      }
      expect(alex.conflict ?? robin.conflict, `round ${round}`).toBeNull();
      for (const [id, note] of expected) {
        if (id.startsWith(one.name) || own.includes(id)) expect(find(one.data, id)?.note, `round ${round}, ${id}`).toBe(note);
      }
    }
    await alex.online(true);
    await robin.online(true);
    await alex.wait(16 * 60_000);
    const final = await cloud();
    for (const [id, note] of expected) expect(find(final, id)?.note, id).toBe(note);
    expect(final.transactions).toHaveLength(new Set([..."abcd", ...expected.keys()]).size);
    expect(byId(alex.data)).toEqual(byId(final));
    expect(byId(robin.data)).toEqual(byId(final));
  });
});

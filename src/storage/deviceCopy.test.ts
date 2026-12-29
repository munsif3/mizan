import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceLock } from "../platform/deviceLock";
import { makeWords, type Sealed } from "../security/sealing";
import { DeviceCopy, type KeptHousehold } from "./deviceCopy";
import { emptyData } from "./schema";

interface StoredRecord { uid: string; lock: DeviceLock; copy: Sealed }

/** As much of IndexedDB as one keyed store needs, so a test can read and damage what is really stored. */
const disk = new Map<string, StoredRecord>();
let beforePut: () => Promise<void>;

const fakeIndexedDb = {
  open: () => {
    const request = {
      result: {
        close: () => undefined,
        transaction: () => {
          let open = 0;
          const transaction = { oncomplete: null as null | (() => void), objectStore: () => store };
          /** Like the real one, a transaction completes once nothing asked of it is unanswered. */
          const perform = <T,>(work: () => T, wait = Promise.resolve()) => {
            const asked = { result: undefined as T | undefined, onsuccess: null as null | (() => void) };
            open += 1;
            void wait.then(() => {
              asked.result = work();
              asked.onsuccess?.();
              open -= 1;
              if (!open) transaction.oncomplete?.();
            });
            return asked;
          };
          const store = {
            get: (uid: string) => perform(() => structuredClone(disk.get(uid))),
            put: (record: StoredRecord) => { const copy = structuredClone(record); return perform(() => { disk.set(record.uid, copy); }, beforePut()); },
            delete: (uid: string) => perform(() => { disk.delete(uid); }),
          };
          return transaction;
        },
      },
      onsuccess: null as null | (() => void),
    };
    queueMicrotask(() => request.onsuccess?.());
    return request;
  },
};

const heldLocks = new Set<string>();
const fakeLocks = {
  request: async (name: string, _options: unknown, work: (lock: object | null) => unknown) => {
    if (heldLocks.has(name)) return work(null);
    heldLocks.add(name);
    try {
      return await work({});
    } finally {
      heldLocks.delete(name);
    }
  },
};

const SECRET_TEXT = "SYNTHETIC SHOP 4821";

function household(note = SECRET_TEXT): KeptHousehold {
  const mine = emptyData();
  mine.settings.members = [{ id: "a", name: note, color: "#123456", portions: [] }];
  return {
    meta: { id: "h1", name: note, ownerUid: "u1", membersByUid: {}, inviteCode: "INVITE-CODE", createdAt: "", updatedAt: "" },
    monthlyCloses: [], profile: { lastView: "ledger" }, mine, asOf: "2026-12-29T14:00:00.000Z",
    base: { revision: "r1", version: "v1", packed: "", changes: [], settings: {} as never, docs: {} as never },
  };
}

/** Everything on the disk as text, however it is encoded there. */
function rawDisk(): string {
  const decoder = new TextDecoder("latin1");
  return JSON.stringify([...disk.values()], (_key, value: unknown) => (ArrayBuffer.isView(value) ? decoder.decode(value) : value));
}

const words = makeWords();

describe("the copy kept on this device", () => {
  beforeEach(() => {
    disk.clear();
    heldLocks.clear();
    beforePut = () => Promise.resolve();
    vi.stubGlobal("indexedDB", fakeIndexedDb);
    Object.defineProperty(navigator, "locks", { value: fakeLocks, configurable: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  /** What a reload does: the page forgets everything and the browser frees its tab lock. */
  const reload = () => heldLocks.clear();

  it("opens again with the words, and gives back what was kept", async () => {
    const copy = await DeviceCopy.create("u1", "words", words, household());
    await copy.write(household("SECOND"));
    reload();
    expect(await DeviceCopy.find("u1")).toBe("words");
    const opened = await DeviceCopy.unlock("u1", ` ${words.toUpperCase().replaceAll(" ", "-")} `);
    expect(opened.household).toEqual({ ...household("SECOND"), meta: { ...household("SECOND").meta, inviteCode: "" } });
  });

  it("stores nothing readable: no payments, no key, no words, no invite code", async () => {
    const exported = vi.spyOn(crypto.subtle, "exportKey");
    await DeviceCopy.create("u1", "words", words, household());
    const raw = rawDisk();
    for (const secret of [SECRET_TEXT, "INVITE-CODE", "ledger", words, words.replaceAll(" ", "")]) expect(raw).not.toContain(secret);
    expect(Object.keys(disk.get("u1")!).sort()).toEqual(["copy", "lock", "uid"]);
    expect(Object.keys(disk.get("u1")!.lock).sort()).toEqual(["kind", "salt", "wrapped"]);
    expect(exported).not.toHaveBeenCalled();
  });

  it("refuses wrong words, and says so plainly", async () => {
    await DeviceCopy.create("u1", "words", words, household());
    reload();
    await expect(DeviceCopy.unlock("u1", makeWords())).rejects.toMatchObject({ reason: "wrong-words" });
    await expect(DeviceCopy.unlock("u1", "")).rejects.toMatchObject({ reason: "wrong-words" });
    // A failed try must not leave the copy claimed.
    await expect(DeviceCopy.unlock("u1", words)).resolves.toBeTruthy();
  });

  it("refuses a copy with any part changed", async () => {
    await DeviceCopy.create("u1", "words", words, household());
    const intact = structuredClone(disk.get("u1")!);
    const damage: Array<[string, (record: StoredRecord) => void, string]> = [
      ["first byte", (record) => { record.copy.bytes[0]! ^= 1; }, "lost"],
      ["last byte", (record) => { record.copy.bytes[record.copy.bytes.length - 1]! ^= 1; }, "lost"],
      ["cut short", (record) => { record.copy.bytes = record.copy.bytes.slice(0, -20); }, "lost"],
      ["another start", (record) => { record.copy.iv[0]! ^= 1; }, "lost"],
      ["wrapped key", (record) => { (record.lock as { wrapped: Sealed }).wrapped.bytes[3]! ^= 1; }, "wrong-words"],
      ["salt", (record) => { (record.lock as { salt: Uint8Array }).salt[0]! ^= 1; }, "wrong-words"],
    ];
    for (const [name, change, reason] of damage) {
      reload();
      const record = structuredClone(intact);
      change(record);
      disk.set("u1", record);
      await expect(DeviceCopy.unlock("u1", words), name).rejects.toMatchObject({ reason });
    }
  });

  it("refuses a copy moved to another person or put together from two", async () => {
    await DeviceCopy.create("u1", "words", words, household());
    await DeviceCopy.create("u2", "words", words, household());
    const [first, second] = [structuredClone(disk.get("u1")!), structuredClone(disk.get("u2")!)];
    reload();
    disk.set("u2", { ...first, uid: "u2" });
    await expect(DeviceCopy.unlock("u2", words)).rejects.toMatchObject({ reason: "wrong-words" });
    disk.set("u1", { ...first, copy: second.copy });
    await expect(DeviceCopy.unlock("u1", words)).rejects.toMatchObject({ reason: "lost" });
  });

  it("never encrypts two versions with the same starting value", async () => {
    const copy = await DeviceCopy.create("u1", "words", words, household());
    const seen = new Set<string>();
    for (let index = 0; index < 20; index += 1) {
      await copy.write(household());
      seen.add(String(disk.get("u1")!.copy.iv));
    }
    expect(seen.size).toBe(20);
  });

  it("lets only one tab open it, so neither can erase the other's edits", async () => {
    await DeviceCopy.create("u1", "words", words, household());
    await expect(DeviceCopy.unlock("u1", words)).rejects.toThrow(/open in another tab/);
  });

  it("ends with the newest version when edits come faster than the disk", async () => {
    const copy = await DeviceCopy.create("u1", "words", words, household());
    let puts = 0;
    beforePut = () => { puts += 1; return new Promise((resolve) => { setTimeout(resolve, 5); }); };
    await Promise.all(Array.from({ length: 12 }, (_, index) => copy.write(household(`EDIT ${index}`))));
    expect(puts).toBeLessThan(4);
    reload();
    expect((await DeviceCopy.unlock("u1", words)).household.meta.name).toBe("EDIT 11");
  });

  it("stays erased even when a write was under way", async () => {
    const copy = await DeviceCopy.create("u1", "words", words, household());
    beforePut = () => new Promise((resolve) => { setTimeout(resolve, 5); });
    const late = copy.write(household("LATE"));
    await copy.erase();
    await late;
    await copy.write(household("LATER"));
    expect(disk.size).toBe(0);
    expect(await DeviceCopy.find("u1")).toBeNull();
    expect(heldLocks.size).toBe(0);
  });

  it("does not bring back a copy that signing out in another tab removed", async () => {
    await DeviceCopy.create("u1", "words", words, household());
    reload();
    const { copy } = await DeviceCopy.unlock("u1", words);
    await DeviceCopy.forget("u1");
    await expect(copy.write(household("LATE"))).rejects.toThrow(/removed/);
    expect(disk.size).toBe(0);
  });

  it("makes words with 16 random bits each that read back the same", async () => {
    const made = Array.from({ length: 300 }, makeWords);
    for (const four of made) expect(four).toMatch(/^([bdfghjklmnprstvz][aiou]){2}[bdfghjklmnprstvz]( ([bdfghjklmnprstvz][aiou]){2}[bdfghjklmnprstvz]){3}$/);
    expect(new Set(made).size).toBe(300);
    for (let place = 0; place < 23; place += 1) {
      if (made[0]![place] !== " ") expect(new Set(made.map((four) => four[place])).size).toBeGreaterThan(3);
    }
  });
});

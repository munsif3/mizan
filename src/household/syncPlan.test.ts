import { describe, expect, it } from "vitest";
import { sameDocument } from "../domain/mergeEdit";
import { appendChange, changesSince, planOrder, readChanges } from "./syncPlan";

const stored = (orders: Record<string, unknown>) => (id: string) => orders[id];

describe("planning a household save", () => {
  it("compares content, not the order fields arrive in", () => {
    expect(sameDocument({ a: 1, b: { c: [1, { d: null }], e: "x" } }, { b: { e: "x", c: [1, { d: null }] }, a: 1 })).toBe(true);
    expect(sameDocument({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameDocument({ a: 1, b: 2 }, { a: 1, c: 2 })).toBe(false);
    expect(sameDocument([1, 2], [2, 1])).toBe(false);
    expect(sameDocument([], {})).toBe(false);
    expect(sameDocument({ a: null }, { a: {} })).toBe(false);
    expect(sameDocument("1", 1)).toBe(false);
  });

  it("numbers a list that has never been stored", () => {
    expect(planOrder(["a", "b", "c"], () => undefined)).toEqual([0, 1, 2]);
    expect(planOrder([], () => undefined)).toEqual([]);
  });

  it("places new rows between the ones already stored without moving them", () => {
    const at = stored({ a: 0, b: 1, c: 2 });
    expect(planOrder(["a", "x", "b", "c"], at)).toEqual([0, 0.5, 1, 2]);
    expect(planOrder(["x", "y", "a", "b", "c"], at)).toEqual([-2, -1, 0, 1, 2]);
    expect(planOrder(["a", "b", "c", "x", "y"], at)).toEqual([0, 1, 2, 3, 4]);
    expect(planOrder(["a", "c"], at)).toEqual([0, 2]);
  });

  it("rewrites only the row that moved", () => {
    const orders = planOrder(["d", "a", "b", "c"], stored({ a: 0, b: 1, c: 2, d: 3 }));
    expect(orders).toEqual([-1, 0, 1, 2]);
  });

  it("starts afresh when stored positions are unusable or a gap can no longer be split", () => {
    expect(planOrder(["a", "b"], stored({ a: Number.NaN, b: "2" }))).toEqual([0, 1]);
    const next = 1 + Number.EPSILON;
    expect(planOrder(["a", "x", "b"], stored({ a: 1, b: next }))).toEqual([0, 1, 2]);
  });

  it("always yields a strictly rising order", () => {
    let seed = 7;
    const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    let ids = Array.from({ length: 30 }, (_, index) => `r${index}`);
    let orders = new Map(ids.map((id, index) => [id, index]));
    for (let round = 0; round < 400; round += 1) {
      const at = Math.floor(random() * (ids.length + 1));
      if (random() < 0.6) ids = [...ids.slice(0, at), `n${round}`, ...ids.slice(at)];
      else if (random() < 0.5) ids = ids.filter((_, index) => index !== at);
      else ids = [...ids].sort(() => random() - 0.5);
      const planned = planOrder(ids, (id) => orders.get(id));
      expect(planned.every((order, index) => index === 0 || order > planned[index - 1]!)).toBe(true);
      orders = new Map(ids.map((id, index) => [id, planned[index]!]));
    }
  });

  it("collects what changed since a version, once each", () => {
    const log = [
      { from: "v1", to: "v2", docs: ["transactions/a"] },
      { from: "v2", to: "v3", docs: ["transactions/a", "accounts/b"] },
    ];
    expect(changesSince(log, "v1", "v3")).toEqual(["transactions/a", "accounts/b"]);
    expect(changesSince(log, "v2", "v3")).toEqual(["transactions/a", "accounts/b"]);
    expect(changesSince(log, "v0", "v3")).toBeNull();
    expect(changesSince(log, "v1", "v4")).toBeNull();
    expect(changesSince([log[0]!, { from: "v9", to: "v3", docs: [] }], "v1", "v3")).toBeNull();
    expect(changesSince([], "v1", "v1")).toBeNull();
  });

  it("keeps the newest saves and never a partial one", () => {
    let log = appendChange([], { from: "v0", to: "v1", docs: ["transactions/a"] });
    for (let index = 1; index <= 100; index += 1) log = appendChange(log, { from: `v${index}`, to: `v${index + 1}`, docs: ["transactions/a"] });
    expect(log).toHaveLength(80);
    expect(log.at(-1)).toMatchObject({ from: "v100", to: "v101" });
    const big = { from: "v101", to: "v102", docs: Array.from({ length: 590 }, (_, index) => `transactions/${index}`) };
    expect(appendChange(log, big)).toHaveLength(11);
    expect(appendChange(log, { ...big, docs: Array.from({ length: 601 }, () => "transactions/a") })).toEqual([]);
  });

  it("ignores a change log it cannot read", () => {
    const good = [{ from: "a", to: "b", docs: ["transactions/a"] }];
    expect(readChanges(good)).toEqual(good);
    for (const bad of [undefined, null, {}, [null], [{ from: "a", to: "b" }], [{ from: "a", to: "b", docs: [1] }], [...good, "x"]]) {
      expect(readChanges(bad)).toEqual([]);
    }
  });
});

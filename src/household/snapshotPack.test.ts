import { describe, expect, it } from "vitest";
import { packDocs, shouldRepack, unpackDocs, type PackPart } from "./snapshotPack";

const docs = {
  transactions: new Map([
    ["t1", { id: "t1", description: "CAF\u00c9 \u0dc3\u0dd2\u0d82\u0dc4\u0dbd", amount: 12.5, __order: 0 }],
    ["t2", { id: "t2", description: "SHOP", split: { mine: 1, of: 2 }, __order: 1 }],
  ]),
  accounts: new Map(),
};
const names = ["transactions", "accounts"];

describe("the packed copy of a household", () => {
  it("comes back exactly as it went in", async () => {
    const parts = await packDocs(docs, "v1");
    expect(parts).toHaveLength(1);
    expect(await unpackDocs(parts, names)).toEqual({ version: "v1", docs });
  });

  it("splits a copy too big for one document and needs every piece of the same copy", async () => {
    // Compression cannot shrink noise, so this really is over one document.
    const noise = Array.from({ length: 40 }, (_, row) => {
      const bytes = crypto.getRandomValues(new Uint8Array(30_000));
      return [`n${row}`, { text: btoa(String.fromCharCode(...bytes)) }] as const;
    });
    const large = { transactions: new Map(noise), accounts: new Map() };
    const parts = await packDocs(large, "v2");
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.bytes.length <= 900_000)).toBe(true);
    expect((await unpackDocs([...parts].reverse(), names))?.docs).toEqual(large);

    expect(await unpackDocs(parts.slice(0, -1), names)).toBeNull();
    const mixed: PackPart[] = parts.map((part) => (part.part === 1 ? { ...part, version: "v1" } : part));
    expect(await unpackDocs(mixed, names)).toBeNull();
    // A shorter copy leaves the old second part behind.
    expect((await unpackDocs([...(await packDocs(docs, "v3")), parts[1]!], names))?.version).toBe("v3");
  });

  it("refuses a copy without every collection, or with damaged contents", async () => {
    const parts = await packDocs(docs, "v1");
    expect(await unpackDocs(parts, [...names, "members"])).toBeNull();
    expect(await unpackDocs([], names)).toBeNull();
    await expect(unpackDocs([{ ...parts[0]!, bytes: parts[0]!.bytes.slice(0, -9) }], names)).rejects.toThrow();
  });

  it("is written only when it saves reads", () => {
    expect(shouldRepack(40, null)).toBe(false);
    expect(shouldRepack(2_500, null)).toBe(true);
    expect(shouldRepack(2_500, { docs: 150, saves: 40 })).toBe(false);
    expect(shouldRepack(2_500, { docs: 151, saves: 1 })).toBe(true);
    expect(shouldRepack(2_500, { docs: 41, saves: 41 })).toBe(true);
  });
});

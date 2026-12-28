import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askPhone, handlePhoneBack, onPhone, PhoneError } from "./phone";
import { saveTextFile } from "./saveFile";

type Listener = (event: { data: unknown }) => void;
const target = globalThis as typeof globalThis & { MizanPhone?: unknown; __mizanBack?: () => boolean };

let sent: { id: string; type: string; [key: string]: unknown }[] = [];
let listeners: Listener[] = [];
const reply = (message: unknown) => listeners.forEach((listener) => listener({ data: typeof message === "string" ? message : JSON.stringify(message) }));

beforeEach(() => {
  sent = [];
  listeners = [];
  target.MizanPhone = {
    postMessage: (message: string) => sent.push(JSON.parse(message)),
    addEventListener: (_type: string, listener: Listener) => listeners.push(listener),
  };
});
afterEach(() => { delete target.MizanPhone; });

describe("askPhone", () => {
  it("gives each reply to the request that asked for it, in any order", async () => {
    const first = askPhone("read", { since: 1 });
    const second = askPhone("status");
    expect(sent.map((item) => item.type)).toEqual(["read", "status"]);
    expect(listeners).toHaveLength(1);
    reply({ id: sent[1]!.id, ok: true, data: "status" });
    reply({ id: sent[0]!.id, ok: true, data: "report" });
    await expect(first).resolves.toBe("report");
    await expect(second).resolves.toBe("status");
  });

  it("carries the phone's refusal as a reason", async () => {
    const asked = askPhone("read");
    reply("not json");
    reply({ id: "someone-else", ok: true });
    reply({ id: sent[0]!.id, ok: false, error: "not-allowed" });
    await expect(asked).rejects.toMatchObject({ reason: "not-allowed" });
  });

  it("is off in a browser", async () => {
    delete target.MizanPhone;
    expect(onPhone()).toBe(false);
    await expect(askPhone("status")).rejects.toBeInstanceOf(PhoneError);
    handlePhoneBack(() => true);
    expect(target.__mizanBack).toBeUndefined();
  });
});

describe("handlePhoneBack", () => {
  it("removes only its own handler", () => {
    const first = handlePhoneBack(() => false);
    const second = handlePhoneBack(() => true);
    first();
    expect(target.__mizanBack!()).toBe(true);
    second();
    expect(target.__mizanBack).toBeUndefined();
  });
});

describe("saveTextFile", () => {
  it("uses the phone's save screen, and knows cancelled from failed", async () => {
    const saved = saveTextFile("a.mizan", "body", "application/json");
    expect(sent[0]).toMatchObject({ type: "save", name: "a.mizan", text: "body" });
    reply({ id: sent[0]!.id, ok: true, data: null });
    await expect(saved).resolves.toBe(true);

    const cancelled = saveTextFile("a.mizan", "body", "application/json");
    reply({ id: sent[1]!.id, ok: false, error: "cancelled" });
    await expect(cancelled).resolves.toBe(false);

    const failed = saveTextFile("a.mizan", "body", "application/json");
    reply({ id: sent[2]!.id, ok: false, error: "not-saved" });
    await expect(failed).rejects.toThrow("could not save");
  });

  it("downloads in a browser", async () => {
    delete target.MizanPhone;
    const url = vi.fn(() => "blob:x");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: url, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await expect(saveTextFile("a.mizan", "body", "application/json")).resolves.toBe(true);
    expect(click).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});

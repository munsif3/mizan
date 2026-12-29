import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { base64ToBytes, bytesToBase64, randomBytes, type Bytes } from "../security/bytes";
import { bestLock, forgetLock, makeLock, openLock } from "./deviceLock";

type Answer = { ok: true; data?: unknown } | { ok: false; error: string };

/** Stands in for the Android app: answers each request the way PageBridge would. */
function phone(answers: Record<string, (request: Record<string, string>) => Answer>) {
  let listener: (event: { data: string }) => void = () => undefined;
  const asked: string[] = [];
  vi.stubGlobal("MizanPhone", {
    addEventListener: (_type: string, next: typeof listener) => { listener = next; },
    postMessage: (message: string) => {
      const request = JSON.parse(message) as Record<string, string>;
      asked.push(request.type!);
      const answer = answers[request.type!]?.(request) ?? { ok: false, error: "unknown-request" };
      queueMicrotask(() => listener({ data: JSON.stringify({ id: request.id, ...answer }) }));
    },
  });
  return asked;
}

/** Stands in for Windows Hello: one secret per passkey, mixed with the salt it is given. */
function hello({ enabled = true, answers = true } = {}) {
  const passkeys = new Map<string, Bytes>();
  const asked: PublicKeyCredentialRequestOptions[] = [];
  const secretFor = async (id: Bytes, salt: BufferSource) => {
    const key = await crypto.subtle.importKey("raw", passkeys.get(bytesToBase64(id))!, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return crypto.subtle.sign("HMAC", key, salt);
  };
  const create = vi.fn(async ({ publicKey }: { publicKey: PublicKeyCredentialCreationOptions }) => {
    expect(publicKey.authenticatorSelection?.userVerification).toBe("required");
    const id = randomBytes(16);
    passkeys.set(bytesToBase64(id), randomBytes(32));
    return { rawId: id.buffer, getClientExtensionResults: () => ({ prf: { enabled } }) };
  });
  const get = vi.fn(async ({ publicKey }: { publicKey: PublicKeyCredentialRequestOptions }) => {
    asked.push(publicKey);
    const id = new Uint8Array(publicKey.allowCredentials![0]!.id as ArrayBuffer);
    if (!passkeys.has(bytesToBase64(id))) throw new DOMException("refused", "NotAllowedError");
    const first = answers ? await secretFor(id, publicKey.extensions!.prf!.eval!.first) : undefined;
    return { getClientExtensionResults: () => ({ prf: first ? { results: { first } } : {} }) };
  });
  Object.defineProperty(navigator, "credentials", { value: { create, get }, configurable: true });
  return { passkeys, asked, create, get };
}

describe("what opens the copy on this device", () => {
  beforeEach(() => vi.stubGlobal("PublicKeyCredential", undefined));
  afterEach(() => vi.unstubAllGlobals());

  it("picks the strongest lock the device has, and says what is missing when there is none", async () => {
    await expect(bestLock()).resolves.toBe("words");
    vi.stubGlobal("PublicKeyCredential", { isUserVerifyingPlatformAuthenticatorAvailable: async () => true });
    await expect(bestLock()).resolves.toBe("hello");
    phone({ lockState: () => ({ ok: true, data: "ready" }) });
    await expect(bestLock()).resolves.toBe("phone");
    phone({ lockState: () => ({ ok: true, data: "unsupported" }) });
    await expect(bestLock()).resolves.toBe("words");
    phone({ lockState: () => ({ ok: true, data: "no-screen-lock" }) });
    await expect(bestLock()).rejects.toMatchObject({ reason: "no-screen-lock" });
    phone({});
    await expect(bestLock()).rejects.toMatchObject({ reason: "old-app" });
  });

  it("lets only the phone seal and open the key, and tells it which one to destroy", async () => {
    let sealed = "";
    const asked = phone({
      lockSeal: ({ secret }) => { sealed = secret!; return { ok: true, data: "mizan-copy-1.opaque" }; },
      lockOpen: (request) => (request.sealed === "mizan-copy-1.opaque" ? { ok: true, data: sealed } : { ok: false, error: "lost" }),
      lockForget: () => ({ ok: true }),
    });
    const { lock, secret } = await makeLock("phone", "u1");
    expect(lock).toEqual({ kind: "phone", sealed: "mizan-copy-1.opaque" });
    expect(await openLock(lock, "u1")).toEqual(secret);
    expect(base64ToBytes(sealed)).toHaveLength(32);
    forgetLock(lock);
    expect(asked).toEqual(["lockSeal", "lockOpen", "lockForget"]);
  });

  it("tells apart a closed fingerprint prompt, too many tries and a removed screen lock", async () => {
    const lock = { kind: "phone", sealed: "x" } as const;
    for (const [error, reason, words] of [
      ["cancelled", "cancelled", /not unlocked/], ["too-many", "cancelled", /Wait a moment/], ["lost", "lost", /no longer open/],
      ["no-screen-lock", "no-screen-lock", /screen lock/], ["not-available", "unsupported", /Restart/],
    ] as const) {
      phone({ lockOpen: () => ({ ok: false, error }) });
      await expect(openLock(lock, "u1"), error).rejects.toMatchObject({ reason, message: expect.stringMatching(words) as string });
    }
  });

  it("opens with Windows Hello only, and stores nothing that would open it alone", async () => {
    const { passkeys, asked } = hello();
    const { lock, secret } = await makeLock("hello", "u1");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ userVerification: "required", allowCredentials: [{ transports: ["internal"] }] });
    expect(await openLock(lock, "u1")).toEqual(secret);
    const stored = JSON.stringify(lock, (_key, value: unknown) => (value instanceof Uint8Array ? bytesToBase64(value) : value));
    for (const hidden of [secret, ...passkeys.values()]) expect(stored).not.toContain(bytesToBase64(hidden));
    await expect(openLock(lock, "someone else")).rejects.toMatchObject({ reason: "lost" });
    passkeys.clear();
    await expect(openLock(lock, "u1")).rejects.toMatchObject({ reason: "cancelled" });
  });

  it("offers words instead when Windows Hello cannot hold a key", async () => {
    hello({ enabled: false });
    await expect(makeLock("hello", "u1")).rejects.toMatchObject({ reason: "unsupported" });
    // Some computers promise it while being set up and then give no answer.
    hello({ answers: false });
    await expect(makeLock("hello", "u1")).rejects.toMatchObject({ reason: "unsupported" });
  });
});

import { base64ToBytes, bytesToBase64, randomBytes, type Bytes } from "../security/bytes";
import { keyFromSecret, keyFromWords, seal, unseal, type Sealed } from "../security/sealing";
import { askPhone, onPhone, PhoneError, tellPhone } from "./phone";

/**
 * What stands between a stolen device and the copy kept on it. The copy's key is
 * stored only in a form that needs the person: their fingerprint or PIN through
 * Android or Windows Hello, or four words. Nothing here ever stores the key itself.
 */
export type DeviceLock =
  | { kind: "phone"; sealed: string }
  | { kind: "hello"; credentialId: Bytes; salt: Bytes; wrapped: Sealed }
  | { kind: "words"; salt: Bytes; wrapped: Sealed };

export type LockKind = DeviceLock["kind"];

/** `cancelled` is worth another try, `lost` never opens again, and the others are about this device. */
export class LockError extends Error {
  constructor(readonly reason: "cancelled" | "wrong-words" | "lost" | "unsupported" | "no-screen-lock" | "old-app", message: string) {
    super(message);
  }
}

const CANNOT_LOCK = "This computer’s own lock cannot protect a copy yet. Use four words instead.";

/** What to call a lock when speaking to the person. */
export function lockName(kind: LockKind): string {
  if (kind === "phone") return "your fingerprint or PIN";
  if (kind === "words") return "your four words";
  return /Windows/.test(navigator.userAgent) ? "Windows Hello" : "this device’s own lock";
}

const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);

const KEY_BYTES = 32;
const SALT_BYTES = 32;
const purposeOf = (owner: string) => `mizan-device-key-v1|${owner}`;

/** The best lock this device offers. Rejects with the reason when there is none. */
export async function bestLock(): Promise<LockKind> {
  if (onPhone()) {
    const state = await askPhone("lockState").catch((error: unknown) => {
      if (error instanceof PhoneError && error.reason === "unknown-request") return "old-app";
      throw error;
    });
    if (state === "ready") return "phone";
    if (state === "old-app") throw new LockError("old-app", "Install the newest Mizan app on this phone first.");
    if (state === "no-screen-lock") {
      throw new LockError("no-screen-lock", "Set a screen lock (PIN, pattern or fingerprint) in Android's settings first.");
    }
    return "words";
  }
  const hello = await globalThis.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false);
  return hello ? "hello" : "words";
}

/** Make a new random key and lock it. */
export async function makeLock(kind: LockKind, owner: string, words = ""): Promise<{ lock: DeviceLock; secret: Bytes }> {
  const secret = randomBytes(KEY_BYTES);
  const lock = kind === "phone" ? await phoneLock(secret) : kind === "hello" ? await helloLock(secret, owner) : await wordsLock(secret, owner, words);
  return { lock, secret };
}

export async function openLock(lock: DeviceLock, owner: string, words = ""): Promise<Bytes> {
  if (lock.kind === "phone") return base64ToBytes(String(await askLock("lockOpen", { sealed: lock.sealed })));
  if (lock.kind === "hello") {
    const key = await keyFromSecret(await helloSecret(lock.credentialId, lock.salt), lock.salt);
    return unseal(key, lock.wrapped, purposeOf(owner)).catch(() => {
      throw new LockError("lost", `${capital(lockName("hello"))} no longer opens this copy.`);
    });
  }
  return unseal(await keyFromWords(words, lock.salt), lock.wrapped, purposeOf(owner)).catch(() => {
    throw new LockError("wrong-words", "Those words do not match. Check them and try again.");
  });
}

/** Have the phone destroy its half. Windows keeps an unused passkey, which opens nothing without the copy. */
export function forgetLock(lock: DeviceLock): void {
  if (lock.kind === "phone") tellPhone("lockForget", { sealed: lock.sealed });
}

async function askLock(type: string, request: Record<string, unknown>): Promise<unknown> {
  try {
    return await askPhone(type, request);
  } catch (error) {
    const reason = error instanceof PhoneError ? error.reason : "";
    if (reason === "lost") throw new LockError("lost", "This phone's screen lock was removed or reset, so it can no longer open this copy.");
    if (reason === "no-screen-lock") throw new LockError("no-screen-lock", "Set a screen lock (PIN, pattern or fingerprint) in Android's settings first.");
    if (reason === "not-available") throw new LockError("unsupported", "This phone could not use its key storage. Restart it and try again.");
    throw new LockError("cancelled", reason === "too-many" ? "Too many tries. Wait a moment, then try again." : "Mizan was not unlocked.");
  }
}

async function phoneLock(secret: Bytes): Promise<DeviceLock> {
  return { kind: "phone", sealed: String(await askLock("lockSeal", { secret: bytesToBase64(secret) })) };
}

async function wordsLock(secret: Bytes, owner: string, words: string): Promise<DeviceLock> {
  const salt = randomBytes(SALT_BYTES);
  return { kind: "words", salt, wrapped: await seal(await keyFromWords(words, salt), secret, purposeOf(owner)) };
}

async function helloLock(secret: Bytes, owner: string): Promise<DeviceLock> {
  const salt = randomBytes(SALT_BYTES);
  const created = await fromHello(() => navigator.credentials.create({
    publicKey: {
      rp: { name: "Mizan" },
      // Not the person's email: this name shows in Windows' own list of passkeys.
      user: { id: randomBytes(16), name: "Mizan offline copy", displayName: "Mizan offline copy" },
      challenge: randomBytes(32),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "discouraged", userVerification: "required" },
      extensions: { prf: { eval: { first: salt } } },
    },
  }));
  if (!created.getClientExtensionResults().prf?.enabled) {
    throw new LockError("unsupported", CANNOT_LOCK);
  }
  const credentialId = new Uint8Array(created.rawId);
  // Asking again is the trial: some computers accept the request above and still cannot answer it later.
  const key = await keyFromSecret(await helloSecret(credentialId, salt), salt);
  return { kind: "hello", credentialId, salt, wrapped: await seal(key, secret, purposeOf(owner)) };
}

async function helloSecret(credentialId: Bytes, salt: Bytes): Promise<Bytes> {
  const answer = await fromHello(() => navigator.credentials.get({
    publicKey: {
      challenge: randomBytes(32),
      allowCredentials: [{ type: "public-key", id: credentialId, transports: ["internal"] }],
      userVerification: "required",
      extensions: { prf: { eval: { first: salt } } },
    },
  }));
  const secret = answer.getClientExtensionResults().prf?.results?.first;
  if (!secret) throw new LockError("unsupported", CANNOT_LOCK);
  return new Uint8Array(secret instanceof ArrayBuffer ? secret : (secret as Bytes).slice().buffer);
}

async function fromHello(ask: () => Promise<Credential | null>): Promise<PublicKeyCredential> {
  try {
    const answer = await ask();
    if (answer) return answer as PublicKeyCredential;
  } catch (error) {
    if ((error as DOMException).name === "NotSupportedError") {
      throw new LockError("unsupported", CANNOT_LOCK);
    }
  }
  // Browsers answer the same way to a closed window, a timeout and a missing passkey, on purpose.
  throw new LockError("cancelled", "Mizan was not unlocked.");
}

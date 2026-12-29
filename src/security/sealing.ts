import { randomBytes, type Bytes } from "./bytes";

/** Something encrypted with AES-256-GCM. Changing any of it, or its purpose, makes it refuse to open. */
export interface Sealed {
  iv: Bytes;
  bytes: Bytes;
}

const IV_BYTES = 12;
/** Matches the encrypted backup: about a fifth of a second here, and as long again for every guess. */
const PBKDF2_ITERATIONS = 600_000;

const encode = (text: string) => new TextEncoder().encode(text) as Bytes;

/** A key the page can use but never read back out. */
export function importKey(secret: Bytes): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", secret, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(key: CryptoKey, bytes: Bytes, purpose: string): Promise<Sealed> {
  const iv = randomBytes(IV_BYTES);
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encode(purpose), tagLength: 128 }, key, bytes);
  return { iv, bytes: new Uint8Array(sealed) };
}

export async function unseal(key: CryptoKey, sealed: Sealed, purpose: string): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: sealed.iv, additionalData: encode(purpose), tagLength: 128 }, key, sealed.bytes,
  ));
}

/** For a secret that is already random, such as one from Windows Hello. */
export async function keyFromSecret(secret: Bytes, salt: Bytes): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: encode("mizan-device-lock-v1") },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

/** For words a person types, which someone could try to guess. */
export async function keyFromWords(words: string, salt: Bytes): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encode(tidyWords(words)), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

/** Spaces, dashes and capitals are not part of the secret. */
function tidyWords(words: string): string {
  return words.toLowerCase().replace(/[^a-z]/g, "");
}

const CONSONANTS = "bdfghjklmnprstvz";
const VOWELS = "aiou";

/** Four made-up words that can be said aloud, such as "lusab babad gutih tugad". Each carries 16 random bits. */
export function makeWords(): string {
  return Array.from({ length: 4 }, () => {
    const [high, low] = randomBytes(2) as unknown as [number, number];
    const bits = (high << 8) | low;
    return CONSONANTS[bits >> 12]! + VOWELS[(bits >> 10) & 3]! + CONSONANTS[(bits >> 6) & 15]! + VOWELS[(bits >> 4) & 3]! + CONSONANTS[bits & 15]!;
  }).join(" ");
}

export function sameWords(left: string, right: string): boolean {
  return tidyWords(left) === tidyWords(right);
}

import type { DocumentData } from "firebase/firestore";
import type { Bytes } from "../security/bytes";
import type { StoredDocs } from "./syncPlan";

/**
 * The household's documents as a few compressed parts, so opening Mizan reads
 * those instead of every row. Firestore bills per document, not per byte. The
 * parts are a copy: the documents stay the truth, and the change log brings an
 * older copy up to date.
 */

/** Firestore refuses a document over 1 MiB; this leaves room for the other fields. */
const PART_BYTES = 900_000;

/** A small household opens cheaply without a packed copy. */
const MIN_DOCS = 100;
/** Past either of these, catching up costs more than writing a fresh copy. The log itself keeps 80 saves. */
const STALE_DOCS = 150;
const STALE_SAVES = 40;

export interface PackPart {
  version: string;
  part: number;
  parts: number;
  bytes: Uint8Array;
}

/** How far a packed copy has fallen behind, or null when there is none the log can bring forward. */
export interface PackDebt {
  docs: number;
  saves: number;
}

export function shouldRepack(documentCount: number, debt: PackDebt | null): boolean {
  if (documentCount < MIN_DOCS) return false;
  return !debt || debt.docs > STALE_DOCS || debt.saves > STALE_SAVES;
}

/** Older browsers lack the built-in compression; they keep reading every document. */
export function canPack(): boolean {
  return typeof CompressionStream === "function" && typeof DecompressionStream === "function";
}

async function through(bytes: Bytes, stream: CompressionStream | DecompressionStream): Promise<Bytes> {
  const writer = stream.writable.getWriter();
  const [buffer] = await Promise.all([
    new Response(stream.readable).arrayBuffer(),
    writer.write(bytes).then(() => writer.close()),
  ]);
  return new Uint8Array(buffer);
}

export function packJson(value: unknown): Promise<Bytes> {
  return through(new TextEncoder().encode(JSON.stringify(value)), new CompressionStream("gzip"));
}

export async function unpackJson(packed: Bytes): Promise<unknown> {
  return JSON.parse(new TextDecoder().decode(await through(packed, new DecompressionStream("gzip"))));
}

export async function packDocs(docs: Record<string, StoredDocs>, version: string): Promise<PackPart[]> {
  const plain = Object.fromEntries(Object.entries(docs).map(([name, items]) => [name, [...items]]));
  const packed = await packJson(plain);
  const parts = Math.max(1, Math.ceil(packed.length / PART_BYTES));
  return Array.from({ length: parts }, (_, part) => ({
    version, part, parts, bytes: packed.slice(part * PART_BYTES, (part + 1) * PART_BYTES),
  }));
}

/** The documents in a complete, matching set of parts; null when any part is missing or from another copy. */
export async function unpackDocs(
  stored: PackPart[],
  names: readonly string[],
): Promise<{ version: string; docs: Record<string, StoredDocs> } | null> {
  const first = stored.find((item) => item.part === 0);
  if (!first?.version || !(first.parts >= 1)) return null;
  const parts = Array.from({ length: first.parts }, (_, part) =>
    stored.find((item) => item.part === part && item.parts === first.parts && item.version === first.version));
  if (!parts.every((item): item is PackPart => Boolean(item))) return null;

  const packed = new Uint8Array(parts.reduce((total, item) => total + item.bytes.length, 0));
  let offset = 0;
  for (const { bytes } of parts) {
    packed.set(bytes, offset);
    offset += bytes.length;
  }
  const plain = await unpackJson(packed) as Record<string, Array<[string, DocumentData]>>;
  if (!names.every((name) => Array.isArray(plain[name]))) return null;
  return { version: first.version, docs: Object.fromEntries(names.map((name) => [name, new Map(plain[name])])) };
}

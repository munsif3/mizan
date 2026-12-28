/**
 * The page's side of the Android app (android/). The app injects one object
 * into Mizan's own origin; in a browser it is absent and everything here is off.
 */
interface PhoneDoor {
  postMessage: (message: string) => void;
  addEventListener: (type: "message", listener: (event: { data: unknown }) => void) => void;
}

export interface PhoneStatus {
  texts: "allowed" | "not-allowed" | "unavailable";
  alertFromCents: number;
  openedFromAlert: boolean;
}

/** `reason` is one of the short words in the app's PageBridge replies, never message text. */
export class PhoneError extends Error {
  constructor(readonly reason: string) {
    super(`The phone answered: ${reason}`);
  }
}

const phoneGlobal = globalThis as typeof globalThis & { MizanPhone?: PhoneDoor; __mizanBack?: () => boolean };

interface Pending {
  resolve: (data: unknown) => void;
  reject: (error: PhoneError) => void;
}

const pending = new Map<string, Pending>();
let listeningTo: PhoneDoor | null = null;
let requests = 0;

export function onPhone(): boolean {
  return Boolean(phoneGlobal.MizanPhone);
}

function receive(event: { data: unknown }): void {
  let reply: { id?: string; ok?: boolean; data?: unknown; error?: string };
  try {
    reply = JSON.parse(String(event.data)) as typeof reply;
  } catch {
    return;
  }
  const request = pending.get(reply.id ?? "");
  if (!request) return;
  pending.delete(reply.id!);
  if (reply.ok) request.resolve(reply.data);
  else request.reject(new PhoneError(reply.error ?? "no-reason"));
}

/** Ask the app for one thing. It may wait on the person, so there is no time limit. */
export function askPhone(type: string, request: Record<string, unknown> = {}): Promise<unknown> {
  const door = phoneGlobal.MizanPhone;
  if (!door) return Promise.reject(new PhoneError("no-phone"));
  if (listeningTo !== door) {
    door.addEventListener("message", receive);
    listeningTo = door;
  }
  const id = String((requests += 1));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    door.postMessage(JSON.stringify({ ...request, id, type }));
  });
}

/** Something the page can live without: the phone's refusal changes nothing. */
export function tellPhone(type: string, request: Record<string, unknown> = {}): void {
  if (onPhone()) askPhone(type, request).catch(() => undefined);
}

/** Android's back gesture asks this first. True means the page used it to close something. */
export function handlePhoneBack(handler: () => boolean): () => void {
  if (!onPhone()) return () => undefined;
  phoneGlobal.__mizanBack = handler;
  return () => {
    if (phoneGlobal.__mizanBack === handler) delete phoneGlobal.__mizanBack;
  };
}

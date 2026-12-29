import { useEffect, useRef, useState } from "react";
import { LockError, lockName, type LockKind } from "../platform/deviceLock";
import { onPhone } from "../platform/phone";
import { makeWords, sameWords } from "../security/sealing";
import { DeviceCopy } from "../storage/deviceCopy";
import { Button, ConfirmDialog, Modal } from "./bits";

export interface OfflineCopyActions {
  /** How the copy here is locked, or null when none is kept. */
  lock: LockKind | null;
  onTurnOn: (kind: LockKind, words?: string) => Promise<void>;
  onTurnOff: () => Promise<void>;
  onLock: () => Promise<void>;
}

function WordsField({ label, value, onChange, disabled }: {
  label: string; value: string; onChange: (value: string) => void; disabled: boolean;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled} autoFocus
        autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
      />
    </label>
  );
}

/** Shows four new words once, then asks for them back, so a copy is never locked with words nobody has. */
function WordsDialog({ onTurnOn, onClose }: { onTurnOn: (words: string) => Promise<void>; onClose: () => void }) {
  const [words] = useState(makeWords);
  const [written, setWritten] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    if (!sameWords(words, typed)) {
      setError("Those are not the same words. Check what you wrote down.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onTurnOn(words);
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title="Your four words" onClose={busy ? () => undefined : onClose}>
      <form className="reset-household-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        {written ? (
          <WordsField label="Type the four words" value={typed} onChange={setTyped} disabled={busy} />
        ) : (
          <>
            <p className="muted">
              Write these on paper, away from this device. Mizan asks for them each time it opens here, and cannot show them again.
            </p>
            <p className="offline-words">{words}</p>
          </>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="modal-actions">
          {written ? (
            <>
              <Button variant="secondary" disabled={busy} onClick={() => { setWritten(false); setError(""); }}>Show them again</Button>
              <Button type="submit" variant="primary" disabled={busy || !typed.trim()}>{busy ? "Turning on…" : "Turn on"}</Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={onClose}>Cancel</Button>
              <Button variant="primary" onClick={() => setWritten(true)}>I wrote them down</Button>
            </>
          )}
        </div>
      </form>
    </Modal>
  );
}

/** The switch in Settings. Off on every device until someone turns it on there. */
export function OfflineCopyCard({ lock, onTurnOn, onTurnOff, onLock }: OfflineCopyActions) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [offerWords, setOfferWords] = useState(false);
  const [asking, setAsking] = useState<"words" | "off" | null>(null);

  async function attempt(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (failure) {
      setError((failure as Error).message);
      // The words need nothing from the computer, so they are the way on when its own lock is not.
      setOfferWords(!lock && !onPhone() && failure instanceof LockError);
    }
    setBusy(false);
  }

  const turnOn = () => attempt(async () => {
    const kind = await DeviceCopy.available();
    if (kind === "words") setAsking("words");
    else await onTurnOn(kind);
  });

  return (
    <div className="sync-card" id="settings-section-offline">
      <div>
        <span className="soft-label">Without the internet</span>
        <strong>{lock ? `On, opens with ${lockName(lock)}` : "Off on this device"}</strong>
        <small>
          {lock
            ? "Mizan opens and takes changes offline. It locks after 10 minutes unused, and signing out erases the copy."
            : "Keep an encrypted copy on this device, so Mizan opens and takes changes offline. You unlock it each time Mizan opens."}
        </small>
        {error && <small className="form-error" role="alert">{error}</small>}
      </div>
      <div className="sync-actions">
        {lock ? (
          <>
            <Button variant="secondary" disabled={busy} onClick={() => void attempt(onLock)}>Lock now</Button>
            <Button variant="secondary" disabled={busy} onClick={() => setAsking("off")}>Turn off</Button>
          </>
        ) : (
          <>
            {offerWords && <Button variant="secondary" disabled={busy} onClick={() => setAsking("words")}>Use four words</Button>}
            <Button variant="primary" disabled={busy} onClick={() => void turnOn()}>{busy ? "Turning on…" : "Turn on"}</Button>
          </>
        )}
      </div>
      {asking === "words" && (
        <WordsDialog
          onClose={() => setAsking(null)}
          onTurnOn={async (words) => {
            await onTurnOn("words", words);
            setAsking(null);
            setError("");
            setOfferWords(false);
          }}
        />
      )}
      {asking === "off" && (
        <ConfirmDialog
          title="Turn off the offline copy?" confirmLabel="Turn off" danger={false}
          onClose={() => setAsking(null)}
          onConfirm={() => { setAsking(null); void attempt(onTurnOff); }}
        >
          The copy on this device is erased. Your household stays in the cloud, and Mizan needs the internet here again.
        </ConfirmDialog>
      )}
    </div>
  );
}

/** Stands in front of Mizan on a device that keeps a copy. */
export function LockScreen({ lock, onUnlock, onAbandon }: {
  lock: LockKind; onUnlock: (words: string) => Promise<void>; onAbandon: () => Promise<void>;
}) {
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [lost, setLost] = useState(false);
  const [removing, setRemoving] = useState(false);
  const asked = useRef(false);

  async function unlock(quietly = false) {
    setBusy(true);
    setError("");
    try {
      await onUnlock(words);
      return;
    } catch (failure) {
      const reason = failure instanceof LockError ? failure.reason : "";
      setLost(reason === "lost");
      if (!quietly || reason !== "cancelled") setError((failure as Error).message);
    }
    setBusy(false);
  }

  // The fingerprint prompt comes up by itself, so opening Mizan takes one touch.
  useEffect(() => {
    if (asked.current || lock === "words" || document.visibilityState !== "visible") return;
    asked.current = true;
    void unlock(true);
  });

  return (
    <main className="app onboarding">
      <section className="home-hero onboard-wide auth-gate">
        <div className="onboard-intro">
          <div className="wordmark"><img src="/icons/icon-192.png" alt="" /><span>Mizan</span></div>
          <h1>Mizan is locked</h1>
          <p>{lock === "words" ? "Type your four words to open it." : `Open it with ${lockName(lock)}.`}</p>
        </div>
        <form className="auth-panel" onSubmit={(event) => { event.preventDefault(); void unlock(); }}>
          {lock === "words" && <WordsField label="Your four words" value={words} onChange={setWords} disabled={busy} />}
          {error && <p className="form-error" role="alert">{error}</p>}
          {!lost && (
            <Button type="submit" variant="primary" disabled={busy || (lock === "words" && !words.trim())}>
              {busy ? "Unlocking…" : "Unlock"}
            </Button>
          )}
          <Button variant={lost ? "danger" : "ghost"} disabled={busy} onClick={() => setRemoving(true)}>
            {lost ? "Remove the copy" : "Can’t unlock?"}
          </Button>
        </form>
      </section>
      {removing && (
        <ConfirmDialog
          title="Remove the copy from this device?" confirmLabel="Remove and sign out"
          onClose={() => setRemoving(false)}
          onConfirm={() => {
            setRemoving(false);
            setBusy(true);
            void onAbandon().catch((failure: unknown) => { setError((failure as Error).message); setBusy(false); });
          }}
        >
          Everything already saved to the cloud is safe, and comes back when you sign in. Changes made here that have
          not been sent yet are lost.
        </ConfirmDialog>
      )}
    </main>
  );
}

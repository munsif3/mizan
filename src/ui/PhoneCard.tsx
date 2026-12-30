import { useState } from "react";
import type { Phone } from "../app/usePhone";
import { dayLabel, isoDateOf, monthName } from "../domain/dates";
import { isLongGap, phoneAccountId, phoneAccountName, type PhoneGap } from "../domain/phoneTexts";
import { Button, MoneyValue } from "./bits";

/** Balance mentions this many at most; the rest wait in the list, so a bad month cannot become a wall. */
const SHOWN = 3;
const RECENT_MS = 31 * 86_400_000;

export interface PhoneProps {
  phone: Phone;
  money: (value: number) => string;
  hidden: boolean;
}

function when(at: number): string {
  const day = isoDateOf(new Date(at));
  return day === isoDateOf(new Date()) ? "today" : dayLabel(day);
}

export function gapSentence(gap: PhoneGap, money: (value: number) => string, hidden: boolean) {
  const amount = <MoneyValue formatted={money(gap.cents / 100)} hidden={hidden} />;
  if (isLongGap(gap)) return <>{phoneAccountName(gap)} went {gap.direction === "out" ? "down" : "up"} by {amount} in all.</>;
  return <>{gap.approximate ? "About " : ""}{amount} {gap.direction === "out" ? "left" : "arrived in"} {phoneAccountName(gap)}.</>;
}

export function gapDates(gap: PhoneGap): string {
  return gap.after === gap.before ? `On ${dayLabel(gap.before)}` : `Between ${dayLabel(gap.after)} and ${dayLabel(gap.before)}`;
}

type PhoneCardProps = PhoneProps & { onOpen: () => void };

/** The largest movement no text and no statement explains. It comes before everything else on Balance. */
export function PhoneQuestion({ phone, money, hidden, onOpen }: PhoneCardProps) {
  const [answered, setAnswered] = useState<PhoneGap | null>(null);
  const [failed, setFailed] = useState(false);
  const questions = phone.reading?.questions ?? [];
  const gap = questions[0];
  const others = Math.min(questions.length, SHOWN) - 1;

  async function answer(target: PhoneGap, value: PhoneGap["answer"]) {
    try {
      await phone.answer(target.id, value);
      setAnswered(value === "known" ? target : null);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }

  const undo = answered && (
    <p className="mz-body-s">
      Marked as known. <button type="button" className="link-button" onClick={() => void answer(answered, null)}>Undo</button>
    </p>
  );
  if (!gap) return undo && <section className="balance-action-card calm" data-phone="answered">{undo}</section>;
  return (
    <section className="balance-action-card" data-phone="question">
      <span className="mz-eyebrow">{gap.answer === "unknown" ? "You didn't recognise this" : "Money moved without a text"}</span>
      <h2 className="mz-display-m">{gapSentence(gap, money, hidden)}</h2>
      <p className="mz-body">
        {gapDates(gap)}.{" "}
        {gap.answer === "unknown"
          ? `Call ${gap.bank} on the number printed on your card or passbook.`
          : isLongGap(gap)
            ? "No text came in between, so this is the total of everything that moved, not one payment. The statement will show each one."
            : "The balance changed, and no text or statement says why."}
      </p>
      <div className="balance-action-buttons">
        <Button variant="primary" onClick={() => void answer(gap, "known")}>
          {gap.answer === "unknown" ? "It's sorted out" : "I know this one"}
        </Button>
        {gap.answer !== "unknown" && <Button variant="secondary" onClick={() => void answer(gap, "unknown")}>I don&apos;t</Button>}
        {others > 0 && <button type="button" className="link-button" onClick={onOpen}>{others} more like this</button>}
      </div>
      {failed && <p className="form-error" role="alert">That answer was not saved. Try again.</p>}
      {undo}
    </section>
  );
}

/** What the bank texts on this phone add to the current month. Never part of the recorded figures above it. */
export function PhoneCard({ phone, money, hidden, onOpen }: PhoneCardProps) {
  const { status, problem, reading } = phone;
  if (!status && !problem) return null;
  if (status?.texts === "unavailable") return null;

  if (problem) {
    return (
      <section className="balance-action-card calm" data-phone="problem">
        <h2 className="mz-display-s">
          {problem === "outdated" ? "Update the Mizan app to read your bank texts." : "Your bank texts could not be read."}
        </h2>
        <p className="mz-body">Your recorded figures are not affected.</p>
        {problem === "unreadable" && <Button variant="secondary" onClick={() => void phone.refresh()}>Try again</Button>}
      </section>
    );
  }

  if (status?.texts === "not-allowed") {
    return (
      <section className="balance-action-card calm" data-phone="ask">
        <h2 className="mz-display-s">Let Mizan read your bank texts</h2>
        <p className="mz-body">
          Only messages from your banks, and only on this phone. Mizan sees the amount, date and shop, and tells you when
          a balance moves without a text.
        </p>
        <div className="balance-action-buttons">
          <Button variant="primary" onClick={() => void phone.allowTexts()}>Allow bank texts</Button>
          <button type="button" className="link-button" onClick={phone.openSettings}>Android didn&apos;t ask?</button>
        </div>
      </section>
    );
  }
  if (!reading) return null;

  const { now, month, report } = reading;
  const last = Math.max(0, ...report.accounts.map((account) => account.lastTextAt));
  const unmatched = new Set(report.accounts.filter((account) => account.ending).map(phoneAccountId).filter((id) => !reading.links.has(id))).size;
  const unread = report.banks.flatMap((bank) => {
    const count = bank.unreadAt.filter((at) => Date.now() - at < RECENT_MS).length;
    return count ? [`${count} ${bank.bank} text${count === 1 ? "" : "s"}`] : [];
  });

  return (
    <section className="balance-action-card calm" data-phone="month">
      <span className="mz-eyebrow">{monthName(month)}, from your bank texts</span>
      <h2 className="mz-display-s">
        {now.spentCents > 0 ? (
          <>About <MoneyValue formatted={money(now.spentCents / 100)} hidden={hidden} /> spent that no statement shows yet.</>
        ) : now.waiting.length ? "No card or cash spending is waiting for a statement." : "Nothing your statements haven't shown."}
      </h2>
      <p className="mz-body-s">
        {now.sentCents > 0 && (
          <>Another <MoneyValue formatted={money(now.sentCents / 100)} hidden={hidden} /> went out as transfers. </>
        )}
        {now.unpriced > 0 && `${now.unpriced} foreign amount${now.unpriced === 1 ? " is" : "s are"} not counted yet. `}
        {last > 0 && `Last text: ${when(last)}. `}
        {unmatched > 0 && <strong>{unmatched} account{unmatched === 1 ? " isn't" : "s aren't"} matched to Mizan yet, so large withdrawals there can&apos;t be asked about. </strong>}
        {unread.length > 0 && <strong>{unread.join(" and ")} could not be read.</strong>}
      </p>
      <button type="button" className="link-button" onClick={onOpen}>See them</button>
    </section>
  );
}

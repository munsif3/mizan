import { Scale, Share2 } from "lucide-react";
import { dayLabel, fullMonthLabel, monthName } from "../domain/dates";
import { askPhone, onPhone } from "../platform/phone";
import { Button, MoneyValue } from "./bits";

export interface MonthlyReceiptProps {
  month: string;
  /** Null while what is missing could still change it. */
  saved: number | null;
  saveRate: number;
  sortedCount: number;
  /** Why the month is still provisional, or "" when every account is covered. */
  provisionalReason: string;
  committedMonthlySavings: number;
  nextDate: string | null;
  money: (value: number) => string;
  percent: (value: number, digits?: number) => string;
  financialValuesHidden?: boolean;
  solo?: boolean;
  onBack: () => void;
}

export function MonthlyReceipt({
  month,
  saved,
  saveRate,
  sortedCount,
  provisionalReason,
  committedMonthlySavings,
  nextDate,
  money,
  percent,
  financialValuesHidden = false,
  solo = false,
  onBack,
}: MonthlyReceiptProps) {
  const name = monthName(month);
  const rows = `${sortedCount} row${sortedCount === 1 ? "" : "s"}`;
  const shareableText = [
    `${name} is closed.`,
    saved === null ? "What was saved isn't known yet." : `Saved: ${money(saved)} (${percent(saveRate)}).`,
    provisionalReason ? `Still provisional: ${provisionalReason}.` : "Every account is covered.",
    ...(sortedCount ? [`Sorted: ${rows}.`] : []),
    ...(committedMonthlySavings > 0 ? [`Decided: save ${money(committedMonthlySavings)} a month.`] : []),
  ].join(" ");

  async function shareReceipt() {
    if (typeof navigator !== "undefined" && "share" in navigator && typeof navigator.share === "function") {
      await navigator.share({ title: `Mizan · ${fullMonthLabel(month)}`, text: shareableText });
      return;
    }
    if (onPhone()) return void askPhone("share", { text: shareableText }).catch(() => undefined);
    if (typeof navigator !== "undefined" && navigator.clipboard) await navigator.clipboard.writeText(shareableText);
  }

  return (
    <main className="monthly-receipt" aria-labelledby="monthly-receipt-title">
      <div className="monthly-receipt-inner">
        <div className="monthly-receipt-mark" aria-hidden="true"><Scale size={30} strokeWidth={1.8} /></div>
        <h1 id="monthly-receipt-title" className="mz-display-l">{name} is closed.</h1>
        <p className="mz-body">
          {provisionalReason ? `Still provisional: ${provisionalReason}. ` : ""}
          Nothing to do until {nextDate ? `about ${dayLabel(nextDate)}` : "the next statements arrive"}.
        </p>

        <div className="monthly-receipt-stats" aria-label={`${name} results`}>
          <div><span>Saved</span><strong>{saved === null ? "Not known yet" : <MoneyValue formatted={money(saved)} hidden={financialValuesHidden} />}</strong></div>
          {saved !== null && <div><span>Save rate</span><strong>{percent(saveRate)}</strong></div>}
          {sortedCount > 0 && <div><span>Sorted</span><strong>{rows}</strong></div>}
          {committedMonthlySavings > 0 && (
            <div>
              <span>Decided to save</span>
              <strong><MoneyValue formatted={money(committedMonthlySavings)} hidden={financialValuesHidden} /> a month</strong>
            </div>
          )}
        </div>

        <div className="monthly-receipt-actions">
          <Button variant="primary" onClick={onBack}>Back to Balance</Button>
          {!solo && (
            <Button variant="ghost" onClick={() => void shareReceipt()}>
              <Share2 size={17} aria-hidden="true" /> Send the receipt
            </Button>
          )}
        </div>
      </div>
    </main>
  );
}

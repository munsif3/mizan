import { useState } from "react";
import type { HeldStatementRows } from "../domain/statementEvidence";
import { Button } from "./bits";

/** Foreign-currency rows waiting for the household's own rate. */
export function HeldRows({
  group,
  householdCurrency,
  suggestedRate,
  onConfirm,
}: {
  group: HeldStatementRows;
  householdCurrency: string;
  suggestedRate?: number;
  onConfirm: (rate: number) => void;
}) {
  const [rate, setRate] = useState(suggestedRate ? String(suggestedRate) : "");
  const value = Number(rate);
  const count = group.transactions.length;
  return (
    <form
      className="coverage-confirm"
      onSubmit={(event) => {
        event.preventDefault();
        if (value > 0) onConfirm(value);
      }}
    >
      <div>
        <strong>{count} {group.currency} transaction{count === 1 ? "" : "s"} not added yet</strong>
        <p className="muted">{group.account} doesn&apos;t print what {count === 1 ? "it was" : "they were"} worth in {householdCurrency}. Add the rate you want to use.</p>
      </div>
      <label className="field">
        <span>{householdCurrency} for 1 {group.currency}</span>
        <input
          type="number"
          inputMode="decimal"
          min="0"
          step="any"
          value={rate}
          onChange={(event) => setRate(event.target.value)}
        />
      </label>
      <Button type="submit" variant="secondary" disabled={!(value > 0)}>Add at this rate</Button>
    </form>
  );
}

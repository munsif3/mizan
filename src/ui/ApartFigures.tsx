import type { ApartTotal } from "../domain/summary";
import { MoneyValue } from "./bits";

/** An undertaking so far: what it cost, what was given for it, and what was left for the household. */
export function ApartFigures({ row, money, hidden }: { row: ApartTotal; money: (value: number) => string; hidden: boolean }) {
  const parts: [string, number][] = [
    ["Paid so far", row.paid],
    ["Given for it", row.given],
    row.given > row.paid ? ["Given, not spent yet", row.given - row.paid] : ["Paid by you", row.value],
  ];
  return (
    <dl className="apart-figures">
      {parts.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd><MoneyValue formatted={money(value)} hidden={hidden} /></dd></div>
      ))}
    </dl>
  );
}

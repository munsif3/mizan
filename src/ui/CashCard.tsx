import type { CSSProperties } from "react";
import type { Cash } from "../app/useCash";
import type { CashPocket } from "../domain/cashPockets";
import { dayLabel } from "../domain/dates";
import type { Transaction } from "../domain/types";
import { Button, MoneyValue } from "./bits";

export type CashTask =
  | { task: "in"; source?: Transaction }
  | { task: "count" | "back"; pocket: CashPocket };

interface CashCardProps {
  cash: Cash;
  householdCurrency: string;
  money: (value: number) => string;
  currencyMoney: (value: number, currency: string) => string;
  hidden: boolean;
  onOpen: (task: CashTask) => void;
  onKept: (row: Transaction) => void;
  onSpent: (row: Transaction) => void;
}

/** Cash taken out or changed, and how much of it is still in someone's pocket. */
export function CashCard({ cash, householdCurrency, money, currencyMoney, hidden, onOpen, onKept, onSpent }: CashCardProps) {
  const { ask, pockets } = cash;
  return (
    <>
      {ask && (
        <section className="balance-action-card" data-cash="ask">
          <span className="mz-eyebrow">Large cash withdrawal</span>
          <h2 className="mz-display-s">
            <MoneyValue formatted={money(ask.amount)} hidden={hidden} /> taken out on {dayLabel(ask.date)}. What happened to it?
          </h2>
          <div className="balance-action-buttons">
            <Button variant="secondary" onClick={() => onOpen({ task: "in", source: ask })}>Changed to foreign cash</Button>
            <Button variant="secondary" onClick={() => onSpent(ask)}>Spent it</Button>
            <Button variant="secondary" onClick={() => onKept(ask)}>Still have it</Button>
          </div>
        </section>
      )}
      {pockets.map((pocket) => (
        <PocketCard
          key={pocket.holding.id}
          pocket={pocket}
          foreign={pocket.currency !== householdCurrency}
          money={money}
          units={(value) => currencyMoney(value, pocket.currency)}
          hidden={hidden}
          onOpen={onOpen}
        />
      ))}
    </>
  );
}

function PocketCard({ pocket, foreign, money, units, hidden, onOpen }: {
  pocket: CashPocket;
  foreign: boolean;
  money: (value: number) => string;
  units: (value: number) => string;
  hidden: boolean;
  onOpen: (task: CashTask) => void;
}) {
  const parts = [
    { key: "spent", label: "Spent", amount: pocket.spent, value: pocket.spentValue },
    { key: "returned", label: "Changed back", amount: pocket.returned, value: null },
    { key: "left", label: "Left", amount: pocket.left, value: pocket.leftValue },
  ].filter((part) => part.amount > 0);
  return (
    <section className="balance-action-card calm" data-cash={pocket.currency}>
      <span className="mz-eyebrow">{foreign ? `${pocket.currency} cash` : "Cash in hand"}, since {dayLabel(pocket.since)}</span>
      <h2 className="mz-display-s">
        {pocket.left > 0
          ? <><MoneyValue formatted={units(pocket.left)} hidden={hidden} /> left of <MoneyValue formatted={units(pocket.taken)} hidden={hidden} />.</>
          : <>All <MoneyValue formatted={units(pocket.taken)} hidden={hidden} /> accounted for.</>}
      </h2>
      <div className="cash-bar" aria-hidden="true">
        {parts.map((part) => (
          <span key={part.key} data-part={part.key} style={{ "--segment-width": `${part.amount / pocket.taken * 100}%` } as CSSProperties} />
        ))}
      </div>
      <dl className="cash-legend">
        {parts.map((part) => (
          <div key={part.key} data-part={part.key}>
            <dt>{part.label}</dt>
            <dd>
              <MoneyValue formatted={units(part.amount)} hidden={hidden} />
              {foreign && part.value !== null && <small><MoneyValue formatted={money(part.value)} hidden={hidden} /></small>}
            </dd>
          </div>
        ))}
      </dl>
      {foreign && <p className="mz-body-s">{units(1)} cost you {pocket.rate.toFixed(2)} on average.</p>}
      <div className="balance-action-buttons">
        {pocket.left > 0 && <Button variant="secondary" onClick={() => onOpen({ task: "count", pocket })}>Count what&apos;s left</Button>}
        {pocket.left > 0 && foreign && <button type="button" className="link-button" onClick={() => onOpen({ task: "back", pocket })}>Change some back</button>}
        {foreign && <button type="button" className="link-button" onClick={() => onOpen({ task: "in" })}>Changed more</button>}
      </div>
    </section>
  );
}

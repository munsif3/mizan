import { monthName } from "../domain/dates";
import { MoneyValue } from "./bits";
import type { HomeViewModel } from "./HomeView";

/** What has to be answered before the scales can say anything. */
export function MissingAnswers({ model }: {
  model: Pick<HomeViewModel, "s" | "hasActivity" | "money" | "financialValuesHidden" | "onOpenSettings" | "onReviewQueue">;
}) {
  const { s, hasActivity, money, financialValuesHidden: hidden, onOpenSettings, onReviewQueue } = model;
  const { verdict, missingPay, unsorted, unread } = s.promise;
  if (!hasActivity || (verdict !== "unknown" && !missingPay.length && !unread.length)) return null;
  return (
    <ul className="balance-unknowns">
      {missingPay.map((pay) => (
        <li key={pay.memberId}>
          <span>{pay.currency ? `${pay.name}'s ${pay.currency} pay has no exchange rate yet.` : `${pay.name}'s pay isn't in Mizan yet.`}</span>
          <button
            type="button"
            className="link-button"
            onClick={() => onOpenSettings(pay.currency ? { tab: "budget", section: "exchange-rates" } : { tab: "household", section: "income" })}
          >
            Add it
          </button>
        </li>
      ))}
      {unread.length > 0 && (
        <li>
          <span>
            {monthName(s.month)} hasn&apos;t been read yet for {unread.length > 2 ? `${unread.length} accounts you spend from` : unread.join(" and ")}.
            {" "}What was spent there will bring this down.
          </span>
        </li>
      )}
      {verdict === "unknown" && unsorted > 0 && (
        <li>
          <span><MoneyValue formatted={money(unsorted)} hidden={hidden} /> isn&apos;t sorted yet. Some of it may only have moved between accounts.</span>
          <button type="button" className="link-button" onClick={onReviewQueue}>Sort it</button>
        </li>
      )}
    </ul>
  );
}

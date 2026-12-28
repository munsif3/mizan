import { useMemo } from "react";
import { applyAccountBeneficiaryDefaults } from "../domain/accounts";
import { cashToAskAbout, openCashPockets, type CashPocket } from "../domain/cashPockets";
import { addDays, addMonths, isoDateOf } from "../domain/dates";
import { applyRules } from "../domain/rules";
import type { AppData, Transaction } from "../domain/types";
import type { PhoneReading } from "./usePhone";

export interface Cash {
  pockets: CashPocket[];
  /** The latest large withdrawal nobody has explained. */
  ask: Transaction | null;
  /** Every row that could have paid for an exchange, ones known only from bank texts included. */
  rows: Transaction[];
}

/** Cash in hand, and the withdrawals worth asking about. */
export function useCash(data: AppData, texts: PhoneReading | null | undefined, today: Date): Cash {
  const day = isoDateOf(today);
  return useMemo(() => {
    const { members, currency } = data.settings;
    const fromTexts = applyRules(
      applyAccountBeneficiaryDefaults(texts?.unrecorded ?? [], data.accounts, members), data.merchantRules, data.accounts, members,
    );
    const rows = [...data.transactions, ...fromTexts];
    return {
      rows,
      pockets: openCashPockets(data, day, addDays(day, -31)),
      ask: cashToAskAbout(rows, `${addMonths(day.slice(0, 7), -1)}-01`, currency)[0] ?? null,
    };
  }, [data, texts, day]);
}

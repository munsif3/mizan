import { useCallback, useEffect, useMemo, useState } from "react";
import { addMonths, dayInMonth, isoDateOf } from "../domain/dates";
import {
  linkPhoneAccounts,
  neverCharged,
  phoneMonth,
  phoneQuestions,
  readPhoneReport,
  recordedEntries,
  textFills,
  textRowsToExplain,
  type PhoneEntry,
  type PhoneGap,
  type PhoneMonth,
  type PhoneReport,
  type TextFill,
} from "../domain/phoneTexts";
import type { Account, AppData, Transaction } from "../domain/types";
import { askPhone, onPhone, PhoneError, type PhoneStatus } from "../platform/phone";

type PhoneProblem = "" | "unreadable" | "outdated";

export interface PhoneReading {
  report: PhoneReport;
  /** Phone account id to the household account it is. */
  links: Map<string, Account>;
  /** The current calendar month, whatever month is on screen. */
  month: string;
  now: PhoneMonth;
  /** Every large movement still unexplained, largest first. */
  questions: PhoneGap[];
  /** Money out of a linked account that only a text knows about, as rows to explain. */
  unrecorded: Transaction[];
  neverCharged: (month: string) => PhoneEntry[];
  fills: (month: string) => TextFill[];
}

export interface Phone {
  status: PhoneStatus | null;
  problem: PhoneProblem;
  reading: PhoneReading | null;
  allowTexts: () => Promise<void>;
  openSettings: () => void;
  refresh: () => Promise<void>;
  answer: (gapId: string, answer: PhoneGap["answer"]) => Promise<void>;
  setAlertFrom: (cents: number) => Promise<void>;
  /** Someone else's account, texted to a reused number: the phone stops reading it, or reads it again. */
  setNotOurs: (accountId: string, notOurs: boolean) => Promise<void>;
}

/**
 * The bank texts on this phone, read again every time Mizan comes to the front.
 * Null in a browser. Nothing here is saved or synced: it lives in memory, and
 * only the answers to questions stay, inside the app's private storage.
 */
export function usePhone(data: AppData, today: Date): Phone | null {
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  const [report, setReport] = useState<PhoneReport | null>(null);
  const [problem, setProblem] = useState<PhoneProblem>("");

  const refresh = useCallback(async () => {
    try {
      const nextStatus = (await askPhone("status")) as PhoneStatus;
      setStatus(nextStatus);
      if (nextStatus.texts !== "allowed") {
        setReport(null);
        setProblem("");
        return;
      }
      const nextReport = readPhoneReport(await askPhone("read"));
      setReport(nextReport);
      setProblem(nextReport ? "" : "outdated");
    } catch (error) {
      setReport(null);
      setProblem(error instanceof PhoneError && error.reason === "unknown-request" ? "outdated" : "unreadable");
    }
  }, []);

  useEffect(() => {
    if (!onPhone()) return;
    const whenShown = () => { if (document.visibilityState === "visible") void refresh(); };
    whenShown();
    document.addEventListener("visibilitychange", whenShown);
    return () => document.removeEventListener("visibilitychange", whenShown);
  }, [refresh]);

  const todayKey = isoDateOf(today);
  const alertFromCents = status?.alertFromCents ?? 0;
  const reading = useMemo((): PhoneReading | null => {
    if (!report) return null;
    const month = todayKey.slice(0, 7);
    const currency = data.settings.currency;
    const links = linkPhoneAccounts([...report.accounts, ...report.entries], data.accounts, todayKey);
    const recorded = recordedEntries(report.entries, links, data.transactions);
    return {
      report,
      links,
      month,
      now: phoneMonth(report, recorded, month, currency),
      questions: phoneQuestions(report, links, recorded, data.transactions, {
        fromCents: alertFromCents, since: `${addMonths(month, -1)}-01`, householdCurrency: currency,
      }),
      unrecorded: textRowsToExplain(report, links, recorded, `${addMonths(month, -1)}-01`, currency),
      neverCharged: (target) => neverCharged(report, links, recorded, target),
      fills: (target) => (target < month ? textFills(report, links, data.transactions, target, dayInMonth(target, 31), currency) : []),
    };
  }, [report, data.accounts, data.transactions, data.settings.currency, todayKey, alertFromCents]);

  return useMemo(() => (onPhone() ? {
    status,
    problem,
    reading,
    refresh,
    allowTexts: async () => {
      await askPhone("allowTexts").catch(() => undefined);
      await refresh();
    },
    openSettings: () => void askPhone("openSettings").catch(() => undefined),
    answer: async (gapId, answer) => {
      await askPhone("answer", { missingId: gapId, answer: answer ?? "" });
      setReport((current) => current && {
        ...current, missing: current.missing.map((gap) => (gap.id === gapId ? { ...gap, answer } : gap)),
      });
    },
    setAlertFrom: async (cents) => {
      const next = (await askPhone("alertFrom", { cents })) as PhoneStatus;
      setStatus((current) => (current ? { ...current, alertFromCents: next.alertFromCents } : next));
    },
    setNotOurs: async (accountId, notOurs) => {
      await askPhone("notOurs", { account: accountId, notOurs });
      await refresh();
    },
  } : null), [status, problem, reading, refresh]);
}

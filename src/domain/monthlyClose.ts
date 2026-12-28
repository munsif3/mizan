import { monthCompleteness, type MonthCompleteness } from "./accountCoverage";
import { addMonths, dayInMonth, isoDateOf } from "./dates";
import { reviewTiers, type ReviewItem } from "./summary";
import { MONTHLY_CLOSE_STEP_IDS, type Account, type Member, type MonthlyClose, type MonthlyCloseStep } from "./types";

/**
 * Where one month stands. `wait` and `closed` are calm: nothing is asked, because
 * a routine with nothing new in it only trains people to skip it.
 */
type MonthlyCloseStage = "upload" | "wait" | "questions" | "read" | "closed";

export interface MonthlyCloseState {
  month: string;
  stage: MonthlyCloseStage;
  record: MonthlyClose | null;
  completeness: MonthCompleteness;
  questionCount: number;
  /** Approximate day the next sitting has all its statements. Null when no schedule is known. */
  nextDate: string | null;
}

interface MonthlyCloseInput {
  accounts: Account[];
  members: Member[];
  /** This signed-in person's records for the active household. */
  records: readonly MonthlyClose[];
  today: Date;
  /** Oldest transaction date in the ledger, or "" when it is empty. */
  firstActivityDate: string;
  hasActivity: (month: string) => boolean;
  questionCount: (month: string) => number;
}

export function monthlyCloseId(uid: string, month: string): string {
  return `monthly_close_${uid}_${month}`;
}

function isMonthlyCloseStep(value: unknown): value is MonthlyCloseStep {
  return typeof value === "string" && (MONTHLY_CLOSE_STEP_IDS as readonly string[]).includes(value);
}

/**
 * Validate the small, user-scoped document before it reaches presentation code.
 * Firestore data is runtime input even when the TypeScript model is trusted.
 */
export function normalizeMonthlyClose(value: unknown, fallbackId = ""): MonthlyClose | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === "string" && raw.id ? raw.id : fallbackId;
  const householdId = typeof raw.householdId === "string" ? raw.householdId : "";
  const uid = typeof raw.uid === "string" ? raw.uid : "";
  const month = typeof raw.month === "string" ? raw.month : "";
  if (!id || !householdId || !uid || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  return {
    id,
    householdId,
    uid,
    month,
    closedAt: typeof raw.closedAt === "string" ? raw.closedAt : "",
    stepsCompleted: Array.isArray(raw.stepsCompleted) ? raw.stepsCompleted.filter(isMonthlyCloseStep) : [],
    sortedCount: typeof raw.sortedCount === "number" && Number.isFinite(raw.sortedCount)
      ? Math.max(0, Math.floor(raw.sortedCount))
      : 0,
    ...(typeof raw.committedPlanId === "string" && raw.committedPlanId
      ? { committedPlanId: raw.committedPlanId }
      : {}),
  };
}

export function monthlyCloseIsClosed(record: Pick<MonthlyClose, "stepsCompleted" | "closedAt"> | null | undefined): boolean {
  return Boolean(record?.closedAt) && MONTHLY_CLOSE_STEP_IDS.every((step) => record!.stepsCompleted.includes(step));
}

/** The questions one sitting asks: what changes settlement or a material share of the month, never the tail. */
export function closeQuestions(queue: readonly ReviewItem[], monthSpend: number): ReviewItem[] {
  const { mustAsk, worthAsking } = reviewTiers(queue, { anchorTotal: monthSpend });
  return [...mustAsk, ...worthAsking];
}

function stageFor(
  completeness: MonthCompleteness,
  record: MonthlyClose | null,
  questionCount: number,
  hasActivity: boolean,
  started: boolean,
): MonthlyCloseStage {
  if (monthlyCloseIsClosed(record)) return "closed";
  const answered = new Set(record?.stepsCompleted ?? []);
  if (!completeness.complete && !answered.has("catch-up")) {
    // One sitting, not one per bank: hold until the last statement is due.
    if (started && completeness.rows.some((row) => row.status === "waiting")) return "wait";
    if (completeness.rows.length || !hasActivity) return "upload";
  }
  return questionCount > 0 && !answered.has("sort") ? "questions" : "read";
}

function latestExpectedDate(completeness: MonthCompleteness): string | null {
  return completeness.rows.reduce<string | null>(
    (latest, row) => (row.status === "waiting" && row.expectedDate && row.expectedDate > (latest ?? "") ? row.expectedDate : latest),
    null,
  );
}

/** Where one particular month stands, whether or not it is the one to act on. */
export function closeStateFor(month: string, input: MonthlyCloseInput): MonthlyCloseState {
  const started = Boolean(input.firstActivityDate);
  const completeness = monthCompleteness(input.accounts, input.members, month, input.today);
  // An emptied ledger starts over; an old answer about it no longer means anything.
  const record = started ? input.records.find((item) => item.month === month) ?? null : null;
  const questionCount = input.questionCount(month);
  return {
    month,
    stage: stageFor(completeness, record, questionCount, input.hasActivity(month), started),
    record,
    completeness,
    questionCount,
    nextDate: latestExpectedDate(completeness),
  };
}

/**
 * The one month worth acting on, and what it needs.
 *
 * The last finished month leads. While it still waits for a statement, the month
 * before it may finally be ready: a card that closes on the 28th only covers a
 * month end a whole cycle later. Past those two, nothing older is ever nagged
 * about; a finished month someone opens on purpose can still be closed.
 */
export function monthlyCloseState(input: MonthlyCloseInput & { selectedMonth: string }): MonthlyCloseState {
  const { selectedMonth, today, firstActivityDate } = input;
  const todayMonth = isoDateOf(today).slice(0, 7);
  const latest = closeStateFor(addMonths(todayMonth, -1), input);
  if (latest.stage !== "wait" && latest.stage !== "closed") return latest;
  const nextDate = latest.stage === "wait"
    ? latest.nextDate
    : latestExpectedDate(monthCompleteness(input.accounts, input.members, todayMonth, today));

  const previousMonth = addMonths(todayMonth, -2);
  // A ledger that only reaches the tail of that month never held a full one.
  if (latest.stage === "wait" && firstActivityDate && firstActivityDate <= dayInMonth(previousMonth, 7)) {
    const previous = closeStateFor(previousMonth, input);
    if (previous.stage !== "wait" && previous.stage !== "closed") return previous;
  }

  if (selectedMonth < latest.month) {
    const selected = closeStateFor(selectedMonth, input);
    const closable = selected.completeness.complete && (selected.stage === "questions" || selected.stage === "read");
    if (closable) return selected;
    if (selected.stage === "closed") return { ...selected, nextDate };
  }
  return { ...latest, nextDate };
}

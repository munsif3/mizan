/** The fixed part of the taxonomy — shared by every household. */
export type FixedCategoryKey =
  | "housing"
  | "food"
  | "utilities"
  | "transport"
  | "health"
  | "dining"
  | "lifestyle"
  | "family_support"
  | "investments"
  | "uncategorized";

/** A user-defined category, keyed `custom:<id>` (see `settings.customCategories`). */
export type CustomCategoryKey = `custom:${string}`;

/** What money was spent on. Beneficiary is stored independently from purpose. */
export type CategoryKey = FixedCategoryKey | CustomCategoryKey;

/** Build the custom-category key for a custom-category id. */
export function customCategory(id: string): CustomCategoryKey {
  return `custom:${id}`;
}

/** The custom id inside a `custom:<id>` key, or null otherwise. */
export function customCategoryId(key: string): string | null {
  return key.startsWith("custom:") ? key.slice("custom:".length) : null;
}

/**
 * How a transaction moves money. `category` says what the money was *for*;
 * `kind` says what *kind* of movement it is, and drives spend/save-rate math.
 * `expense`, `gift_or_handout`, and `loan_payment` count as spend; the rest —
 * account hops, lending, repayments, investments, plain credits — do not.
 * See `SPEND_KINDS` / `isSpend` in src/domain/summary.ts.
 */
export type MovementKind =
  | "expense"
  | "gift_or_handout"
  | "loan_payment"
  | "internal_transfer"
  | "money_lent"
  | "repayment_received"
  | "investment_transfer"
  | "account_credit";

/** Recurring commitments are forecast spend, but retain whether they are an ordinary bill or debt repayment. */
export type FixedCostKind = Extract<MovementKind, "expense" | "loan_payment" | "investment_transfer">;

/** The default movement kind for a freshly imported/entered row, from its sign. */
export function defaultKind(direction: "debit" | "credit"): MovementKind {
  return direction === "credit" ? "account_credit" : "expense";
}

/** A person outside the household that money is lent to, repaid by, or gifted. */
export interface Counterparty {
  id: string;
  name: string;
}

/** A user-defined spending category, referenced by the key `custom:<id>`. */
export interface CustomCategory {
  id: string;
  label: string;
  /** hex colour */
  color: string;
  /**
   * A one-time undertaking, such as work on a house. What it costs is shown on its
   * own, set against any money given for it, and never judged against the promise.
   * A credit given for it carries this category too.
   */
  apart?: true;
}

export type MemberId = string;

/** Who consumed a spend, independently from its purpose and paying account. */
export type SpendBeneficiary =
  | { type: "household" }
  | { type: "member"; memberId: MemberId }
  | { type: "unassigned" };

/** Reserved owner/filter sentinels that a member id may never take. */
export const RESERVED_IDS = ["all", "joint"] as const;

type IncomeSchedule =
  | { frequency: "monthly" }
  | { frequency: "one_off"; month: string };

export type IncomeBudgetTreatment = "ordinary" | "protected";

export interface IncomePortion {
  id: string;
  label: string;
  /** Expected deposit (what hits the account), in `currency`. */
  amount: number;
  /** ISO 4217; empty means the household currency. */
  currency: string;
  taxRate: number;
  /** True when tax was already deducted before the deposit arrived. */
  taxWithheld: boolean;
  window: { startDay: number; endDay: number } | null;
  /** Monthly deposits recur; one-off deposits exist only in their scheduled month. */
  schedule: IncomeSchedule;
  /** Protected income counts toward savings but does not loosen the spending plan. */
  budgetTreatment: IncomeBudgetTreatment;
}

export interface Member {
  id: MemberId;
  name: string;
  /** hex colour; identifies this member throughout household views */
  color: string;
  portions: IncomePortion[];
  /** Effective-dated participation; absent on legacy data means active for all history. */
  lifecycle?: MemberLifecycle;
}

export interface MemberAwayPeriod {
  id: string;
  /** First excluded calendar date, inclusive. */
  from: string;
  /** First participating calendar date after the absence; empty means still away. */
  resumeOn?: string;
}

export interface MemberLifecycle {
  /** First participating calendar date, inclusive; empty means all recorded history. */
  activeFrom?: string;
  /** First permanently excluded calendar date, inclusive. */
  inactiveFrom?: string;
  inactiveReason?: "left" | "deceased";
  awayPeriods: MemberAwayPeriod[];
}

export interface IncomeReceipt {
  id: string;
  /** YYYY-MM */
  month: string;
  memberId: MemberId;
  portionId: string;
  /** Actual received, always in the household currency. */
  amount: number;
  /** Actual amount shown on the receiving statement, when it is foreign currency. */
  receivedAmount?: number;
  /** ISO 4217 currency of receivedAmount. */
  receivedCurrency?: string;
  /** Household-currency units used per receivedCurrency unit for this confirmation. */
  fxRate?: number;
  /** Legacy receipt whose native currency could not be repaired safely. */
  currencyReview?: boolean;
  date?: string;
  /** Statement-credit provenance only; income still resolves from `amount`. */
  transactionId?: string;
  /** Confirmation-time snapshots keep history stable when the source is edited later. */
  label?: string;
  taxRate?: number;
  taxWithheld?: boolean;
  budgetTreatment?: IncomeBudgetTreatment;
}

/** Who funds an account. Unknown funding is deliberately distinct from genuinely joint funding. */
export type AccountOwner = MemberId | "joint" | "unassigned";

/** How a registered account supplies the beneficiary for otherwise unresolved spend. */
type AccountBeneficiaryDefault = "owner" | "household" | "review";

/**
 * How often this account produces a statement, and so how long its coverage stays
 * current. Judging every account against a flat week made a monthly-statement
 * household permanently "behind" from day 8 of every month, which is a false
 * alarm the user can do nothing about. Never inferred from history (ADR #36).
 */
export interface AccountCadence {
  period: "weekly" | "monthly" | "manual";
  /** Day of month the statement closes; defaults to the confirmed coverage day. */
  dueDay?: number;
}

export interface Account {
  id: string;
  /** display label, e.g. "Everyday Visa", "Joint Savings" */
  label: string;
  /** ISO 4217 currency of the underlying bank account; defaults to household currency. */
  currency?: string;
  /** who funds transactions posted to this account for fronting/settlement */
  owner: AccountOwner;
  /** usual consumer for spend on this account; independent from who funds it */
  beneficiaryDefault: AccountBeneficiaryDefault;
  /** First date this account definition applies; empty means all recorded history. */
  activeFrom?: string;
  /** First date this account is archived and no longer eligible for new matching. */
  inactiveFrom?: string;
  /** Explicit evidence that this account has been reviewed through a date. */
  coverage?: AccountCoverage;
  /** Statement rhythm. Absent means monthly, the common case for a bank statement. */
  cadence?: AccountCadence;
  /** The usual statement closing day, constrained to the reliable 1–28 range. */
  statementDay?: number;
  /** Internal provenance so a later coverage confirmation does not replace a manual override. */
  statementDaySource?: "inferred" | "manual";
  /**
   * case-insensitive substrings matched against the account text detected in a
   * statement (card number fragment, bank name) or the statement file name;
   * imports matching any pattern land on this account
   */
  match: string[];
}

interface AccountCoverage {
  throughDate: string;
  confirmedAt: string;
  confirmedByUid: string;
  source: "statement" | "manual";
  /** Retained evidence used to infer a stable statement closing day. */
  confirmedDates?: string[];
}

export interface Split {
  /** parts that count as ours */
  mine: number;
  /** total parts the bill was divided into */
  of: number;
}

export interface Transaction {
  id: string;
  /** ISO date YYYY-MM-DD */
  date: string;
  description: string;
  /** positive household-currency value; recognizable FX rows are normalized from their explicit rate */
  amount: number;
  /** Purpose: what the money bought. */
  category: CategoryKey;
  /** Consumer: household, one member, or unresolved. */
  beneficiary: SpendBeneficiary;
  /** Present only when the concrete beneficiary was derived from the account policy. */
  beneficiarySource?: "account_default";
  /** A ledger-only override that merchant-wide rules must not replace. */
  classificationLocked?: boolean;
  /** Canonical account label shown in the ledger. */
  account: string;
  /** Stable registry link, so renaming an account also updates its existing rows. */
  accountId?: string;
  /** Statement-detected account text retained so later match rules can re-resolve the row. */
  rawAccount?: string;
  note: string;
  source: "imported" | "manual";
  /**
   * The raw bank-row sign: "debit" (money out) or "credit" (money in). Kept as
   * imported; `kind` — not `direction` — decides what counts as spend.
   */
  direction: "debit" | "credit";
  /**
   * What kind of money movement this is. Drives spend/save-rate math via
   * `isSpend` (src/domain/summary.ts). Defaults on migration from `direction`:
   * debit → "expense", credit → "account_credit".
   */
  kind: MovementKind;
  /** For money_lent / repayment_received / gift_or_handout: the other party. */
  counterpartyId?: string;
  /** Asset receiving an investment transfer or the investment portion of a mixed policy payment. */
  holdingId?: string;
  /** Scheduled commitment this posted transaction reconciles. */
  commitmentId?: string;
  /**
   * Explicit investment allocation inside an otherwise spend-like payment.
   * The remainder counts as spend. Used only when policy evidence supports a
   * mixed insurance/investment split.
   */
  investmentAmount?: number;
  /**
   * What this row moved in its cash pocket (`holdingId`), in the pocket's own
   * currency: positive in, negative out. Zero on a large withdrawal means the
   * household said it was simply spent. See `cashPockets.ts`.
   */
  pocketAmount?: number;
  /** The other transaction in a confirmed internal-transfer pair. */
  linkedTransferId?: string;
  /** Candidate counterparts explicitly rejected by the household. */
  rejectedTransferIds?: string[];
  split?: Split;
}

/**
 * Confirmed statement evidence that one household member funded part of a
 * shared expense paid from another member's account. The transfer rows remain
 * non-spend; this record only reallocates who fronted the linked expense for
 * settlement.
 */
export interface SharedContribution {
  id: string;
  allocations: SharedContributionAllocation[];
  transferDebitTransactionId: string;
  transferCreditTransactionId: string;
  contributorMemberId: MemberId;
  /** Household-currency amount proven by the matching transfer legs. */
  amount: number;
}

/** The proven contribution amount assigned to one partial loan-recovery debit. */
export interface SharedContributionAllocation {
  expenseTransactionId: string;
  amount: number;
}

/** A recorded member-to-member settlement. Undo is represented by an inverse record. */
export interface Settlement {
  id: string;
  householdId: string;
  /** YYYY-MM of the computed balance this payment settles. */
  month: string;
  fromMemberId: MemberId;
  toMemberId: MemberId;
  /** Positive for a payment; negative records append an undo of that payment. */
  amount: number;
  settledAt: string;
  settledByUid: string;
}

export interface FixedCost {
  id: string;
  label: string;
  amount: number;
  /** The bill comes to something different each time; `amount` is the usual figure. */
  varies?: true;
  /** Payment semantics, kept separate from the purpose/category. */
  kind: FixedCostKind;
  category: CategoryKey;
  beneficiary: SpendBeneficiary;
  /** first month this commitment applies, "YYYY-MM"; empty/undefined = all history */
  from?: string;
  /** last month this cost applies, "YYYY-MM" inclusive; empty/undefined = ongoing */
  until?: string;
  /** Contractual/hold total. Metadata only; never a second transaction. */
  totalAmount?: number;
  /** Case-insensitive merchant fragments used to reconcile posted installments. */
  merchantMatch?: string[];
  /** Asset receiving the investment portion of this commitment. */
  holdingId?: string;
  /** Per-installment investment allocation for a mixed policy payment. */
  investmentAmount?: number;
}

export type AssetType =
  | "cash"
  | "fixed_deposit"
  | "property"
  | "shares"
  | "managed_fund"
  | "insurance_policy"
  | "retirement"
  | "gold"
  | "other";

export type AssetStatus = "active" | "matured" | "closed";

interface AssetValuation {
  id: string;
  /** ISO date YYYY-MM-DD. */
  date: string;
  /** Market/statement value in the holding's native currency. */
  amount: number;
  note?: string;
}

export interface AssetHolding {
  id: string;
  label: string;
  type: AssetType;
  currency: string;
  owner: AccountOwner;
  institution?: string;
  linkedAccountId?: string;
  openedOn?: string;
  maturityOn?: string;
  status: AssetStatus;
  valuations: AssetValuation[];
}

/** A household judgment about the real-life value received from a cost. */
export type LifeValue = "essential" | "worthwhile" | "questionable";

/** The practical friction expected when changing a cost. */
export type ChangeEffort = "easy" | "moderate" | "hard";

/** The household's chosen response to an efficiency opportunity. */
export type EfficiencyAction = "keep" | "reduce" | "replace" | "stop";

/** A stable, beneficiary-aware subject used by the deterministic opportunity engine. */
export type EfficiencySubject =
  | {
      type: "merchant";
      merchantKey: string;
      category: CategoryKey;
      beneficiary: SpendBeneficiary;
    }
  | {
      type: "category";
      category: CategoryKey;
      beneficiary: SpendBeneficiary;
    }
  | {
      type: "fixed_cost";
      fixedCostId: string;
      category: CategoryKey;
      beneficiary: SpendBeneficiary;
    };

export type EfficiencyPlanState = "watching" | "planned" | "verified" | "closed";
export type EfficiencyOutcomeResult = "achieved" | "partial" | "not_achieved";

/** The evidence snapshot retained when a household makes a decision. */
interface EfficiencyBaseline {
  months: string[];
  monthlyAmount: number;
  measurementScope: "merchant" | "category" | "fixed_cost";
}

/** A confirmed counterfactual outcome. It never changes ledger savings. */
interface EfficiencyOutcome {
  month: string;
  observedMonthlyReduction: number;
  result: EfficiencyOutcomeResult;
  confirmedAt: string;
  dataComplete: true;
  substitutionWarning: boolean;
}

/** A household-shared decision; recommendations themselves remain derived. */
export interface EfficiencyPlan {
  id: string;
  fingerprint: string;
  subject: EfficiencySubject;
  subjectLabel: string;
  value: LifeValue;
  action: EfficiencyAction;
  effort: ChangeEffort;
  state: EfficiencyPlanState;
  baseline: EfficiencyBaseline;
  targetMonthlySavings: number;
  targetMonth?: string;
  revisitAfterMonth?: string;
  createdAt: string;
  updatedAt: string;
  outcome?: EfficiencyOutcome;
  closedReason?: "subject_removed" | "subject_inactive";
}

type EfficiencyOpportunityKind =
  | "recurring_value_check"
  | "questionable_recurring"
  | "recurring_price_increase"
  | "category_above_baseline"
  | "commitment_ending"
  | "verification_due";

type EfficiencyConfidence = "high" | "medium";

/** A deterministic, display-ready opportunity derived from current AppData. */
export interface EfficiencyOpportunity {
  fingerprint: string;
  kind: EfficiencyOpportunityKind;
  subject: EfficiencySubject;
  subjectLabel: string;
  confidence: EfficiencyConfidence;
  evidenceMonths: string[];
  currentMonthlyCost: number;
  baselineMonthlyCost: number;
  estimatedMonthlySavings: number;
  estimatedAnnualSavings: number;
  saveRatePoints: number;
  targetGapCoverage: number;
  score: number;
  suggestedAction: EfficiencyAction;
  evidence: string[];
  planId?: string;
  observedMonthlyReduction?: number;
  substitutionWarning?: boolean;
}

/**
 * How a bank's CSV export maps onto transactions. Persisted per header
 * signature in `HouseholdSettings.csvPresets` so a repeat import auto-fills.
 */
export interface CsvMapping {
  hasHeader: boolean;
  dateColumn: number;
  dateOrder: "dmy" | "mdy" | "ymd";
  descriptionColumn: number;
  amountMode: "single" | "debit_credit";
  /** single mode: the one signed/unsigned amount column */
  amountColumn?: number;
  /** single mode: how the sign encodes debit vs credit */
  signConvention?: "negative_is_credit" | "positive_is_credit" | "all_debits";
  /** debit_credit mode: separate columns */
  debitColumn?: number;
  creditColumn?: number;
  /** optional per-row account column; else accountLabel is used for every row */
  accountColumn?: number;
  accountLabel?: string;
}

interface HouseholdSettings {
  members: Member[];
  /** percent of income the household aims to save each month */
  targetSaveRate: number;
  /** ISO 4217 currency code, e.g. "USD"; empty until onboarding sets it */
  currency: string;
  /** BCP 47 locale for number formatting, e.g. "en-US"; empty = runtime default */
  locale: string;
  /** Household-currency units per one unit of foreign currency. */
  fxRates: Record<string, number>;
  /** saved CSV column mappings, keyed by the file's header signature */
  csvPresets: Record<string, CsvMapping>;
  /** people money is lent to / repaid by / gifted to */
  counterparties: Counterparty[];
  /** user-defined spending categories, referenced by `custom:<id>` keys */
  customCategories: CustomCategory[];
  /** Whether Balance shows who owes whom. The record itself always stays in The Books. */
  showSettlementOnBalance: boolean;
}

/**
 * What Mizan does with a recognized merchant: which purpose, beneficiary,
 * movement kind, and (for lending/gifts) which counterparty. Set once by
 * classifying a merchant; applied to every unlocked past and future occurrence.
 */
export interface MerchantRule {
  category: CategoryKey;
  /** A concrete override, or a policy that resolves separately for each row's account. */
  beneficiary: SpendBeneficiary | { type: "account_default" };
  kind: MovementKind;
  counterpartyId?: string;
  holdingId?: string;
}

export type MerchantRules = Record<string, MerchantRule>;

export const MONTHLY_CLOSE_STEP_IDS = ["catch-up", "sort", "read", "decide"] as const;
export type MonthlyCloseStep = (typeof MONTHLY_CLOSE_STEP_IDS)[number];

/** A per-user answer record for one finished calendar month. Progress is resumable. */
export interface MonthlyClose {
  id: string;
  householdId: string;
  uid: string;
  /** The month being closed, "YYYY-MM". */
  month: string;
  /** Empty until all four steps have been answered. */
  closedAt: string;
  stepsCompleted: MonthlyCloseStep[];
  sortedCount: number;
  committedPlanId?: string;
}

export interface AppData {
  schemaVersion: 20;
  transactions: Transaction[];
  sharedContributions: SharedContribution[];
  settlements: Settlement[];
  merchantRules: MerchantRules;
  accounts: Account[];
  fixedCosts: FixedCost[];
  assetHoldings: AssetHolding[];
  incomeReceipts: IncomeReceipt[];
  efficiencyPlans: EfficiencyPlan[];
  settings: HouseholdSettings;
}

export function uid(prefix = "id"): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36).slice(-5)}`;
}

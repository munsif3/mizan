import type {
  Account,
  AssetHolding,
  Counterparty,
  CsvMapping,
  CustomCategory,
  EfficiencyPlan,
  FixedCost,
  IncomeReceipt,
  Member,
  MerchantRule,
  SharedContribution,
  Settlement,
  Transaction,
} from "../domain/types";

export const CLOUD_HOUSEHOLD_SCHEMA_VERSION = 13;
export const CLOUD_SNAPSHOT_MANIFEST_VERSION = 1;

type HouseholdRole = "owner" | "member";

interface HouseholdMemberAccess {
  role: HouseholdRole;
  displayName: string;
  email: string;
  joinedAt: string;
  /** Optional link to the financial profile this signed-in user represents. */
  memberId?: string;
}

export interface HouseholdMeta {
  id: string;
  name: string;
  ownerUid: string;
  membersByUid: Record<string, HouseholdMemberAccess>;
  inviteCode: string;
  createdAt: string;
  updatedAt: string;
}

export interface CloudSettings {
  schemaVersion: typeof CLOUD_HOUSEHOLD_SCHEMA_VERSION;
  targetSaveRate: number;
  currency: string;
  locale: string;
  fxRates: Record<string, number>;
  /** Absent before cloud v13. */
  showSettlementOnBalance?: boolean;
  updatedAt: string;
  updatedBy: string;
}

export interface CloudMerchantRule {
  key: string;
  rule: MerchantRule;
  updatedAt: string;
  updatedBy: string;
}

export interface CloudCsvPreset {
  signature: string;
  mapping: CsvMapping;
  updatedAt: string;
  updatedBy: string;
}

export interface CloudCollections {
  settings: CloudSettings | null;
  transactions: Transaction[];
  sharedContributions: SharedContribution[];
  settlements: Settlement[];
  accounts: Account[];
  fixedCosts: FixedCost[];
  assetHoldings: AssetHolding[];
  incomeReceipts: IncomeReceipt[];
  efficiencyPlans: EfficiencyPlan[];
  members: Member[];
  customCategories: CustomCategory[];
  counterparties: Counterparty[];
  merchantRules: CloudMerchantRule[];
  csvPresets: CloudCsvPreset[];
}

/** One save: the documents it wrote or deleted, as `collection/id`. */
export interface CloudChange {
  from: string;
  to: string;
  docs: string[];
}

export interface CloudSnapshotManifest {
  schemaVersion: typeof CLOUD_SNAPSHOT_MANIFEST_VERSION;
  activeRevision: string;
  /** Unique compare-and-swap identity; timestamps are informational only. */
  versionToken: string;
  /** Recent saves, oldest first, so a device can fetch only what it missed. */
  changes?: CloudChange[];
  updatedAt: string;
  updatedBy: string;
}

export interface UserHouseholdLink {
  householdId: string;
  name: string;
  role: HouseholdRole;
  joinedAt: string;
  updatedAt: string;
}

export type ThemePreference = "light" | "dark";

export interface UserProfile {
  activeHouseholdId: string;
  privacy: boolean;
  theme?: ThemePreference;
  lastView: string;
  lastMonth: string;
  categoryFilter: string;
  beneficiaryFilter?: string;
  payerFilter?: string;
  updatedAt: string;
}

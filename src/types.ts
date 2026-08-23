import type { Temporal } from "temporal-polyfill";

export interface Vest {
  date: Temporal.PlainDate;
  shares: number;
  fmvPerShare: number;
}

export interface Grant {
  id: string;
  awardDate: Temporal.PlainDate;
  symbol: string;
  vests: Vest[];
}

export interface WorkInterval {
  start: Temporal.PlainDate;
  /** Inclusive end date. */
  end: Temporal.PlainDate;
  /** Physical work state, independent of any special tax-sourcing rule. */
  location: string; // ISO 3166-2 subdivision, e.g. "US-NY"
}

/** An additional state that treats work during an interval as state-sourced. */
export interface TaxSourcingInterval {
  start: Temporal.PlainDate;
  /** Inclusive end date. */
  end: Temporal.PlainDate;
  state: string;
}

/** A period when no work was performed (holiday, vacation, sick, leave, etc.). */
export interface NonWorkingInterval {
  start: Temporal.PlainDate;
  /** Inclusive end date. */
  end: Temporal.PlainDate;
  category: string; // e.g. "holiday", "vacation", "sick", "leave"
}

// ── Optional physical-worksite reporting ───────────────────────────

/** A physical place where work may be performed. */
export interface Worksite {
  id: string;
  address: string;
  state: string;
  /** When present, this is the default worksite for its state during this interval. */
  defaultStart?: Temporal.PlainDate;
  /** Inclusive end of the default interval. */
  defaultEnd?: Temporal.PlainDate;
}

/** An explicit exception to the default worksite for one date. */
export interface WorkOnSiteDay {
  date: Temporal.PlainDate;
  siteId: string;
}

export interface WorksiteReportLocation {
  address: string;
  state?: string;
  days: number;
}

export interface WorksiteReport {
  year: number;
  totalEmploymentDays: number;
  nonWorkingDays: number;
  nonWorkingDaysByCategory: Record<string, number>;
  workingDays: number;
  homeDays: number;
  /** Exact only when every working day has a resolved physical worksite. */
  homeDaysExact: boolean;
  unclassifiedDays: number;
  locations: WorksiteReportLocation[];
}

// ── ESPP types ──────────────────────────────────────────────────────

/** A single ESPP purchase lot acquired at the end of an offering period. */
export interface EsppPurchase {
  id: string;
  symbol: string;
  /** Start of the offering period (the "grant date" for allocation purposes). */
  offeringStartDate: Temporal.PlainDate;
  /** Fair market value per share on the offering start / grant date. */
  fmvPerShareAtGrant: number;
  /** Date shares were purchased (end of offering period). */
  purchaseDate: Temporal.PlainDate;
  /** Price per share the employee actually paid (discounted). */
  purchasePricePerShare: number;
  /** Fair market value per share on the purchase date. */
  fmvPerShareAtPurchase: number;
  /** Total shares purchased. */
  shares: number;
}

export type EsppDispositionType = "QUALIFIED" | "DISQUALIFIED";

/**
 * A sale of ESPP shares. This is the taxable event.
 */
export interface EsppSale {
  /** Which purchase lot these shares came from. */
  purchaseId: string;
  saleDate: Temporal.PlainDate;
  salePricePerShare: number;
  shares: number;
  /** Schwab disposition label, preserved for auditability. */
  dispositionType: EsppDispositionType;
}

/** Result of allocating a single ESPP sale across work locations. */
export interface EsppSaleAllocation {
  purchaseId: string;
  saleDate: Temporal.PlainDate;
  shares: number;
  /** Schwab disposition label, preserved for auditability. */
  dispositionType: EsppDispositionType;
  /**
   * The New York compensation component for a statutory-option/ESPP sale.
   *
   * QUALIFIED: lesser of actual gain and grant-date discount.
   * DISQUALIFIED: lesser of actual gain and purchase-date discount.
   */
  ordinaryIncome: number;
  /** Discount per share: FMV at purchase − purchase price. */
  discountPerShare: number;
  /**
   * Working-day counts during the offering period, by claiming state.
   *
   * A single day may appear in multiple state buckets (domicile, statutory
   * residence, and/or non-resident sourcing state), so values may sum to
   * more than totalDays.
   */
  daysByLocation: Record<string, number>;
  /** Total working days in the offering period (offering start → purchase date, inclusive). */
  totalDays: number;
  fractionByLocation: Record<string, number>;

  /**
   * Ordinary income split by filing status (see VestAllocation for details).
   *
   * For a single allocation, resident status is determined at one point
   * in time (the sale date), so each state appears in exactly one map.
   */
  residentOrdinaryIncomeByState: Record<string, number>;
  nonresidentOrdinaryIncomeByState: Record<string, number>;
}

/**
 * Calendar-year working-day allocation for salary sourcing.
 *
 * Per 20 NYCRR §132.18(a), salary is allocated to a state based on:
 *   state salary = total compensation × (state working days / total working days)
 * where non-working days (weekends, holidays, vacation, sick, leave) are
 * excluded from both numerator and denominator.
 *
 * Days are split by filing status:
 * - Resident days: the taxpayer was domiciled or statutory-resident in the
 *   state on that date (files as resident — worldwide income taxed)
 * - Nonresident days: physical states from `work-location.csv`, plus any
 *   additional claims in `tax-sourcing.csv`, source the day to states where
 *   the taxpayer was not a resident (files as nonresident — sourced income only)
 *
 * A single day may be claimed by multiple states, so the sum of all
 * states' days may exceed totalDays.
 */
export interface SalaryAllocation {
  year: number;
  totalDays: number;
  residentDaysByState: Record<string, number>;
  nonresidentDaysByState: Record<string, number>;
  /**
   * Cross-state source days for OSTC calculations.
   *
   * `crossStateSourceDays[residentState][nonresidentState]` = number of
   * days sourced to `nonresidentState` while the taxpayer was a resident of
   * `residentState`.
   *
   * This tells you: "while I was a resident of CA, I worked N days in NY
   * as a nonresident" → (N / totalDays) × wages is the OSTC-eligible
   * salary amount on the CA return for taxes paid to NY.
   */
  crossStateSourceDays: Record<string, Record<string, number>>;
}

// ── State tax rules ─────────────────────────────────────────────────

/**
 * A reporting event records that a state had taxable income reported in a
 * given year (e.g. a W-2 or 1099 was filed listing that state).
 */
export interface ReportingEvent {
  year: number;
  /** ISO 3166-2 subdivision, e.g. "US-NY". */
  state: string;
}

/**
 * A period of domicile in a state.
 *
 * The taxpayer is treated as a resident of this state for the duration of
 * the interval. All income earned during this period — regardless of where
 * the work was physically performed — is taxable by this state.
 */
export interface DomicileInterval {
  start: Temporal.PlainDate;
  /** Inclusive end date. */
  end: Temporal.PlainDate;
  /** ISO 3166-2 subdivision, e.g. "US-NY". */
  state: string;
}

/**
 * Statutory residence triggered for a full tax year.
 *
 * If a state's statutory-residence test is met (e.g. 183-day + permanent
 * place of abode), all income for that year is taxable by this state,
 * regardless of sourcing.
 */
export interface StatutoryResidence {
  year: number;
  /** ISO 3166-2 subdivision, e.g. "US-NY". */
  state: string;
}

// ── Inputs & outputs ────────────────────────────────────────────────

export interface InputData {
  grants: Grant[];
  esppPurchases?: EsppPurchase[];
  esppSales?: EsppSale[];
  workIntervals: WorkInterval[];
  /** Additional legal source-state claims; physical location remains a source by default. */
  taxSourcingIntervals?: TaxSourcingInterval[];
  /** Days off (holidays, vacation, sick, leave). Weekdays in these intervals are excluded from both numerator and denominator. */
  nonWorkingIntervals: NonWorkingInterval[];
  /** Per-year reporting events — states where income was reported on a W-2 or 1099. */
  reportingEvents: ReportingEvent[];
  /** Periods of domicile in each state. */
  domicileIntervals: DomicileInterval[];
  /** States where statutory residence was triggered for a full year. */
  statutoryResidences: StatutoryResidence[];
  /** Defined only when optional work-site.csv is present. */
  worksites?: ReadonlyMap<string, Worksite>;
  /** Explicit on-site exceptions; meaningful only when worksites is defined. */
  workOnSiteDays?: WorkOnSiteDay[];
}

export type FileMap = ReadonlyMap<string, string>;

export interface BrokerageResult {
  grants: Grant[];
  esppPurchases?: EsppPurchase[];
  esppSales?: EsppSale[];
}

export interface Brokerage {
  canImport(files: FileMap): boolean;
  import(files: FileMap): BrokerageResult;
}

export interface VestAllocation {
  grantId: string;
  vestDate: Temporal.PlainDate;
  shares: number;
  fmvPerShare: number;
  income: number;
  /**
   * Working-day counts by claiming state. A single day may appear in
   * multiple state buckets, so values may sum to more than totalDays.
   */
  daysByLocation: Record<string, number>;
  totalDays: number;
  fractionByLocation: Record<string, number>;

  /**
   * Income split by filing status.
   *
   * A state is "resident" if the taxpayer was domiciled there or had
   * statutory residence at the vest date (the income recognition date).
   * All other claiming states are "nonresident" (state-sourced income).
   *
   * For a single allocation, resident status is determined at one point
   * in time (the vest date), so each state appears in exactly one map.
   *
   * This distinction is needed because:
   * - Resident states tax worldwide income → file as resident
   * - Nonresident source states tax only sourced income → file as nonresident
   * - The resident state's other-state tax credit (OSTC) is based on the
   *   nonresident income amount
   */
  residentIncomeByState: Record<string, number>;
  nonresidentIncomeByState: Record<string, number>;
}

export interface TaxYearSummary {
  taxYear: number;
  vestAllocations: VestAllocation[];
  esppSaleAllocations: EsppSaleAllocation[];
  totalShares: number;
  totalIncome: number;

  /**
   * Aggregated income split by filing status across all vests and ESPP sales.
   *
   * A state may appear in both maps when residency status changes
   * mid-year (e.g. move out of NY in March, vest in February as NY
   * resident, vest in June as NY nonresident source).
   *
   * - totalResidentIncomeByState: income claimed because of domicile /
   *   statutory residence at the recognition date (file as resident)
   * - totalNonresidentIncomeByState: income claimed via physical work location
   *   or an additional tax-sourcing rule (file as nonresident; use this amount
   *   for OSTC on the resident return)
   */
  totalResidentIncomeByState: Record<string, number>;
  totalNonresidentIncomeByState: Record<string, number>;
}

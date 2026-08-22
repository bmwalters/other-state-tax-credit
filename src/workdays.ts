import { Temporal } from "temporal-polyfill";
import type { NonWorkingInterval, TaxSourcingInterval, WorkInterval } from "./types.ts";
import type { StateRulesConfig } from "./state-rules.ts";
import { resolveClaimingStates } from "./state-rules.ts";

/**
 * Signature for a function that resolves which states claim a working
 * day's income given the date, nonresident tax-sourcing states, and state rules.
 *
 * Two implementations are provided by state-rules.ts:
 * - {@link resolveClaimingStates} — includes domicile + statutory
 *   residence per day (correct for salary, which is earned day-by-day)
 * - {@link resolveNonresidentSourceStates} — nonresident source states only,
 *   for equity nonresident sourcing (resident claims applied separately
 *   at the recognition date)
 */
export type DayResolver = (
  date: Temporal.PlainDate,
  sourceStates: ReadonlySet<string>,
  config: StateRulesConfig,
) => string[];

/**
 * Returns true if the given date is a weekday (Mon–Fri).
 * Temporal.PlainDate.dayOfWeek: 1=Mon … 7=Sun.
 */
export function isWeekday(date: Temporal.PlainDate): boolean {
  return date.dayOfWeek <= 5;
}

/**
 * Build a Set of ISO date strings for all weekdays inside the given
 * non-working intervals that fall within [windowStart, windowEnd] (inclusive).
 */
export function buildNonWorkingSet(
  nonWorkingIntervals: NonWorkingInterval[],
  windowStart: Temporal.PlainDate,
  windowEnd: Temporal.PlainDate,
): Set<string> {
  const set = new Set<string>();
  for (const nw of nonWorkingIntervals) {
    const start = Temporal.PlainDate.compare(nw.start, windowStart) > 0 ? nw.start : windowStart;
    const end = Temporal.PlainDate.compare(nw.end, windowEnd) < 0 ? nw.end : windowEnd;
    if (Temporal.PlainDate.compare(start, end) > 0) continue;

    let cursor = start;
    while (Temporal.PlainDate.compare(cursor, end) <= 0) {
      if (isWeekday(cursor)) {
        set.add(cursor.toString());
      }
      cursor = cursor.add({ days: 1 });
    }
  }
  return set;
}

export interface WorkingDayAllocation {
  /**
   * Working days per claiming state within the allocation window.
   *
   * A single day may be claimed by multiple states (domicile, statutory
   * residence, non-resident sourcing), so the sum of values may exceed
   * totalWorkingDays.
   */
  daysByLocation: Record<string, number>;
  /** Total working days in the allocation window (the denominator). */
  totalWorkingDays: number;
}

/**
 * Build a map of date → physical work state for every working day in
 * the allocation window [start, end] (inclusive).
 *
 * Throws on overlapping work intervals.
 */
export function buildDayLocationMap(
  start: Temporal.PlainDate,
  end: Temporal.PlainDate,
  workIntervals: WorkInterval[],
  nonWorkingDays: Set<string>,
): Map<string, string> {
  const sorted = [...workIntervals]
    .filter((wi) => {
      return (
        Temporal.PlainDate.compare(wi.start, end) <= 0 &&
        Temporal.PlainDate.compare(wi.end, start) >= 0
      );
    })
    .sort((a, b) => Temporal.PlainDate.compare(a.start, b.start));

  const dayLocation = new Map<string, string>();

  for (const wi of sorted) {
    const overlapStart = Temporal.PlainDate.compare(wi.start, start) > 0 ? wi.start : start;
    const overlapEnd = Temporal.PlainDate.compare(wi.end, end) < 0 ? wi.end : end;

    let cursor = overlapStart;
    while (Temporal.PlainDate.compare(cursor, overlapEnd) <= 0) {
      if (isWeekday(cursor) && !nonWorkingDays.has(cursor.toString())) {
        const key = cursor.toString();
        if (dayLocation.has(key)) {
          throw new Error(
            `Overlapping work intervals: ${key} is claimed by both "${dayLocation.get(key)}" and "${wi.location}"`,
          );
        }
        dayLocation.set(key, wi.location);
      }
      cursor = cursor.add({ days: 1 });
    }
  }

  return dayLocation;
}

/**
 * Build the source-state set for each working day. Physical location is a
 * source by default; tax-sourcing.csv contributes additional, independently
 * claiming states. Overlaps across different source states are intentional.
 */
export function buildDaySourceStatesMap(
  start: Temporal.PlainDate,
  end: Temporal.PlainDate,
  workIntervals: WorkInterval[],
  taxSourcingIntervals: TaxSourcingInterval[],
  nonWorkingDays: Set<string>,
): Map<string, ReadonlySet<string>> {
  const physicalStates = buildDayLocationMap(start, end, workIntervals, nonWorkingDays);
  const sourceStates = new Map<string, Set<string>>();
  for (const [date, physicalState] of physicalStates) {
    sourceStates.set(date, new Set([physicalState]));
  }

  for (const interval of taxSourcingIntervals) {
    const overlapStart =
      Temporal.PlainDate.compare(interval.start, start) > 0 ? interval.start : start;
    const overlapEnd = Temporal.PlainDate.compare(interval.end, end) < 0 ? interval.end : end;
    if (Temporal.PlainDate.compare(overlapStart, overlapEnd) > 0) continue;

    let date = overlapStart;
    while (Temporal.PlainDate.compare(date, overlapEnd) <= 0) {
      const key = date.toString();
      if (isWeekday(date) && !nonWorkingDays.has(key)) {
        const states = sourceStates.get(key) ?? new Set<string>();
        states.add(interval.state);
        sourceStates.set(key, states);
      }
      date = date.add({ days: 1 });
    }
  }
  return sourceStates;
}

/**
 * Validate work intervals and count working days per claiming state
 * within the inclusive allocation window [start, end].
 *
 * Each day is resolved through the provided {@link DayResolver} to
 * determine which states claim that day's income. A single day may
 * appear in multiple state buckets.
 *
 * The default resolver ({@link resolveClaimingStates}) includes
 * domicile and statutory residence per day — appropriate for salary.
 * For equity income, pass {@link resolveNonresidentSourceStates} to
 * get nonresident-source-only counts, then apply the resident override
 * at the recognition date via {@link getResidentStates}.
 *
 * Throws on overlapping work intervals.
 */
export function countWorkingDaysByLocation(
  start: Temporal.PlainDate,
  end: Temporal.PlainDate,
  workIntervals: WorkInterval[],
  nonWorkingIntervals: NonWorkingInterval[],
  stateRulesConfig: StateRulesConfig,
  resolveDay: DayResolver = resolveClaimingStates,
  taxSourcingIntervals: TaxSourcingInterval[] = [],
): WorkingDayAllocation {
  const nonWorkingDays = buildNonWorkingSet(nonWorkingIntervals, start, end);
  const daySourceStates = buildDaySourceStatesMap(
    start,
    end,
    workIntervals,
    taxSourcingIntervals,
    nonWorkingDays,
  );

  const daysByLocation: Record<string, number> = {};
  let totalWorkingDays = 0;

  let cursor = start;
  while (Temporal.PlainDate.compare(cursor, end) <= 0) {
    const key = cursor.toString();
    if (isWeekday(cursor) && !nonWorkingDays.has(key)) {
      totalWorkingDays++;
      const claimingStates = resolveDay(
        cursor,
        daySourceStates.get(key) ?? new Set(),
        stateRulesConfig,
      );
      for (const state of claimingStates) {
        daysByLocation[state] = (daysByLocation[state] ?? 0) + 1;
      }
    }
    cursor = cursor.add({ days: 1 });
  }

  return { daysByLocation, totalWorkingDays };
}

import { Temporal } from "temporal-polyfill";
import type { InputData, Worksite, WorksiteReport, WorksiteReportLocation } from "./types.ts";
import { buildDayLocationMap, buildNonWorkingSet, isWeekday } from "./workdays.ts";

function covers(site: Worksite, date: Temporal.PlainDate): boolean {
  return Boolean(
    site.defaultStart &&
    site.defaultEnd &&
    Temporal.PlainDate.compare(date, site.defaultStart) >= 0 &&
    Temporal.PlainDate.compare(date, site.defaultEnd) <= 0,
  );
}

/**
 * Build the optional physical-worksite report used to answer AU-262.55.
 * No site file means no report: tax allocation remains independently usable.
 */
export function computeWorksiteReports(input: InputData): WorksiteReport[] {
  if (!input.worksites) return [];
  if (input.workIntervals.length === 0) return [];

  let minYear = Infinity;
  let maxYear = -Infinity;
  let latestWorkDate = input.workIntervals[0].end;
  for (const interval of input.workIntervals) {
    minYear = Math.min(minYear, interval.start.year);
    maxYear = Math.max(maxYear, interval.end.year);
    if (Temporal.PlainDate.compare(interval.end, latestWorkDate) > 0) {
      latestWorkDate = interval.end;
    }
  }

  const workOnSiteDays = (input.workOnSiteDays ?? []).filter(
    (day) => day.date.year >= minYear && Temporal.PlainDate.compare(day.date, latestWorkDate) <= 0,
  );
  const onSiteByDate = new Map(workOnSiteDays.map((day) => [day.date.toString(), day.siteId]));
  const reports: WorksiteReport[] = [];

  for (let year = minYear; year <= maxYear; year++) {
    const start = Temporal.PlainDate.from({ year, month: 1, day: 1 });
    const end = Temporal.PlainDate.from({ year, month: 12, day: 31 });
    const nonWorkingDays = buildNonWorkingSet(input.nonWorkingIntervals, start, end);
    const physicalStates = buildDayLocationMap(start, end, input.workIntervals, nonWorkingDays);

    for (const day of workOnSiteDays.filter((item) => item.date.year === year)) {
      const key = day.date.toString();
      if (!isWeekday(day.date) || nonWorkingDays.has(key)) {
        throw new Error(`work-on-site.csv: ${key} is not a working day`);
      }
      const physicalState = physicalStates.get(key);
      if (!physicalState) {
        throw new Error(`work-on-site.csv: ${key} is not covered by work-location.csv`);
      }
      const site = input.worksites.get(day.siteId)!;
      if (site.state !== physicalState) {
        throw new Error(
          `work-on-site.csv: ${key} resolves to ${site.state}, but work-location.csv says ${physicalState}`,
        );
      }
    }

    const locations = new Map<string, WorksiteReportLocation>();
    let totalEmploymentDays = 0;
    let weekendDays = 0;
    let unclassifiedDays = 0;
    let homeDays = 0;

    let date = start;
    while (Temporal.PlainDate.compare(date, end) <= 0) {
      totalEmploymentDays++;
      const key = date.toString();
      if (!isWeekday(date)) {
        weekendDays++;
      } else if (!nonWorkingDays.has(key)) {
        const physicalState = physicalStates.get(key);
        const onSiteId = onSiteByDate.get(key);
        let site: Worksite | undefined;
        let isHome = false;

        if (onSiteId) {
          site = input.worksites.get(onSiteId);
        } else if (physicalState) {
          const defaults = [...input.worksites.values()].filter(
            (candidate) => candidate.state === physicalState && covers(candidate, date),
          );
          if (defaults.length > 1) {
            throw new Error(
              `work-site.csv: multiple default sites resolve ${key} in ${physicalState}`,
            );
          }
          site = defaults[0];
          isHome = site !== undefined;
        }

        if (!site) {
          unclassifiedDays++;
        } else {
          if (isHome) homeDays++;
          const rowKey = JSON.stringify([site.address, site.state]);
          const row = locations.get(rowKey);
          if (row) {
            row.days++;
          } else {
            locations.set(rowKey, { address: site.address, state: site.state, days: 1 });
          }
        }
      }
      date = date.add({ days: 1 });
    }

    const nonWorkingDaysCount = weekendDays + nonWorkingDays.size;
    const nonWorkingDatesByCategory = new Map<string, Set<string>>();
    for (const interval of input.nonWorkingIntervals) {
      const categoryDays = nonWorkingDatesByCategory.get(interval.category) ?? new Set<string>();
      nonWorkingDatesByCategory.set(interval.category, categoryDays);
      const intervalStart =
        Temporal.PlainDate.compare(interval.start, start) > 0 ? interval.start : start;
      const intervalEnd = Temporal.PlainDate.compare(interval.end, end) < 0 ? interval.end : end;
      let day = intervalStart;
      while (Temporal.PlainDate.compare(day, intervalEnd) <= 0) {
        if (isWeekday(day)) categoryDays.add(day.toString());
        day = day.add({ days: 1 });
      }
    }
    const nonWorkingDaysByCategory: Record<string, number> = { weekend: weekendDays };
    for (const [category, dates] of nonWorkingDatesByCategory) {
      nonWorkingDaysByCategory[category] = (nonWorkingDaysByCategory[category] ?? 0) + dates.size;
    }
    const reportLocations = [...locations.values()].toSorted(
      (a, b) => (a.state ?? "").localeCompare(b.state ?? "") || a.address.localeCompare(b.address),
    );
    if (unclassifiedDays > 0) {
      reportLocations.push({ address: "Unspecified", days: unclassifiedDays });
    }
    reports.push({
      year,
      totalEmploymentDays,
      nonWorkingDays: nonWorkingDaysCount,
      nonWorkingDaysByCategory,
      workingDays: totalEmploymentDays - nonWorkingDaysCount,
      homeDays,
      homeDaysExact: unclassifiedDays === 0,
      unclassifiedDays,
      locations: reportLocations,
    });
  }

  return reports;
}

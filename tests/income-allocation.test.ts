import { describe, expect, it } from "vitest";
import { Temporal } from "temporal-polyfill";
import { computeWorksiteReports } from "../src/income-allocation.ts";
import type { InputData, Worksite } from "../src/types.ts";

function pd(value: string) {
  return Temporal.PlainDate.from(value);
}

function input(worksites?: ReadonlyMap<string, Worksite>): InputData {
  return {
    grants: [],
    workIntervals: [{ start: pd("2024-01-01"), end: pd("2024-12-31"), location: "US-TX" }],
    nonWorkingIntervals: [],
    reportingEvents: [],
    domicileIntervals: [{ start: pd("2024-01-01"), end: pd("2024-12-31"), state: "US-TX" }],
    statutoryResidences: [],
    worksites,
    workOnSiteDays: [],
  };
}

const sites = new Map<string, Worksite>([
  [
    "austin-home",
    {
      id: "austin-home",
      address: "100 Main St, Austin, TX 78701",
      state: "US-TX",
      defaultStart: pd("2024-01-01"),
      defaultEnd: pd("2024-12-31"),
    },
  ],
  [
    "austin-office",
    {
      id: "austin-office",
      address: "200 Congress Ave, Austin, TX 78701",
      state: "US-TX",
    },
  ],
]);

describe("computeWorksiteReports", () => {
  it("returns no report when work-site.csv data is absent", () => {
    expect(computeWorksiteReports(input())).toEqual([]);
  });

  it("uses exact on-site dates and defaults all other working days to home", () => {
    const data = input(sites);
    data.workOnSiteDays = [{ date: pd("2024-01-02"), siteId: "austin-office" }];

    const report = computeWorksiteReports(data)[0];
    expect(report).toMatchObject({
      totalEmploymentDays: 366,
      nonWorkingDays: 104,
      workingDays: 262,
      homeDays: 261,
      homeDaysExact: true,
      unclassifiedDays: 0,
    });
    expect(report.locations).toEqual([
      { address: "100 Main St, Austin, TX 78701", state: "US-TX", days: 261 },
      { address: "200 Congress Ave, Austin, TX 78701", state: "US-TX", days: 1 },
    ]);
  });

  it("ignores on-site dates after the latest modeled work-location date", () => {
    const data = input(sites);
    data.workIntervals = [{ start: pd("2024-01-01"), end: pd("2024-06-30"), location: "US-TX" }];
    data.workOnSiteDays = [
      { date: pd("2024-07-01"), siteId: "austin-office" },
      { date: pd("2025-01-02"), siteId: "austin-office" },
    ];

    const baseline = input(sites);
    baseline.workIntervals = data.workIntervals;
    expect(computeWorksiteReports(data)).toEqual(computeWorksiteReports(baseline));
  });

  it("still rejects an uncovered on-site date within a modeled year", () => {
    const data = input(sites);
    data.workIntervals = [{ start: pd("2024-02-01"), end: pd("2024-12-31"), location: "US-TX" }];
    data.workOnSiteDays = [{ date: pd("2024-01-02"), siteId: "austin-office" }];

    expect(() => computeWorksiteReports(data)).toThrow(/not covered by work-location.csv/);
  });

  it("reports unresolved days instead of guessing a home", () => {
    const report = computeWorksiteReports(input(new Map()))[0];
    expect(report.homeDaysExact).toBe(false);
    expect(report.unclassifiedDays).toBe(262);
    expect(report.locations).toEqual([{ address: "Unspecified", days: 262 }]);
  });

  it("rejects an on-site state that conflicts with physical location", () => {
    const nyOffice = new Map(sites);
    nyOffice.set("ny-office", {
      id: "ny-office",
      address: "1 Madison Ave, New York, NY",
      state: "US-NY",
    });
    const data = input(nyOffice);
    data.workOnSiteDays = [{ date: pd("2024-01-02"), siteId: "ny-office" }];
    expect(() => computeWorksiteReports(data)).toThrow(/work-location.csv says US-TX/);
  });
});

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse } from "csv-parse/sync";
import { Temporal } from "temporal-polyfill";
import type {
  Brokerage,
  DomicileInterval,
  FileMap,
  InputData,
  NonWorkingInterval,
  ReportingEvent,
  StatutoryResidence,
  TaxSourcingInterval,
  WorkInterval,
  WorkOnSiteDay,
  Worksite,
} from "../types.ts";
import { schwab } from "./brokerage/schwab.ts";
import { parseInterval } from "./util/date.ts";

const brokerages: Brokerage[] = [schwab];
const STATE_PATTERN = /^[A-Z]{2}(-[A-Z]{2})?$/;

type CsvRow = Record<string, string>;

function parseCsv(
  content: string,
  fileName: string,
  requiredHeaders: string[],
  optionalHeaders: string[] = [],
): CsvRow[] {
  let records: string[][];
  try {
    records = parse(content, { bom: true, skip_empty_lines: true, trim: true }) as string[][];
  } catch (error) {
    throw new Error(`${fileName}: invalid CSV: ${(error as Error).message}`, { cause: error });
  }

  if (records.length === 0) throw new Error(`${fileName}: file is empty`);
  const headers = records[0];
  const duplicate = headers.find((header, index) => headers.indexOf(header) !== index);
  if (duplicate) throw new Error(`${fileName}: duplicate header '${duplicate}'`);
  for (const requiredHeader of requiredHeaders) {
    if (!headers.includes(requiredHeader)) {
      throw new Error(`${fileName}: missing '${requiredHeader}' header`);
    }
  }
  const allowed = new Set([...requiredHeaders, ...optionalHeaders]);
  const unexpected = headers.find((header) => !allowed.has(header));
  if (unexpected) throw new Error(`${fileName}: unexpected '${unexpected}' header`);

  return records.slice(1).map((fields, index) => {
    if (fields.length !== headers.length) {
      throw new Error(
        `${fileName}: row ${index + 2} has ${fields.length} fields; expected ${headers.length}`,
      );
    }
    return Object.fromEntries(headers.map((header, fieldIndex) => [header, fields[fieldIndex]]));
  });
}

function required(row: CsvRow, field: string, fileName: string, rowNumber: number): string {
  const value = row[field]?.trim();
  if (!value) throw new Error(`${fileName}: row ${rowNumber}: '${field}' is required`);
  return value;
}

function state(row: CsvRow, field: string, fileName: string, rowNumber: number): string {
  const value = required(row, field, fileName, rowNumber);
  if (!STATE_PATTERN.test(value)) {
    throw new Error(`${fileName}: row ${rowNumber}: invalid state '${value}'`);
  }
  return value;
}

function interval(value: string, fileName: string, rowNumber: number) {
  try {
    return parseInterval(value);
  } catch (error) {
    throw new Error(`${fileName}: row ${rowNumber}: invalid interval '${value}'`, { cause: error });
  }
}

function date(value: string, fileName: string, rowNumber: number): Temporal.PlainDate {
  try {
    return Temporal.PlainDate.from(value);
  } catch (error) {
    throw new Error(`${fileName}: row ${rowNumber}: invalid date '${value}'`, { cause: error });
  }
}

function parseWorkLocation(content: string): WorkInterval[] {
  const fileName = "work-location.csv";
  return parseCsv(content, fileName, ["interval", "location"]).map((row, index) => {
    const rowNumber = index + 2;
    const parsed = interval(required(row, "interval", fileName, rowNumber), fileName, rowNumber);
    return { ...parsed, location: state(row, "location", fileName, rowNumber) };
  });
}

function parseTaxSourcing(content: string): TaxSourcingInterval[] {
  const fileName = "tax-sourcing.csv";
  const result = parseCsv(content, fileName, ["interval", "state"]).map((row, index) => {
    const rowNumber = index + 2;
    const parsed = interval(required(row, "interval", fileName, rowNumber), fileName, rowNumber);
    return { ...parsed, state: state(row, "state", fileName, rowNumber) };
  });

  for (const sourceState of new Set(result.map((item) => item.state))) {
    const intervals = result
      .filter((item) => item.state === sourceState)
      .toSorted((a, b) => Temporal.PlainDate.compare(a.start, b.start));
    for (let index = 1; index < intervals.length; index++) {
      if (Temporal.PlainDate.compare(intervals[index].start, intervals[index - 1].end) <= 0) {
        throw new Error(`tax-sourcing.csv: overlapping intervals for ${sourceState}`);
      }
    }
  }
  return result;
}

function parseHolidays(content: string): NonWorkingInterval[] {
  const fileName = "holidays.csv";
  return parseCsv(content, fileName, ["interval", "category"]).map((row, index) => {
    const rowNumber = index + 2;
    const parsed = interval(required(row, "interval", fileName, rowNumber), fileName, rowNumber);
    return { ...parsed, category: required(row, "category", fileName, rowNumber) };
  });
}

function parseReportingEvents(content: string): ReportingEvent[] {
  const fileName = "reporting-events.csv";
  return parseCsv(content, fileName, ["year", "state"]).map((row, index) => {
    const rowNumber = index + 2;
    const yearValue = required(row, "year", fileName, rowNumber);
    const year = Number(yearValue);
    if (!Number.isInteger(year) || year < 1 || year > 9999) {
      throw new Error(`${fileName}: row ${rowNumber}: invalid year '${yearValue}'`);
    }
    return { year, state: state(row, "state", fileName, rowNumber) };
  });
}

function parseDomicile(content: string): DomicileInterval[] {
  const fileName = "domicile.csv";
  return parseCsv(content, fileName, ["interval", "state"]).map((row, index) => {
    const rowNumber = index + 2;
    const parsed = interval(required(row, "interval", fileName, rowNumber), fileName, rowNumber);
    return { ...parsed, state: state(row, "state", fileName, rowNumber) };
  });
}

function parseStatutoryResidence(content: string): StatutoryResidence[] {
  const fileName = "statutory-residence.csv";
  return parseCsv(content, fileName, ["year", "state"]).map((row, index) => {
    const rowNumber = index + 2;
    const yearValue = required(row, "year", fileName, rowNumber);
    const year = Number(yearValue);
    if (!Number.isInteger(year) || year < 1 || year > 9999) {
      throw new Error(`${fileName}: row ${rowNumber}: invalid year '${yearValue}'`);
    }
    return { year, state: state(row, "state", fileName, rowNumber) };
  });
}

function parseWorksites(content: string): ReadonlyMap<string, Worksite> {
  const fileName = "work-site.csv";
  const sites = new Map<string, Worksite>();
  const rows = parseCsv(content, fileName, ["site-id", "address", "state", "default-interval"]);
  for (const [index, row] of rows.entries()) {
    const rowNumber = index + 2;
    const id = required(row, "site-id", fileName, rowNumber);
    if (sites.has(id)) throw new Error(`${fileName}: duplicate site-id '${id}'`);
    const defaultValue = row["default-interval"]?.trim();
    const defaultInterval = defaultValue ? interval(defaultValue, fileName, rowNumber) : undefined;
    sites.set(id, {
      id,
      address: required(row, "address", fileName, rowNumber),
      state: state(row, "state", fileName, rowNumber),
      defaultStart: defaultInterval?.start,
      defaultEnd: defaultInterval?.end,
    });
  }

  const defaults = [...sites.values()].filter((site) => site.defaultStart && site.defaultEnd);
  for (const defaultState of new Set(defaults.map((site) => site.state))) {
    const stateDefaults = defaults
      .filter((site) => site.state === defaultState)
      .toSorted((a, b) => Temporal.PlainDate.compare(a.defaultStart!, b.defaultStart!));
    for (let index = 1; index < stateDefaults.length; index++) {
      if (
        Temporal.PlainDate.compare(
          stateDefaults[index].defaultStart!,
          stateDefaults[index - 1].defaultEnd!,
        ) <= 0
      ) {
        throw new Error(`${fileName}: overlapping default intervals for ${defaultState}`);
      }
    }
  }
  return sites;
}

function parseWorkOnSite(content: string): WorkOnSiteDay[] {
  const fileName = "work-on-site.csv";
  const seen = new Set<string>();
  return parseCsv(content, fileName, ["date", "site-id"]).map((row, index) => {
    const rowNumber = index + 2;
    const workDate = date(required(row, "date", fileName, rowNumber), fileName, rowNumber);
    const key = workDate.toString();
    if (seen.has(key)) throw new Error(`${fileName}: duplicate date '${key}'`);
    seen.add(key);
    return { date: workDate, siteId: required(row, "site-id", fileName, rowNumber) };
  });
}

export function loadDirectory(dirPath: string): InputData {
  const files: Map<string, string> = new Map();
  let workIntervals: WorkInterval[] | undefined;
  let taxSourcingIntervals: TaxSourcingInterval[] = [];
  let nonWorkingIntervals: NonWorkingInterval[] = [];
  let reportingEvents: ReportingEvent[] = [];
  let domicileIntervals: DomicileInterval[] | undefined;
  let statutoryResidences: StatutoryResidence[] = [];
  let worksites: ReadonlyMap<string, Worksite> | undefined;
  let workOnSiteDays: WorkOnSiteDay[] = [];
  let hasWorkOnSiteFile = false;

  for (const name of readdirSync(dirPath)) {
    const content = readFileSync(join(dirPath, name), "utf-8");
    switch (name) {
      case "work-location.csv":
        workIntervals = parseWorkLocation(content);
        break;
      case "tax-sourcing.csv":
        taxSourcingIntervals = parseTaxSourcing(content);
        break;
      case "holidays.csv":
        nonWorkingIntervals = parseHolidays(content);
        break;
      case "reporting-events.csv":
        reportingEvents = parseReportingEvents(content);
        break;
      case "domicile.csv":
        domicileIntervals = parseDomicile(content);
        break;
      case "statutory-residence.csv":
        statutoryResidences = parseStatutoryResidence(content);
        break;
      case "work-site.csv":
        worksites = parseWorksites(content);
        break;
      case "work-on-site.csv":
        hasWorkOnSiteFile = true;
        workOnSiteDays = parseWorkOnSite(content);
        break;
      default:
        files.set(name, content);
    }
  }

  if (!workIntervals) throw new Error("work-location.csv not found in data directory");
  if (!domicileIntervals) throw new Error("domicile.csv not found in data directory");
  if (hasWorkOnSiteFile && !worksites) {
    throw new Error("work-on-site.csv requires work-site.csv");
  }
  if (worksites) {
    for (const day of workOnSiteDays) {
      if (!worksites.has(day.siteId)) {
        throw new Error(
          `work-on-site.csv: ${day.date.toString()} references unknown site-id '${day.siteId}'`,
        );
      }
    }
  }

  const fileMap: FileMap = files;
  for (const brokerage of brokerages) {
    if (!brokerage.canImport(fileMap)) continue;
    const result = brokerage.import(fileMap);
    return {
      grants: result.grants,
      esppPurchases: result.esppPurchases,
      esppSales: result.esppSales,
      workIntervals,
      taxSourcingIntervals,
      nonWorkingIntervals,
      reportingEvents,
      domicileIntervals,
      statutoryResidences,
      worksites,
      workOnSiteDays,
    };
  }

  throw new Error("No brokerage recognized the files in the data directory");
}

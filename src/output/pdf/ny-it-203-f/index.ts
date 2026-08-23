import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PDFDocument, PDFForm, PDFName } from "pdf-lib";
import { Temporal } from "temporal-polyfill";
import type { InputData, TaxYearSummary, VestAllocation } from "../../../types.ts";
import { isWeekday } from "../../../workdays.ts";
import type { PdfOutput } from "../index.ts";

const TEMPLATE_URL = new URL("./it203f_fill_in.pdf", import.meta.url);
const NEW_YORK = "US-NY";

export interface ScheduleBValues {
  description: string;
  grantDate: string;
  vestDate: string;
  allocationStartDate: string;
  allocationEndDate: string;
  line3: string;
  line4: string;
  line5: string;
  line6: string;
  line7: string;
  line8: string;
  line9: string;
  line10: string;
  line11: string;
  line12: string;
  line13: string;
  line14: string;
  line15: string;
  line16: string;
  line17: string;
  line18: string;
  line19: string;
  line20: string;
}

export interface It203fTaxpayer {
  name?: string;
  ssn?: string;
}

export interface It203fPdfOutput extends PdfOutput {
  taxYear: number;
  /** Sum of the whole-dollar amounts printed on every Schedule B line 20. */
  line20Total: number;
  /** NY RSU income shown by the CLI, calculated without form rounding. */
  fullPrecisionTotal: number;
}

type NonWorkingCategory = "holiday" | "sick" | "vacation" | "other";

function formDate(date: Temporal.PlainDate): string {
  return `${String(date.month).padStart(2, "0")}${String(date.day).padStart(2, "0")}${date.year}`;
}

function wholeDollars(value: number): string {
  return String(Math.round(value));
}

/** Fill the taxpayer fields that appear in the IT-203-F template. */
export function fillTaxpayerInformation(form: PDFForm, taxpayer: It203fTaxpayer): void {
  if (taxpayer.name !== undefined) form.getTextField("Name on IT-203").setText(taxpayer.name);
  if (taxpayer.ssn !== undefined) form.getTextField("SSN").setText(taxpayer.ssn);
}

function classifyNonWorkingCategory(category: string): NonWorkingCategory {
  const normalized = category.trim().toLowerCase();
  if (normalized.includes("holiday")) return "holiday";
  if (normalized.includes("sick")) return "sick";
  if (normalized.includes("vacation")) return "vacation";
  return "other";
}

function countNonWorkingDays(
  input: InputData,
  start: Temporal.PlainDate,
  end: Temporal.PlainDate,
): Record<NonWorkingCategory, number> {
  const categoryByDate = new Map<string, NonWorkingCategory>();

  for (const interval of input.nonWorkingIntervals) {
    const overlapStart =
      Temporal.PlainDate.compare(interval.start, start) > 0 ? interval.start : start;
    const overlapEnd = Temporal.PlainDate.compare(interval.end, end) < 0 ? interval.end : end;
    if (Temporal.PlainDate.compare(overlapStart, overlapEnd) > 0) continue;

    const category = classifyNonWorkingCategory(interval.category);
    let date = overlapStart;
    while (Temporal.PlainDate.compare(date, overlapEnd) <= 0) {
      if (isWeekday(date)) {
        const key = date.toString();
        const previous = categoryByDate.get(key);
        if (previous && previous !== category) {
          throw new Error(
            `Non-working day ${key} has conflicting Schedule B categories: ${previous} and ${category}`,
          );
        }
        categoryByDate.set(key, category);
      }
      date = date.add({ days: 1 });
    }
  }

  const counts: Record<NonWorkingCategory, number> = {
    holiday: 0,
    sick: 0,
    vacation: 0,
    other: 0,
  };
  for (const category of categoryByDate.values()) counts[category]++;
  return counts;
}

function countWeekendDays(start: Temporal.PlainDate, end: Temporal.PlainDate): number {
  let count = 0;
  let date = start;
  while (Temporal.PlainDate.compare(date, end) <= 0) {
    if (!isWeekday(date)) count++;
    date = date.add({ days: 1 });
  }
  return count;
}

/** Compute the values printed on one Schedule B for one RSU vest. */
export function computeScheduleBValues(
  input: InputData,
  allocation: VestAllocation,
): ScheduleBValues {
  const grant = input.grants.find((candidate) => candidate.id === allocation.grantId);
  if (!grant) throw new Error(`No grant found for vest allocation ${allocation.grantId}`);

  const start = grant.awardDate;
  const end = allocation.vestDate;
  if (Temporal.PlainDate.compare(start, end) > 0) {
    throw new Error(`Grant ${grant.id} has a vest before its award date`);
  }

  const calendarDays = start.until(end, { largestUnit: "day" }).days + 1;
  const weekends = countWeekendDays(start, end);
  const nonWorking = countNonWorkingDays(input, start, end);
  const totalNonWorking =
    weekends + nonWorking.holiday + nonWorking.sick + nonWorking.vacation + nonWorking.other;
  const totalWorkdays = calendarDays - totalNonWorking;

  if (totalWorkdays !== allocation.totalDays) {
    throw new Error(
      `Schedule B workday count for ${grant.id} (${totalWorkdays}) does not match allocation (${allocation.totalDays})`,
    );
  }

  // Use the engine's finalized allocation so the form reflects both its
  // nonresident sourcing rules and the resident-at-vest override.
  const newYorkWorkdays = allocation.daysByLocation[NEW_YORK] ?? 0;
  const outsideNewYorkWorkdays = totalWorkdays - newYorkWorkdays;
  const newYorkFraction = totalWorkdays === 0 ? 0 : newYorkWorkdays / totalWorkdays;
  const compensation = Math.round(allocation.income);
  const line19 = newYorkFraction.toFixed(4);

  return {
    description: `${allocation.shares} shares of ${grant.symbol} (grant ${grant.id})`.slice(0, 100),
    grantDate: formDate(start),
    vestDate: formDate(end),
    allocationStartDate: formDate(start),
    allocationEndDate: formDate(end),
    line3: wholeDollars(allocation.income),
    line4: "0",
    line5: String(compensation),
    line6: String(calendarDays),
    line7: String(weekends),
    line8: String(nonWorking.holiday),
    line9: String(nonWorking.sick),
    line10: String(nonWorking.vacation),
    line11: String(nonWorking.other),
    line12: String(totalNonWorking),
    line13: String(totalWorkdays),
    line14: String(outsideNewYorkWorkdays),
    line15: "0",
    line16: String(outsideNewYorkWorkdays),
    line17: String(newYorkWorkdays),
    line18: String(totalWorkdays),
    line19,
    // IT-203-F instructs taxpayers to multiply line 19 by line 5. Both
    // operands have already been rounded as displayed on the form.
    line20: String(Math.round(Number(line19) * compensation)),
  };
}

function reconcileScheduleBTotalWithCli(
  summary: TaxYearSummary,
  schedules: { allocation: VestAllocation; values: ScheduleBValues }[],
): { line20Total: number; fullPrecisionTotal: number } {
  let fullPrecisionScheduleBTotal = 0;
  let cliTotal = 0;

  for (const { allocation, values } of schedules) {
    const workdays = Number(values.line18);
    const newYorkWorkdays = Number(values.line17);
    fullPrecisionScheduleBTotal +=
      workdays === 0 ? 0 : allocation.income * (newYorkWorkdays / workdays);
    cliTotal +=
      (allocation.residentIncomeByState[NEW_YORK] ?? 0) +
      (allocation.nonresidentIncomeByState[NEW_YORK] ?? 0);
  }

  assert.equal(
    fullPrecisionScheduleBTotal,
    cliTotal,
    `Full-precision IT-203-F Schedule B total for ${summary.taxYear} ` +
      `($${fullPrecisionScheduleBTotal}) ` +
      `does not match CLI RSU vests amount ($${cliTotal})`,
  );

  return {
    line20Total: schedules.reduce((total, { values }) => total + Number(values.line20), 0),
    fullPrecisionTotal: cliTotal,
  };
}

/** Fill a template AcroForm with one vest's Schedule B values. */
export function fillScheduleB(form: PDFForm, values: ScheduleBValues): void {
  const fields: Record<string, string> = {
    "Describe stock": values.description,
    "Grant date": values.grantDate,
    "Vest date": values.vestDate,
    "Alloc date begin": values.allocationStartDate,
    "Alloc date end": values.allocationEndDate,
    "Line 3": values.line3,
    "Line 4": values.line4,
    "Line 5": values.line5,
    "Line 6": values.line6,
    "Line 7": values.line7,
    "Line 8": values.line8,
    "Line 9": values.line9,
    "Line 10": values.line10,
    "Line 11": values.line11,
    "Line 12": values.line12,
    "Line 13": values.line13,
    "Line 14": values.line14,
    "Line 15": values.line15,
    "Line 16": values.line16,
    "Line 17": values.line17,
    "Line 18": values.line18,
    "Line 19": values.line19,
    "Line 20": values.line20,
  };

  for (const [name, value] of Object.entries(fields)) form.getTextField(name).setText(value);

  // The NY template models the four stock-type boxes as widgets of one field.
  // pdf-lib's public check() method selects the first widget, so select the
  // Restricted widget explicitly and synchronize every widget appearance.
  const stockType = form.getCheckBox("Stock Type");
  const selected = PDFName.of("Restricted");
  stockType.acroField.dict.set(PDFName.of("V"), selected);
  for (const widget of stockType.acroField.getWidgets()) {
    const onValue = widget.getOnValue();
    widget.setAppearanceState(onValue === selected ? selected : PDFName.of("Off"));
  }
}

async function loadTemplate(): Promise<PDFDocument> {
  return PDFDocument.load(await readFile(TEMPLATE_URL));
}

async function addBlankScheduleA(
  output: PDFDocument,
  taxYear: number,
  taxpayer: It203fTaxpayer,
): Promise<void> {
  const template = await loadTemplate();
  const form = template.getForm();
  fillTaxpayerInformation(form, taxpayer);
  form.getTextField("Tax year").setText(String(taxYear));
  form.flatten();
  const [page] = await output.copyPages(template, [0]);
  output.addPage(page);
}

async function addScheduleB(
  output: PDFDocument,
  values: ScheduleBValues,
  taxpayer: It203fTaxpayer,
): Promise<void> {
  const template = await loadTemplate();
  const form = template.getForm();
  fillTaxpayerInformation(form, taxpayer);
  fillScheduleB(form, values);
  form.flatten();
  const [page] = await output.copyPages(template, [1]);
  output.addPage(page);
}

/** Generate one IT-203-F file per tax year containing one Schedule B per vest. */
export async function generateIt203fPdfs(
  input: InputData,
  summaries: TaxYearSummary[],
  taxpayer: It203fTaxpayer = {},
): Promise<It203fPdfOutput[]> {
  const outputs: It203fPdfOutput[] = [];

  for (const summary of summaries) {
    if (summary.vestAllocations.length === 0) continue;

    const output = await PDFDocument.create();
    await addBlankScheduleA(output, summary.taxYear, taxpayer);

    const vests = [...summary.vestAllocations].sort(
      (left, right) =>
        Temporal.PlainDate.compare(left.vestDate, right.vestDate) ||
        left.grantId.localeCompare(right.grantId),
    );
    const schedules = vests.map((allocation) => ({
      allocation,
      values: computeScheduleBValues(input, allocation),
    }));
    const totals = reconcileScheduleBTotalWithCli(summary, schedules);
    for (const { values } of schedules) await addScheduleB(output, values, taxpayer);

    output.setTitle(`New York IT-203-F — ${summary.taxYear}`);
    output.setSubject("Multi-Year Allocation Form");
    output.setCreator("ny-rsu-income");
    output.setProducer("pdf-lib");

    outputs.push({
      fileName: `it-203-f-${summary.taxYear}.pdf`,
      data: await output.save(),
      taxYear: summary.taxYear,
      ...totals,
    });
  }

  return outputs;
}

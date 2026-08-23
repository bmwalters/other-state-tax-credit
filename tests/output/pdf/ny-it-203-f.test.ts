import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import { computeAllocations } from "../../../src/engine.ts";
import {
  computeScheduleBValues,
  fillScheduleB,
  fillTaxpayerInformation,
  generateIt203fPdfs,
} from "../../../src/output/pdf/ny-it-203-f/index.ts";
import type { InputData } from "../../../src/types.ts";

const TEMPLATE_URL = new URL(
  "../../../src/output/pdf/ny-it-203-f/it203f_fill_in.pdf",
  import.meta.url,
);

function pd(value: string): Temporal.PlainDate {
  return Temporal.PlainDate.from(value);
}

function exampleInput(): InputData {
  return {
    grants: [
      {
        id: "G1",
        awardDate: pd("2024-01-01"),
        symbol: "XYZ",
        vests: [{ date: pd("2024-01-10"), shares: 100, fmvPerShare: 10 }],
      },
    ],
    workIntervals: [
      { start: pd("2024-01-01"), end: pd("2024-01-05"), location: "US-NY" },
      { start: pd("2024-01-06"), end: pd("2024-01-10"), location: "US-CA" },
    ],
    nonWorkingIntervals: [
      { start: pd("2024-01-01"), end: pd("2024-01-01"), category: "holiday" },
      { start: pd("2024-01-08"), end: pd("2024-01-08"), category: "vacation" },
    ],
    reportingEvents: [{ year: 2024, state: "US-NY" }],
    domicileIntervals: [],
    statutoryResidences: [],
  };
}

describe("IT-203-F PDF generation", () => {
  it("computes every Schedule B line for one vest", () => {
    const input = exampleInput();
    const allocation = computeAllocations(input)[0].vestAllocations[0];

    expect(computeScheduleBValues(input, allocation)).toEqual({
      description: "100 shares of XYZ (grant G1)",
      grantDate: "01012024",
      vestDate: "01102024",
      allocationStartDate: "01012024",
      allocationEndDate: "01102024",
      line3: "1000",
      line4: "0",
      line5: "1000",
      line6: "10",
      line7: "2",
      line8: "1",
      line9: "0",
      line10: "1",
      line11: "0",
      line12: "4",
      line13: "6",
      line14: "2",
      line15: "0",
      line16: "2",
      line17: "4",
      line18: "6",
      line19: "0.6667",
      line20: "667",
    });
  });

  it("fills the template AcroForm fields and selects restricted stock", async () => {
    const input = exampleInput();
    const allocation = computeAllocations(input)[0].vestAllocations[0];
    const document = await PDFDocument.load(await readFile(TEMPLATE_URL));
    const form = document.getForm();

    fillScheduleB(form, computeScheduleBValues(input, allocation));

    expect(form.getTextField("Describe stock").getText()).toBe("100 shares of XYZ (grant G1)");
    expect(form.getTextField("Grant date").getText()).toBe("01012024");
    expect(form.getTextField("Vest date").getText()).toBe("01102024");
    for (const [line, expected] of [
      ["Line 3", "1000"],
      ["Line 6", "10"],
      ["Line 13", "6"],
      ["Line 17", "4"],
      ["Line 19", "0.6667"],
      ["Line 20", "667"],
    ]) {
      expect(form.getTextField(line).getText()).toBe(expected);
    }

    const states = form
      .getCheckBox("Stock Type")
      .acroField.getWidgets()
      .map((widget) => widget.getAppearanceState()?.decodeText());
    expect(states).toEqual(["Off", "Off", "Restricted", "Off"]);
  });

  it("fills optional taxpayer information", async () => {
    const document = await PDFDocument.load(await readFile(TEMPLATE_URL));
    const form = document.getForm();

    fillTaxpayerInformation(form, { name: "Jane Taxpayer", ssn: "123-45-6789" });

    expect(form.getTextField("Name on IT-203").getText()).toBe("Jane Taxpayer");
    expect(form.getTextField("SSN").getText()).toBe("123-45-6789");
  });

  it("uses rounded lines 5 and 19 for line 20 while reconciling at full precision", async () => {
    const input = exampleInput();
    input.grants[0].vests[0].fmvPerShare = 313.3566;
    const summary = computeAllocations(input)[0];

    const line20Total = summary.vestAllocations.reduce(
      (total, allocation) => total + Number(computeScheduleBValues(input, allocation).line20),
      0,
    );
    const cliRsuAmount = summary.vestAllocations.reduce(
      (total, allocation) =>
        total +
        (allocation.residentIncomeByState["US-NY"] ?? 0) +
        (allocation.nonresidentIncomeByState["US-NY"] ?? 0),
      0,
    );

    // Line 5 is 31,336 and line 19 is 0.6667, so line 20 is their rounded
    // product rather than the rounded full-precision allocation.
    expect(line20Total).toBe(20_892);
    expect(line20Total).not.toBe(Math.round(cliRsuAmount));

    const [output] = await generateIt203fPdfs(input, [summary]);
    expect(output.line20Total).toBe(line20Total);
    expect(output.fullPrecisionTotal).toBe(cliRsuAmount);
  });

  it("creates one flattened file per vest year and one Schedule B per vest", async () => {
    const input = exampleInput();
    input.grants[0].vests.push({ date: pd("2024-01-12"), shares: 50, fmvPerShare: 12 });
    input.grants.push({
      id: "G2",
      awardDate: pd("2024-01-01"),
      symbol: "XYZ",
      vests: [{ date: pd("2025-01-02"), shares: 25, fmvPerShare: 20 }],
    });
    input.workIntervals.push({
      start: pd("2024-01-11"),
      end: pd("2025-01-02"),
      location: "US-NY",
    });

    const outputs = await generateIt203fPdfs(input, computeAllocations(input));

    expect(outputs.map((output) => output.fileName)).toEqual([
      "it-203-f-2024.pdf",
      "it-203-f-2025.pdf",
    ]);
    const documents = await Promise.all(outputs.map((output) => PDFDocument.load(output.data)));
    expect(documents.map((document) => document.getPageCount())).toEqual([3, 2]);
    expect(documents.every((document) => document.getForm().getFields().length === 0)).toBe(true);
  });
});

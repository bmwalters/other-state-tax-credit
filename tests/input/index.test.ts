import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadDirectory } from "../../src/input/index.ts";

const tempDirectories: string[] = [];

async function fixture(extraFiles: Record<string, string> = {}): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "ny-rsu-input-"));
  tempDirectories.push(directory);
  const files = {
    "work-location.csv": "interval,location\n2024-01-01/2024-12-31,US-TX\n",
    "domicile.csv": "interval,state\n2024-01-01/2024-12-31,US-TX\n",
    "Awards.json": JSON.stringify({ awardsDetail: { restrictedStockUnits: [] } }),
    "Transactions.json": JSON.stringify({ Transactions: [] }),
    ...extraFiles,
  };
  await Promise.all(
    Object.entries(files).map(([name, content]) => writeFile(join(directory, name), content)),
  );
  return directory;
}

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("loadDirectory work inputs", () => {
  it("loads quoted worksite addresses and overlapping claims by different states", async () => {
    const directory = await fixture({
      "tax-sourcing.csv":
        "interval,state\n2024-01-01/2024-12-31,US-NY\n2024-01-01/2024-01-31,US-CA\n",
      "work-site.csv":
        "site-id,address,state,default-interval\n" +
        'austin-home,"100 Main St, Austin, TX",US-TX,2024-01-01/2024-12-31\n' +
        'austin-office,"200 Congress Ave, Austin, TX",US-TX,\n',
      "work-on-site.csv": "date,site-id\n2024-01-02,austin-office\n",
    });

    const input = loadDirectory(directory);
    expect(input.workIntervals[0].location).toBe("US-TX");
    expect(input.taxSourcingIntervals).toHaveLength(2);
    expect(input.worksites?.get("austin-home")?.address).toBe("100 Main St, Austin, TX");
    expect(input.workOnSiteDays?.[0].siteId).toBe("austin-office");
  });

  it("keeps site reporting optional", async () => {
    const input = loadDirectory(await fixture());
    expect(input.worksites).toBeUndefined();
    expect(input.workOnSiteDays).toEqual([]);
  });

  it("rejects overlapping claims for the same source state", async () => {
    const directory = await fixture({
      "tax-sourcing.csv":
        "interval,state\n2024-01-01/2024-01-31,US-NY\n2024-01-15/2024-02-15,US-NY\n",
    });
    expect(() => loadDirectory(directory)).toThrow(/overlapping intervals for US-NY/);
  });

  it("requires site definitions when on-site dates are provided", async () => {
    const directory = await fixture({
      "work-on-site.csv": "date,site-id\n2024-01-02,austin-office\n",
    });
    expect(() => loadDirectory(directory)).toThrow(/requires work-site.csv/);
  });
});

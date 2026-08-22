import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const tempDirectories: string[] = [];

async function fixture(sites: boolean): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "ny-rsu-cli-"));
  tempDirectories.push(directory);
  const files: Record<string, string> = {
    "work-location.csv": "interval,location\n2024-01-01/2024-12-31,US-TX\n",
    "domicile.csv": "interval,state\n2024-01-01/2024-12-31,US-TX\n",
    "Awards.json": JSON.stringify({ awardsDetail: { restrictedStockUnits: [] } }),
    "Transactions.json": JSON.stringify({ Transactions: [] }),
  };
  if (sites) {
    files["work-site.csv"] =
      "site-id,address,state,default-interval\n" +
      'home,"100 Main St, Austin, TX",US-TX,2024-01-01/2024-12-31\n';
  }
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

async function run(directory: string): Promise<string> {
  const { stdout } = await execFileAsync(process.execPath, [
    join(process.cwd(), "src/cli.ts"),
    directory,
  ]);
  return stdout;
}

describe("optional worksite CLI report", () => {
  it("omits the report when work-site.csv is absent", async () => {
    expect(await run(await fixture(false))).not.toContain("AU-262.55 Worksite Report");
  });

  it("prints the report when work-site.csv is present", async () => {
    const output = await run(await fixture(true));
    expect(output).toContain("AU-262.55 Worksite Report (2024)");
    expect(output).toContain("Days worked at home:   262");
    expect(output).toContain("100 Main St, Austin, TX, US-TX: 262 days");
  });
});

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface PdfOutput {
  fileName: string;
  data: Uint8Array;
}

/** Write generated tax forms to a directory, creating it when necessary. */
export async function writePdfOutputs(
  outputs: PdfOutput[],
  outputDirectory: string,
): Promise<void> {
  await mkdir(outputDirectory, { recursive: true });
  await Promise.all(
    outputs.map(({ fileName, data }) => writeFile(join(outputDirectory, fileName), data)),
  );
}

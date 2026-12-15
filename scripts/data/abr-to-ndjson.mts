/**
 * Converts ABN Bulk Extract XML files into NDJSON rows for the import page.
 * Runs locally on files the owner downloaded from data.gov.au; it makes no
 * network calls. Only active entities in the chosen state and postcode range
 * are kept, with registered (non-individual) names only.
 *
 *   pnpm exec tsx --tsconfig tsconfig.json scripts/data/abr-to-ndjson.mts \
 *     --out perth-abr.ndjson [--state WA] [--from 6000] [--to 6199] 20240101_Public01.xml ...
 */
import { createReadStream, createWriteStream } from "node:fs";
import { parseArgs } from "node:util";
import { abrRecordToItem, parseAbrElement, type AbrSkip } from "@/lib/imports/abr";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    state: { type: "string", default: "WA" },
    from: { type: "string", default: "6000" },
    to: { type: "string", default: "6199" },
  },
});

if (!values.out || positionals.length === 0) {
  console.error("Usage: abr-to-ndjson.mts --out <file.ndjson> [--state WA] [--from 6000] [--to 6199] <extract.xml>...");
  process.exit(2);
}
const filter = { state: values.state!, postcodeFrom: values.from!, postcodeTo: values.to! };
if (!/^[A-Z]{2,3}$/.test(filter.state) || !/^\d{4}$/.test(filter.postcodeFrom) || !/^\d{4}$/.test(filter.postcodeTo)) {
  console.error("--state must be a state code and --from/--to four-digit postcodes.");
  process.exit(2);
}

const out = createWriteStream(values.out);
const counts: Record<"kept" | AbrSkip, number> = { kept: 0, inactive: 0, no_business_name: 0, outside_area: 0, invalid: 0 };

for (const file of positionals) {
  let buffer = "";
  for await (const chunk of createReadStream(file, { encoding: "utf8", highWaterMark: 1 << 20 })) {
    buffer += chunk as string;
    let end = buffer.indexOf("</ABR>");
    while (end !== -1) {
      const start = buffer.lastIndexOf("<ABR", end);
      const element = buffer.slice(start === -1 ? 0 : start, end + 6);
      buffer = buffer.slice(end + 6);
      const result = abrRecordToItem(parseAbrElement(element), filter);
      if (typeof result === "string") counts[result] += 1;
      else {
        counts.kept += 1;
        if (!out.write(`${JSON.stringify(result)}\n`)) await new Promise<void>((r) => out.once("drain", () => r()));
      }
      end = buffer.indexOf("</ABR>");
    }
    // Guard against a file with no record ends: keep at most the tail of one record.
    if (buffer.length > 1 << 20) buffer = buffer.slice(-(1 << 16));
  }
}
await new Promise<void>((resolve) => out.end(resolve));
console.log(JSON.stringify({ output: values.out, ...counts }));

/**
 * Runs the complete synthetic lifecycle (specification §39) in an in-memory
 * database built from the migrations, and prints a measured report. Nothing
 * leaves this process: no email, provider call, report or payment.
 *
 *   pnpm simulate                          baseline scenario
 *   pnpm simulate --preset tough_google    a named scenario
 *   pnpm simulate --seed 7 --set reply_rate=0.9 --set businesses_per_segment=60
 *   pnpm simulate --json report.json       also write the report as JSON
 */
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { PRESET_SCENARIOS, scenarioSchema } from "../src/lib/simulation/scenario";
import { runSimulation } from "../tests/simulation/engine";

const { values } = parseArgs({
  options: {
    preset: { type: "string", default: "baseline" },
    seed: { type: "string" },
    set: { type: "string", multiple: true, default: [] },
    json: { type: "string" },
    quiet: { type: "boolean", default: false },
  },
});

const preset = PRESET_SCENARIOS[values.preset!];
if (!preset) {
  console.error(`Unknown preset "${values.preset}". Choose one of: ${Object.keys(PRESET_SCENARIOS).join(", ")}.`);
  process.exit(2);
}
const overrides: Record<string, unknown> = {};
for (const pair of values.set!) {
  const [key, raw] = pair.split("=", 2);
  if (!key || raw === undefined) {
    console.error(`--set expects key=value, got "${pair}".`);
    process.exit(2);
  }
  overrides[key] = raw === "true" ? true : raw === "false" ? false : raw.includes(",") ? raw.split(",") : Number.isNaN(Number(raw)) ? raw : Number(raw);
}
if (values.seed !== undefined) overrides.seed = Number(values.seed);
const parsed = scenarioSchema.safeParse({ ...preset, ...overrides });
if (!parsed.success) {
  console.error("Invalid scenario:", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  process.exit(2);
}

const report = await runSimulation(parsed.data, { log: values.quiet ? undefined : (line) => console.log(line) });
await report.db.close();
const printable = { ...report, db: undefined }; // JSON.stringify drops the database handle

const pad = (s: string, n: number) => s.padEnd(n);
console.log(`\nScenario "${report.scenario.name}" (seed ${report.scenario.seed}): ${(report.total_ms / 1000).toFixed(1)} s, all data synthetic\n`);
console.log("Timings");
for (const [k, v] of Object.entries(report.timings_ms)) console.log(`  ${pad(k, 22)} ${(v / 1000).toFixed(2)} s`);
console.log("\nCounts");
for (const [k, v] of Object.entries(report.counts)) console.log(`  ${pad(k, 28)} ${v.toLocaleString("en-AU")}`);
console.log("\nExceptions raised");
for (const [k, v] of Object.entries(report.exceptions_by_category)) console.log(`  ${pad(k, 40)} ${v}`);
const refusalSummary = new Map<string, number>();
for (const r of report.refusals) refusalSummary.set(`${r.step} [${r.code ?? "?"}] ${r.message}`, (refusalSummary.get(`${r.step} [${r.code ?? "?"}] ${r.message}`) ?? 0) + 1);
console.log(`\nRefused actions (${report.refusals.length})`);
for (const [k, v] of refusalSummary) console.log(`  ${v} × ${k}`);
console.log("\nInvariants");
for (const i of report.invariants) console.log(`  ${i.ok ? "✓" : "✗"} ${pad(i.name, 46)} ${i.detail}`);
if (values.json) writeFileSync(values.json, JSON.stringify(printable, null, 2));
process.exit(report.invariants.every((i) => i.ok) ? 0 : 1);

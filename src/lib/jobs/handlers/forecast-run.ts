import { z } from "zod";
import { forecastInputsSchema, runForecast } from "@/lib/statistics/montecarlo";
import { defineHandler } from "../types";

const beginSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip") }),
  z.object({ action: z.literal("run"), inputs: z.unknown(), iterations: z.number().int(), seed: z.string().regex(/^\d{1,16}$/) }),
]);

/**
 * forecast.run: simulates a forecast from the inputs snapshot stored with the
 * run (STATISTICAL_MODELS.md §9). The seed and inputs are stored, so the same
 * run can be reproduced bit for bit. Never runs inside a web request.
 */
export const forecastRunHandler = defineHandler({
  key: "forecast.run",
  description: "Runs a Monte Carlo forecast from its stored inputs snapshot and seed.",
  config: {
    category: "business",
    queue: "jobs_default",
    maxAttempts: 3,
    backoffBaseSeconds: 30,
    backoffMaxSeconds: 600,
    leaseSeconds: 120,
    timeoutMs: 40_000,
    controlKeys: ["all_automation"],
    dependencyKey: null,
    subscribesTo: [],
  },
  payloadSchema: z.object({ run_id: z.uuid() }),
  async run(ctx, payload) {
    const lease = { p_run_id: payload.run_id, p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken };
    const begin = await ctx.rpc.call("forecast_run_begin", lease, beginSchema);
    if (begin.action === "skip") return { result: { skipped: true } };
    const inputs = forecastInputsSchema.safeParse(begin.inputs);
    let results: unknown = null;
    let error: string | null = null;
    if (!inputs.success) {
      error = "The stored inputs are not valid for this model version.";
    } else {
      try {
        results = runForecast(inputs.data, begin.iterations, BigInt(begin.seed));
      } catch (e) {
        error = e instanceof RangeError ? e.message : "The simulation failed.";
        if (!(e instanceof RangeError)) throw e;
      }
    }
    await ctx.rpc.call("forecast_run_finish", { ...lease, p_results: results, p_error: error }, z.unknown());
    return { result: { completed: results !== null } };
  },
});

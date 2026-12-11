import "server-only";
import type { HandlerLogger } from "@/lib/jobs/types";

/** Structured JSON log lines (Vercel captures stdout/stderr). */
export const consoleLogger: HandlerLogger = {
  info(message, data) {
    console.info(JSON.stringify({ level: "info", message, ...data }));
  },
  warn(message, data) {
    console.warn(JSON.stringify({ level: "warn", message, ...data }));
  },
};

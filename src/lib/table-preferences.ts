import { z } from "zod";

/*
 * Per-person table preferences (columns shown, row density), kept in a cookie
 * per table so the server renders them. The menu is TablePreferencesMenu.
 */

export type Density = "comfortable" | "compact";
export interface TablePreferenceValue {
  hidden: string[];
  density: Density;
}

export const tablePreferenceCookie = (id: string) => `riq.table.${id}`;

const DEFAULTS: TablePreferenceValue = { hidden: [], density: "comfortable" };

const preferenceSchema = z.object({
  hidden: z.array(z.string().regex(/^[a-z_]{1,40}$/)).max(40).catch([]),
  density: z.enum(["comfortable", "compact"]).catch("comfortable"),
});

/** Reads a table's preferences from its cookie value; anything unreadable means the defaults. */
export function parseTablePreferences(raw: string | undefined): TablePreferenceValue {
  if (!raw) return DEFAULTS;
  try {
    return preferenceSchema.parse(JSON.parse(decodeURIComponent(raw)));
  } catch {
    return DEFAULTS;
  }
}

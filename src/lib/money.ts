/**
 * Operational costs are integer AUD micro-dollars (1 AUD = 1,000,000
 * micros). Parsing and formatting work on the decimal string, never on a
 * floating-point amount.
 */
export const MICROS_PER_AUD = 1_000_000;

const DOLLARS = /^\s*\$?\s*(\d{1,9})(?:\.(\d{1,6}))?\s*$/;

/** "12.5" or "$0.032" -> micros; null when not a plain non-negative amount. */
export function audToMicros(value: string): number | null {
  const m = DOLLARS.exec(value);
  if (!m) return null;
  const whole = Number(m[1]);
  const fraction = Number((m[2] ?? "").padEnd(6, "0"));
  const micros = whole * MICROS_PER_AUD + fraction;
  return Number.isSafeInteger(micros) ? micros : null;
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Formats micros as AUD. Amounts under $1 keep up to 4 decimals (provider
 * calls cost fractions of a cent); larger amounts show cents.
 */
export function formatAudMicros(micros: number | null | undefined): string {
  if (micros === null || micros === undefined || !Number.isFinite(micros)) return "—";
  const negative = micros < 0;
  const abs = Math.abs(Math.trunc(micros));
  const whole = Math.floor(abs / MICROS_PER_AUD);
  const fraction = String(abs % MICROS_PER_AUD).padStart(6, "0");
  let decimals: string;
  if (whole === 0 && abs !== 0) {
    decimals = fraction.slice(0, 4).replace(/0{1,2}$/, "");
    if (decimals.length < 2) decimals = decimals.padEnd(2, "0");
  } else {
    // Round half up to cents.
    const cents = Math.round(Number(fraction.slice(0, 3)) / 10);
    if (cents === 100) return `${negative ? "-" : ""}$${groupThousands(String(whole + 1))}.00`;
    decimals = String(cents).padStart(2, "0");
  }
  return `${negative ? "-" : ""}$${groupThousands(String(whole))}.${decimals}`;
}

/** Micros as a plain dollars string for form inputs ("12.5", "0.032"). */
export function microsToAudInput(micros: number | null | undefined): string {
  if (micros === null || micros === undefined) return "";
  const whole = Math.floor(micros / MICROS_PER_AUD);
  const fraction = String(micros % MICROS_PER_AUD).padStart(6, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

/**
 * Australian numbers as people write them, from the E.164 form the database
 * stores (`+61…`). Anything unexpected is returned unchanged.
 */
export function formatAuPhone(e164: string): string {
  const m = /^\+61(\d+)$/.exec(e164);
  if (!m) return e164;
  const d = m[1] ?? "";
  // 13 numbers (six digits) and 1300 / 1800 numbers (ten digits) are written without a leading 0.
  if (/^13\d{4}$/.test(d)) return `${d.slice(0, 2)} ${d.slice(2, 4)} ${d.slice(4)}`;
  if (/^1[38]00\d{6}$/.test(d)) return `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}`;
  if (d.length !== 9) return e164;
  const national = `0${d}`;
  // Mobiles: 04xx xxx xxx. Geographic numbers: (0x) xxxx xxxx.
  if (/^0[45]/.test(national)) return `${national.slice(0, 4)} ${national.slice(4, 7)} ${national.slice(7)}`;
  if (/^0[2378]/.test(national)) return `(${national.slice(0, 2)}) ${national.slice(2, 6)} ${national.slice(6)}`;
  return `${national.slice(0, 4)} ${national.slice(4, 7)} ${national.slice(7)}`;
}

/**
 * Australian Business Number (ABN) validation.
 *
 * Algorithm (Australian Taxation Office):
 *   1. Subtract 1 from the first (left-most) digit.
 *   2. Multiply each digit by its weight: 10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19.
 *   3. Sum the products. The ABN is valid if the sum is divisible by 89.
 *
 * Mirrored in SQL as private.is_valid_abn(); tests run the same cases on both.
 */
const WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19] as const;

export function normaliseAbn(value: string): string {
  return value.replace(/\s+/g, "");
}

export function isValidAbn(value: string | null | undefined): boolean {
  if (!value) return false;
  const digits = normaliseAbn(value);
  if (!/^\d{11}$/.test(digits)) return false;
  let total = 0;
  for (let i = 0; i < 11; i += 1) {
    let digit = Number(digits[i]);
    if (i === 0) digit -= 1;
    total += digit * WEIGHTS[i]!;
  }
  return total % 89 === 0;
}

/** Formats as "51 824 753 556". Returns the input unchanged if not 11 digits. */
export function formatAbn(value: string): string {
  const digits = normaliseAbn(value);
  if (!/^\d{11}$/.test(digits)) return value;
  return `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5, 8)} ${digits.slice(8)}`;
}

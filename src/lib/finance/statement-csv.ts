/**
 * Bank statement CSV parsing (FINANCIAL_LOGIC.md §5). Pure and client-safe.
 *
 * Accepts the common Australian export shapes: a header row naming the
 * columns (date, amount or debit/credit, description, reference, payer,
 * transaction id), or no header with date, amount, description first.
 * Amounts become integer cents by string arithmetic, never floating point.
 * Statement text is data: it is stored and matched, never interpreted.
 */
export interface StatementRow {
  date: string;
  amount_cents: number;
  description: string | null;
  reference: string | null;
  payer_name: string | null;
  bank_transaction_id: string | null;
}

export type ParseResult = { ok: true; rows: StatementRow[]; skipped: number } | { ok: false; error: string };

export const MAX_STATEMENT_ROWS = 2000;
// Under the 1 MB Server Action body limit.
export const MAX_STATEMENT_BYTES = 900_000;

/** RFC 4180-style CSV: quoted fields, doubled quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** Day-first dates (Australian banks), ISO dates and "11 Dec 2026". Returns YYYY-MM-DD or null. */
export function parseStatementDate(value: string): string | null {
  const v = value.trim();
  let y: number;
  let m: number;
  let d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(v);
  if (match) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(v))) {
    [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (y < 100) y += 2000;
  } else if ((match = /^(\d{1,2})[\s-]([A-Za-z]{3})[A-Za-z]*[\s-](\d{4})$/.exec(v))) {
    const month = MONTHS[match[2]!.toLowerCase()];
    if (!month) return null;
    [d, m, y] = [Number(match[1]), month, Number(match[3])];
  } else {
    return null;
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** "1,234.50", "-$12.00", "(12.00)", "12.00 CR", "12.00 DR" → integer cents. Null when not an amount. */
export function parseAmountCents(value: string): number | null {
  let v = value.trim().replace(/[$\s,]/g, "").replace(/^AUD/i, "");
  if (v === "") return null;
  let negative = false;
  if (/^\(.*\)$/.test(v)) {
    negative = true;
    v = v.slice(1, -1);
  }
  if (/DR$/i.test(v)) {
    negative = true;
    v = v.slice(0, -2);
  } else if (/CR$/i.test(v)) {
    v = v.slice(0, -2);
  }
  if (v.startsWith("-")) {
    negative = !negative;
    v = v.slice(1);
  } else if (v.startsWith("+")) {
    v = v.slice(1);
  }
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(v);
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) return null;
  return negative ? -cents : cents;
}

type Column = "date" | "amount" | "debit" | "credit" | "description" | "reference" | "payer" | "id";

const HEADER_PATTERNS: [Column, RegExp][] = [
  ["date", /^(transaction\s*)?date$|^posted|^value\s*date/i],
  ["amount", /^amount|^value$/i],
  ["debit", /^debit|withdrawal|money\s*out/i],
  ["credit", /^credit|deposit|money\s*in/i],
  ["reference", /reference|^ref\b/i],
  ["payer", /payer|^from$|remitter|counterparty|^name$/i],
  ["id", /transaction\s*id|^id$|^fitid$/i],
  ["description", /description|narrative|details|particulars|memo|^transaction$/i],
];

function headerMap(header: string[]): Partial<Record<Column, number>> | null {
  const map: Partial<Record<Column, number>> = {};
  header.forEach((cell, index) => {
    for (const [column, pattern] of HEADER_PATTERNS) {
      if (map[column] === undefined && pattern.test(cell.trim())) {
        map[column] = index;
        break;
      }
    }
  });
  if (map.date === undefined || (map.amount === undefined && map.credit === undefined && map.debit === undefined)) return null;
  return map;
}

const text = (row: string[], index: number | undefined) => {
  const v = index === undefined ? "" : (row[index] ?? "").trim();
  return v === "" ? null : v.slice(0, 500);
};

export function parseStatement(csv: string): ParseResult {
  if (csv.length > MAX_STATEMENT_BYTES) return { ok: false, error: "The file is larger than 900 KB. Split the statement." };
  const rows = parseCsv(csv.replace(/^﻿/, ""));
  if (rows.length === 0) return { ok: false, error: "The file is empty." };
  let map = headerMap(rows[0]!);
  let body = rows.slice(1);
  if (!map) {
    if (!parseStatementDate(rows[0]![0] ?? "")) {
      return { ok: false, error: "Could not find date and amount columns. Use a header row with Date and Amount (or Debit and Credit)." };
    }
    map = { date: 0, amount: 1, description: 2 };
    body = rows;
  }
  if (body.length > MAX_STATEMENT_ROWS) return { ok: false, error: `A statement has at most ${MAX_STATEMENT_ROWS} rows. Split the file.` };
  const out: StatementRow[] = [];
  let skipped = 0;
  for (const [i, row] of body.entries()) {
    const date = parseStatementDate(row[map.date!] ?? "");
    let amount: number | null = null;
    if (map.amount !== undefined) {
      amount = parseAmountCents(row[map.amount] ?? "");
    } else {
      const credit = map.credit !== undefined ? parseAmountCents(row[map.credit] ?? "") : null;
      const debit = map.debit !== undefined ? parseAmountCents(row[map.debit] ?? "") : null;
      amount = credit ? Math.abs(credit) : debit ? -Math.abs(debit) : null;
    }
    if (!date && !amount) {
      skipped += 1;
      continue;
    }
    if (!date) return { ok: false, error: `Row ${i + 1}: the date "${(row[map.date!] ?? "").slice(0, 30)}" is not a date.` };
    if (!amount) {
      skipped += 1;
      continue;
    }
    out.push({
      date,
      amount_cents: amount,
      description: text(row, map.description),
      reference: text(row, map.reference)?.slice(0, 200) ?? null,
      payer_name: text(row, map.payer)?.slice(0, 200) ?? null,
      bank_transaction_id: text(row, map.id)?.slice(0, 200) ?? null,
    });
  }
  if (out.length === 0) return { ok: false, error: "No transactions were found in the file." };
  return { ok: true, rows: out, skipped };
}

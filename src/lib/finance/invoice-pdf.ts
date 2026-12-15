import { BRAND } from "@/lib/brand/logo";
import { logoPdfOps, pdfRgb } from "@/lib/brand/pdf";
import type { InvoiceDetail } from "@/lib/data/queries";
import { formatAudCents } from "@/lib/money";

/**
 * Invoice PDF rendering (FINANCIAL_LOGIC.md §3). A small, dependency-free
 * PDF 1.4 writer using the standard Helvetica fonts, so nothing is fetched or
 * embedded; the logo is drawn as vector paths. The document is generated on
 * demand from the stored invoice and
 * its frozen bank-details snapshot: the PDF never shows details the invoice
 * was not issued with. Text outside Latin-1 is replaced, not dropped.
 */

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 50;

// Helvetica glyph widths (1/1000 em) for ASCII 32..126, from the standard AFM.
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667,
  611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833,
  556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

interface TextOptions {
  size?: number;
  bold?: boolean;
  align?: "left" | "right";
  grey?: boolean;
  /** Brand navy, for the document heading. */
  navy?: boolean;
}

/** Latin-1 only; everything else becomes "?" so byte offsets stay exact. */
function toLatin1(value: string): string {
  return value
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");
}

function escapePdf(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

export function textWidth(value: string, size: number, bold = false): number {
  let units = 0;
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    units += code >= 32 && code <= 126 ? WIDTHS[code - 32]! : 556;
  }
  return (units / 1000) * size * (bold ? 1.06 : 1);
}

/** Greedy word wrap to a width in points; long words are broken. */
export function wrapText(value: string, width: number, size: number, bold = false): string[] {
  const lines: string[] = [];
  for (const paragraph of toLatin1(value).split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (textWidth(candidate, size, bold) <= width) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      let rest = word;
      while (textWidth(rest, size, bold) > width && rest.length > 1) {
        let cut = rest.length - 1;
        while (cut > 1 && textWidth(rest.slice(0, cut), size, bold) > width) cut -= 1;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      line = rest;
    }
    lines.push(line);
  }
  return lines;
}

class PdfWriter {
  private pages: string[][] = [[]];
  y = PAGE_HEIGHT - MARGIN;

  private get ops() {
    return this.pages[this.pages.length - 1]!;
  }

  newPage() {
    this.pages.push([]);
    this.y = PAGE_HEIGHT - MARGIN;
  }

  /** Starts a new page when fewer than `height` points remain above the footer. */
  ensure(height: number) {
    if (this.y - height < MARGIN + 30) this.newPage();
  }

  text(x: number, y: number, value: string, options: TextOptions = {}) {
    const size = options.size ?? 10;
    const clean = toLatin1(value);
    const left = options.align === "right" ? x - textWidth(clean, size, options.bold) : x;
    const colour = options.navy ? `${pdfRgb(BRAND.navy)} rg` : options.grey ? "0.35 g" : "0 g";
    this.ops.push(`BT ${colour} /${options.bold ? "F2" : "F1"} ${size} Tf ${left.toFixed(2)} ${y.toFixed(2)} Td (${escapePdf(clean)}) Tj ET`);
  }

  line(x1: number, y1: number, x2: number, y2: number, grey = 0.7) {
    this.ops.push(`${grey} G 0.6 w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  }

  /** Drawing operators that keep their own graphics state (wrapped in q ... Q). */
  draw(ops: string) {
    this.ops.push(ops);
  }

  rect(x: number, y: number, w: number, h: number, grey = 0.94) {
    this.ops.push(`${grey} g ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f 0 g`);
  }

  /** Wrapped paragraph at the cursor; advances the cursor. */
  paragraph(value: string, options: TextOptions & { x?: number; width?: number; leading?: number } = {}) {
    const size = options.size ?? 10;
    const leading = options.leading ?? size * 1.35;
    for (const line of wrapText(value, options.width ?? PAGE_WIDTH - MARGIN * 2, size, options.bold)) {
      this.ensure(leading);
      this.text(options.x ?? MARGIN, this.y, line, options);
      this.y -= leading;
    }
  }

  build(footer: string): Uint8Array {
    const objects: string[] = [];
    const pageCount = this.pages.length;
    // 1 catalog, 2 pages, 3 Helvetica, 4 Helvetica-Bold, then (page, content) pairs.
    const pageIds = this.pages.map((_, i) => 5 + i * 2);
    objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
    objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>`;
    objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
    objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
    this.pages.forEach((ops, i) => {
      const pageId = pageIds[i]!;
      const footerOps = [
        `BT 0.35 g /F1 8 Tf ${MARGIN} ${MARGIN - 20} Td (${escapePdf(toLatin1(footer))}) Tj ET`,
        `BT 0.35 g /F1 8 Tf ${(PAGE_WIDTH - MARGIN - textWidth(`Page ${i + 1} of ${pageCount}`, 8)).toFixed(2)} ${MARGIN - 20} Td (Page ${i + 1} of ${pageCount}) Tj ET`,
      ];
      const stream = [...ops, ...footerOps].join("\n");
      objects[pageId] =
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageId + 1} 0 R >>`;
      objects[pageId + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
    });

    let out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
    const offsets: number[] = [];
    for (let id = 1; id < objects.length; id += 1) {
      offsets[id] = out.length;
      out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
    }
    const xref = out.length;
    out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
    for (let id = 1; id < objects.length; id += 1) out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
    out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    // Every character is Latin-1, so one character is one byte.
    const bytes = new Uint8Array(out.length);
    for (let i = 0; i < out.length; i += 1) bytes[i] = out.charCodeAt(i) & 0xff;
    return bytes;
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatDate(value: string | null): string {
  if (!value) return "-";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return value;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

const formatBsb = (bsb: string) => (/^\d{6}$/.test(bsb) ? `${bsb.slice(0, 3)}-${bsb.slice(3)}` : bsb);
const formatAbnText = (abn: string | null | undefined) => {
  const d = (abn ?? "").replace(/\D/g, "");
  return d.length === 11 ? `${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}` : (abn ?? "");
};

function heading(status: InvoiceDetail["invoice"]["status"]): string {
  if (status === "draft") return "DRAFT INVOICE";
  if (status === "cancelled") return "TAX INVOICE - CANCELLED";
  if (status === "written_off") return "TAX INVOICE - WRITTEN OFF";
  return "TAX INVOICE";
}

export function renderInvoicePdf(detail: InvoiceDetail): Uint8Array {
  const { invoice } = detail;
  const pdf = new PdfWriter();
  const right = PAGE_WIDTH - MARGIN;
  const bank = invoice.bank_details;

  // Logo at the top left; the document heading and number on the right.
  pdf.draw(logoPdfOps(MARGIN, pdf.y + 14, 28).ops);
  pdf.text(right, pdf.y, heading(invoice.status), { size: 18, bold: true, align: "right", navy: true });
  pdf.text(right, pdf.y - 17, invoice.number_label ?? "Not yet numbered", { size: 11, bold: true, align: "right" });
  pdf.y -= 44;
  if (invoice.status === "draft") {
    pdf.paragraph("This is a draft for review. It is not a tax invoice and is not payable until it is issued.", { size: 9, grey: true });
  }
  if (invoice.is_synthetic) {
    pdf.paragraph("SYNTHETIC DATA - generated in simulation. Not a real invoice and not payable.", { size: 9, bold: true });
  }
  pdf.y -= 6;

  // Supplier (from the issued snapshot) and invoice facts.
  const top = pdf.y;
  if (bank) {
    pdf.text(MARGIN, pdf.y, bank.business_name, { size: 11, bold: true });
    pdf.y -= 14;
    pdf.text(MARGIN, pdf.y, `ABN ${formatAbnText(bank.abn)}`, { size: 9 });
    pdf.y -= 12;
    if (bank.business_address) pdf.paragraph(bank.business_address, { size: 9, width: 260, leading: 12 });
  } else {
    pdf.paragraph("Supplier details and bank details are added when the invoice is issued.", { size: 9, grey: true, width: 260 });
  }
  const leftBottom = pdf.y;
  let factsY = top;
  const facts: [string, string][] = [
    ["Issue date", formatDate(invoice.issue_date)],
    ["Due date", formatDate(invoice.due_date)],
    ["Payment terms", `${invoice.payment_terms_days} days`],
    ["Payment reference", invoice.payment_reference ?? "-"],
  ];
  if (detail.agreement_number !== null) facts.push(["Agreement", `A-${detail.agreement_number}`]);
  for (const [label, value] of facts) {
    pdf.text(right - 130, factsY, label, { size: 9, grey: true, align: "right" });
    pdf.text(right, factsY, value, { size: 9, bold: true, align: "right" });
    factsY -= 13;
  }
  pdf.y = Math.min(leftBottom, factsY) - 14;

  // Bill to.
  const customer = invoice.customer;
  pdf.text(MARGIN, pdf.y, "BILL TO", { size: 8, bold: true, grey: true });
  pdf.y -= 13;
  pdf.text(MARGIN, pdf.y, customer.business_name ?? detail.business.display_name, { size: 10, bold: true });
  pdf.y -= 13;
  if (customer.legal_name && customer.legal_name !== customer.business_name) {
    pdf.text(MARGIN, pdf.y, customer.legal_name, { size: 9 });
    pdf.y -= 12;
  }
  if (customer.abn) {
    pdf.text(MARGIN, pdf.y, `ABN ${formatAbnText(customer.abn)}`, { size: 9 });
    pdf.y -= 12;
  }
  if (customer.address) pdf.paragraph(customer.address, { size: 9, width: 300, leading: 12 });
  pdf.y -= 10;

  pdf.paragraph(invoice.title, { size: 11, bold: true });
  if (invoice.service_description) pdf.paragraph(invoice.service_description, { size: 9, grey: true, leading: 12 });
  pdf.y -= 8;

  // Lines.
  const colQty = right - 190;
  const colUnit = right - 95;
  const descWidth = colQty - MARGIN - 40;
  const tableHeader = () => {
    pdf.rect(MARGIN, pdf.y - 5, right - MARGIN, 18);
    pdf.text(MARGIN + 4, pdf.y, "Description", { size: 9, bold: true });
    pdf.text(colQty, pdf.y, "Qty", { size: 9, bold: true, align: "right" });
    pdf.text(colUnit, pdf.y, "Unit price", { size: 9, bold: true, align: "right" });
    pdf.text(right - 4, pdf.y, "Amount", { size: 9, bold: true, align: "right" });
    pdf.y -= 20;
  };
  pdf.ensure(40);
  tableHeader();
  const lines = detail.lines.filter((l) => !l.released);
  for (const line of lines) {
    const wrapped = wrapText(`${line.description} (case ${line.case_number})`, descWidth, 9);
    const height = wrapped.length * 12 + 6;
    if (pdf.y - height < MARGIN + 30) {
      pdf.newPage();
      tableHeader();
    }
    const rowTop = pdf.y;
    wrapped.forEach((text, i) => pdf.text(MARGIN + 4, rowTop - i * 12, text, { size: 9 }));
    pdf.text(colQty, rowTop, String(line.quantity), { size: 9, align: "right" });
    pdf.text(colUnit, rowTop, formatAudCents(line.unit_price_cents), { size: 9, align: "right" });
    pdf.text(right - 4, rowTop, formatAudCents(line.line_amount_cents), { size: 9, align: "right" });
    pdf.y = rowTop - height + 6;
    pdf.line(MARGIN, pdf.y + 2, right, pdf.y + 2, 0.85);
    pdf.y -= 10;
  }
  if (lines.length === 0) pdf.paragraph("No lines.", { size: 9, grey: true });

  // Totals.
  const outstanding = invoice.total_cents - invoice.paid_cents;
  const totals: [string, string, boolean][] = [
    ["Subtotal (excl. GST)", formatAudCents(invoice.subtotal_cents), false],
    [`GST (${(invoice.gst_rate_bps / 100).toFixed(invoice.gst_rate_bps % 100 === 0 ? 0 : 2)}%)`, formatAudCents(invoice.gst_cents), false],
    ["Total (incl. GST)", formatAudCents(invoice.total_cents), true],
  ];
  if (invoice.paid_cents > 0) totals.push(["Paid", formatAudCents(-invoice.paid_cents), false]);
  totals.push(["Amount due", formatAudCents(Math.max(outstanding, 0)), true]);
  pdf.ensure(totals.length * 15 + 10);
  pdf.y -= 4;
  for (const [label, value, bold] of totals) {
    pdf.text(colUnit, pdf.y, label, { size: 9, bold, align: "right" });
    pdf.text(right - 4, pdf.y, value, { size: 9, bold, align: "right" });
    pdf.y -= 15;
  }
  pdf.y -= 10;

  // Payment instructions come only from the approved snapshot.
  pdf.ensure(110);
  pdf.text(MARGIN, pdf.y, "HOW TO PAY", { size: 8, bold: true, grey: true });
  pdf.y -= 14;
  if (bank) {
    const rows: [string, string][] = [
      ["Bank", bank.bank_name],
      ["Account name", bank.account_name],
      ["BSB", formatBsb(bank.bsb)],
      ["Account number", bank.account_number],
      ["Reference", invoice.payment_reference ?? "-"],
    ];
    for (const [label, value] of rows) {
      pdf.text(MARGIN, pdf.y, label, { size: 9, grey: true });
      pdf.text(MARGIN + 100, pdf.y, value, { size: 9, bold: true });
      pdf.y -= 13;
    }
    pdf.y -= 4;
    pdf.paragraph(`Pay by bank transfer and quote the reference ${invoice.payment_reference ?? ""} so the payment is matched to this invoice.`, {
      size: 9,
      leading: 12,
    });
    if (bank.payment_instructions) pdf.paragraph(bank.payment_instructions, { size: 9, leading: 12, grey: true });
    pdf.paragraph("Our bank details never change by email. If you receive a message saying they have changed, call us before paying.", {
      size: 8,
      leading: 11,
      grey: true,
    });
  } else {
    pdf.paragraph("Bank details appear here once the invoice is issued.", { size: 9, grey: true });
  }

  const footer = `${invoice.number_label ?? "Draft invoice"}${invoice.is_synthetic ? " - synthetic data" : ""}`;
  return pdf.build(footer);
}

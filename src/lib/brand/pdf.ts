import { BRAND, LOGO_ICON, LOGO_WORDMARK } from "./logo";

/**
 * The logo as PDF drawing operators, for documents written by hand such as
 * the invoice PDF (FINANCIAL_LOGIC.md §3). The paths are vector, so nothing
 * is embedded or fetched and the logo stays sharp at any zoom.
 */

/** A hex colour as PDF fill-colour operands ("r g b"). */
export function pdfRgb(hex: string): string {
  const value = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!value) throw new Error(`Not a #rrggbb colour: ${hex}`);
  return [0, 2, 4].map((i) => round(parseInt(value.slice(i, i + 2), 16) / 255, 3)).join(" ");
}

function round(value: number, places = 2): string {
  const factor = 10 ** places;
  return String(Math.round(value * factor) / factor);
}

/**
 * Converts absolute SVG path data (M, L, C, Q and Z, the commands the logo
 * uses) into PDF path operators in the same coordinates. Quadratic curves
 * become the equivalent cubic. Relative or other commands are rejected.
 */
export function svgPathToPdf(d: string): string {
  const tokens = d.match(/[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? [];
  const out: string[] = [];
  let index = 0;
  let command = "";
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  const next = () => {
    const token = tokens[index++];
    if (token === undefined || /[A-Za-z]/.test(token)) throw new Error("Path data ended in the middle of a command.");
    return Number(token);
  };

  while (index < tokens.length) {
    const token = tokens[index]!;
    if (/[A-Za-z]/.test(token)) {
      if (!"MLCQZ".includes(token)) throw new Error(`Unsupported path command: ${token}`);
      command = token;
      index += 1;
      if (command === "Z") {
        out.push("h");
        x = startX;
        y = startY;
      }
      continue;
    }
    switch (command) {
      case "M":
        x = next();
        y = next();
        startX = x;
        startY = y;
        out.push(`${round(x)} ${round(y)} m`);
        command = "L"; // Further pairs after a move are lines.
        break;
      case "L":
        x = next();
        y = next();
        out.push(`${round(x)} ${round(y)} l`);
        break;
      case "C": {
        const points = [next(), next(), next(), next(), next(), next()];
        out.push(`${points.map((n) => round(n)).join(" ")} c`);
        x = points[4]!;
        y = points[5]!;
        break;
      }
      case "Q": {
        const qx = next();
        const qy = next();
        const endX = next();
        const endY = next();
        const points = [x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), endX + (2 / 3) * (qx - endX), endY + (2 / 3) * (qy - endY), endX, endY];
        out.push(`${points.map((n) => round(n)).join(" ")} c`);
        x = endX;
        y = endY;
        break;
      }
      default:
        throw new Error("Path data must start with a command.");
    }
  }
  return out.join(" ");
}

const box = (viewBox: string) => {
  const [x = 0, y = 0, width = 1, height = 1] = viewBox.split(" ").map(Number);
  return { x, y, width, height };
};

// Converted once: the logo never changes at run time.
const ICON = { box: box(LOGO_ICON.viewBox), ink: svgPathToPdf(LOGO_ICON.ink), accent: svgPathToPdf(LOGO_ICON.accent) };
const WORDMARK = { box: box(LOGO_WORDMARK.viewBox), ink: svgPathToPdf(LOGO_WORDMARK.ink), accent: svgPathToPdf(LOGO_WORDMARK.accent) };

/** Draws one piece of artwork with its view box scaled to `scale` and its top-left corner at (left, top). */
function artwork(piece: typeof ICON, scale: number, left: number, top: number): string {
  // PDF's y axis points up and SVG's down: flip it, and move the view box origin to (left, top).
  const matrix = [scale, 0, 0, -scale, left - piece.box.x * scale, top + piece.box.y * scale].map((n) => round(n, 4)).join(" ");
  return `q ${matrix} cm ${pdfRgb(BRAND.navy)} rg ${piece.ink} f ${pdfRgb(BRAND.emerald)} rg ${piece.accent} f Q`;
}

/**
 * The logo (mark and wordmark side by side, in the same proportions as the
 * app's BrandMark) with its top-left corner at (x, top) in PDF points and the
 * mark `height` points tall. Returns the operators and the logo's width.
 */
export function logoPdfOps(x: number, top: number, height: number): { ops: string; width: number } {
  const iconScale = height / ICON.box.height;
  const wordHeight = (height * 16) / 28;
  const wordScale = wordHeight / WORDMARK.box.height;
  const gap = (height * 8) / 28;
  const wordLeft = x + ICON.box.width * iconScale + gap;
  const ops = [artwork(ICON, iconScale, x, top), artwork(WORDMARK, wordScale, wordLeft, top - (height - wordHeight) / 2)].join("\n");
  return { ops, width: wordLeft - x + WORDMARK.box.width * wordScale };
}

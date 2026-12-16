/**
 * Importing an HTML file into a template version (EMAIL_ENGINE.md §2.3).
 *
 * The database refuses HTML with scripts, frames, forms, event handlers or
 * `javascript:` links (`private.validate_template_content`). A file made in an
 * editor or downloaded from a web tool often has some of those, or is a whole
 * web page with the email inside it. `prepareUploadedHtml` removes what is not
 * allowed and, when the file is an interactive page, keeps only the email
 * part (the largest outermost table, or an element named "mail"/"email").
 * A file that needs no change is kept byte for byte, so `{{variable}}` tags in
 * it stay exactly where they are. Browser-only: it uses DOMParser.
 */

export const MAX_TEMPLATE_HTML = 200_000;
/** Same test as the database's template check. */
export const BLOCKED_HTML = /<\s*(script|iframe|object|embed|form)\b|\son[a-z]+\s*=|javascript:/i;

type Parse = (html: string) => Document;
const defaultParse: Parse = (html) => new DOMParser().parseFromString(html, "text/html");

export interface HtmlImportRemoval {
  label: string;
  count: number;
}

export type HtmlImportResult =
  | {
      ok: true;
      html: string;
      /** The document's <title>, a likely subject. */
      title: string | null;
      removed: HtmlImportRemoval[];
      /** Only the email part of a larger page was kept. */
      extracted: boolean;
      /** The file was rewritten (cleaned), so template tags should be checked. */
      rewritten: boolean;
    }
  | { ok: false; error: string };

const GROUPS: { label: string; selector: string }[] = [
  { label: "scripts", selector: "script, noscript" },
  { label: "frames and embedded objects", selector: "iframe, frame, frameset, object, embed, applet" },
  { label: "forms and form controls", selector: "form, input, textarea, select, button, datalist, option, optgroup" },
  { label: "external stylesheets and page settings", selector: "link, base, meta[http-equiv], template, dialog" },
];
const UNSAFE_URL = /^\s*(javascript|vbscript|data\s*:\s*text\/html)/i;
const URL_ATTRS = ["href", "src", "action", "formaction", "background", "xlink:href", "poster"];
const NAMED_EMAIL = /(^|[\s_-])(e-?mail|mail|message)([\s_-]|$)/i;
const TOKEN = /\{\{[^}]*\}\}/g;

function cleanAttributes(root: Element): number {
  let count = 0;
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || name === "srcdoc" || name === "contenteditable") {
        el.removeAttribute(attr.name);
        count += 1;
      } else if (URL_ATTRS.includes(name) && UNSAFE_URL.test(attr.value)) {
        el.removeAttribute(attr.name);
        count += 1;
      }
    }
  }
  return count;
}

function textLength(el: Element): number {
  return (el.textContent ?? "").replace(/\s+/g, " ").trim().length;
}

/** The email inside a larger page: an element named like one, else the outermost table with the most text. */
function emailPart(body: HTMLElement): Element | null {
  const tables = Array.from(body.querySelectorAll("table")).filter((t) => !t.parentElement?.closest("table"));
  const named = Array.from(body.querySelectorAll("[id], [class]")).filter(
    (el) => NAMED_EMAIL.test(el.id) || NAMED_EMAIL.test(typeof el.className === "string" ? el.className : ""),
  );
  const candidates = [...tables, ...named].filter((el) => textLength(el) > 40);
  if (candidates.length === 0) return null;
  // A table is the email itself; a named wrapper only counts when it holds more than its tables.
  return candidates.sort((a, b) => textLength(b) - textLength(a) || (a.tagName === "TABLE" ? -1 : 1))[0]!;
}

export function prepareUploadedHtml(raw: string, parse: Parse = defaultParse): HtmlImportResult {
  if (!raw.trim()) return { ok: false, error: "The file is empty." };
  const doc = parse(raw);
  const title = doc.querySelector("title")?.textContent?.replace(/\s+/g, " ").trim() || null;
  const interactive = Boolean(doc.querySelector("form, input, textarea, select, button, script"));

  const removed: HtmlImportRemoval[] = [];
  for (const g of GROUPS) {
    const found = Array.from(doc.querySelectorAll(g.selector));
    // Count outermost matches only (a form's own fields go with it).
    const outer = found.filter((el) => !found.some((other) => other !== el && other.contains(el)));
    if (outer.length > 0) removed.push({ label: g.label, count: outer.length });
    for (const el of outer) el.remove();
  }
  const attrs = cleanAttributes(doc.documentElement);
  if (attrs > 0) removed.push({ label: "event handlers and script links", count: attrs });

  let html: string;
  let extracted = false;
  const part = interactive ? emailPart(doc.body) : null;
  if (part) {
    extracted = true;
    html = part.tagName === "TABLE" ? part.outerHTML : part.innerHTML;
  } else if (removed.length === 0) {
    html = raw.trim();
  } else if (/<html[\s>]/i.test(raw) || /<body[\s>]/i.test(raw)) {
    html = `<!doctype html>\n${doc.documentElement.outerHTML}`;
  } else {
    html = doc.body.innerHTML;
  }
  html = html.trim();

  if (!html) return { ok: false, error: "Nothing was left after removing scripts, forms and frames." };
  if (html.length > MAX_TEMPLATE_HTML) {
    return { ok: false, error: `The HTML is ${html.length.toLocaleString("en-AU")} characters; the limit is ${MAX_TEMPLATE_HTML.toLocaleString("en-AU")}.` };
  }
  const blocked = BLOCKED_HTML.exec(html);
  if (blocked) {
    const at = Math.max(0, blocked.index - 30);
    return { ok: false, error: `The HTML still contains something email templates may not: "…${html.slice(at, blocked.index + 30)}…". Remove it and upload again.` };
  }
  return { ok: true, html, title, removed, extracted, rewritten: html !== raw.trim() };
}

/** `{{…}}` tags in order, to show whether an import kept them all. */
export function templateTags(source: string): string[] {
  return source.match(TOKEN) ?? [];
}

const PARAGRAPH = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE", "UL", "OL", "TABLE", "HR", "ADDRESS"]);
const LINE = new Set(["DIV", "SECTION", "ARTICLE", "HEADER", "FOOTER", "MAIN", "ASIDE", "NAV", "CENTER", "TR", "TBODY", "THEAD", "TFOOT", "DT", "DD", "FIGURE", "FIGCAPTION"]);

/**
 * A plain-text version of an HTML email: paragraphs and rows on their own
 * lines, list items with dashes, links as "text (address)", images dropped.
 * Template tags are kept as written. A starting point to check, not a
 * replacement for writing the text part (EMAIL_ENGINE.md §2.3).
 */
export function htmlToPlainText(html: string, parse: Parse = defaultParse): string {
  const doc = parse(html);
  for (const el of Array.from(doc.querySelectorAll("head, style, script, noscript, title, template"))) el.remove();
  let out = "";
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      out += (node.textContent ?? "").replace(/\s+/g, " ");
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName;
    if (tag === "BR") {
      out += "\n";
      return;
    }
    if (tag === "IMG") return;
    if (tag === "HR") {
      out += "\n\n";
      return;
    }
    if (PARAGRAPH.has(tag)) out += "\n\n";
    else if (LINE.has(tag)) out += "\n";
    if (tag === "LI") out += "\n- ";
    const before = out.length;
    for (const child of Array.from(el.childNodes)) walk(child);
    if (tag === "A") {
      const href = el.getAttribute("href")?.trim();
      const text = out.slice(before).trim();
      if (href && /^(https?:|mailto:|\{\{)/i.test(href) && !text.includes(href.replace(/^mailto:/i, ""))) {
        out += ` (${href.replace(/^mailto:/i, "")})`;
      }
    }
    if (tag === "TD" || tag === "TH") out += " ";
    if (PARAGRAPH.has(tag)) out += "\n\n";
    else if (LINE.has(tag) || tag === "LI") out += "\n";
  };
  walk(doc.body);
  return out
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

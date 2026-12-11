import { isTemplateVariable, type TemplateVariable } from "./variables";

/**
 * The template language (EMAIL_ENGINE.md §2.3): `{{variable}}` and
 * `{{#if variable}}…{{else}}…{{/if}}`. No loops, helpers or code. Unknown
 * variables are errors. HTML output escapes every value; the text part is
 * rendered on its own, never derived from HTML.
 */
export type TemplateNode =
  | { type: "text"; value: string }
  | { type: "var"; name: TemplateVariable }
  | { type: "if"; name: TemplateVariable; then: TemplateNode[]; else: TemplateNode[] };

export class TemplateSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemplateSyntaxError";
  }
}

const TAG = /\{\{\s*(#if\s+([A-Za-z_][A-Za-z0-9_]*)|else|\/if|([A-Za-z_][A-Za-z0-9_]*))\s*\}\}/g;
const MAX_DEPTH = 3;

export function parseTemplate(source: string): TemplateNode[] {
  const root: TemplateNode[] = [];
  const stack: { node: Extract<TemplateNode, { type: "if" }>; inElse: boolean }[] = [];
  const current = () => {
    const top = stack.at(-1);
    return top ? (top.inElse ? top.node.else : top.node.then) : root;
  };
  let last = 0;
  for (const match of source.matchAll(TAG)) {
    if (match.index > last) current().push({ type: "text", value: source.slice(last, match.index) });
    last = match.index + match[0].length;
    const [, tag, ifName, varName] = match;
    if (ifName !== undefined) {
      if (!isTemplateVariable(ifName)) throw new TemplateSyntaxError(`Unknown variable {{#if ${ifName}}}.`);
      if (stack.length >= MAX_DEPTH) throw new TemplateSyntaxError(`Conditionals nest at most ${MAX_DEPTH} deep.`);
      const node = { type: "if" as const, name: ifName, then: [], else: [] };
      current().push(node);
      stack.push({ node, inElse: false });
    } else if (tag === "else") {
      const top = stack.at(-1);
      if (!top || top.inElse) throw new TemplateSyntaxError("{{else}} without a matching {{#if}}.");
      top.inElse = true;
    } else if (tag === "/if") {
      if (!stack.pop()) throw new TemplateSyntaxError("{{/if}} without a matching {{#if}}.");
    } else if (varName !== undefined) {
      if (!isTemplateVariable(varName)) throw new TemplateSyntaxError(`Unknown variable {{${varName}}}.`);
      current().push({ type: "var", name: varName });
    }
  }
  if (stack.length > 0) throw new TemplateSyntaxError("A {{#if}} is not closed with {{/if}}.");
  if (last < source.length) current().push({ type: "text", value: source.slice(last) });
  return root;
}

/** Variables used anywhere, and those used outside any conditional (which must have a value). */
export function templateVariables(nodes: readonly TemplateNode[]): { all: Set<TemplateVariable>; unconditional: Set<TemplateVariable> } {
  const all = new Set<TemplateVariable>();
  const unconditional = new Set<TemplateVariable>();
  const walk = (list: readonly TemplateNode[], guarded: boolean) => {
    for (const n of list) {
      if (n.type === "var") {
        all.add(n.name);
        if (!guarded) unconditional.add(n.name);
      } else if (n.type === "if") {
        all.add(n.name);
        walk(n.then, true);
        walk(n.else, true);
      }
    }
  };
  walk(nodes, false);
  return { all, unconditional };
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export type TemplateValues = Partial<Record<TemplateVariable, string | null | undefined>>;

const present = (v: string | null | undefined): v is string => typeof v === "string" && v.trim() !== "";

function renderNodes(nodes: readonly TemplateNode[], values: TemplateValues, html: boolean, missing: Set<string>): string {
  let out = "";
  for (const n of nodes) {
    if (n.type === "text") out += n.value;
    else if (n.type === "var") {
      const v = values[n.name];
      if (present(v)) out += html ? escapeHtml(v) : v;
      else missing.add(n.name);
    } else {
      out += renderNodes(present(values[n.name]) ? n.then : n.else, values, html, missing);
    }
  }
  return out;
}

export interface TemplateContent {
  subject: string;
  text_body: string;
  html_body: string | null;
  variables: readonly { name: string; required: boolean }[];
}

export type RenderResult =
  | { ok: true; subject: string; text: string; html: string | null }
  | { ok: false; error: string; missing: string[] };

/**
 * Renders all parts. A declared-required variable, or any variable used
 * outside a conditional, that resolves to empty blocks the send.
 */
export function renderTemplate(content: TemplateContent, values: TemplateValues): RenderResult {
  let subjectNodes: TemplateNode[];
  let textNodes: TemplateNode[];
  let htmlNodes: TemplateNode[] | null;
  try {
    subjectNodes = parseTemplate(content.subject);
    textNodes = parseTemplate(content.text_body);
    htmlNodes = content.html_body ? parseTemplate(content.html_body) : null;
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "The template could not be parsed.", missing: [] };
  }
  const missing = new Set<string>();
  const subject = renderNodes(subjectNodes, values, false, missing).replace(/[\r\n]+/g, " ").trim();
  const text = renderNodes(textNodes, values, false, missing);
  const html = htmlNodes ? renderNodes(htmlNodes, values, true, missing) : null;
  for (const v of content.variables) if (v.required && !present(values[v.name as TemplateVariable])) missing.add(v.name);
  if (missing.size > 0) {
    const names = [...missing].sort();
    return { ok: false, error: `Missing required variable${names.length > 1 ? "s" : ""}: ${names.join(", ")}.`, missing: names };
  }
  return { ok: true, subject: subject.slice(0, 300), text, html };
}

/** Save-time check (the database checks variable names again). */
export function validateTemplateContent(content: Pick<TemplateContent, "subject" | "text_body" | "html_body">): string | null {
  try {
    parseTemplate(content.subject);
    parseTemplate(content.text_body);
    if (content.html_body) parseTemplate(content.html_body);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "The template could not be parsed.";
  }
}

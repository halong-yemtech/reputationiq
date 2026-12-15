/**
 * Repository git policy: branch names, commit messages, identities and
 * secrets. Pure functions, shared by the local git hooks
 * (scripts/git/hooks.mts) and CI. The rules are explained in
 * docs/GIT_WORKFLOW.md; change both together.
 */

/** Conventional Commits types. Branch prefixes use the same list. */
export const COMMIT_TYPES = [
  "feat",
  "fix",
  "docs",
  "refactor",
  "perf",
  "test",
  "build",
  "ci",
  "chore",
  "revert",
  "style",
] as const;

/** Optional commit scopes: one area of the product or repository. Extend as phases add areas. */
export const COMMIT_SCOPES = [
  // Platform
  "db",
  "auth",
  "rbac",
  "events",
  "jobs",
  "worker",
  "automation",
  "exceptions",
  "audit",
  "settings",
  "security",
  "ui",
  "api",
  // Phase 2: data acquisition
  "providers",
  "discovery",
  "businesses",
  "identity",
  "coverage",
  // Later phases
  "reviews",
  "opportunities",
  "consent",
  "email",
  "outreach",
  "negotiation",
  "pricing",
  "agreements",
  "cases",
  "billing",
  "payments",
  "analytics",
  "simulation",
  "compliance",
  // Repository
  "deps",
  "config",
  "git",
  "release",
] as const;

export const MAX_HEADER_LENGTH = 72;
export const MAX_BODY_LINE_LENGTH = 100;
export const MAX_BRANCH_LENGTH = 60;
/**
 * Long-lived branches. They change only by merging a pull request, are never
 * force-pushed or deleted, and are never committed to directly:
 * - develop: integration; every unit of work is squash-merged here;
 * - staging: release candidates, merged from develop;
 * - main: releases, merged from staging.
 */
export const PROTECTED_BRANCHES = ["main", "staging", "develop"] as const;

/**
 * The branches a pull request into staging or main may come from. A fix/
 * branch may also go straight to either as a hotfix (then merge main back
 * into develop). Pull requests into develop may come from any work branch,
 * or from staging or main to bring a hotfix back.
 */
export const PULL_REQUEST_SOURCES: Readonly<Record<string, readonly string[]>> = {
  staging: ["develop"],
  main: ["staging"],
};

/**
 * Commit messages, pull request text, branch names and identities must not
 * name or credit an AI assistant. Every commit is the repository owner's.
 */
const FORBIDDEN_CONTENT: { pattern: RegExp; reason: string }[] = [
  { pattern: /claude/i, reason: "mentions an AI assistant (Claude)" },
  { pattern: /anthropic/i, reason: "mentions an AI vendor (Anthropic)" },
  { pattern: /^\s*co-authored-by\s*:/im, reason: "has a Co-authored-by trailer (commits carry only the owner's identity)" },
  {
    pattern: /\b(generated|written|created|authored)\s+(with|by|using)\s+(an?\s+)?(ai|llm|assistant|agent|copilot|chatgpt|gpt)\b/i,
    reason: "credits an AI tool",
  },
  { pattern: /\b(ai|llm)[- ](generated|assisted|authored)\b/i, reason: "credits an AI tool" },
  { pattern: /\u{1F916}/u, reason: "contains the robot emoji used by AI attribution lines" },
];

export interface Violation {
  rule: string;
  message: string;
}

/** Problems with free text (commit message, PR title or body, branch name, identity). */
export function forbiddenContent(text: string, where: string): Violation[] {
  return FORBIDDEN_CONTENT.filter(({ pattern }) => pattern.test(text)).map(({ reason }) => ({
    rule: "no-ai-attribution",
    message: `${where} ${reason}.`,
  }));
}

// ---------------------------------------------------------------------------
// Branches
// ---------------------------------------------------------------------------

const BRANCH_PATTERN = new RegExp(`^(${COMMIT_TYPES.join("|")})/[a-z0-9]+(-[a-z0-9]+)*$`);

/** `<type>/<short-kebab-description>`, e.g. `feat/review-retrieval` or `fix/p2-cron-schedules`. */
export function checkBranchName(branch: string): Violation[] {
  const violations: Violation[] = [];
  if ((PROTECTED_BRANCHES as readonly string[]).includes(branch)) return violations;
  if (!BRANCH_PATTERN.test(branch)) {
    violations.push({
      rule: "branch-name",
      message: `Branch "${branch}" must look like <type>/<short-description> in lower-case kebab case, with type one of: ${COMMIT_TYPES.join(", ")}. Example: feat/review-retrieval.`,
    });
  }
  if (branch.length > MAX_BRANCH_LENGTH) {
    violations.push({ rule: "branch-name", message: `Branch names are at most ${MAX_BRANCH_LENGTH} characters.` });
  }
  return [...violations, ...forbiddenContent(branch, `Branch "${branch}"`)];
}

/** Promotions follow develop → staging → main (see PULL_REQUEST_SOURCES). */
export function checkPullRequestTarget(head: string, base: string): Violation[] {
  const sources = PULL_REQUEST_SOURCES[base];
  if (!sources || sources.includes(head) || head.startsWith("fix/")) return [];
  // develop is one step short of main; anything else starts its way in develop.
  const next =
    head === "develop"
      ? "Promote develop into staging first, then staging into main."
      : "Open it into develop instead; it reaches staging and main by promotion.";
  return [
    {
      rule: "pull-request-target",
      message: `Pull requests into ${base} come from ${sources.join(" or ")}, or from a fix/ branch for a hotfix; "${head}" cannot. ${next}`,
    },
  ];
}

/** Release tags only: `vMAJOR.MINOR.PATCH`. */
export function checkTagName(tag: string): Violation[] {
  return /^v\d+\.\d+\.\d+$/.test(tag)
    ? []
    : [{ rule: "tag-name", message: `Tag "${tag}" must be a release version such as v1.2.0.` }];
}

// ---------------------------------------------------------------------------
// Commit messages
// ---------------------------------------------------------------------------

const SCISSORS = /^# -+ >8 -+$/m;

/** The message git will record: comment lines and everything below the scissors line removed. */
export function cleanMessage(raw: string, commentChar = "#"): string {
  const cut = raw.split(SCISSORS)[0] ?? "";
  return cut
    .split("\n")
    .filter((line) => !line.startsWith(commentChar))
    .join("\n")
    .replace(/\s+$/, "");
}

const HEADER_PATTERN = /^(?<type>[a-z]+)(?:\((?<scope>[^()]*)\))?(?<breaking>!)?: (?<subject>.*)$/;
const NON_IMPERATIVE =
  /^(added|adds|adding|fixed|fixes|fixing|updated|updates|updating|removed|removes|removing|changed|changes|changing|created|creates|implemented|implements|refactored|refactors|improved|improves|moved|moves|renamed|renames)\b/i;

export interface MessageOptions {
  /** Allow `fixup!`/`squash!` commits (local work in progress; never merged). */
  allowAutosquash?: boolean;
  /**
   * A squash commit GitHub made from a pull request. GitHub adds ` (#123)` to
   * the title, which does not count towards the header limit, and the body is
   * the pull request description (Markdown, not wrapped), so line length is not
   * checked. The title and description were checked on the pull request.
   */
  squashMerge?: boolean;
}

/** What GitHub appends to a pull request title when it squash-merges it. */
const SQUASH_SUFFIX = / \(#\d+\)$/;

/** Validates a cleaned commit message (see cleanMessage). */
export function checkCommitMessage(message: string, options: MessageOptions = {}): Violation[] {
  const violations: Violation[] = [];
  const lines = message.split("\n");
  const header = lines[0] ?? "";
  const add = (rule: string, text: string) => violations.push({ rule, message: text });

  violations.push(...forbiddenContent(message, "The commit message"));

  if (message.trim() === "") {
    add("header", "The commit message is empty.");
    return violations;
  }
  // Messages git writes itself.
  if (/^Revert ".+"$/.test(header)) return violations;
  if (/^(fixup|squash|amend)! /.test(header)) {
    if (!options.allowAutosquash) {
      add("autosquash", "fixup!/squash! commits must be squashed (git rebase -i --autosquash develop) before they are merged.");
    }
    return violations;
  }

  const match = HEADER_PATTERN.exec(header);
  if (!match?.groups) {
    add(
      "header",
      `The first line must be "<type>(<scope>): <subject>", for example "fix(db): use cron syntax pg_cron accepts". Got: "${header}".`,
    );
    return violations;
  }
  const { type = "", scope, subject = "" } = match.groups;
  if (!(COMMIT_TYPES as readonly string[]).includes(type)) {
    add("type", `Type "${type}" is not one of: ${COMMIT_TYPES.join(", ")}.`);
  }
  if (scope !== undefined && !(COMMIT_SCOPES as readonly string[]).includes(scope)) {
    add("scope", `Scope "${scope}" is not one of: ${COMMIT_SCOPES.join(", ")}. Leave it out, or add a new area to scripts/git/policy.ts.`);
  }
  const measured = options.squashMerge ? header.replace(SQUASH_SUFFIX, "") : header;
  if (measured.length > MAX_HEADER_LENGTH) {
    add("header-length", `The first line is ${measured.length} characters; the limit is ${MAX_HEADER_LENGTH}.`);
  }
  if (subject.trim().length < 4) add("subject", "The subject is too short to say what changed.");
  if (subject !== subject.trim()) add("subject", "The subject has extra spaces.");
  if (/^[A-Z][a-z]/.test(subject)) add("subject-case", "Start the subject with a lower-case letter (acronyms such as ABN are fine).");
  if (/[.!?]$/.test(subject)) add("subject-punctuation", "Do not end the subject with punctuation.");
  if (NON_IMPERATIVE.test(subject)) add("subject-mood", 'Write the subject in the imperative: "add", "fix", "update", not "added" or "adds".');

  if (lines.length > 1 && (lines[1] ?? "").trim() !== "") {
    add("body", "Leave one blank line between the subject and the body.");
  }
  lines.slice(2).forEach((line, index) => {
    if (!options.squashMerge && line.length > MAX_BODY_LINE_LENGTH && !/:\/\//.test(line)) {
      add("body-line-length", `Body line ${index + 3} is ${line.length} characters; wrap at ${MAX_BODY_LINE_LENGTH}.`);
    }
  });
  return violations;
}

/** A pull request title becomes the squash commit's first line, so it follows the same rules. */
export function checkPullRequest(title: string, body: string): Violation[] {
  return [
    ...checkCommitMessage(title).map((v) => ({ ...v, message: `Pull request title: ${v.message}` })),
    ...forbiddenContent(body, "The pull request description"),
  ];
}

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

export interface Identity {
  name: string;
  email: string;
}

/** `Name <email> 1700000000 +1000` (git var GIT_AUTHOR_IDENT) → name and email. */
export function parseIdent(ident: string): Identity | null {
  const match = /^(.*?) <([^>]*)>/.exec(ident.trim());
  return match ? { name: match[1] ?? "", email: match[2] ?? "" } : null;
}

/**
 * Author and committer must be the configured owner identity (locally), or one
 * of the allowed emails (CI). GitHub's own committer identity is accepted for
 * merges made in the GitHub interface.
 */
export function checkIdentity(
  role: "author" | "committer",
  actual: Identity,
  expected: { identity?: Identity; allowedEmails?: string[] },
): Violation[] {
  const violations = forbiddenContent(`${actual.name} <${actual.email}>`, `The ${role} identity`);
  if (!actual.name.trim() || !actual.email.trim()) {
    violations.push({ rule: "identity", message: `The ${role} has no name or email. Set git config user.name and user.email.` });
    return violations;
  }
  const isGitHub = role === "committer" && actual.email === "noreply@github.com";
  if (expected.identity && !isGitHub) {
    if (actual.email.toLowerCase() !== expected.identity.email.toLowerCase() || actual.name !== expected.identity.name) {
      violations.push({
        rule: "identity",
        message: `The ${role} is "${actual.name} <${actual.email}>", not your configured identity "${expected.identity.name} <${expected.identity.email}>". Do not override the author or committer.`,
      });
    }
  }
  if (expected.allowedEmails && expected.allowedEmails.length > 0 && !isGitHub) {
    const allowed = expected.allowedEmails.map((e) => e.trim().toLowerCase()).filter(Boolean);
    if (!allowed.includes(actual.email.toLowerCase())) {
      violations.push({ rule: "identity", message: `The ${role} email ${actual.email} is not an allowed author email.` });
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

/** Files that must never be committed. `.env.example` holds placeholders only. */
export function forbiddenPath(path: string): string | null {
  const name = path.split("/").pop() ?? path;
  if (/^\.env(\..+)?$/.test(name) && name !== ".env.example") return "environment files hold secrets";
  if (/\.(pem|key|p12|pfx)$/i.test(name) || /^id_(rsa|ed25519|ecdsa)$/.test(name)) return "key material";
  if (/(^|\/)supabase\/\.temp\//.test(path)) return "Supabase CLI link state";
  if (/(^|\/)\.vercel\//.test(path)) return "Vercel project state";
  return null;
}

const SECRET_PATTERNS: { pattern: RegExp; label: string }[] = [
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, label: "GitHub token" },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{50,}\b/, label: "GitHub fine-grained token" },
  { pattern: /\bsbp_[a-f0-9]{40}\b/, label: "Supabase access token" },
  { pattern: /\bsb_secret_[A-Za-z0-9_-]{16,}/, label: "Supabase secret key" },
  { pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/, label: "AI provider API key" },
  { pattern: /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}\b/, label: "Resend API key" },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/, label: "AWS access key" },
  { pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, label: "JSON web token" },
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, label: "private key" },
  { pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@"'`]+:[^\s/@"'`]+@/i, label: "credentials in a URL" },
];

/** Obvious placeholders, judged on the matched value only (not the rest of the line). */
const PLACEHOLDER_VALUE = /placeholder|example|dummy|fake|not[_-]a[_-]real|x{8,}|0{8,}/i;
const PLACEHOLDER_URL_PASSWORD = /:\/\/[^:/]+:(pass|password|postgres|changeme|secret)@$/i;

/** Secret-looking values on one added line. Placeholders such as sb_secret_xxxxxxxx are allowed. */
export function secretsInLine(line: string): string[] {
  const found = new Set<string>();
  for (const { pattern, label } of SECRET_PATTERNS) {
    const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    for (const match of line.matchAll(global)) {
      const value = match[0];
      if (PLACEHOLDER_VALUE.test(value) || PLACEHOLDER_URL_PASSWORD.test(value)) continue;
      found.add(label);
    }
  }
  return [...found];
}

/** A remote URL with an embedded username or token, e.g. https://<token>@github.com/... */
export function remoteUrlHasCredentials(url: string): boolean {
  return /^https?:\/\/[^/]*@/i.test(url.trim());
}

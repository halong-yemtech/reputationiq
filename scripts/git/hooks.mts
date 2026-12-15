/**
 * Git hooks and the CI policy check (rules in docs/GIT_WORKFLOW.md, logic in
 * ./policy.ts). `pnpm install` points git at .githooks, which call:
 *
 *   tsx scripts/git/hooks.mts commit-msg <message-file>
 *   tsx scripts/git/hooks.mts pre-commit
 *   tsx scripts/git/hooks.mts pre-push <remote> <url>     (refs on stdin)
 *   tsx scripts/git/hooks.mts ci                          (GitHub Actions)
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
  checkBranchName,
  checkCommitMessage,
  checkIdentity,
  checkPullRequest,
  checkPullRequestTarget,
  checkTagName,
  cleanMessage,
  forbiddenPath,
  parseIdent,
  PROTECTED_BRANCHES,
  remoteUrlHasCredentials,
  secretsInLine,
  type Identity,
  type Violation,
} from "./policy";

const ZERO_SHA = /^0+$/;
const MAX_BUFFER = 256 * 1024 * 1024;

function git(args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: MAX_BUFFER }).trimEnd();
}

function gitOrNull(args: string[]): string | null {
  try {
    return git(args);
  } catch {
    return null;
  }
}

function fail(title: string, violations: Violation[]): never {
  console.error(`\n✖ ${title}\n`);
  for (const v of violations) console.error(`  • ${v.message}`);
  console.error("\nRules: docs/GIT_WORKFLOW.md\n");
  process.exit(1);
}

const isProtected = (branch: string) => (PROTECTED_BRANCHES as readonly string[]).includes(branch);

function configuredIdentity(): Identity | null {
  const name = gitOrNull(["config", "user.name"]);
  const email = gitOrNull(["config", "user.email"]);
  return name && email ? { name, email } : null;
}

function commentChar(): string {
  const value = gitOrNull(["config", "core.commentChar"]);
  return value && value.length === 1 ? value : "#";
}

/** Message and identity checks for one existing commit. */
function checkCommit(
  sha: string,
  expected: { identity?: Identity; allowedEmails?: string[] },
  allowAutosquash: boolean,
): Violation[] {
  const short = sha.slice(0, 8);
  const message = cleanMessage(git(["log", "-1", "--format=%B", sha]), commentChar());
  const [an = "", ae = "", cn = "", ce = ""] = git(["log", "-1", "--format=%an%x00%ae%x00%cn%x00%ce", sha]).split("\0");
  // GitHub commits a squash merge made in its interface (merge commits are skipped by --no-merges).
  const squashMerge = ce.toLowerCase() === "noreply@github.com";
  return [
    ...checkCommitMessage(message, { allowAutosquash, squashMerge }),
    ...checkIdentity("author", { name: an, email: ae }, expected),
    ...checkIdentity("committer", { name: cn, email: ce }, expected),
  ].map((v) => ({ ...v, message: `${short} ${message.split("\n")[0]}: ${v.message}` }));
}

// ---------------------------------------------------------------------------

function commitMsg(file: string | undefined): void {
  if (!file) fail("commit-msg hook called without a message file", []);
  const message = cleanMessage(readFileSync(file, "utf8"), commentChar());
  const violations = checkCommitMessage(message, { allowAutosquash: true });

  const expected = configuredIdentity();
  if (!expected) {
    violations.push({ rule: "identity", message: "Set your identity first: git config user.name and git config user.email." });
  } else {
    // git exports GIT_AUTHOR_* to hooks, so --author and environment overrides are seen here.
    for (const role of ["author", "committer"] as const) {
      const ident = parseIdent(git(["var", role === "author" ? "GIT_AUTHOR_IDENT" : "GIT_COMMITTER_IDENT"]));
      if (ident) violations.push(...checkIdentity(role, ident, { identity: expected }));
    }
  }
  if (violations.length > 0) fail("Commit rejected: the message or identity breaks the repository rules", violations);
}

function preCommit(): void {
  const violations: Violation[] = [];
  const branch = gitOrNull(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const hasCommits = gitOrNull(["rev-parse", "--verify", "--quiet", "HEAD"]) !== null;

  if (branch && isProtected(branch) && hasCommits) {
    violations.push({
      rule: "protected-branch",
      message: `Do not commit to ${branch}. Start a work branch: git switch -c feat/<short-description> (changes stay staged).`,
    });
  } else if (branch && !isProtected(branch)) {
    violations.push(...checkBranchName(branch));
  }

  const files = git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]).split("\0").filter(Boolean);
  for (const path of files) {
    const reason = forbiddenPath(path);
    if (reason) violations.push({ rule: "secrets", message: `${path} must not be committed (${reason}). Unstage it: git restore --staged ${path}` });
  }

  const diff = git(["diff", "--cached", "--no-color", "--no-ext-diff", "-U0", "--diff-filter=ACMR", "--", ".", ":(exclude)pnpm-lock.yaml"]);
  let file = "";
  let lineNo = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      file = line.replace(/^\+\+\+ (b\/)?/, "");
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) {
      lineNo = Number(hunk[1]);
      continue;
    }
    if (line.startsWith("+")) {
      const labels = secretsInLine(line.slice(1));
      if (labels.length > 0) {
        violations.push({ rule: "secrets", message: `${file}:${lineNo} looks like a secret (${labels.join(", ")}). Move it to an ignored .env file.` });
      }
      lineNo += 1;
    }
  }
  if (violations.length > 0) fail("Commit rejected", violations);
}

function prePush(remote: string | undefined, url: string | undefined): void {
  const violations: Violation[] = [];
  if (url && remoteUrlHasCredentials(url)) {
    violations.push({
      rule: "remote-credentials",
      message: `The remote "${remote}" URL contains a username or token. Remove it (git remote set-url ${remote} https://github.com/<owner>/<repo>.git) and use a credential helper or SSH instead.`,
    });
  }

  const expected = configuredIdentity();
  if (!expected) violations.push({ rule: "identity", message: "Set git config user.name and user.email." });

  let branchUpdates = 0;
  const input = readFileSync(0, "utf8").trim();
  for (const line of input ? input.split("\n") : []) {
    const [, localSha = "", remoteRef = "", remoteSha = ""] = line.trim().split(/\s+/);
    if (remoteRef.startsWith("refs/tags/")) {
      if (!ZERO_SHA.test(localSha)) violations.push(...checkTagName(remoteRef.slice("refs/tags/".length)));
      continue;
    }
    const branch = remoteRef.replace(/^refs\/heads\//, "");
    if (ZERO_SHA.test(localSha)) {
      if (isProtected(branch)) violations.push({ rule: "protected-branch", message: `${branch} must never be deleted.` });
      continue;
    }
    if (isProtected(branch)) {
      if (!ZERO_SHA.test(remoteSha)) {
        violations.push({
          rule: "protected-branch",
          message: `Do not push to ${branch}. Push your work branch and open a pull request; ${branch} changes only by merging one.`,
        });
        continue;
      }
      // Creating a long-lived branch the remote does not have yet is allowed: main at the first import, staging and develop once.
    } else {
      violations.push(...checkBranchName(branch));
    }
    branchUpdates += 1;

    // Only commits the remote does not have yet. Commits already on any remote branch were checked
    // when they got there, so a branch rebased onto develop is not blamed for develop's squash commits.
    const known = !ZERO_SHA.test(remoteSha) && gitOrNull(["cat-file", "-e", `${remoteSha}^{commit}`]) !== null;
    const range = [localSha, "--not", ...(known ? [remoteSha] : []), `--remotes=${remote ?? "origin"}`];
    const commits = git(["rev-list", "--no-merges", ...range]).split("\n").filter(Boolean);
    for (const sha of commits) violations.push(...checkCommit(sha, { identity: expected ?? undefined }, true));
  }
  if (violations.length > 0) fail("Push rejected", violations);
  if (branchUpdates === 0) return;

  if (git(["status", "--porcelain", "--untracked-files=no"]) !== "") {
    console.warn("! You have uncommitted changes; the checks below run on your working tree, not only on what you push.");
  }
  console.log("Running checks before push: typecheck, lint, tests …");
  for (const script of ["typecheck", "lint", "test"]) {
    const result = spawnSync("pnpm", [script], { stdio: "inherit" });
    if (result.status !== 0) {
      fail(`Push rejected: pnpm ${script} failed`, [{ rule: "checks", message: "Fix the failure, commit, and push again." }]);
    }
  }
}

/** GitHub Actions: branch, pull request text, and every new commit. */
function ci(): void {
  const env = process.env;
  const violations: Violation[] = [];
  const allowedEmails = (env.ALLOWED_AUTHOR_EMAILS ?? "").split(/[\s,]+/).filter(Boolean);

  if (env.GITHUB_EVENT_NAME === "pull_request") {
    if (env.HEAD_REF) violations.push(...checkBranchName(env.HEAD_REF));
    if (env.HEAD_REF && env.BASE_REF) violations.push(...checkPullRequestTarget(env.HEAD_REF, env.BASE_REF));
    violations.push(...checkPullRequest(env.PR_TITLE ?? "", env.PR_BODY ?? ""));
  }

  const head = env.HEAD_SHA || "HEAD";
  const base = env.BASE_SHA && !ZERO_SHA.test(env.BASE_SHA) && existsSync(".git") ? env.BASE_SHA : null;
  const commits = git(["rev-list", "--no-merges", base ? `${base}..${head}` : head]).split("\n").filter(Boolean);
  for (const sha of commits) violations.push(...checkCommit(sha, { allowedEmails }, false));

  if (violations.length > 0) fail("Repository policy check failed", violations);
  console.log(
    `Repository policy: ${commits.length} commit(s) checked${env.GITHUB_EVENT_NAME === "pull_request" ? ", branch and pull request text checked" : ""}${allowedEmails.length ? ", author emails checked" : ""}.`,
  );
}

// ---------------------------------------------------------------------------

const [command, ...args] = process.argv.slice(2);
switch (command) {
  case "commit-msg":
    commitMsg(args[0]);
    break;
  case "pre-commit":
    preCommit();
    break;
  case "pre-push":
    prePush(args[0], args[1]);
    break;
  case "ci":
    ci();
    break;
  default:
    console.error("Usage: hooks.mts commit-msg <file> | pre-commit | pre-push <remote> <url> | ci");
    process.exit(2);
}

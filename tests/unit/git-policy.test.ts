import { describe, expect, it } from "vitest";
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
  remoteUrlHasCredentials,
  secretsInLine,
} from "../../scripts/git/policy";

const rules = (violations: { rule: string }[]) => violations.map((v) => v.rule);
// Built at runtime so this file contains no token-shaped literal itself.
const fake = (prefix: string, length: number, char = "a") => prefix + char.repeat(length);
const assistant = ["Cla", "ude"].join("");

describe("branch names", () => {
  it("accepts <type>/<kebab-description> and the long-lived branches", () => {
    for (const ok of ["feat/review-retrieval", "fix/p2-cron-schedules", "docs/git-workflow", "chore/deps-2026-12", "main", "staging", "develop"]) {
      expect(checkBranchName(ok), ok).toEqual([]);
    }
  });

  it("rejects other shapes, unknown types, long names and assistant names", () => {
    for (const bad of ["feature/x-y", "fix/Cron", "fix/cron_schedules", "fix/", "wip", "feat/a--b", `feat/${"x".repeat(60)}`]) {
      expect(checkBranchName(bad).length, bad).toBeGreaterThan(0);
    }
    expect(rules(checkBranchName(`feat/${assistant.toLowerCase()}-changes`))).toContain("no-ai-attribution");
  });

  it("promotes develop → staging → main, with fix/ hotfixes", () => {
    for (const [head, base] of [
      ["feat/review-retrieval", "develop"],
      ["main", "develop"],
      ["develop", "staging"],
      ["staging", "main"],
      ["fix/p2-cron-schedules", "staging"],
      ["fix/p2-cron-schedules", "main"],
      ["feat/a", "feat/b"],
    ]) {
      expect(checkPullRequestTarget(head!, base!), `${head} → ${base}`).toEqual([]);
    }
    for (const [head, base] of [
      ["feat/review-retrieval", "main"],
      ["feat/review-retrieval", "staging"],
      ["develop", "main"],
      ["chore/deps-2026-12", "staging"],
    ]) {
      expect(rules(checkPullRequestTarget(head!, base!)), `${head} → ${base}`).toEqual(["pull-request-target"]);
    }
  });

  it("says what to do instead of a pull request it rejects", () => {
    expect(checkPullRequestTarget("develop", "main")[0]?.message).toContain("Promote develop into staging first, then staging into main.");
    expect(checkPullRequestTarget("feat/review-retrieval", "main")[0]?.message).toContain("Open it into develop instead");
    expect(checkPullRequestTarget("feat/review-retrieval", "staging")[0]?.message).toContain("Open it into develop instead");
  });

  it("accepts only release tags", () => {
    expect(checkTagName("v1.2.0")).toEqual([]);
    expect(checkTagName("release-1")).not.toEqual([]);
  });
});

describe("commit messages", () => {
  it("accepts conventional commits with and without scope, body and footer", () => {
    for (const ok of [
      "fix(db): use cron syntax pg_cron accepts",
      "feat(discovery)!: page runs by provider token\n\nBREAKING CHANGE: segments restart once.",
      "docs: describe the git workflow",
      "chore(deps): bump next to 16.5.2\n\nRefs: #12",
      "feat(identity): validate ABN check digits",
      'Revert "feat(ui): add coverage grid"',
    ]) {
      expect(checkCommitMessage(ok), ok).toEqual([]);
    }
  });

  it("explains each formatting problem", () => {
    expect(rules(checkCommitMessage("update stuff"))).toEqual(["header"]);
    expect(rules(checkCommitMessage("feature: add x thing"))).toContain("type");
    expect(rules(checkCommitMessage("feat(everything): add x thing"))).toContain("scope");
    expect(rules(checkCommitMessage("feat: Add the thing"))).toContain("subject-case");
    expect(rules(checkCommitMessage("feat: add the thing."))).toContain("subject-punctuation");
    expect(rules(checkCommitMessage("feat: added the thing"))).toContain("subject-mood");
    expect(rules(checkCommitMessage(`feat: ${"a".repeat(80)}`))).toContain("header-length");
    expect(rules(checkCommitMessage("feat: add the thing\nno blank line"))).toContain("body");
    expect(rules(checkCommitMessage(`feat: add the thing\n\n${"b".repeat(101)}`))).toContain("body-line-length");
    expect(checkCommitMessage(`feat: add the thing\n\nSee https://example.com/${"p".repeat(120)}`)).toEqual([]);
  });

  it("allows fixup commits locally but not for merging", () => {
    expect(checkCommitMessage("fixup! feat: add x", { allowAutosquash: true })).toEqual([]);
    expect(rules(checkCommitMessage("fixup! feat: add x"))).toEqual(["autosquash"]);
  });

  it("rejects attribution trailers and assistant or vendor mentions anywhere in the message", () => {
    const messages = [
      `feat: add x\n\nCo-Authored-By: ${assistant} <noreply@example.com>`,
      "feat: add x\n\nco-authored-by: Someone Else <someone@example.com>",
      `feat: add x\n\n\u{1F916} Generated with [${assistant} Code](https://example.com)`,
      `fix(ui): tweak layout suggested by ${assistant}`,
      `chore: add ${["anthro", "pic"].join("")} sdk`,
      "feat: add x\n\nGenerated by an AI assistant.",
      "feat: add x\n\nThis is AI-generated.",
    ];
    for (const message of messages) {
      expect(rules(checkCommitMessage(message)), message).toContain("no-ai-attribution");
    }
  });

  it("reads the message git will record: comments and the scissors section are dropped", () => {
    const raw = "fix(db): use cron syntax\n# Please enter the commit message\n\nWhy.\n# ------------------------ >8 ------------------------\ndiff --git a b\n";
    expect(cleanMessage(raw)).toBe("fix(db): use cron syntax\n\nWhy.");
    expect(checkCommitMessage(cleanMessage(raw))).toEqual([]);
  });

  it("applies the same rules to pull request titles and checks descriptions for attribution", () => {
    expect(checkPullRequest("feat(discovery): add run controls", "## What\nPause and resume.")).toEqual([]);
    expect(rules(checkPullRequest("Add run controls", ""))).toContain("header");
    expect(rules(checkPullRequest("feat: add run controls", `Made with ${assistant}.`))).toContain("no-ai-attribution");
  });
});

describe("identity", () => {
  const owner = { name: "Owner Name", email: "owner@example.com.au" };

  it("parses git ident strings", () => {
    expect(parseIdent("Owner Name <owner@example.com.au> 1765400000 +1100")).toEqual(owner);
  });

  it("requires the configured identity for author and committer", () => {
    expect(checkIdentity("author", owner, { identity: owner })).toEqual([]);
    expect(rules(checkIdentity("author", { name: "Bot", email: "bot@example.com" }, { identity: owner }))).toContain("identity");
    expect(rules(checkIdentity("committer", { name: assistant, email: "x@example.com" }, { identity: owner }))).toContain(
      "no-ai-attribution",
    );
  });

  it("checks allowed emails in CI and accepts GitHub as committer of web merges", () => {
    expect(checkIdentity("author", owner, { allowedEmails: ["OWNER@example.com.au"] })).toEqual([]);
    expect(rules(checkIdentity("author", owner, { allowedEmails: ["other@example.com"] }))).toContain("identity");
    expect(checkIdentity("committer", { name: "GitHub", email: "noreply@github.com" }, { allowedEmails: ["owner@example.com.au"] })).toEqual([]);
    expect(rules(checkIdentity("author", { name: "GitHub", email: "noreply@github.com" }, { allowedEmails: ["owner@example.com.au"] }))).toContain(
      "identity",
    );
  });
});

describe("secrets", () => {
  it("refuses secret files but allows the example environment file", () => {
    for (const path of [".env", ".env.local", ".env.supabase", "apps/x/.env.production", "certs/server.pem", "supabase/.temp/project-ref"]) {
      expect(forbiddenPath(path), path).not.toBeNull();
    }
    expect(forbiddenPath(".env.example")).toBeNull();
    expect(forbiddenPath("src/lib/env/server.ts")).toBeNull();
  });

  it("finds token-shaped values and ignores obvious placeholders", () => {
    expect(secretsInLine(`token: ${fake("ghp_", 36, "Z")}`)).toEqual(["GitHub token"]);
    expect(secretsInLine(`SUPABASE_ACCESS_TOKEN=${fake("sbp_", 40, "f")}`)).toEqual(["Supabase access token"]);
    expect(secretsInLine(`key = "${fake("sb_secret_", 24, "Q")}"`)).toEqual(["Supabase secret key"]);
    expect(secretsInLine(`url = "https://user:${fake("", 12, "s")}@db.example.org"`)).toEqual(["credentials in a URL"]);
    expect(secretsInLine(`"${fake("ghp_", 36, "Z")}" // example`)).toEqual(["GitHub token"]);

    expect(secretsInLine("SUPABASE_SECRET_KEY=sb_secret_xxxxxxxxxxxxxxxxxxxxxxxx")).toEqual([]);
    expect(secretsInLine('SUPABASE_SECRET_KEY: "sb_secret_e2e_placeholder_not_a_real_key"')).toEqual([]);
    expect(secretsInLine('checkUrl("https://user:pass@api.acme-data.com.au/v1")')).toEqual([]);
  });

  it("spots credentials embedded in a remote URL", () => {
    expect(remoteUrlHasCredentials(`https://${fake("ghp_", 36)}@github.com/owner/repo.git`)).toBe(true);
    expect(remoteUrlHasCredentials("https://user:secret@github.com/owner/repo.git")).toBe(true);
    expect(remoteUrlHasCredentials("https://github.com/owner/repo.git")).toBe(false);
    expect(remoteUrlHasCredentials("git@github.com:owner/repo.git")).toBe(false);
  });
});

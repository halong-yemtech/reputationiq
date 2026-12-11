/**
 * Enables the repository's git hooks (.githooks) and commit message template
 * (.gitmessage) for this clone. Runs on `pnpm install` through the `prepare`
 * script; does nothing in CI or outside a git checkout.
 */
import { execFileSync } from "node:child_process";

function git(args: string[]): void {
  execFileSync("git", args, { stdio: "ignore" });
}

if (!process.env.CI) {
  try {
    git(["rev-parse", "--git-dir"]);
    git(["config", "core.hooksPath", ".githooks"]);
    git(["config", "commit.template", ".gitmessage"]);
    console.log("Git hooks enabled (.githooks) with the commit template .gitmessage. Rules: docs/GIT_WORKFLOW.md");
  } catch {
    // Not a git checkout (for example a packaged copy): nothing to enable.
  }
}

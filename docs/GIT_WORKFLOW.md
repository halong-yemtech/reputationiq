# Git workflow

How changes reach `main`: branches, commit messages, pull requests and the checks that enforce them. The rules are enforced in two places: locally by git hooks (`.githooks/`, installed by `pnpm install`) and on GitHub by the `CI` workflow. The rule logic is in `scripts/git/policy.ts`, tested in `tests/unit/git-policy.test.ts`. Change the code and this document together.

## 1. Principles

- **One unit of work = one branch = one pull request = one commit on `main`.** A unit of work is a change that can be described in one line and reviewed on its own: a feature slice, a fix, a migration with the code that uses it, a docs update.
- **`main` is always releasable.** Every commit on `main` has passed typecheck, lint, all tests and the e2e suite.
- **Every commit is yours.** Author and committer are the identity in your git config (`user.name`, `user.email`). No other person or tool is credited.

## 2. Identity and attribution

| Rule | Enforced by |
| --- | --- |
| Author and committer equal your configured `user.name` and `user.email`. Never use `--author`, `GIT_AUTHOR_*` or `GIT_COMMITTER_*` | `commit-msg`, `pre-push` |
| No `Co-authored-by` trailers | `commit-msg`, `pre-push`, CI |
| No AI assistant or AI vendor names, and no "generated with/by" tool attribution or robot emoji, in commit messages, branch names, pull request titles or descriptions | `commit-msg`, `pre-commit` (branch), `pre-push`, CI |
| Author emails on GitHub match the repository variable `ALLOWED_AUTHOR_EMAILS` (when set) | CI |

Merges made in the GitHub interface keep you as **author**; GitHub records itself (`noreply@github.com`) as **committer** of the squash commit, which the checks accept.

## 3. Branches

- `main` is protected: no direct commits or pushes, no force pushes, never deleted. The only exception is the very first commit and push of an empty repository.
- Work branches are named `<type>/<short-description>`:
  - `type` is a commit type from §4, e.g. `feat`, `fix`, `docs`, `chore`.
  - The description is lower-case kebab case (`a-z`, `0-9`, single hyphens), at most 60 characters in total, and may start with the phase, e.g. `p3-`.
  - Examples: `feat/p3-review-retrieval`, `fix/cron-schedules`, `docs/git-workflow`, `chore/deps-2026-12`.
- Branch from an up-to-date `main`. Keep branches short-lived; rebase onto `main` (`git pull --rebase origin main`) rather than merging `main` into them.
- Delete the branch after merging. GitHub does this automatically (§7).
- Tags: release tags only, `vMAJOR.MINOR.PATCH`, created on `main`.

## 4. Commit messages

[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>(<scope>): <subject>

<body: what changed and why, wrapped at 100 characters>

<footer: BREAKING CHANGE: …, Refs: #123>
```

- **Header** at most 72 characters. The subject is in the imperative ("add", "fix", "update", not "added" or "adds"), starts in lower case (acronyms such as `ABN` are fine), and has no full stop.
- **Types:** `feat` (new behaviour), `fix` (bug fix), `docs`, `refactor` (no behaviour change), `perf`, `test`, `build` (dependencies, build tooling), `ci`, `chore` (maintenance), `revert`, `style` (formatting only).
- **Scopes** (optional, one area):
  - Platform: `db`, `auth`, `rbac`, `events`, `jobs`, `worker`, `automation`, `exceptions`, `audit`, `settings`, `security`, `ui`, `api`.
  - Phase 2: `providers`, `discovery`, `businesses`, `identity`, `coverage`.
  - Later phases: `reviews`, `opportunities`, `consent`, `email`, `outreach`, `negotiation`, `pricing`, `agreements`, `cases`, `billing`, `payments`, `analytics`, `simulation`, `compliance`.
  - Repository: `deps`, `config`, `git`, `release`.
  - New areas are added in `scripts/git/policy.ts`.
- **Breaking changes:** `!` after the type or scope, plus a `BREAKING CHANGE:` footer that says how to migrate.
- `fixup!` and `squash!` commits are fine while working, but must be squashed (`git rebase -i --autosquash main`) before merging; CI rejects them.
- `git commit` without `-m` opens the template `.gitmessage` with these rules as comments.

Examples:

```
fix(db): use cron syntax pg_cron accepts

pg_cron rejects "1 minute"; use "* * * * *". The test shim now
enforces the same grammar.
```

```
feat(discovery): pause runs at their budget and resume with extra budget
```

## 5. Pull requests

- Open one when the unit of work is complete and the local checks pass. Use the template (`.github/pull_request_template.md`).
- **The title is the squash commit's header**, so it follows §4 exactly. The description becomes the commit body. Both are checked by CI.
- Required checks: **Repository policy** and **Typecheck, lint, tests, build**.
- Merge with **Squash and merge** only, after the checks pass. Edit the commit message in the merge dialog if needed; it is checked again on `main`.
- Database changes: add a new migration (never edit one that has been applied), and review `supabase db push --remote --dry-run` before merging. Apply with `supabase db push --remote` from `main` after the merge (`DEPLOYMENT.md` §4.1).

## 6. What the hooks check

| Hook | When | Checks |
| --- | --- | --- |
| `pre-commit` | `git commit` | Not on `main` (except the first commit); branch name; no secret files (`.env*` except `.env.example`, keys, `supabase/.temp`, `.vercel`); no token-shaped values in added lines (GitHub, Supabase, AI provider, Resend, AWS keys, JWTs, private keys, credentials in URLs; obvious placeholders allowed) |
| `commit-msg` | `git commit` | Message format (§4); identity and attribution (§2) |
| `pre-push` | `git push` | No push to or deletion of `main`; branch and tag names; every pushed commit's message and identity (catches commits made with `--no-verify`); no credentials in the remote URL; then `pnpm typecheck`, `pnpm lint` and `pnpm test` |

Do not bypass the hooks with `--no-verify`. CI applies the same rules, so a bypassed commit is rejected there instead.

**Fixing a rejected commit:** reword with `git commit --amend` (last commit) or `git rebase -i main` (older commits); unstage a file with `git restore --staged <path>`. If a secret was ever committed or pushed, **revoke it first**, then remove it from history.

## 7. GitHub settings (once, by the repository owner)

In **Settings**:
1. **Rules → Rulesets → New branch ruleset** for `main`:
   - require a pull request before merging;
   - require status checks: *Repository policy*, *Typecheck, lint, tests, build*;
   - require linear history;
   - block force pushes;
   - restrict deletions.
2. **General → Pull Requests:**
   - allow **squash merging** only, with the default message "Pull request title and description";
   - turn on "Automatically delete head branches".
3. **Secrets and variables → Actions → Variables:** `ALLOWED_AUTHOR_EMAILS` = your commit email(s), comma-separated.

## 8. Credentials for pushing

Never put a token in the remote URL (`https://<token>@github.com/...`): `git remote -v` prints it and it is stored in plain text in `.git/config`. The `pre-push` hook refuses such remotes. Use one of these instead:
- the GitHub CLI (`gh auth login`, then `gh auth setup-git`);
- an SSH key (`git remote set-url origin git@github.com:<owner>/<repo>.git`);
- a fine-grained token limited to this repository, stored by a credential helper (`git config --global credential.helper store`, or `libsecret` on Linux).

## 9. First import (empty repository only)

```bash
git add -A
git commit                       # e.g. "chore: import phase 1 and phase 2 baseline"
git push -u origin main          # allowed only while the remote has no main
```

Then apply §7. From then on, every change goes through a branch and a pull request.

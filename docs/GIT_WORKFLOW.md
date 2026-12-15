# Git workflow

How changes reach `develop`, `staging` and `main`: branches, commit messages, pull requests and the checks that enforce them. The rules are enforced in two places: locally by git hooks (`.githooks/`, installed by `pnpm install`) and on GitHub by the `CI` workflow. The rule logic is in `scripts/git/policy.ts`, tested in `tests/unit/git-policy.test.ts`. Change the code and this document together.

## 1. Principles

- **One unit of work = one branch = one pull request = one commit on `develop`.** A unit of work is a change that can be described in one line and reviewed on its own: a feature slice, a fix, a migration with the code that uses it, a docs update.
- **Changes move develop → staging → main.** `develop` collects finished work, `staging` holds the release candidate being checked, `main` holds what is released. Each step is a pull request.
- **`main` is always releasable.** Every commit on `develop`, `staging` and `main` has passed typecheck, lint, all tests and the e2e suite.
- **Every commit is yours.** Author and committer are the identity in your git config (`user.name`, `user.email`). No other person or tool is credited.

## 2. Identity and attribution

| Rule | Enforced by |
| --- | --- |
| Author and committer equal your configured `user.name` and `user.email`. Never use `--author`, `GIT_AUTHOR_*` or `GIT_COMMITTER_*` | `commit-msg`, `pre-push` |
| No `Co-authored-by` trailers | `commit-msg`, `pre-push`, CI |
| No AI assistant or AI vendor names, and no "generated with/by" tool attribution or robot emoji, in commit messages, branch names, pull request titles or descriptions | `commit-msg`, `pre-commit` (branch), `pre-push`, CI |
| Author emails on GitHub match the repository variable `ALLOWED_AUTHOR_EMAILS` (when set) | CI |

Merges made in the GitHub interface keep you as **author**; GitHub records itself (`noreply@github.com`) as **committer** of the squash commit, which the checks accept. They also recognise such a squash commit by that committer: the ` (#123)` GitHub adds to the title does not count towards the header limit, and the body (the pull request description, in Markdown) is not held to the line wrap (§4, §5).

## 3. Branches

- **Long-lived branches:** `develop`, `staging` and `main`.
  - They are protected: no direct commits or pushes, no force pushes, never deleted. They change only by merging a pull request.
  - The only exception is creating one that the remote does not have yet (`main` at the first import; `develop` and `staging` were created from `main` on 2026-12-12).
- Work branches are named `<type>/<short-description>`:
  - `type` is a commit type from §4, e.g. `feat`, `fix`, `docs`, `chore`.
  - The description is lower-case kebab case (`a-z`, `0-9`, single hyphens), at most 60 characters in total, and may start with the phase, e.g. `p3-`.
  - Examples: `feat/p3-review-retrieval`, `fix/cron-schedules`, `docs/git-workflow`, `chore/deps-2026-12`.
- Branch from an up-to-date `develop`. Keep branches short-lived; rebase onto `develop` (`git pull --rebase origin develop`) rather than merging `develop` into them.
- Delete the work branch after merging (§7). Never delete `develop` or `staging`.
- Tags: release tags only, `vMAJOR.MINOR.PATCH`, created on `main`.

| Pull request | From | Merge with | Title |
| --- | --- | --- | --- |
| A unit of work | a work branch, into `develop` | **Squash and merge** | the unit's commit header, e.g. `feat(reviews): add the rating drawer` |
| A release candidate | `develop`, into `staging` | **Create a merge commit** | e.g. `chore(release): promote develop to staging` |
| A release | `staging`, into `main` | **Create a merge commit** | e.g. `chore(release): release v1.2.0`; then tag `main` |
| A hotfix | a `fix/` branch, into `staging` or `main` | **Create a merge commit** | the fix's commit header; then open a pull request from `main` into `develop` to bring it back |

Promotions use merge commits so that `develop`, `staging` and `main` keep one shared history; squashing a promotion would make every later promotion repeat the earlier changes. CI rejects a pull request into `staging` or `main` from any other branch.

## 4. Commit messages

[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>(<scope>): <subject>

<body: what changed and why, wrapped at 100 characters>

<footer: BREAKING CHANGE: …, Refs: #123>
```

- **Header** at most 72 characters (on a GitHub squash commit, not counting the ` (#123)` GitHub adds). The subject is in the imperative ("add", "fix", "update", not "added" or "adds"), starts in lower case (acronyms such as `ABN` are fine), and has no full stop.
- **Types:** `feat` (new behaviour), `fix` (bug fix), `docs`, `refactor` (no behaviour change), `perf`, `test`, `build` (dependencies, build tooling), `ci`, `chore` (maintenance), `revert`, `style` (formatting only).
- **Scopes** (optional, one area):
  - Platform: `db`, `auth`, `rbac`, `events`, `jobs`, `worker`, `automation`, `exceptions`, `audit`, `settings`, `security`, `ui`, `api`.
  - Phase 2: `providers`, `discovery`, `businesses`, `identity`, `coverage`.
  - Later phases: `reviews`, `opportunities`, `consent`, `email`, `outreach`, `negotiation`, `pricing`, `agreements`, `cases`, `billing`, `payments`, `analytics`, `simulation`, `compliance`.
  - Repository: `deps`, `config`, `git`, `release`.
  - New areas are added in `scripts/git/policy.ts`.
- **Breaking changes:** `!` after the type or scope, plus a `BREAKING CHANGE:` footer that says how to migrate.
- `fixup!` and `squash!` commits are fine while working, but must be squashed (`git rebase -i --autosquash develop`) before merging; CI rejects them.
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
- Open it into `develop`, unless it is a promotion or a hotfix (§3).
- **The title is the squash commit's header**, so it follows §4 exactly. The description becomes the commit body. Both are checked by CI. GitHub appends ` (#123)` to the title and does not wrap the description; the checks allow both on the squash commit, so a pull request description can stay ordinary Markdown.
- Required checks: **Repository policy** and **Typecheck, lint, tests, build**.
- Merge after the checks pass, with the method in the table in §3. Edit the commit message in the merge dialog if needed; it is checked again on the target branch.
- Database changes: add a new migration (never edit one that has been applied), and review `supabase db push --remote --dry-run` before merging. Apply with `supabase db push --remote` after the merge (`DEPLOYMENT.md` §4.1).

## 6. What the hooks check

| Hook | When | Checks |
| --- | --- | --- |
| `pre-commit` | `git commit` | Not on `develop`, `staging` or `main` (except the first commit); branch name; no secret files (`.env*` except `.env.example`, keys, `supabase/.temp`, `.vercel`); no token-shaped values in added lines (GitHub, Supabase, AI provider, Resend, AWS keys, JWTs, private keys, credentials in URLs; obvious placeholders allowed) |
| `commit-msg` | `git commit` | Message format (§4); identity and attribution (§2) |
| `pre-push` | `git push` | No push to or deletion of `develop`, `staging` or `main`; branch and tag names; the message and identity of every pushed commit the remote does not already have (catches commits made with `--no-verify`; commits already on a remote branch, such as `develop`'s squash commits under a rebased branch, were checked when they got there); no credentials in the remote URL; then `pnpm typecheck`, `pnpm lint` and `pnpm test` |

Do not bypass the hooks with `--no-verify`. CI applies the same rules, so a bypassed commit is rejected there instead.

**Fixing a rejected commit:** reword with `git commit --amend` (last commit) or `git rebase -i develop` (older commits); unstage a file with `git restore --staged <path>`. If a secret was ever committed or pushed, **revoke it first**, then remove it from history.

## 7. GitHub settings (once, by the repository owner)

**Done on 2026-12-12**, when the repository was made public: GitHub offers rulesets for a private repository only on a paid plan. If it is made private again on the free plan, GitHub stops enforcing the rulesets and only the local hooks and CI remain.

In **Settings**:
1. **Rules → Rulesets → New ruleset → Import a ruleset**, once for each file in `.github/rulesets/` (change a ruleset in the file and on GitHub together):
   - `develop.json`: pull request required, squash merges only, linear history;
   - `staging-and-main.json`: pull request required, merge commits only;
   - both: required checks *Repository policy* and *Typecheck, lint, tests, build*; no force pushes; no deletion; no approvals required (one maintainer cannot approve their own pull request).
2. **General → Pull Requests:**
   - allow **squash merging** (units of work) and **merge commits** (promotions); turn off rebase merging;
   - squash commit message: "Pull request title and description";
   - leave "Automatically delete head branches" **off**, so a promotion never tries to delete `develop` or `staging`. Delete a work branch after its merge with the button on the pull request.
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

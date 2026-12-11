<!--
Title = the squash commit's first line: <type>(<scope>): <subject>
One unit of work per pull request. Rules: docs/GIT_WORKFLOW.md
-->

## What

## Why

## How it was checked

- [ ] `pnpm typecheck && pnpm lint && pnpm test`
- [ ] `pnpm test:e2e` (if routes, headers or the worker endpoint changed)
- [ ] Docs and `PROGRESS.md` updated
- [ ] Database changes: new migration only (no edits to applied ones); `supabase db push --remote --dry-run` reviewed

## Notes for the reviewer

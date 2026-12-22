# openlint-mcp

MCP server for [OpenLint](https://github.com/openlint/openlint). It lints API documents (OpenAPI, AsyncAPI, Arazzo), looks up rules and checks rulesets.

- Design and milestones: [`docs/v1-plan.md`](docs/v1-plan.md). Read it before starting work; each milestone is one PR.
- Background: [openlint/openlint#13](https://github.com/openlint/openlint/issues/13). The maintainers asked for a separate repo that builds only on **published** `@openlint/*` npm packages. This repo lives at `openlint/mcp`.
- If something needed isn't exported from the published packages, don't copy OpenLint internals. Open a small PR on `openlint/openlint` to export it, and note it in the plan's "Upstream follow-ups" section.

## Agent operating rules

**Allowed.** Edit code, run the `npm` scripts (`lint`, `test`, `build`, `smoke`), read the codebase and GitHub state, push a feature branch and open a pull request from it.

**Ask first.** Rewriting pushed history, edits under `.github/`, dependency upgrades. When asking, propose the specific change and the reason in one message; do not start the work in the same turn.

**Never, without explicit per-turn authorization.** Other public actions under the user's identity, here or on `openlint/openlint`: GitHub comments, reviews, reactions, changes to an open PR's state, label or reviewer assignment, posts to any external surface. Draft such text as quoted text for the user to send. Authorization is per-action and does not carry between actions or to sub-agents.

**Never.** Merge a pull request or push to `main`.

## Conventions

These follow OpenLint's [CONTRIBUTING.md](https://github.com/openlint/openlint/blob/main/CONTRIBUTING.md):

- Commit messages **and PR titles** use conventional commits (`feat:`, `fix:`, `docs:`, `chore:` ...), enforced with commitlint.
- Use named imports from `@openlint/openlint-core`, not default imports.
- Every change comes with tests. Lint, test and build must pass before opening a PR.
- Work on a feature branch and open a PR into `main`.
- Rebase onto `main` before opening a PR so moved paths and merged changes are picked up cleanly.

## Prose

- Docs and comments describe the current state on its own terms. No "previously", "now", "recently", "renamed from", "added to fix", "this PR", "see above", or other temporal, deictic, or conversational framing. A reader with no context for the change must still understand the text.
- State each fact once, in its canonical location. Do not duplicate across guides, prose, tables, inline comments, and examples.

## Local references

- OpenLint monorepo clone: `~/development/openlint` (remotes: `origin` = your fork, `upstream` = `openlint/openlint`).
- Example API documents and rulesets: `~/development/openapi-examples` (see `OPENLINT-EXAMPLES.md` there).

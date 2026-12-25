# Project workflow guide

Scope: this repository (single package, no monorepo). This map points to the current
authorities; it grants no permission to run commands, commit, push or publish, and it
does not prove any check passed. Relative links resolve from `docs/`.

## Source map

| Concern | Read when | Authoritative source |
|---|---|---|
| Purpose and architecture | Any structural change; new module or layer | [Architecture](ARCHITECTURE.md), layer map and "Must not" column |
| Engineering standards | Any code change | [Ground rules](../CONTRIBUTING.md#ground-rules), [Conventions](DEVELOPMENT.md#conventions) |
| Alert behavior | Changes under `lib/alerts.mjs` or `lib/poller.mjs` | [Alerts](ALERTS.md) |
| Data and schema | Changes to `lib/db.mjs`; `snapshots` is irreplaceable history | [Data model](DATA-MODEL.md), [Changelog policy](../CHANGELOG.md) |
| Sources and scraping | Changes under `lib/sources/` | [Sources](SOURCES.md), [Roadmap P0](ROADMAP.md#p0--prove-the-scraper) |
| HTTP surface | Changes to `server.mjs` routes | [HTTP API](HTTP-API.md) |
| Configuration | New or changed config keys | [Configuration](CONFIGURATION.md) (must stay in sync with `DEFAULTS` in `lib/config.mjs`) |
| Verification | Planning or running checks | [Testing](DEVELOPMENT.md#testing), [PR checklist](DEVELOPMENT.md#before-opening-a-pull-request); cwd: repository root |
| Stack and commands | Identify versions and scripts | [package.json](../package.json) `scripts` and `engines`; cwd: repository root |
| Hygiene checks | Before commit | [pre-commit config](../.pre-commit-config.yaml) |
| Requirements | Planning | [Roadmap](ROADMAP.md) (P0-P3 list; there is no tracker) |
| Commits and PRs | Commit or PR work | [Commit conventions](DEVELOPMENT.md#commit-conventions), [Workflow](../CONTRIBUTING.md#workflow) |
| Environment | Running the app or tests | [First run](DEVELOPMENT.md#first-run), [Configuration](CONFIGURATION.md) |
| Decisions and rationale | Questioning an existing design choice | [Development history](DEVELOPMENT-HISTORY.md#2-decisions-and-why) |
| Domain vocabulary | Unfamiliar term | [Glossary](GLOSSARY.md) |

Environment safety (from the sources above, not re-verified here): use a throwaway
database through the `MT_DB` environment variable and never the default `data/` database,
which holds irreplaceable history. Stop stale `server.mjs` processes before testing;
see the Testing section for the procedure. `config.json` holds tokens and is gitignored.

## Adoption record

Approach: **Adopt our recommended baseline** (selected by the user).
Workflow selection: **On demand** (selected by the user). No routing block is added to
instructions.

| Practice | Disposition | Source or decision | Scope and rationale |
|---|---|---|---|
| Never store an unsure price (adapters throw; poller and alert engine guard) | Established | [Ground rules](../CONTRIBUTING.md#ground-rules) | `lib/sources`, `lib/poller.mjs`, `lib/alerts.mjs` |
| `evaluate()` runs before `addSnapshot()` | Established | [Ground rules](../CONTRIBUTING.md#ground-rules) | `lib/poller.mjs`; needed for `new_low` |
| `evaluate()` has no I/O | Established | [Ground rules](../CONTRIBUTING.md#ground-rules), [Alerts](ALERTS.md) | The code currently reads SQLite through `statsFor` and `alertedSince`. The user chose to keep the rule and flag the drift. |
| Refactor `evaluate()` to take stats and cooldown as arguments | Proposed | Observation in `lib/alerts.mjs` | Would make the rule true in code. Separate change; blocks nothing. |
| Politeness delays not reduced | Established | [Ground rules](../CONTRIBUTING.md#ground-rules) | `lib/poller.mjs`, `lib/sources/browser.mjs` |
| No new runtime dependency without a PR reason | Established | [Ground rules](../CONTRIBUTING.md#ground-rules) | `package.json` |
| Portuguese for user-facing text, English elsewhere | Established | [Conventions](DEVELOPMENT.md#conventions) | UI, alerts, CLI, API errors |
| Tests use a throwaway database | Established | [Testing](DEVELOPMENT.md#testing) | Every suite |
| Bug fixes need original-failure evidence; test identity rules | Established | Shared workflow contract (agent-engineering plugin) | Applies to this workflow |
| Tests run on the built-in `node:test` | Established | [Testing](DEVELOPMENT.md#testing) | `test/*.test.mjs`; no `npm test` script |
| Behavioral test-ID catalog | Proposed | No adoption decision | Nothing implemented. Blocks nothing. |
| Stable rule IDs for the Ground rules (small standards index) | Proposed | No adoption decision | Keep rule text in `CONTRIBUTING.md`; IDs would live in an index. No IDs exist today, so none are assigned here. |
| `docs/adr/` for future significant decisions | Proposed | No adoption decision | New decisions only; no backfill from the development history. |
| Glossary kept separate from requirements | Accepted | [Glossary](GLOSSARY.md) | Factual terms drafted from inspected code; adds no rules. |
| Branch prefix `chatbox/` in `CONTRIBUTING.md` | Pending | [Workflow](../CONTRIBUTING.md#workflow) | Differs from the `claude/` branch this session uses. Only branch-creation tasks need a decision. |

## Coverage and gaps

| Baseline topic | Status |
|---|---|
| Purpose and architecture | Covered by [Architecture](ARCHITECTURE.md) |
| Engineering standards | Covered, unnumbered; ID index is Proposed |
| Verification | Partial: `node --no-warnings --test 'test/*.test.mjs'` covers part of the code; no CI. The rest is the manual procedure. Scraper never run against live markup (Roadmap P0). |
| Work and collaboration | Partial: commit format documented; no tracker (not required); PR conventions in the checklist |
| Environment | Covered by Development docs; commands not re-run by setup |
| Decisions and vocabulary | Prose history exists; glossary added; ADR folder Proposed |
| Workflow selection | On demand |

## Discovery coverage

Read: `package.json`, `.pre-commit-config.yaml`, `CONTRIBUTING.md`, `docs/DEVELOPMENT.md`,
`docs/ARCHITECTURE.md` (first 120 lines), `lib/alerts.mjs`, `lib/poller.mjs`,
`lib/sources/index.mjs`, `lib/util.mjs`, the start of `server.mjs` and `lib/db.mjs`, and the
import graph of `lib/`. Not read in depth: `public/`, `lib/sources/browser.mjs` and `api.mjs`
internals, `bin/`, and the remaining docs. Discovery was done locally, without a delegate.

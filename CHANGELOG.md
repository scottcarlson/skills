# Changelog

Hand-written. There are no version numbers: skills are distributed by the `skills` CLI, which
compares git tree hashes rather than versions, so a version number here would be read by nothing.
Entries are dated and describe what changed for someone who has these skills installed.

## 2026-12-30

`pr-review` now resolves Copilot's review threads. It used to reply and leave every thread for the PR
author to resolve; now, once its reply is posted, it resolves the thread as Addressed, Won't Fix or
Incorrect. You see each label next to its drafted reply and approve them together, before anything is
posted. Threads started by human reviewers are never resolved.

- `pr-review` — replies to and then resolves each Copilot thread; a thread stays open if its reply failed or its fix couldn't be pushed

## 2026-12-08

Added `look-closely`: visual QA of a running Shopify dev render against hi-fi Figma frames. Works for
`shopify theme dev` and for theme app extension blocks under `shopify app dev`. Each round captures
every section at the Figma frame widths, then diffs three ways: a pixel overlay with hot bands, a fresh
image reader on a fixed checklist, and computed styles checked against Figma spec values. It fixes, then
recaptures, for up to 5 compare rounds. A bundled `scripts/capture.cjs` handles the capture traps that
past runs kept relearning.

- `look-closely` — new; model-invocable, so overnight runs and other skills can call it, and it never stops to ask when unattended
- `setup-scott-carlson-skills` — prerequisite table lists Playwright, the Shopify CLI, `FIGMA_API_TOKEN` and `look-closely`'s use of the Figma MCP

## 2026-12-03

Added `spring-cleaning`: an audit of everything agents are told about a repo — Claude auto-memories
and the agentic docs (CLAUDE.md, CLAUDE.local.md, AGENTS.md, CONTEXT.md, ADRs, and what they link to).
It finds stale, conflicting, duplicated, and misplaced content, checks the open items and reminders
memories track against GitHub and JIRA, and asks you about every judgment call. Memories are backed up
before they're edited; doc and small code fixes ship as one PR, one commit per change.

- `spring-cleaning` — new; Gemini Neon audits independently when `agy` is connected, else Codex, else an Opus subagent
- `setup-scott-carlson-skills` — prerequisite table lists `spring-cleaning`'s use of `gh`, Codex, and Gemini
- `setup-scott-carlson-skills` — checks for `domain-modeling` again, which `spring-cleaning` calls directly

## 2026-08-25

Removed `to-adr` as a standalone skill. Its one job — reminding you to write ADRs before a reset
destroys the argument behind them — is now a line in `jira-intake`'s handoff instead of a whole
separate pipeline step. That handoff also now reminds the planning session to stay on the code and
acceptance criteria (not commit hygiene or other delivery mechanics) and to leave logic code to
`implement`.

- `to-adr` removed; superseded by reminders in `jira-intake`'s step 5 handoff
- `jira-intake` — handoff now carries three standing reminders for the planning session it hands off to
- `setup-scott-carlson-skills` — dropped the `domain-modeling` dependency check, no longer called directly by anything in this repo

## 2026-08-19

Initial release. Seven skills extracted from a personal `~/.claude/skills/` directory and packaged
for distribution, plus `setup-scott-carlson-skills` written from scratch to configure a machine
for them.

- `jira-intake` — entry point for new work; fans out subagents so payloads land on disk
- `to-adr` — capture decisions as ADRs before a reset destroys the argument behind them
- `pre-implement` — name the model and effort for one slice, then get out of the way
- `grill-for-refinement` — sharpen a single ticket to refinement-ready, and comment on it
- `pr-description` — write or rewrite a scannable description for an existing PR
- `pr-review` — review, fix, and open a follow-up PR, with Codex peer-reviewing the review
- `terse` — low-token communication mode; the load-bearing primitive for the whole set
- `setup-scott-carlson-skills` — check prerequisites, install subagents, scaffold repo config

## 2026-08-21

- Replaced `scripts/link-skills.sh` with `scripts/sync-skills.sh`. The old script symlinked the
  per-agent skill directories straight at this repo, which made every linked skill disappear from
  fresh sessions — skill discovery does not reliably follow a symlink resolving outside the
  canonical skills tree, and it fails silently. The new script copies into `~/.agents/skills`
  instead, reproducing what the installer writes.

# Why `less-is-more` exists

## The premise

Instruction files grow by accretion. Each line was added for a reason, nothing removes them, and all
of it loads on every turn. Current frontier models need less process than the ones those files were
written for, and a long always-loaded preamble costs more than tokens: every line competes for
attention with the task in front of the model. Anthropic's own `/doctor` now flags CLAUDE.md content
the model could infer from the codebase and offers to move always-loaded rules into skills or nested
files. The practitioner consensus (e.g. the r/ClaudeCode thread "Over-engineering CLAUDE.md … actually
slows you down", Dec 2026) points the same way. It is anecdote, not a benchmark, so this skill claims
no numbers it can't measure: it reports the token cost it removed, and you judge the results.

## Why it isn't part of `spring-cleaning`

The two skills ask different questions. `spring-cleaning` asks whether a line is *true*. This skill asks
whether a true line is *worth loading every turn*. Folding this one in would make a 350-line,
three-auditor skill bigger, which fails the test this skill applies. Run `spring-cleaning` first when
both are due: there's no point compressing a line that should be deleted as stale.

## Why the load map comes first

The biggest every-turn costs often aren't in the docs at all: MCP servers a repo never uses, a pile of
model-invocable skill descriptions, or the same global CLAUDE.md loaded twice because a container's
home differs from the host's. An audit of the doc files alone would miss all of them. Tiers matter
too: an `@`-import loads eagerly and a markdown link doesn't, so the same text is expensive in one
place and free in another.

## Why one auditor, not two

`spring-cleaning` runs blind dual audits because a wrong verdict there gets *obeyed*. Here the worst
case is a cut line, and the fence rule exists to catch exactly that: never-dos, feedback memories with
a **Why**, and lines added after a mistake all come to you as questions. Backups and a PR make every
cut reversible. You are the second opinion.

## Why it adds a memory-approval line

Trimming fixes today's bloat. Auto-memory is how it comes back: sessions save memories on their own,
and every pointer lands in the index that loads on every turn. One line in a local file, saying
memories are added only on approval, closes that door for the cost of one line. It goes in a local
file because it's a personal working preference, not a team convention. It goes in `CLAUDE.local.md`
by default because Claude Code loads that file natively; an `AGENTS.local.md` only counts if something
imports it.

## Why not reporails

[reporails](https://github.com/reporails/cli) lints instruction files and has useful size and
duplication rules. But it is BUSL-licensed, downloads a model of about 275 MB, and appears to score
through a hosted service, so private memories could leave the machine. Several of its rules also push
you to *add* content (examples, layout sections, elaboration). The size and duplication checks are
`wc` and a diff, so this skill does them itself.

## When not to use it

- **To find stale or conflicting content** — that's `/spring-cleaning`.
- **To judge skill bodies** — they load on invocation, not every turn. `/skill-doctor` reports
  per-skill cost and usage.
- **A small setup** — if `/context` shows a few hundred tokens of instructions, read them yourself.

## Neighbours

Off the pipeline, like `spring-cleaning`, and best run right after it. It borrows that skill's write
shape (worktree, backups beside `memory/`, one commit per change, a hard stop before anything
team-visible) and the built-in `/context` as its yardstick.

# Why `codebase-review` exists

## The premise

`pr-review` works because a diff is small enough to cross-check. A whole repository isn't. One model
reading it alone reviews the parts it happened to look at closely, and it reports them with the same
confidence as the parts it skimmed. You can't tell which findings are which.

The answer is the same as for a PR, scaled up: more than one reviewer, kept independent, and a
neutral party for the places they disagree.

## Two blind reviews, from the code alone

Claude and Gemini Neon each review the full tree **without seeing each other's output**. Gemini gets
the entire tracked codebase, not a brief or a summary of it, so its review comes from the code and
not from Claude's framing of the code. Agreement between two unrelated sets of blind spots is a strong
signal. Disagreement shows exactly where one of them was wrong.

Claude's side fans out across subagents because the orchestrator can't hold a whole repo and still
judge well. Gemini's side streams the repo in ~140 KB parts as turns of one `agy` conversation:
`agy` truncates a single message at about 187 KB, a shell argument is smaller still, and in
`--mode plan` it can't read files itself.

## A decider, not a vote

Agreed findings go straight through. Everything else (one-sided findings, conflicting fixes,
contradictions) goes to Fable as adjudicator, and its ruling stands. If the orchestrator broke the
ties, it would be judging its own review against a rival's, which is the bias the second review
exists to remove. Fable reads the code for each item and rules; the orchestrator can send a ruling
back once with evidence of a factual error, and no more.

That's a deliberate exception to the usual "Fable is for visual reads" rule: ruling between two
whole-repo reviews is the highest-stakes judgement in the run, so it gets the strongest reasoner by
default, and the context note can swap it for Opus (`deep-reasoner`) when cost matters more.

## Codex reviews the changes, not the findings

Two reviewers and an adjudicator settle *what* is wrong. They don't check *how* it was fixed. Codex
reviews the real commits, after implementation and before anything is pushed, so a fix that's
correct in principle but broken in practice is caught while it's still local. Where the orchestrator
disagrees with Codex, the same adjudicator decides, for the same reason as above.

## Constraints it obeys

**Opus or Fable at high/xhigh, confirmed first.** An underpowered orchestrator turns this into an
expensive way to get shallow findings.

**Confirms before sending code out.** Shipping a repo to an outside vendor is publishing it. The repo
may be under a policy you know about and the skill doesn't, so it shows exactly what's leaving
(files, size, exclusions, secret-scan hits by path only) and waits.

**Only tracked files.** Packing from `git grep` in a fresh worktree honours `.gitignore` for free:
`node_modules/`, virtualenvs, and build output never leave. Lockfiles and minified bundles are
excluded on top of that.

**Scope check before implementing.** A whole-repo review can produce sixty changes. You choose how
many belong in one PR; the rest are recorded as deferred, not lost.

**Worktree, one commit per change, follow-up PR.** Same reasons as `pr-review`: the main checkout
stays untouched, and each fix can be read, kept, or reverted on its own.

## When not to use it

- On a PR — use `pr-review`.
- On your own work in progress — use `code-review`.
- When the code can't leave the machine. Without Gemini there's no independent review, and the skill
  stops rather than pretending otherwise.

## Neighbours

`pr-review` is the per-PR version. `spring-cleaning` audits what agents are *told* about the repo;
this reviews the code itself.

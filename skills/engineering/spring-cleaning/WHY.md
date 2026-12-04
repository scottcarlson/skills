# Why `spring-cleaning` exists

## The premise

Memories and agentic docs are instructions that load into every session, and nothing checks them.
They're written in the moment, by whichever session was running, and they rot silently: a memory
names a function that was renamed in July; CLAUDE.md says one thing and a memory says the opposite;
a reminder to "spike this after ABC-123 ships" sits in memory long after ABC-123 shipped, because
memory can't fire anything. Each stale line costs tokens on every request and, worse, gets *obeyed*.

Nobody audits these by hand because the failure is invisible — a wrong instruction looks exactly like
a right one until it misleads a session.

## Why two audits and an adjudicator

The same argument as `pr-review`: one auditor has one set of blind spots, and an auditor that reads
another's verdicts anchors to them. So the house audit and an independent one run blind, and a
**third** thread — one that produced neither — reconciles them. The adjudicator isn't the orchestrator
on purpose: the orchestrator's window is reserved for talking to you, and reconciling two full
findings lists in it would spend exactly the context this skill is protecting.

Gemini Neon is first choice for the independent audit (different vendor, different blind spots), Codex
second, an Opus `deep-reasoner` last. Not `exhaustive-reasoner`: the standing policy reserves Fable for
visual reads.

## Why a claims ledger

Gemini runs in `--mode plan` with its shell denied — it can't check whether a path still exists. So a
cheap subagent verifies every checkable claim first (paths, identifiers, issue and ticket states), and
both auditors judge from the *same facts*. Facts are mechanical and go to the cheapest tier; verdicts
are judgment and go to the strong ones. It also means the auditors disagree about meaning, not about
what `ls` said.

## Why the write rules look the way they do

- **Memories are backed up, outside the repo.** They aren't versioned, so a deletion is permanent. The
  backup sits next to `memory/`, not in it (the loader would read it) and not in the repo (it would need
  a `.gitignore` edit, and the next audit would find the old copies as conflicts).
- **Repo changes are one branch, one PR, one commit per change.** Same shape as `pr-review`: any one
  fix can be dropped without unpicking the others, and one PR is one review instead of ten.
- **ADRs are never rewritten.** They're the record of why; rewriting one destroys the argument it
  preserves. A stale ADR is superseded, through `domain-modeling`, so its format stays one skill's job.
- **User-global files are read-only by default.** `~/.claude/CLAUDE.md` applies to every repo; a
  one-repo audit shouldn't quietly change them all.
- **JIRA is report-only.** A transition notifies people and the team's workflow owns it. GitHub issues
  the skill can close, because the closing comment carries the evidence and the issue is one click to
  reopen.
- **Large bugs become issues, not commits.** The audit finds problems as a side effect; implementing
  real fixes inside a doc-hygiene PR is a refactor nobody reviewed.

## When not to use it

- **A fresh repo** with a handful of memories — read them yourself; the run costs more than it saves.
- **Mid-feature, on a branch.** It audits the default branch; doc changes on your branch aren't seen.
- **To groom a backlog.** It only checks issues a memory or doc references. A full tracker sweep is a
  different job.
- **On a weaker model or low effort.** Step 0 stops you for a reason: a shallow reconciliation deletes
  things that mattered, and memory deletions don't come back without the backup.

## Neighbours

Off the pipeline — maintenance between features, not a step in one. Run it on the default branch
when no feature work is in flight. It shares `pr-review`'s write shape (worktree, one commit per
change, hard stop before anything team-visible), and hands ADR supersession to `domain-modeling`
rather than restating its format.

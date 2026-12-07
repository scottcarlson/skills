---
name: anything-else
description: Session close-out check. Asks whether anything else is needed from the user or the assistant to close out the session and the GitHub issue, and whether related GitHub issues or Jira tickets need context comments. Invoke as `/anything-else` or `/anything-else <what's changed>`.
disable-model-invocation: true
argument-hint: "[what's changed since last turn]"
---

# Anything Else

*Why this skill exists, the failure it prevents, and when not to use it: [WHY.md](./WHY.md).*

One job: before a session or ticket is declared done, ask the close-out question and answer it
honestly from what this session actually did.

## Process

### 1. Absorb the argument, if any

If the user passed text after the command, treat it as a status update from them — current state
you may not have seen (a PR merged, a ticket moved, a decision made). Take it as true, fold it
into your picture of the session, and acknowledge it in one line. Do not re-verify it unless it
contradicts something you observed.

With no argument, skip this step.

### 2. Ask yourself the question

> Is anything else needed from me or you to close out this session and the GitHub issue? Do any
> related GitHub issues or Jira tickets need a comment to add context that hasn't already been
> posted?

Answer it against the real state of the session, not from memory of intent:

- Check the current GitHub issue, its linked PR(s), and any related issues or Jira tickets this
  session touched or that the work affects. Read what is already posted before deciding a comment
  is missing.
- Separate **needed from the user** (decisions, manual steps, approvals) from **needed from you**
  (code, cleanup, follow-ups).

### 3. Act, then report

- If a related GitHub issue or Jira ticket needs a context comment that has not already been
  posted, post it. No confirmation needed.
- Do not close issues or tickets, merge PRs, or change status unless the user asked for that.
- Report in a few lines: what you posted (with links), what remains for the user, what remains
  for you. If nothing remains, say so plainly.

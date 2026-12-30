---
name: pr-review
description: Review an existing GitHub pull request — incorporating GitHub Copilot's review comments if it's run one, and optionally sharpened by a JIRA ticket's full context (Figma/Notion links included) — then open a follow-up PR back into it with fixes applied one-commit-per-change and a scannable, emoji'd description. Codex — and Gemini 4 Neon at high thinking, when it's connected via `agy` — independently peer-review the review (including Copilot's findings) before anything gets written; Fable, via the `exhaustive-reasoner` subagent, stands in only if no other-vendor peer could run. Invoke with a PR id (`#123`, `PR-123`, `PR123`, a number, or a PR URL), optionally a JIRA ticket id (`ABC-123`), and optionally a free-text context note in quotes.
disable-model-invocation: true
---

# PR Review → Fix → Follow-up PR

*Why this skill exists, the failure it prevents, and when not to use it: [WHY.md](./WHY.md).*

Takes an existing GitHub PR, reviews it (optionally sharpened by a JIRA ticket's full context), folds in GitHub Copilot's review comments, gets the combined findings peer-reviewed independently by Codex and, when available, Gemini Neon (Fable only as a fallback), then implements the survivors as one commit per change on a new branch and opens a follow-up PR **back into the original PR's branch** — with a description built to be skimmed in ten seconds, not read top to bottom.

This creates a worktree, branches, commits, pushes, opens a PR, and replies to and resolves Copilot's threads — all team-visible, hard-to-reverse actions. Confirm with me before the push/PR-creation step (see step 9); never run this end-to-end unattended.

## Process

### 0. Model and effort check

This is a full code-review-plus-implementation pass — run it underpowered and the review is shallow and the fixes are sloppy. Check the active model and reasoning effort. If the model isn't Opus 5 or the effort isn't `high`/`xhigh`, tell me what's currently set and **wait for my confirmation** before continuing — I may want to switch first, or may have a reason to keep the current setup.

### 1. Parse the arguments

- **PR id** (required): accept `#123`, `PR123`, `PR-123`, a bare `123`, or a full `github.com/.../pull/123` URL. Normalize to the bare number.
- **JIRA id** (optional): a second token shaped like `ABC-123`. If present, this ticket sharpens the review; if absent, the PR is reviewed on its own merits — skip step 4 with no spec brief.
- **Context note** (optional): whatever text is left after pulling out the PR id and JIRA id, quotes stripped. Treat it as a standing instruction layered on top of the defaults in every step below — e.g. "focus on the payment logic," "skip nice-to-haves," "don't touch the test files," "keep the description short." Re-check it at each step rather than reading it once and forgetting it; it can shape review scope (step 5), which categories you bother assigning (step 7), what you're willing to touch (step 8), and tone (step 10).

If the PR id is missing or ambiguous, ask before doing anything else.

### 2. Resolve the repo and fetch the PR

Confirm the current directory is a git repo with a GitHub remote (`gh repo view`). Then pull the PR's metadata:

```
gh pr view <num> --json number,title,body,headRefName,baseRefName,headRepositoryOwner,url,author,state
gh pr diff <num>
```

Note `headRefName` (the PR's branch — your new branch forks from here and your follow-up PR targets here, **not** `main`) and whether `headRepositoryOwner` differs from this repo's owner (a fork — flag this now, see the caveat in step 9). Completion: you can state the PR's title, branch, and diff in one sentence.

### 3. Check for a GitHub Copilot review

Before reviewing anything yourself, check whether Copilot has already reviewed this PR — its findings are a review input, not optional flavor, so they need to exist before step 6 can fold them in.

```
gh pr view <num> --json reviews,reviewRequests --jq '.reviews[].author.login, .reviewRequests[].login'
```

(Bot logins vary slightly by GitHub instance/version — grep the output case-insensitively for `copilot`.)

- **Copilot appears in `reviews`** → it's run. Continue to step 4.
- **Copilot appears in `reviewRequests` but not `reviews`** → it's been requested but hasn't finished. Tell me it's still pending and wait — don't proceed on a partial review.
- **Copilot appears in neither** → **stop and tell me to request it**: open the PR on GitHub, open the Reviewers panel, and add Copilot as a reviewer (or, if this CLI/org supports it, `gh pr edit <num> --add-reviewer copilot-pull-request-reviewer`). Wait for me to confirm it's done, or for it to show up in `reviews`, before continuing — don't review the PR yourself in the meantime and then bolt Copilot's take on after the fact.

Completion: Copilot's review is present in `reviews`, or I've explicitly told you to proceed without it.

### 4. Gather JIRA context (only if a JIRA id was given)

Follow the same sourcing order as `/jira-intake`:

1. Check `.ig.jira-tickets/<id-lowercased>-*/` at the repo root for a cached `TICKET.md`/`JIRA-TICKET.md` and any supplemental assets (Figma links, Slack/Meet notes, before/after images).
2. Fetch the ticket live via the Atlassian MCP (`getJiraIssue`; `getAccessibleAtlassianResources` first if you need the `cloudId`). This live fetch wins over the cache when both exist.
3. Scan the ticket body and any linked docs for `figma.com` links → pull via the Figma MCP (`get_design_context`, `get_screenshot`). Scan for Notion links → pull via the Notion MCP (`notion-fetch`).
4. If the MCP is unreachable, fall back to the cached export and say so plainly.

Distill this into a short **spec brief**: what the ticket asks for, key constraints, what the design implies. This is your Spec-axis source for step 5 — don't let the review skill re-derive it from scratch.

### 5. Check out the PR into a worktree and review it yourself

**Never touch the main checkout.** I often have other Claude sessions or my own work running in it, so every branch switch, edit, and commit for this skill happens in a dedicated git worktree. Do not run `gh pr checkout` or `git checkout` in the primary working directory.

Put the worktree at `<primary-parent>/ig.<repo-dir-name>-worktrees/pr-review-<num>`, one sibling folder per repo with **no leading dot**. Resolve `<repo-dir-name>` and `<primary-parent>` from the **primary** checkout, which is the first `worktree` line of `git worktree list --porcelain` (not `--show-toplevel`, since you may already be inside a worktree). For example `/Users/me/Repos/ig.my-app-worktrees/pr-review-1119` for a primary checkout at `/Users/me/Repos/my-app`. Create the parent with `mkdir -p`. Nothing needs adding to `.git/info/exclude`, because the folder is outside the repo. It sits outside on purpose: a worktree under `<repo>/.claude/` gets scanned by the primary checkout's test runner, and one under a dot-directory makes tools like `shopify theme check` ignore the repo's own ignore globs. If the parent can't be created or written, or a stale directory is in the way, fall back to a sibling `<primary-parent>/<repo-dir-name>-pr-review-<num>` and say so.

```
git fetch origin pull/<num>/head
git worktree add -b review/pr-<num> <worktree-path> FETCH_HEAD
cd <worktree-path>
```

(`pull/<num>/head` works for fork PRs too. If this repo has no write access to a fork's branch, you just can't push into the fork later; see step 9's caveat.) If `review/pr-<num>` or the worktree already exists from an earlier run, show me and ask before reusing or removing it.

From here through step 9, run every command from inside the worktree, and point sub-agents (the two-axis review, Codex) at that path, not the primary checkout.

Diff against the merge-base with the PR's base branch: `git diff origin/<baseRefName>...HEAD`.

Run the same **two-axis method as the `code-review` skill** — Standards and Spec, in parallel sub-agents, using its smell baseline for the Standards axis. Override its own spec-discovery step: your spec source is already resolved —

- **If a JIRA id was given:** the spec brief from step 4.
- **If not:** the PR's own title/description — reviewing "does this PR do what it says it does," not against any external spec.

Completion: two findings lists (Standards, Spec), each finding citing a file/line and the specific rule or expectation it fails.

### 6. Fold in Copilot's findings

Pull Copilot's actual comments, not just the fact that it reviewed:

```
gh api repos/{owner}/{repo}/pulls/<num>/comments --paginate
gh api repos/{owner}/{repo}/pulls/<num>/reviews
```

Filter both to the Copilot bot's entries. Record each inline comment's numeric `id` (and `path`/`line`) — step 9 replies to it by id. Review-level bodies from `/reviews` have no thread to reply to or resolve; track them by review `id` instead.

Step 9 also resolves each thread, which takes the thread's node id (`PRRT_…`), not the comment id. Look those up and record each one next to its comment id:

```
gh api graphql --paginate -F owner='{owner}' -F repo='{repo}' -F num=<num> -f query='
query($owner:String!,$repo:String!,$num:Int!,$endCursor:String){
  repository(owner:$owner,name:$repo){pullRequest(number:$num){
    reviewThreads(first:100,after:$endCursor){
      pageInfo{hasNextPage endCursor}
      nodes{id isResolved resolutionReason viewerCanResolve comments(first:1){nodes{databaseId author{login}}}}
    }}}}' --jq '.data.repository.pullRequest.reviewThreads.nodes[]
  | select(.comments.nodes[0].author.login // "" | test("copilot";"i"))
  | [.comments.nodes[0].databaseId,.id,.isResolved,.viewerCanResolve,.resolutionReason]|@tsv'
```

The columns are comment id, thread id, resolved, can resolve, and reason. Only threads Copilot started are listed; a Copilot comment that isn't there is a reply inside another thread, so it has no thread of its own to resolve. If the server rejects `resolutionReason` as an unknown field (possible on GitHub Enterprise Server), drop it here and in step 9, and tell me the threads will be resolved without a reason.

For each Copilot comment, do your own sanity check before it joins the pile — read the referenced hunk yourself and form an independent view of whether it's right, overstated, or off-base. Add it to the combined findings list as its own entry, tagged `source: copilot`, alongside your `source: standards`/`source: spec` findings from step 5. Note your own preliminary verdict on each — this isn't the final word (the peer reviewers check it too in step 7), but don't forward a Copilot comment you already think is wrong without flagging that.

Completion: one combined findings list, every entry tagged with its source (`standards`, `spec`, or `copilot`) and your preliminary take on the Copilot-sourced ones.

### 7. Have independent peers review the combined findings (Codex + Gemini Neon; Fable only as fallback)

Before acting on anything from steps 5–6, get independent reads on the *entire* combined list — your own findings and Copilot's — this catches false positives and blind spots before they become commits. Two senior peers, from two different vendors, run **in parallel and blind to each other**: neither sees the other's verdicts, and neither is told what you expect.

**Build one peer brief** and write it to a file outside the worktree (e.g. `$TMPDIR/pr-review-<num>-peer-brief.md`): the full combined findings list (with sources and your preliminary takes), the diff, the spec source from step 5, and the three asks:

- flag any finding — yours or Copilot's — it thinks is wrong, overstated, or not worth fixing, with reasoning;
- flag anything real it thinks was missed;
- give a one-line verdict per finding: keep, drop, or modify.

Then launch both peers in a single message so they run concurrently:

- **Codex** (`codex:codex-rescue`), pointed at the worktree, given the brief.
- **Gemini 4 Neon at high thinking** — only if it's available. Check with `command -v agy && agy models | grep -q '^gemini-4-neon-high'`; if either fails, Gemini isn't available — say so in one line and run Codex alone, exactly as if this bullet didn't exist. When it is available, run it headless and read-only, from the worktree, with the brief inline:

  ```
  agy -p "$(cat <brief-path>)" --model gemini-4-neon-high --mode plan --output-format json
  ```

  The brief must be self-contained — open it with "Everything you need is in this prompt; do not run commands or read files." In `--mode plan` its shell is denied, and pointing it at a file instead of inlining makes it stop without answering. If the diff is too large to inline, put the relevant hunks per finding in the brief rather than the whole diff. Read the `response` field of the JSON. Never pass `--dangerously-skip-permissions`. If it errors, one reasonable retry; if that fails too, continue with Codex alone and say why in one line.

**Fallback — only when no other-vendor peer could run.** Codex is always the first choice, and Gemini Neon runs alongside it, not instead of it. Fable stands in only if Codex genuinely can't do the job **and** Gemini didn't run either (not available, or failed its retry). Codex genuinely can't do the job when:

- Codex is unreachable (plugin missing, errors out, times out) and one reasonable retry or fix doesn't resolve it; or
- Codex reports it's out of credits / has hit its usage limit, and the limit hasn't reset.

Not triggers: Codex being slow, returning findings you disagree with, or you preferring Fable. If Codex is out but Gemini answered, carry on with Gemini as the sole peer — it's still a different vendor, which is the point — and say so in one line. When falling back to Fable, spawn the `exhaustive-reasoner` subagent as the independent senior peer reviewer, opening its prompt by telling it to invoke the `terse` skill, and give it the same brief. It must review independently, not rubber-stamp. Tell the user in one line that no other-vendor peer was available (and why) and that Fable stood in. Throughout the rest of this skill, "the peers" means whichever reviewers actually ran.

Reconcile: for each finding, line up the peers' verdicts next to your own (and, for Copilot findings, your step-6 preliminary take) and decide — you're the final judge, not a pass-through or a vote counter, on every source including Copilot's. Where the two peers agree with each other against you, that's a strong signal; re-read the hunk before overriding them. Where the peers disagree with each other, note both positions and settle it on the code, not on which model said it. A "missed" finding raised by only one peer gets the same sanity check you gave Copilot's. Keep code, identifiers, and the finding list itself full-fidelity in the reviewers' responses; only the surrounding commentary should be caveman-terse (per the low-token delegation contract other skills here use).

While reconciling, also assign each surviving finding a **category** — this is what lets me and other reviewers tell a must-fix from a nice-to-have at a glance, and group cherry-picks by concern. Don't force a fixed taxonomy; pick categories that fit what actually turned up, but always keep hard-blockers separate from optional polish and break out anything that reshapes structure rather than patches a spot. A set that usually covers it:

- 🚨 **Critical** — bugs, security holes, correctness issues; would block merge on its own.
- 🏗️ **Architectural** — bigger-picture design/structure improvements, not a one-line fix.
- ⚡ **Performance** — measurable efficiency issues.
- 🧹 **Cleanup** — dead code, naming, style, minor duplication.
- 💡 **Nice-to-have** — worth doing, nobody's blocked without it.

Collapse or rename these freely (e.g. skip Performance if nothing qualifies, or add a Testing category if gaps turned up) — the goal is categories that actually earn their keep for *this* PR, not a checklist to fill.

Give every Copilot comment a **disposition**. Step 9 posts it as a reply and resolves the thread with it:

- **Addressed** — a commit from step 8 fixes it. If that commit doesn't get made, change the disposition.
- **Won't Fix** — the comment is right, but we're choosing not to act: out of scope, intentional, not worth it.
- **Incorrect** — the comment's claim is wrong: it doesn't reproduce, or the code already handles it.

For Won't Fix and Incorrect, keep a one-line **reason** written for the PR author. A comment folded into another finding takes that finding's disposition, along with its commit or reason.

Completion: a final, reconciled list of findings you're actually going to fix, each tagged by source **and** category, with a one-line note on why it survived (or why you or a peer overrode it) — plus a **disposition for every Copilot comment**: Addressed (by which finding's commit), Won't Fix (reason), or Incorrect (reason).

### 8. Implement the fixes — one commit per change

For each surviving finding, make the change and commit it on its own — never batch unrelated fixes into one commit, and never fold two categories into one commit even if they touch the same file. This is what lets someone cherry-pick "just the critical fixes" or skip the nice-to-haves cleanly. Order the commits by category severity (Critical first, then Architectural, then the rest) so the log itself reads most-important-first. Commit message: a plain description of the fix, e.g. `fix: guard against nil pointer in pagination cursor`. Don't reference the PR-review process, Copilot, or the category label in the commit message itself (that belongs in the follow-up PR's description, not git history).

Record each finding's **full** commit SHA as you make it (`git rev-parse HEAD`) — step 10 links every bullet to its commit.

Completion: `git log origin/<baseRefName>..HEAD --oneline` shows exactly one commit per surviving finding, ordered by category severity.

### 9. Confirm, then push and open the follow-up PR

**Stop here and show me:** the commit list from step 8, the drafted PR description (step 10), and the drafted Copilot replies (one line per comment: comment id → disposition → reply text). My go-ahead covers resolving each thread with the disposition shown. Wait for it before pushing or opening anything — this is the team-visible, hard-to-reverse step.

Once confirmed:

```
git push -u origin review/pr-<num>
gh pr create --base <headRefName> --head review/pr-<num> --title "review(ai): 🤖 <description>" --body-file <path>
```

The title **always** starts with the literal prefix `review(ai): 🤖 ` followed by a short description of what the review changes (not the original PR's title copied verbatim, and never without the prefix).

Then reply to Copilot on the original PR and resolve its threads (see below) — this needs the follow-up PR's URL, so it comes after `gh pr create`.

**Reply to every Copilot comment on the original PR, then resolve its thread.** Whether or not a comment led to a change, leave a reply on its thread first. Never skip a comment because you disagreed with it — the reply is where that disagreement is explained.

```
gh api repos/{owner}/{repo}/pulls/<num>/comments/<comment-id>/replies -f body="<reply>"
```

- **Addressed:** `Fixed in <follow-up PR URL> (<short SHA>) — <one line on what changed>.`
- **Won't Fix:** `Not changing this — <specific reason>. See <follow-up PR URL> for the full review.` The reason must be concrete (e.g. "intentional per the ticket's AC 3", "the peer reviewers and I all read this as style-only and out of scope"), never just "won't fix".
- **Incorrect:** `This isn't an issue here — <specific evidence>. See <follow-up PR URL> for the full review.` The evidence must be concrete (e.g. "the guard already exists in `foo()` on line 40"), never just "disagree".
- **Review-level Copilot bodies** with no inline thread: fold them into a single `gh pr comment <num>` summarizing which points were fixed and which weren't, with reasons. There is nothing to resolve.

Reply to the original comment's id, not to a reply in the thread.

Once the replies are posted, run step 6's lookup again, since threads may have changed since then. Resolve each recorded thread with the reason that matches its disposition: `ADDRESSED`, `WONT_FIX`, or `INVALID` for Incorrect (there is no `INCORRECT` value).

```
gh api graphql -f t=<thread-id> -f r=<reason> -f query='
mutation($t:ID!,$r:PullRequestReviewThreadResolutionReason){
  resolveReviewThread(input:{threadId:$t,resolutionReason:$r}){thread{isResolved resolutionReason}}}'
```

Don't resolve a thread, and tell me which ones you skipped, when:

- **Its reply failed to post.** Leave it open.
- **It's already resolved.** Leave its existing reason alone. Check this before the next case, because a resolved thread also shows can-resolve as `false`.
- **It's open but can-resolve is `false`.** You don't have permission.

Never resolve a thread a human started, even if one of your commits fixes it.

Verify afterwards that every recorded Copilot comment id has a reply from you (`gh api repos/{owner}/{repo}/pulls/<num>/comments --paginate`), and run the lookup once more to check that every thread you resolved shows `true` with the reason you chose. Report any that failed.

After the PR is open and the replies and resolutions are verified, offer to remove the worktree (`git worktree remove <worktree-path>` from the primary checkout); leave the branch in place. Don't remove it without my say-so if anything is uncommitted.

**Fork caveat:** if step 2 flagged the original PR as coming from a fork you don't have push access to, `git push` here will fail. Tell me and offer the fallback: post the findings and diff as a **comment on the original PR** (`gh pr comment <num> --body-file <path>`) instead of a follow-up PR. Copilot replies still go out on the original PR, but link the comment rather than a follow-up PR URL and say fixes weren't pushed. Resolve Won't Fix and Incorrect threads as usual, but leave a thread open if its fix couldn't be pushed.

### 10. Write the follow-up PR description

Optimize for skimming, not reading — lead with what's a must-fix, let categories do the sorting so nobody has to read the whole thing to find the one blocking issue. Structure:

```markdown
## 🔍 Follow-up review for #<num>

One or two sentences: what this PR reviewed and the overall take — call out up front if there's anything in 🚨 Critical.

### 🚨 Critical
- **<short title>** — <one-line what/why> [commit](<commit-url>)
  <details><summary>Details</summary>

  Technical specifics: what was wrong, the fix, file(s) touched.

  </details>

### 🏗️ Architectural
- 🤖 **<short title>** *(from Copilot's review)* — <one-line what/why> [commit](<commit-url>)
  <details><summary>Details</summary>

  Copilot's original comment, why it held up, the fix.

  </details>

### 🧹 Cleanup
- **<short title>** — <one-line what/why> [commit](<commit-url>)
  <details><summary>Details</summary>

  ...

  </details>

### 🤝 Peer-reviewed by <Codex + Gemini Neon | Codex | Gemini Neon | Fable>
Name the reviewers that actually ran (if one was missing, a few words on why; Fable only if no other-vendor peer could run). One or two lines: what they flagged, where they disagreed with each other and how that was settled, and what got kept vs. dropped as a result — across your findings and Copilot's.

### 📋 Context
- Original PR: #<num>
- JIRA: <id> (omit this line if none was given)
```

One category section per category that survived step 7, in severity order, each holding its bullets in commit order. Omit any category with nothing in it — don't print an empty "Performance" section for symmetry. Copilot comments you didn't act on don't get a bullet here — they're answered on the original PR's threads. Mark Copilot-sourced bullets with the 🤖 *(from Copilot's review)* tag so credit is visible at a glance regardless of which category they landed in. End every bullet with a `[commit](<commit-url>)` link to the one commit that made that exact change, so a dev can jump straight to the diff. Build the URL from the full SHA recorded in step 8: `<repo-url>/commit/<full-sha>`, with `<repo-url>` from `gh repo view --json url -q .url` for the repo the follow-up branch is pushed to. Never link a short SHA, a branch, or the PR's combined diff. If you amend, rebase, or reorder commits after drafting, regenerate the links from the new SHAs. Keep each top-level bullet to one line; everything technical (diff snippets, reasoning, alternatives considered) goes inside its `<details>` dropdown so the description reads as a scannable list first, deep-dive second.

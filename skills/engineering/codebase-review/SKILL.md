---
name: codebase-review
description: Review an entire repository rather than one PR, then open a PR with the fixes applied one commit per change. Two fully independent, blind reviews run in parallel — your own (fanned out across subagents) and Gemini 4 Neon's, which is sent the whole tracked codebase via `agy` and reviews it from the code alone. The two findings lists are compared; every disagreement or one-sided finding goes to a Fable adjudicator (the `exhaustive-reasoner` subagent) whose ruling decides it. Once the list is agreed, the fixes are implemented in a worktree and Codex reviews the actual commits as senior peer before anything is pushed. Requires Opus or Fable at high/xhigh effort. Takes an optional free-text context or instruction note in quotes, e.g. `/codebase-review "Use Opus instead of Fable to settle differences"` or `/codebase-review "Review as of commit abc123"`.
disable-model-invocation: true
argument-hint: "[\"optional context or instruction\"]"
---

# Codebase Review → Adjudicate → Fix → PR

*Why this skill exists, the failure it prevents, and when not to use it: [WHY.md](./WHY.md).*

`pr-review`'s shape, applied to the whole repository. Two reviewers from two vendors read the entire codebase blind to each other; where they disagree, an adjudicator decides; the agreed fixes land as one commit per change; Codex reviews those commits before anything leaves the machine.

This sends the repository's source to an outside vendor (Google, via `agy`), creates a worktree, commits, pushes, and opens a PR. Steps 2, 7, and 10 stop for my confirmation; never run this end-to-end unattended.

## Process

### 0. Model and effort check

Check the active model and reasoning effort. The model must be **Opus or Fable**, and the effort must be **`high` or `xhigh`**. If either is off, tell me what's currently set and **stop until I confirm** — I may switch first, or may have a reason to keep it. Don't start step 1 in the meantime.

### 1. Parse the context note

Everything after the command, quotes stripped, is an optional **context note**. It's a standing instruction layered over every default in this skill, and it wins where they conflict. Re-check it at every step rather than reading it once. Common shapes:

- **A role swap** — e.g. "use Opus, not Fable, to compare differences." Honor it exactly: here that means `deep-reasoner` replaces `exhaustive-reasoner` as the adjudicator in steps 6 and 9. Name the substitution in the final PR's provenance section.
- **A pinned ref** — e.g. "use abc123 as the point of your review for all agents." Read it as "review the tree **as of** that commit": it becomes the review ref in step 2, and every reviewer (your subagents, Gemini, the adjudicator, Codex) is told it. If the note says **since** a ref, review the whole tree for context but report only findings in code changed after that ref. Gemini can't run git, so compute the list yourself in step 2 (`git diff --name-only <ref>...<review-sha> > "$RUN/since-files.txt"`) and paste it into every shard prompt and into Gemini's brief. If you can't tell which reading is meant, ask once.
- **Scope or emphasis** — "focus on auth," "skip the tests," "no nice-to-haves." Apply it to what's packed and reviewed (steps 2–4), what survives (step 7), and what's touched (step 8).

If the note asks for something this skill's safety stops forbid (e.g. "don't ask, just push"), keep the stop and say why.

### 2. Preflight, worktree, and the outbound-code confirmation

**Tools.** All required. Stop and tell me which is missing if any fail; don't silently degrade.

- `gh auth status`, and a GitHub remote (`gh repo view`).
- `command -v jq`: step 4 builds and reads the Gemini stream with it.
- Gemini: `command -v agy && agy models | grep -E '^gemini-4-neon-(xhigh|high)'`. Use `gemini-4-neon-xhigh` if listed, else `gemini-4-neon-high`. Without Gemini, this skill has no independent review. Offer `/pr-review` or a Codex-only review as an alternative, and continue only if I choose one.
- Codex (`codex:codex-rescue`) is reachable. Step 9 depends on it, so a missing Codex stops the run here, before any code leaves the machine. Step 9's fallback covers only Codex failing mid-run.

**Review ref.** Default: `git fetch origin` then `origin/<default-branch>` (`gh repo view --json defaultBranchRef -q .defaultBranchRef.name`). The context note may pin another ref (step 1). Record its full SHA as `<review-sha>`; everything below reviews exactly that tree.

**Worktree. Never touch the main checkout**: other sessions and my own work live there. Same convention as `pr-review`: resolve `<primary-parent>` and `<repo-dir-name>` from the first `worktree` line of `git worktree list --porcelain`, then:

```
mkdir -p <primary-parent>/ig.<repo-dir-name>-worktrees
git worktree add -b review/codebase-<sha7> <primary-parent>/ig.<repo-dir-name>-worktrees/codebase-review-<sha7> <review-sha>
```

If the branch or path already exists from an earlier run, show me and ask before reusing or removing it. If the parent can't be created, fall back to `<primary-parent>/<repo-dir-name>-codebase-review-<sha7>` and say so. Run every later command from inside the worktree.

**Run dir**: `${TMPDIR:-/tmp}/codebase-review-<repo-dir-name>-<sha7>/`, outside the worktree, for every artifact below. Write payloads there once and pass paths around. Shell variables don't survive between separate tool calls, so every shell block below sets `RUN` itself; substitute the literal path each time. Never read the packed repo into your own context.

**Pack the repo for Gemini.** Pack tracked text files only. Running `git grep` on a fresh worktree is what keeps out everything `.gitignore` covers: `node_modules/`, virtualenvs, build output, and other package folders. Lockfiles, minified bundles, source maps, and likely secret files are excluded on top of that. Apply any scope from the context note as extra `':(exclude)…'` pathspecs. Mind the two pathspec shapes: in a plain pattern `*` crosses `/`, so `*.pem` matches at any depth, but a pattern with no leading `*` (like `.env*`) matches only at the root. Write those as `':(exclude,glob)**/<name>'`.

```bash
export LC_ALL=C RUN=<run-dir>; mkdir -p "$RUN"
git -c core.quotepath=off grep -I -l -e '' -- . \
  ':(exclude)*.lock' ':(exclude,glob)**/package-lock.json' ':(exclude,glob)**/pnpm-lock.yaml' \
  ':(exclude)*.min.js' ':(exclude)*.min.css' ':(exclude)*.map' ':(exclude)*.svg' \
  ':(exclude,glob)**/.env*' ':(exclude)*.pem' ':(exclude)*.key' \
  ':(exclude,glob)**/id_rsa*' ':(exclude,glob)**/id_ecdsa*' ':(exclude,glob)**/id_ed25519*' > "$RUN/files.txt"
while IFS= read -r f; do
  printf '\n===== FILE: %s =====\n' "$f"
  awk '{ if (length($0) > 2000) $0 = substr($0, 1, 2000) " …[line truncated]"; printf "%5d| %s\n", NR, $0 }' < "$f"
done < "$RUN/files.txt" > "$RUN/repo.txt"
rm -rf "$RUN/parts"; mkdir -p "$RUN/parts"   # never leave a stale part from an earlier pack
awk -v dir="$RUN/parts" -v max=140000 '{ len = length($0) + 1
  if (size + len > max && size > 0) { close(out); n++; size = 0 }
  out = sprintf("%s/part-%03d.txt", dir, n); print > out; size += len }' "$RUN/repo.txt"
```

The 140 KB parts exist because `agy` truncates any single message at roughly 187 KB, and a shell argument is capped lower still. Step 4 streams the parts as separate turns of one conversation.

**Secret scan.** Before anything leaves the machine:

```bash
export LC_ALL=C RUN=<run-dir>
grep -nE 'AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|gh[pousr]_[A-Za-z0-9]{30,}|sk-[A-Za-z0-9_-]{20,}|[rs]k_live_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,}' "$RUN/repo.txt" \
  | cut -d: -f1 > "$RUN/hits.txt"
awk 'NR == FNR { hit[$1]; next }
     /^===== FILE: .* =====$/ { f = substr($0, 13, length($0) - 18); next }
     FNR in hit { split($0, a, "|"); print f ":" a[1] + 0 }' "$RUN/hits.txt" "$RUN/repo.txt"
```

The patterns catch common key shapes only; a clean scan is a backstop, not proof the pack is secret-free, which is one more reason the confirmation below exists. This prints `<path>:<line>` per hit and never the matched text, so don't open `repo.txt` or the file around a hit to "check" it; that would pull the secret into your context. Show me the paths and line numbers only, and drop those files from `files.txt` and re-pack unless I say otherwise. To re-pack, rerun the block from the `while` loop on, not the `git grep` (that would restore the dropped files). It clears `parts/` before splitting, so no leftover part can still carry a dropped file to step 4.

**Size gate.** If `repo.txt` is over ~2.5 MB, stop and propose a scope (by top-level directory) rather than truncating silently.

**Confirm.** Show me: review ref + SHA, file count, packed size, number of parts, what was excluded and why, any lines cut at 2,000 bytes, and the Gemini model. The cap stays, because one minified or data line could otherwise overflow a part and `agy`'s message limit. But Gemini never sees a truncated line's tail, so report the count and which files they're in. Use the secret-scan mapper above, fed `grep -n '\[line truncated\]$' "$RUN/repo.txt" | cut -d: -f1` instead of the scan's hits. Break the outbound files down by top-level directory (`cut -d/ -f1 "$RUN/files.txt" | sort | uniq -c`) and give me the path to `files.txt` for the full list. A count alone doesn't let me judge what's leaving. Say plainly that this sends the listed source to Google. **Wait for my go-ahead.** The repo may be under an employer's or client's policy that I know about and you don't.

### 3. Your own review (blind to Gemini)

Launch this in the **same message** as step 4, so the two reviews run concurrently and neither sees the other. Step 4's `agy` call must go to the background (`run_in_background`), or it blocks the turn, and a whole-repo stream outlasts a foreground call's timeout anyway.

Bulk reading goes to subagents. Shard the files in `files.txt` by top-level directory or module into at most ~8 shards of roughly equal size, and spawn one `general-purpose` subagent per shard. Then add **one cross-cutting architecture subagent**, told to call the Skill tool with `"codebase-design"` and look for shallow modules, misplaced seams, and duplication across shards. Every prompt opens by telling the subagent to invoke the `terse` skill. Each subagent gets the worktree path, its file list, the review ref, the context note, and the two axes the `code-review` skill uses, adapted for a whole tree with no diff:

- **Standards** — the repo's documented conventions (`CLAUDE.md`, `AGENTS.md`, `CONTEXT.md`, contributing docs, lint/format config), plus `code-review`'s smell baseline.
- **Spec** — does the code do what the repo's own docs, ADRs, README, and docstrings say it does?

Neither the shards nor Gemini can see `code-review`'s smell baseline unless you hand it to them. Read the baseline from `code-review`'s `SKILL.md` (its step 3, both binding rules included) and paste it verbatim into every shard prompt and into step 4's brief, so both blind reviews apply the same rubric.

Each subagent writes `$RUN/claude/<shard>.md` in the **finding format** below and returns only a count and the path.

**Finding format** (both reviews use it, so step 5 can line them up):

```
### <ID> — <short title>
- Location: <path>:<line>[-<line>]
- Category: critical | architectural | performance | testing | cleanup | nice-to-have
- Problem: <what's wrong, and the evidence — quote the line>
- Proposed change: <concrete fix; a minimal diff when it's small>
- Confidence: high | medium | low
```

IDs must be unique across the whole run, because rulings, provenance, and finding-to-commit mappings all key off them. Give each shard its own prefix before launching it: `C<k>-<n>` for shard `<k>` (`C1-1`, `C1-2`, `C2-1`, …), `CA-<n>` for the architecture subagent, and `G-<n>` for Gemini. Concatenate the shards into `$RUN/claude-findings.md`.

### 4. Gemini's independent review (blind to yours)

Write `$RUN/gemini-brief.md` and keep it self-contained. It has: the review ref and SHA; the context note; the two axes above in one paragraph each, with the smell baseline pasted verbatim; the finding format above (with `G-` IDs); and the rules. Rules: review the whole snapshot from the code alone; cite exact file paths and the line numbers shown in the snapshot; prefer fewer, real findings over a long speculative list; don't run commands, read files, or write plans; answer in the finding format only. It must **not** contain your findings or any hint of what you expect.

Stream the parts, then the brief, as turns of one conversation. Run this block in the background and check its result once your shards have returned:

```bash
RUN=<run-dir>
parts=("$RUN"/parts/part-*.txt); total=${#parts[@]}; i=0
{ for p in "${parts[@]}"; do i=$((i+1))
    { printf 'PART %d/%d of the repository snapshot. Everything you need arrives in these messages; do not run commands, read files, or write plans. Reply only: ACK\n\n' "$i" "$total"; cat "$p"; } \
      | jq -Rs -c '{event:"user",message:{role:"user",content:.}}'
  done
  jq -Rs -c '{event:"user",message:{role:"user",content:.}}' "$RUN/gemini-brief.md"
} > "$RUN/gemini-input.ndjson"
mkdir -p "$RUN/agy-cwd" && cd "$RUN/agy-cwd"   # empty: the excluded files stay out of reach
agy --model <gemini-model> --mode plan --input-format stream-json --output-format stream-json -p "" \
  < "$RUN/gemini-input.ndjson" > "$RUN/gemini-raw.ndjson"
grep '"event":"result"' "$RUN/gemini-raw.ndjson" | jq -r '.result.status' | sort | uniq -c
grep '"event":"result"' "$RUN/gemini-raw.ndjson" | tail -n 1 | jq -r '.result.response' > "$RUN/gemini-findings.md"
```

Expect `total + 1` results, all `SUCCESS`. If any turn failed, or a response says it was truncated, the review is incomplete: shrink the parts (`max=100000`) and rerun once. If it fails again, stop and tell me; don't fall back silently. Never pass `--dangerously-skip-permissions`. The redirect produces the findings file, so don't read the raw stream into your context.

### 5. Compare the two reviews

Read only `claude-findings.md` and `gemini-findings.md`. Pair findings that describe the same underlying problem, even at different lines or worded differently, and sort every finding into exactly one bucket in `$RUN/comparison.md`:

- **Agreed** — both found it, and the proposed changes are compatible. Merge into one entry and keep both IDs.
- **Conflict** — same problem, but incompatible fixes, or a disagreement that changes what gets done (e.g. critical vs nice-to-have).
- **Contradiction** — one review's finding or fix depends on something the other says is wrong or fine.
- **Claude-only** / **Gemini-only** — found by one side only.

Don't resolve anything yet, and don't quietly drop a one-sided finding you dislike. Every non-Agreed item goes to the adjudicator.

### 6. Adjudicate every discrepancy (Fable, unless the note says otherwise)

Spawn `exhaustive-reasoner` (Fable) as adjudicator, or whatever the context note names instead. Its prompt opens by telling it to invoke the `terse` skill. Give it the worktree path, the review ref, the context note, and the non-Agreed items from `comparison.md`, with both sides' full text where there are two. Over ~40 items, split them into parallel adjudicators by area of the code.

The adjudicator reads the actual code and rules on every item:

- `UPHOLD <ID>` — the finding is real; use that side's proposed change (or `UPHOLD <ID> MODIFIED` with the corrected change).
- `MERGE <ID>+<ID>` — both are right in part; give the combined change.
- `REJECT <ID>` — not real, overstated, or not worth changing, with the reason.

Each ruling cites the code it checked. **The adjudicator's ruling decides.** You aren't a second vote. If a ruling rests on a factual error you can show (wrong file, misread line), send it back once with the evidence; its second ruling stands. Each adjudicator writes its own `$RUN/rulings/<area>.md`, since parallel adjudicators would overwrite a shared file. Concatenate them into `$RUN/rulings.md`.

### 7. The agreed list — confirm scope

Agreed findings plus upheld/merged rulings form the **agreed list**. Give each a category (🚨 Critical, 🏗️ Architectural, ⚡ Performance, 🧪 Testing, 🧹 Cleanup, 💡 Nice-to-have; collapse or rename to fit what turned up) and a provenance tag: `both`, `claude → upheld`, `gemini → upheld`, or `merged`.

A whole-repo review can produce more changes than belong in one PR. **Stop and show me** the agreed list grouped by category, with counts, plus a one-line summary of what was rejected. Wait for me to approve it or trim it (e.g. "critical and architectural only"). Anything I cut is recorded as deferred, not deleted.

### 8. Implement — one commit per change

For each approved finding, in severity order, make the change and commit it alone. Never batch two findings or two categories into one commit. Straightforward fixes may go to a `fast-worker` subagent, one at a time, since they share the worktree. Use plain commit messages (`fix: guard against empty cursor in paginate()`) with no mention of the review process, models, or categories. Record each full SHA (`git rev-parse HEAD`) against its finding ID.

**Rebase now, not at push time.** If the review ref was a pinned commit behind the default branch's tip, `git fetch origin` and rebase onto `origin/<default-branch>` here, so the gate, Codex, and my final confirmation all see the commits that will actually be pushed. On a conflict, stop and tell me instead of resolving it blind. Record the commit you rebased onto as `<base-sha>` and re-record every finding's SHA. Without a rebase, `<base-sha>` is `<review-sha>`. Every range below uses `<base-sha>`.

Then find this repo's verification gate (CI config, `package.json` scripts, `CLAUDE.md`'s "before committing" section) and **run it yourself**. Never trust a subagent's report that it passed. If the gate fails, find the first commit that breaks it: `git bisect start HEAD <base-sha> && git bisect run <gate-command>`, then `git bisect reset`. Fix that commit with `git commit --fixup=<sha>` and `GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash <base-sha>`, so the finding stays one commit, then re-record the SHAs and rerun the gate. If two fixes don't resolve it, drop the commit (`git rebase --onto <sha>^ <sha>`), mark the finding deferred with the error, and continue.

Completion: `git log <base-sha>..HEAD --oneline` shows one commit per implemented finding, and the gate's result is recorded verbatim.

### 9. Codex reviews the proposed changes

Give Codex (`codex:codex-rescue`) the worktree path, the commit range `<base-sha>..HEAD`, the agreed list with provenance and each finding's SHA, the context note, and the gate result. Tell it to mimic terse style and keep identifiers and errors exact. Ask it, **per commit**:

- `APPROVE`, `REVISE` (with the exact change), or `DROP` (with the reason);
- anything a commit breaks elsewhere, and anything in the agreed list that was implemented wrongly or incompletely.

Apply its feedback:

- **Revise** — add a `fixup!` commit per target (`git commit --fixup=<sha>`). Make all of them first, then run one `GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash <base-sha>` (the `-i` stays: non-interactive `--autosquash` needs git 2.44+, and macOS ships older).
- **Drop** — after the autosquash, remove each dropped commit with `git rebase --onto <sha>^ <sha>`, newest first. Every rewrite changes the SHAs after it, so re-resolve each target by its commit subject (`git log --format='%H %s' <base-sha>..HEAD`) right before dropping it. Mark the finding deferred with Codex's reason.
- **You disagree with Codex** — don't override it yourself. Send the commit, Codex's objection, and your reasoning to the step-6 adjudicator; its ruling decides.

After any rewrite, re-record the full SHAs and **rerun the gate yourself**.

If Codex is unreachable or out of credits after one retry, stop and tell me. Offer either Gemini Neon reviewing the commit diffs (inlined, as in step 4) or a `deep-reasoner` pass, and let me choose. Slowness or disagreement doesn't count as unavailable.

### 10. Confirm, then push and open the PR

**Stop and show me:** the final commit list, the gate result, the drafted PR description, and the deferred list. Wait for my go-ahead.

```
git push -u origin review/codebase-<sha7>
gh pr create --base <default-branch> --head review/codebase-<sha7> --title "review(ai): 🤖 codebase review — <short summary>" --body-file <path>
```

Afterwards, offer to remove the worktree (`git worktree remove <path>` from the primary checkout) and the run dir; keep the branch. Don't remove anything uncommitted without my say-so.

### 11. The PR description

Built for skimming. Must-fixes come first, and every bullet links its one commit:

```markdown
## 🔍 Codebase review @ <sha7>

One or two sentences: what was reviewed, the overall take, and anything 🚨 Critical up front.

### 🚨 Critical
- **<short title>** *(both)* — <one-line what/why> [commit](<repo-url>/commit/<full-sha>)
  <details><summary>Details</summary>

  What was wrong, the evidence, the fix, files touched.

  </details>

### 🏗️ Architectural
- **<short title>** *(gemini → upheld by Fable)* — … [commit](…)

### 🤝 How this was reviewed
- Independent reviews: Claude (<model>, <n> findings) and Gemini <model> (<n> findings), blind to each other.
- Agreed outright: <n>. Adjudicated by <Fable | the note's substitute>: <n> upheld, <n> merged, <n> rejected.
- Codex peer review: <n> approved, <n> revised, <n> dropped; <n> disagreements sent back to the adjudicator.
- Gate: `<command>` — <pass/fail, verbatim summary>.

### ⏸️ Deferred
- <finding> — <why: trimmed at scope check / dropped by Codex / broke the gate>

### 📋 Context
- Review ref: `<full-sha>`
- Note: "<context note>" (omit if none)
```

Include only the categories that have entries. Keep each top-level bullet to one line, with details in the dropdown. Build commit links from full SHAs (`<repo-url>` from `gh repo view --json url -q .url`), and regenerate them after any rebase.

---
name: look-closely
description: "Visual QA loop against a hi-fi Figma design: capture the running Shopify dev server (`shopify theme dev`, or `shopify app dev` theme app extension blocks), diff each section against its Figma frames, fix, recapture — up to 5 rounds. Use when matching a Shopify theme or app block to Figma, or checking a change to one against the design."
argument-hint: "<figma-url> [page path or URL] [section selector]"
---

# Look Closely

*Why this skill exists, the failure it prevents, and when not to use it: [WHY.md](./WHY.md).*

Make a rendered Shopify page match its Figma frames. Each round runs capture → compare → fix,
for at most **5 compare rounds**. A comparison that stops at its first impression misses
obvious deltas, so every changed render goes through three independent channels:

1. **Pixels.** A difference overlay plus *hot bands*: the y-ranges where the images disagree.
2. **Eyes.** A fresh image reader works through a fixed checklist.
3. **Numbers.** Computed styles are checked against the Figma spec values.

A delta any one channel finds is real until it is triaged.

**Helper:** `scripts/capture.cjs` beside this file. Its header documents the flags. It needs
Playwright 1.51 or later and its Chromium. Check both with `node <skill>/scripts/capture.cjs check`.
Node finds a global install only through `NODE_PATH`, so if that fails, put
`NODE_PATH="${NODE_PATH:+$NODE_PATH:}$(npm root -g)"` in front of `node` and try again; if that works, run the
helper the same way. If it still fails, install them in the workspace (below) with
`npm i --prefix <ws>/.tools playwright`, then
`<ws>/.tools/node_modules/.bin/playwright install chromium` (npm alone doesn't download the
browser). Copy the helper into `<ws>/.tools/` and run that copy for everything below, without `NODE_PATH`: from its own
folder, Node would still load an older Playwright that the project has. Never add Playwright to the repo. If the
install fails there is no capture and no compose: have the reader compare screenshots the user
supplies by eye, and mark every other section visually unverified.

## 0. Set up once

**Inputs.** You need a Figma URL with one frame per breakpoint, plus the page path. If the
user gives only one frame, compare that width alone and report the other breakpoints as
unverified. Map each Figma section to a CSS selector on the page, e.g.
`#shopify-section-<id>` or the block's wrapper. Capture section by section. A full-page
image read misses things.

**Workspace (`<ws>`).** If the caller names a workspace, use it. Otherwise, if the task has
a ticket dir (`.ig.jira-tickets/<id-lowercased>-*/` at the repo root), use `look-closely/` inside it; failing both, `<repo>/.ig.look-closely/<slug>/`.
Inside a repo, confirm it's gitignored with `git check-ignore`; if it isn't, add it to the file
`git rev-parse --git-path info/exclude` names, not to `.gitignore`. Never use `/tmp`, because the
user may be on a host that can't open it.

```
<ws>/figma/<section>-<w>.png   <ws>/SPEC.md   <ws>/REPORT.md
<ws>/round-N/<section>-<w>{.png, .json, -diff.png, -tile-NN.png}   <ws>/round-N/DELTAS.md
```

A state is a section of its own, named `<section>-<state>` (`cart-open`) in both its Figma PNG and
`--name`. A second shot under the same name replaces the first. Save supplied screenshots under the
same names.

**Figma onto disk, once.** Delegate this whole step to a subagent, because frames and design
context are payload. If the reference PNGs and `SPEC.md` already exist, in `<ws>` or
where the caller says, reuse them as a pair. First check that the file key and node ids in
`SPEC.md` are the frames you were given and, with a token, that the file's `last_touched_at`
hasn't moved. Redo both if either differs, or if `SPEC.md` doesn't record them. First move any old PNGs and `SPEC.md`
in `<ws>` to `<ws>/old/`, because a redo that gets only one of them must not leave it next to an old one. Leave the caller's
own copies alone, and write the new pair to `<ws>`. If only the revision can't be checked (no token), reuse both and report their freshness as unverified. A planning session can run this
step ahead of an unattended one, which may have no token.

If they don't exist yet, parse fileKey and node ids from the URL, and call the Figma MCP as its
own server instructions direct. Each breakpoint's capture width, the `<w>` in every file name, is
the width of its *page* frame, even for a narrower section: a 480px drawer drawn on a 1440px page is
captured at 1440. Take it from:

- `get_metadata`;
- with a token but no Figma MCP, `absoluteBoundingBox` in
  `GET /v1/files/<key>/nodes?ids=<page frame id>&depth=1`. Skip `SPEC.md`;
- with hand-exported PNGs and no Figma access, the pixel width of a full-width 1x PNG. For a
  narrower one, ask which page it belongs to.

Then make the pair:

- **PNGs.** Export each section's own node at 1x through REST:
  `GET https://api.figma.com/v1/images/<key>?ids=<ids>&scale=1&format=png` with header
  `X-Figma-Token: $FIGMA_API_TOKEN`, then `curl -o` each returned URL. The token comes from
  the environment or the repo's `.env`. Read only that variable and never print it.
- **No token, or 403 "File not exportable".** Use the Figma MCP `get_screenshot`, at the node's native
  size if the tool has an argument for it. Don't use the asset URLs from `get_design_context`: they are
  the icons and photos inside the frame. If you get only an inline image, or one smaller than the
  frame, the reader fetches that frame itself. Diff and tiles are then skipped for that frame; say so in the report.
- **SPEC.md.** Use the Figma MCP the same way, plus `get_variable_defs`. Write one row per
  visible element:
  - a text sample;
  - font family, weight, size, line-height, letter-spacing and case;
  - text and background colour as hex, with the fill's own opacity as `#rrggbb/75%`;
  - layer opacity, multiplied by that of every group around it;
  - padding, gap and margins;
  - width and height;
  - radius, border and shadow;
  - icon size.

  Take copy from design context, not layer names, which go stale. At the top, record the file
  key, each frame's node id and width, and the file's `last_touched_at`. That comes from
  `GET /v1/files/<key>/meta` (same header; the full file endpoint returns 403 on export-locked
  files); write `unknown` without a token. Read it *before* exporting anything: if someone
  edits the file meanwhile, the next run then redoes the pair instead of trusting it. Hi-fi frames get moved and edited, and a later run
  checks this before reusing the pair.

**The server.** Find it; don't assume it. See [Servers](#servers).

- Confirm the build it serves contains the change under test: work in an unmerged PR isn't on the
  base branch, and you'd be comparing the old version.
- Any storefront URL works as a target, including a theme preview
  (`https://<domain>/?preview_theme_id=<id>`), which needs no local server. Check that `theme` on
  stdout shows that id. A fix reaches a preview only once it is pushed to that theme.
- On a password-protected store a preview lands on the password page, and the script can't sign in:
  use supplied screenshots.

**Without subagents**, nobody reads the frames, design context or shots: they'd fill the main session.
Export the PNGs with a token, and reuse an existing `SPEC.md` only if it passes the check above. Compose, and if
there is a `SPEC.md`, run the numbers pass with a script that prints only the mismatches. Report whatever was
skipped, and list every hot band the numbers don't explain.

**Unattended** (called by another skill or a ticket run, with nobody to answer): never ask and
never block.

- Wherever this skill says to ask, put the question in the report and carry on.
- Use the server, theme and workspace the caller gives you. Start a server only on a theme the
  caller names (`--theme <id>`), and never create a theme.
- Start it with `--no-input` (Shopify CLI 4.9 or later), so a missing login or password ends it
  instead of waiting. An older CLI rejects the flag: run that one with `</dev/null`. If it exits, or
  prints no preview URL within 3 minutes, stop it and carry on as with no server.
- A section that needs the user (an app block not yet placed, screenshots only they can take) is
  **visually unverified**. So is one whose capture is still invalid after two retries: move on.
- With no server and no preview URL, compare any screenshots the caller supplied and mark the other
  sections visually unverified. With no Figma reference, mark them all unverified and return.

## The loop — round N (N ≤ 5)

**1. Capture** every section at every breakpoint:

```
node <skill>/scripts/capture.cjs shoot <url> --out <ws>/round-N --widths <frame widths> [--height <frame height>] \
  --selector '<section css>' --name <section> [--hide '<pop-up css>'] [--click/--hover '<css>']
```

- **Check `shop`, `theme` and `warnings` on stdout before anything else.** What they say
  decides what the shot is worth:
  - **Invalid.** Fix the cause and recapture: the wrong store or theme; no `Shopify.shop`; an HTTP error (except a 404
    when the 404 page is the design); the password page, a redirect or a dropped parameter; a page
    that reloaded mid-capture; nothing captured, unless the section is missing, hidden or 0px (next); an element clipped, cut off or off the page; content still loading,
    unless the request the warning names isn't the section's.
  - **Recapture once.** A missing, hidden, blank, empty or 0px section, or an image that didn't load.
    For a missing one, check the selector against the page's HTML first. The same again means the page
    really renders that way: triage it as a delta. An app block nobody has placed isn't one: see
    [Servers](#servers).
  - **A caveat.** Anything else. The shot stands, and the warning says what not to trust in it.
- The viewport is 900px tall unless you pass `--height`. A section sized by the viewport (a drawer, a
  modal, a full-height hero) needs its frame's height, or it measures wrong with correct CSS. A run
  takes one height, so shoot each width on its own.
- Hide pop-ups that aren't part of the design: consent, email capture, chat.
- Use `--click` or `--hover` when the frame shows a state, such as an open modal, a hover
  or an error state. Repeat `--click` for each step. These are real pointer events. They act on the first visible match on the
  page, so scope them to the section. The pointer leaves after the last click: add `--hover` on the
  trigger for a state that closes when it does. For a modal, point `--selector` at the modal: fixed
  elements outside the target are hidden. Shoot a state that exists at only one breakpoint
  with that width alone; a missing trigger fails the whole run.
- Previews and dev servers use the store's real backend. If the store has live data, trigger
  only states that change nothing there (open, hover, expand). For anything that submits, use
  a dev store or supplied screenshots, and shoot the page plain first: a state shot prints
  `shop` and `theme` only after its clicks have run.

**2. Compose** each pair:

```
node <skill>/scripts/capture.cjs compose <ws>/figma/<s>-<w>.png <ws>/round-N/<s>-<w>.png <ws>/round-N/<s>-<w>
```

- This writes `-diff.png`, where black means identical, and side-by-side `-tile-NN.png`
  files at native resolution.
- Stdout lists the hot bands, `widthDelta` and `heightDelta` (render minus Figma, in px) and
  `widthRatio`.
- Resolve a width warning first. The cause is a wrong selector, Figma export padding
  (shadow or bleed), or a real width bug. On a supplied screenshot, a `widthRatio` of 2 or 3 is a
  Retina capture: scale it to 1x and compose again.

**3. Read and measure in parallel**, with fresh subagents: one reader per section, one for the
numbers.

- **Eyes.** Use the image-reading tier: `exhaustive-reasoner` where defined, otherwise the
  strongest available model. It reads images only and never edits. Use a *new* agent every
  round, so it isn't anchored on last round's verdicts. One reader covers every width of one
  section. Brief it with [the reader brief](#reader-brief). From round 2, still capture,
  compose and measure every section. A section carries last round's verdict, with no reader,
  only if that verdict was clean and every width's PNG is byte-identical to last round's
  (`cmp -s`). Unchanged hot bands aren't enough: a missing 20px icon at 1440 makes no band.
- **Numbers.** A cheap implementation-tier agent compares `SPEC.md` against each `<s>-<w>.json`. It
  returns one row per mismatch: element, property, Figma value, rendered value. With no `SPEC.md`, or
  for supplied screenshots (no JSON), skip this pass and say so in the report.
  - Tolerances: >1px on sizes, line-height, spacing, radius and border width; >0.2px on tracking;
    >1 point on opacity; any difference in font family or weight, colour, border style, shadow or case.
  - A row's `opacity` is the element's own times its ancestors': set it against the layer opacity in
    `SPEC.md`, and a colour's `/75%` against the fill's.
  - A row with `scale` is drawn that much larger or smaller (`[x, y]` if they differ). Its `box` already
    includes it; multiply the row's other lengths by it before comparing.
  - A fill, border or shadow missing from an element's own row may be on its `::before` or `::after` row.
- Subagents return text. Open each one's prompt, the Figma step's too, by telling it to call the
  Skill tool with `"terse"`. The files it read, the regions it checked, the delta table and
  exact values stay in full. You write `round-N/DELTAS.md` with the union of both.

**4. Triage** every delta as **real**, **artifact** (see the
[checklist](#artifacts-check-before-fixing)), **out of scope**, or **design call**.

- Every hot band, and a `heightDelta` past ±1px, must map to a delta, a trivial difference or a named
  artifact. Extra white at the bottom of either image makes no band, because the shorter one is padded
  with white: `heightDelta` is the only sign of it. If a band is unexplained,
  send one targeted re-read of that tile before you move on.
- Where eyes and numbers disagree, numbers win, unless the measurement is the artifact.
  Two examples: an overlay with `pointer-events: none` paints a colour that computed styles
  don't show, and a font named in a `font not painted as the JSON names it` warning isn't the one on screen.
- An eyes-only claim of "no difference here" is the least reliable output. The other
  channels override it.
- When a capture contradicts what the user sees in a real browser, suspect the capture first.

**Severity**, which you give each real delta (readers don't):
- **Major** means visible at arm's length: a missing or extra element, wrong colour or font
  family, broken layout, the wrong breakpoint mode (e.g. desktop nav where Figma shows a
  hamburger), or ≥8px off.
- **Minor** means more than 1px but under 8px of spacing or size, or anything else past the numbers
  pass's tolerances: weight, line-height, tracking, case, radius, border, shadow, opacity. Icon size
  and alignment count too.
- **Trivial** means within those tolerances, or a font-rasterisation difference. Don't itemise these.

**5. Fix** every real major and minor delta in one batch.

- Make the smallest change, written the way the repo writes it (follow its CLAUDE.md or AGENTS.md).
- You may hand mechanical CSS edits to an implementation-tier agent.
- Before recapturing, prove the change is being served:
  - **A dev server whose log you can read:** the log shows the sync with no upload error, and the
    served HTML or CSS contains the new rule. You need both: a capture that races the sync shows the
    old version, and the local server can show a file the store rejected.
  - **A dev server in the user's own terminal:** find the rule on the local server, and on the
    storefront with `?preview_theme_id=<id>`, which shows what the store has. If the store is
    password-protected, ask the user for the log; unattended, report the upload as unconfirmed.
  - **A theme preview:** the push finished without errors, and the served CSS contains the rule.
  - **Supplied screenshots:** only ones taken after the change was live on that page count.
- A "fixed" status is only ever recorded from the next round's capture, never from the edit.

**Stop when** any of these is true:
- a round leaves nothing to fix: no real major or minor delta at any breakpoint that isn't
  already stuck;
- the render can't change between rounds: a theme preview nobody pushes to, or supplied screenshots
  nobody will retake. Stop after one compare;
- round 5's compare is done. Never fix after the last compare, because that fix would go
  unverified.

**Stuck:** a delta that survives two fix attempts stays in the report with what was tried,
and you stop working on it. Ask the user if it blocks the others. Never loop past the cap.
"Close" means every remaining major or minor delta is listed with a reason. It does not mean pixel parity.

## Reader brief

> Compare Figma (reference) with the render for section `<s>` at each of `<widths>`. Read
> every file you're given, per width: the two full images, the `-diff.png` (bright pixels
> mean the images differ) and every tile (Figma on the left of the magenta bar, render on
> the right, native resolution). Name each file you read.
>
> **Pass 1, at a glance:** what's obviously different? Missing or extra elements, order,
> layout, colour blocks, sizes, line wrapping. Big things first.
>
> **Pass 2, region by region, top to bottom:** for each element check:
> - presence and order;
> - text, line count and wrapping;
> - font family, weight, size, line-height, tracking and case;
> - text, background and border colours;
> - padding, margins and gaps;
> - width, height, aspect and image crop;
> - alignment, including when sibling copy is uneven;
> - radius and shadow;
> - icon size, colour and stroke;
> - state (hover, open, active, error).
>
> List each region you checked, with "no delta" when it's clean.
>
> **Hot bands** per width (y-ranges in image px): `<w>: <bands>`, one line
> per width. Explain every band.
>
> Output a table with columns: width | region | element | Figma | render | confidence. Estimate px from the tiles. Don't edit anything and
> don't propose code.

**Once its table is back**, send the same reader last round's open deltas and have it mark each
fixed, still open, or worse. Keep them out of the brief: a reader that has seen the list looks
for the list. If your harness can't continue a subagent, give a second one the list and tiles.

## Servers

**Theme repo: `shopify theme dev`.** The default is `http://127.0.0.1:9292`.

- The script reaches a host server from a container through `host.docker.internal`, and
  rewrites `Host` itself.
- The server serves the checkout at its `--path`. A host server on the main checkout never
  shows a worktree's edits.
- To serve your own:
  `shopify theme dev --store <store> --theme <id> [--store-password <pw>] --error-overlay=silent --path <dir> --port <free>`.
  Run it in the background. Wait for the preview line, then about 20s more for uploads.
- Without `--theme`, the CLI serves your development theme, and creates one in the store if you have
  none. Pass `--theme <id>`, and ask before starting without one.
- Sessions share one development theme per CLI config, so a second server clobbers the
  first one's uploads. When other sessions may be running, serve a dedicated unpublished
  theme with `--theme <id>`. Ask before creating one.
- Without `--store`, the CLI silently serves the last store it used. Store aliases and
  passwords live in the repo's docs.
- One file whose change never appears while its siblings sync is an upload *rejection*.
  Read the log; don't re-edit. To see what the store really has, open the storefront with
  `?preview_theme_id=<id>`.

**App repo: `shopify app dev`, theme app extension blocks.**

- `app dev` prints a theme app extension preview URL (default port 9293;
  `--theme-app-extension-port` changes it). It proxies the dev store's storefront with your
  local blocks and assets. Capture that URL like a theme dev URL.
- The host theme is set by `--theme`. Without it the CLI finds or creates an unpublished host
  theme of its own, not the live theme: pass `--theme <id>`, and ask before starting `app dev`
  without one.
- Dev stores are password-protected. Start `app dev` with `--store-password <pw>`, or it may
  stop to ask; its local server then signs in for you.
- **An app block renders only where it has been added to a template on that host theme.**
  If it isn't on the page, ask the user to add it in the theme editor or to name a page
  that has it. Don't chase a missing block.
- Blocks that read shop metafields or settings render their fallback or error state when
  the dev store lacks that data. That's environment, not a design delta.
- A git worktree nested inside the app repo breaks `app dev` with a duplicate web config.
  Use a sibling directory.
- Checkout, customer-account and admin UI extensions render inside authenticated Shopify
  pages that the script can't reach. Ask the user for screenshots at the frame width. Then
  run the same compose → read → fix loop; the user recaptures each round.

## Artifacts: check before fixing

| Looks like | Usually is | Tell |
| --- | --- | --- |
| Blank carousel or section | `content-visibility` / lazy load left it unpainted | "0px tall" warning. The script scrolls everything into view and forces those blocks to paint, so recapture once; still blank means real |
| Carousel cards shifted sideways | taking the screenshot made the carousel re-scroll | "a carousel moved" warning. Take x positions from the JSON, not the PNG, diff or tiles |
| Old design still showing | the served build lacks the change (e.g. it's in an unmerged PR), hasn't synced yet, or the upload was rejected | served CSS lacks the new rule, or the server's log shows an upload error |
| User sees the old CSS, capture shows the new | their browser cached the stylesheet | ask for a hard refresh |
| Wrong colours or layout everywhere | wrong store or theme | `shop` / `theme` on stdout |
| Something covers the section | pop-up or sticky chrome | add `--hide`; the script hides fixed/sticky outside the target |
| Uniform offset of a few px | Figma export padding (shadow or bleed) | `widthDelta` ≠ 0, every band shifted equally |
| Section background white in Figma only | the colour is on the page frame, and the export leaves out whatever is behind the section | export it again with `&contents_only=false`, which also brings in anything overlapping, such as a sticky header |
| Phantom font-size or colour in a probe | hidden mobile/desktop twin element | the measurements list visible elements only; filter your own probes the same way |
| Animation missing, or a desktop variant at a phone width | every capture asks for reduced motion and sends a desktop user agent | a `prefers-reduced-motion` rule or a user-agent check in the theme |
| Wrong copy, prices, images | dev store data or placeholders | out of scope |

**Out of scope unless asked:** copy, prices and product data, image content, and the
header and footer when they aren't the target. Figma's own defects (typos, white-on-white
text, stray layers) go in the report as notes for the designer.

**Design calls go in the report and are never fixed silently:**
- departures for accessibility (contrast, focus, keyboard);
- behaviour Figma doesn't specify (hover, overflow, a breakpoint with no frame);
- anything that needs new JS;
- a design note that contradicts its frame.

## Report

Write it to `<ws>/REPORT.md` as well as returning it, so the triaged result outlives the chat.

One table per section with columns: breakpoint | delta | severity | outcome. The outcome
is one of: fixed in round N, remaining (design call / stuck / out of scope / not attempted: round
cap, preview or supplied screenshots), or artifact.
Below the tables:
- rounds used;
- sections visually unverified, and why;
- notes for the designer;
- the path to the last round's dir.

Never write "matches Figma". Write "N rounds: X fixed, Y remaining (listed)".

# Why `look-closely` exists

## The premise

Front-end tickets often end with "make it match the Figma". Before this skill, the method
for that lived in one Shopify theme repo's `CLAUDE.local.md`:

- a Host-rewriting proxy;
- a two-viewport screenshot script;
- "read the PNGs and compare".

The traps were scattered across that repo's memories. They covered the wrong store, blank
carousels, stale CSS, Figma export limits, and the image reader's cost. A Shopify app repo
needed the same loop for its theme app extension blocks under `shopify app dev`, and had
none of it. One skill now carries the method for both, and the repos keep only facts that
belong to them, such as store aliases and passwords.

## The failure it prevents

The comparison looks done and isn't. Past runs show the pattern:

- **Obvious deltas missed.** Examples: a hero at 466px against Figma's 580px, recorded as
  "580"; desktop type left at tablet; a 12px chevron where Figma has 20px; weight 400 for
  500; a beige border for lavender; extra icons the design doesn't have.
- **Non-bugs chased.** Blank carousels from `content-visibility`, a scrollbar gutter
  narrowing a 393 capture, element screenshots scrolling a rail, a capture that raced the
  sync, and the wrong store.
- **Screenshots taken and never compared side by side.**

A single image read is good at confirming what it's told to look for. It is bad at
noticing what it wasn't told about, and bad at claiming nothing changed.

## Why three channels

- **Pixels** (difference overlay and hot bands) cover every region, and every band must be
  explained. But a band needs more than 2% of a row to differ clearly, so a small icon or a
  faint colour shift makes none.
- **Numbers** (computed styles against Figma spec values) catch the 4px and weight-500
  deltas eyes round away.
- **Eyes** catch what neither of the others can name: a missing element, the wrong mode,
  odd wrapping.

The reader starts with an at-a-glance pass, because the obvious misses happened while
readers were deep in details. It also sees last round's list only *after* writing its own,
so it isn't anchored on it.

The reader is also the expensive channel. Four sections at three widths for five rounds would
be 60 reads, so one reader takes every width of a section, and a section that was clean and hasn't
changed isn't read again. "Hasn't changed" is deliberately strict: a fix that breaks a neighbour is still seen, and a page
with moving content never passes, which costs a read but hides nothing.

## Why the helper script

Every capture trap was found the hard way and fixed in throwaway scratch scripts that were
then forgotten:

- Host-header rewriting;
- scroll-through painting;
- frozen animations;
- clip capture instead of element screenshots;
- measuring before the screenshot, which can make a carousel re-scroll;
- holding the page still during a full-page screenshot, which resizes it and closes open menus;
- no scrollbar gutter;
- hidden sticky chrome;
- real-pointer states;
- native-resolution tiles, because vision models downscale wide images;
- store and theme printed on every shot.

One shared file stops that relearning. Composing the images in headless Chromium means no
image libraries to install.

## Why 5 rounds, and the stop rules

The old cap was 3 passes, and runs ended with deltas still open. Five gives room to fix
regressions a fix introduced. The cap still counts *compares*, never fixes, so nothing
reported as fixed went unverified. "Close" is defined by a listed remainder, not pixel
parity. That matches the original guidance: bail when stuck, ask, and don't loop forever.

## Why model-invocable

So that overnight runs (`/good-night-have-fun`) and other skills can call it. A user-invoked
skill can't be called by another skill.

## Constraints it obeys

**It never waits for an answer when unattended.** An overnight caller has nobody to ask, so
questions go in the report.

**It never creates a theme on its own, and never submits a form on a store with live data.** Both change a store other people use.

**Payload stays out of the main session.** Subagents read the frames, captures and tiles, and
return a digest.

## When not to use it

- The page isn't a Shopify storefront. The capture script looks for `Shopify.shop` and warns on
  every shot without it. Checkout, customer-account and admin extensions are the exception: they're
  compared from screenshots the user supplies.
- There is no hi-fi design. Use plain screenshots for a sanity check.
- The work is behaviour, not appearance.
- The design is low-fi or a wireframe, where pixel deltas are noise.

## Neighbours

Runs once a front-end slice has a page to look at, before `pr-description` takes its
screenshots. `jira-intake` pulls the design context for planning; this checks the result against
the same frames.

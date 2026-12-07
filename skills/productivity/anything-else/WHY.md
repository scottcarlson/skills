# Why `anything-else` exists

## The premise

The end of a unit of work — one wayfinder ticket, one implementation — is where loose ends hide:
a related issue that never got the context comment, a Jira ticket still describing the old plan,
a manual step only the user can do. The two-sentence question this skill carries was typed by
hand at the end of nearly every session and reliably surfaced those. The wording is kept very
close to the original on purpose; it works.

## The failure it prevents

Work is finished in the code but not in the paper trail. Without the prompt, the next person to
open the related issue finds stale context.

## Why an optional argument

The user often knows state the session doesn't ("I merged PR #XX as you asked"). Passing it
inline lets the check start from current reality instead of a stale picture.

## Why it may post comments unasked

Adding a context comment is low-risk and is the whole point of the check. Closing, merging, and
status changes are not covered by that licence.

## When not to use it

Mid-task. This is a close-out check, not a progress check.

# Memo Blur Design

Status: Proposed

Date: 2026-12-16

## Summary

A reader sharing their screen should be able to look up a meeting agenda without exposing a journal entry, a reply
quoting it, or a photo from it. The entry should stay in the timeline so the reader can find it again.

**Blur content** is a personal reading preference. The reader sets a rule on a tag. Memos applies it to matching memos,
their conversations and their attachments wherever they appear. A button in the memo header reveals the content for
the current page. The same button blurs it again without moving the surrounding cards.

## Background

The web app already stored blur rules in each user's tag settings. Three gaps made the result hard to predict.

- [Tag matching](../../web/src/lib/tag.ts) chose one metadata entry for both color and blur. A rule for `work`
  missed `work/client`, and an exact color entry could take precedence over a blur pattern.
- [MemoBody](../../web/src/components/MemoView/components/MemoBody.tsx) centered a reveal button over the body.
  On a long memo the button could be below the viewport. It disappeared after use, leaving no way to blur the memo
  again in place. A CSS filter alone left the underlying controls reachable by keyboard.
- Previews handled blur independently. [Share as image](../../web/src/components/MemoActionMenu/MemoShareImagePreview.tsx)
  blurred the text but left attached photos visible. An untagged reply could quote a blurred parent in plain text.

## Goals

- Keep matching memos discoverable and preserve the reader's scroll position when toggling blur.
- Apply the same rule to a memo in a feed, a thread, a search result or a preview.
- Let readers reveal one item without changing their saved preferences or another reader's view.

## Non-goals

Blur leaves permissions, share links, API responses and source files unchanged. Anyone with access can read the
original. This design adds no authentication, encryption, author-defined content warnings or composer controls.

## Behavior

### Tag rules

Readers manage blur rules in **Settings → Tags**. Changes cover existing and future memos by any author across
the reader's devices. Sidebar tags stay visible so readers can filter memos.

Settings shows two lists of saved preferences, **Blurred memos** and **Tag colors**. Each has its own **Add tag**
action. Readers can pick an existing tag or enter a new name. The picker treats every name literally, including
`C++` and `notes/.*`. Readers can still remove existing pattern rules or change their colors. When a rule already
blurs a tag, the picker names the rule responsible. Neither the lists nor the picker show matching memo counts.

A tag can appear in both lists. **Remove blur** preserves the tag color. Resetting the color to **Default** preserves
blur. Each change saves directly to the reader's account without a separate page-level save.

Any matching blur rule is sufficient. Literal tag names include descendants at a slash boundary. Existing regular
expressions continue to match the full tag name. A literal color applies only to the named tag, even when the
name contains punctuation. Exact colors take precedence over pattern colors. Blur-only entries never mask a color.

| Reader's rules | Memo tags | Result |
| --- | --- | --- |
| Blur `work` | `#work/client/review`, `#today` | Blurred through `work` |
| Blur `work`, color `work/client` blue | `#work/client` | Blurred, with the blue tag visible on reveal |
| Blur `work` | `#workshop` | Visible |
| Blur pattern `work/.*` | `#work` | Visible because the pattern requires a slash |

A child cannot cancel inherited blur. The tag picker in Settings identifies the parent rule.

### Cards and conversations

Keep the header, visibility, reactions and actions available. Blur the body, including the title, inline tags, media,
files, references and location. Preserve the card's height and its **Show more** state.

On memo cards, replace visible text and metadata with particles that follow the line breaks. Cover blurred inline
media and gallery tiles with white particles, keeping the gaps clear. Switch instantly in both directions. Pause
particles outside the viewport or on hidden tabs and keep them still for readers who prefer reduced motion.
Use a clipped CSS blur when the particle layer is unavailable.

Only affected cards have a header toggle. Use the eye icon for **Show content** and eye-off for **Blur content**.
The button changes the current view. Only Settings changes the saved rule.
Use the action as both the tooltip and accessible name. Keep focus on the button. Make the blurred body inert so
pointer, keyboard and screen reader users all reach the same reveal control.

A blurred parent covers its entire conversation, including nested replies shown elsewhere. Consider a parent tagged
`#work`, an untagged reply and a reply tagged `#journal`. The reader has enabled blur for both tags.

| Action | Parent | Untagged reply | Journal reply |
| --- | --- | --- | --- |
| Open the thread | Blurred | Blurred | Blurred |
| Reveal the parent | Visible | Visible | Blurred |
| Reveal the journal reply | Visible | Visible | Visible |
| Blur the parent again | Blurred | Blurred | Blurred |

While a parent is blurred, its toggle controls the thread. Once revealed, replies with their own rules have their
own toggles. Blurring the parent again clears reveals within the thread. A standalone reply card has its own toggle
so readers can reveal it without opening the parent or revealing siblings.

### Other surfaces

| Surface | Behavior while blurred |
| --- | --- |
| Comment strips, links, backlinks, inbox and search previews | Blur the snippet in place. Give links a neutral accessible name. Following a link opens the destination with blur active. |
| Calendar, map and detail sidebar | Keep dates and counts. Omit excerpts, headings, thumbnails and precise locations that would expose content. |
| Attachment library and viewer | Blur the thumbnail and filename. Require an explicit reveal for each affected item, including when swiping between items. |
| Editor | Show the content being edited. On save or cancel, restore the prior reveal state and evaluate the resulting tags. |
| Share as image | Match the on-screen state in the preview, download and native share. Cover inline and attached media. Omit the native share title while blurred. |

When blur hides every matching location, the map explains why there are no pins. It only suggests adding a
location when the reader has no geotagged memos in the current scope.

## Web app design

### Resolving blur

Keep tag matching in [`lib/tag.ts`](../../web/src/lib/tag.ts). Evaluate enabled blur rules independently of
`findTagMetadata`, which still selects the color. Check literal ancestor keys at slash boundaries. Run patterns
against the complete tag only.

Resolve a memo's own rule and any inherited rule before rendering its content. A reply inherits from readable
ancestors. When the server confirms a parent is missing or inaccessible, stop there and apply the rules for the
readable part of the conversation. Keep the parent itself hidden.
An attachment uses its linked memo. A reference checks the target for its preview without transferring the target's
rule to the referring memo.

Use the memo already in the view or query cache. When only a resource name is available, reuse the batched
[`useMemoLookup`](../../web/src/hooks/useMemoQueries.ts) path for visible items and missing ancestors. Skip lookups
made solely for blur when the reader has no enabled rules.

Distinguish pending settings from an empty rule set. Reserve space while settings or source memos load. If a lookup
fails, keep the affected preview obscured and retain any permitted navigation. Never substitute a raw snippet,
filename or image while the result is unknown.

### Temporary reveals

[MemoBlurProvider](../../web/src/contexts/MemoBlurContext.tsx) keeps temporary reveals in memory, scoped to the
account, path, search parameters and active rule set. The [resolver](../../web/src/lib/memo-blur.ts) records the
ancestors of a revealed reply so blurring a parent also clears replies that have scrolled out of view.

Cards, comment previews and the detail outline read the same result.
In the attachment library, track reveals by media item so revealing one photo leaves the rest of the grid blurred.
Scrolling a card out of view or switching browser tabs preserves its state. Leaving the page, reloading or switching
accounts clears it. A reveal never writes to the memo, user settings or offline storage.

### Local writes

For pending memos and optimistic edits, use the editor’s Markdown parser and include slash ancestors as the
server does. Use the returned tags once the server answers.

Each edit reads the latest tag map, changes one property and publishes the server’s response. Serialize edits
per account within the app and across tabs where Web Locks are available. The API still accepts full replacements,
so simultaneous writes from separate devices can race.

Update only the same account’s existing offline snapshot. If the new rules cannot be stored, discard the stale
snapshot and report the offline failure. Temporary reveals stay out of the copy.

### Image sharing

Use the same reveal state for the [share preview](../../web/src/components/MemoActionMenu/MemoShareImagePreview.tsx)
and [native share title](../../web/src/components/MemoActionMenu/memoShareImage.ts). Group the text and gallery under
one blur filter, leaving the author and date visible. Generate the image from that preview. If rendering fails,
report the failure without falling back to the original media.

## Compatibility

Reuse [`UserSetting.TagMetadata.blur_content`](../../proto/api/user_service.proto). No API or database migration is
required. Existing literal rules will cover more memos after upgrade. Explain child-tag inheritance in Settings.
Older clients continue to interpret the same stored rules according to their own matching behavior.

## Alternatives considered

- **Collapse the body.** Saves space but shifts the feed when a long memo opens. Preserving height keeps the reader's
  place.
- **Reveal on a body click.** Offers a large target but makes accidental exposure easy. A persistent header button
  provides one predictable place for both actions.

## Verification

- Test the rule and conversation tables, including a direct link to a nested reply and a change to a parent rule.
- Compare two readers of the same Space. Change one reader's settings and confirm the other reader's view is unchanged.
- Toggle a long memo using pointer, touch and keyboard. Check the next card's position, focus order and accessible
  names. Leave the page and return.
- Delay and fail source lookups in the gallery and inbox. Check that no unblurred frame appears.
- Export a memo with text, an inline image and an attached photo in both states. Check the downloaded image and the
  native share title.

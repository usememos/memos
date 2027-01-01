# MemoEditor

## Overview

`MemoEditor` is the one way a memo is shown, edited or composed. It is memo-aware: it takes a memo's resource name, or a seed for a new memo or comment, and a mode. In view mode it reads the memo from whatever query already holds it and shows it read-only. In edit mode it owns a draft store and renders the editing session over it. The parent owns the mode and hears back through `onConfirm` and `onCancel`.

Both modes show the memo through the same binding of [`@usememos/editor`](https://github.com/usememos/editor), a block editor whose storage format is standard Markdown, so a memo looks the same while editing and after saving. Blocks the user did not edit are saved byte for byte; edited blocks are written in a normalized style.

```tsx
<MemoEditor name="memos/abc" />                                     // view; anyone who can manage the memo can tick tasks, unless it is archived
<MemoEditor mode="edit" name="memos/abc" onConfirm onCancel />      // edit in place
<MemoEditor draft={{ parent: "memos/abc" }} onConfirm onCancel />   // new comment
<MemoEditor draft={{ scope: "home", space, createTime }} />         // new memo
```

## Layers

```
MemoEditor                 memo level: name | draft seed, mode, data, draft store, mutations
├── MemoContentView        the read-only surface: navigation, anchors, link cards, search highlight
│   └── MemoMarkdown       the editor binding: dialect, theme, labels, URL policy, memo syntax, decorations
└── EditSession            the editing surface: chrome, uploads, audio, suggestions, save
    └── Editor             MemoMarkdown editable, with the composer's extensions, behind EditorController
```

- **`MemoMarkdown.tsx`** binds the editor to memos once: the memo Markdown dialect, the theme in the app's CSS variables, translated labels, the image and link URL policy, the memo syntax extensions (math, footnotes, tags, mentions, highlighted code, Mermaid diagrams drawn by Pele), raw HTML through the editor's `sanitizeHtml` option (`memoSanitizeHtml`: DOMPurify with memos' allowlist in `lib/html-sanitize-schema.ts`, trusted iframe hosts, and link and image defaults; loaded on first use; the one style it keeps is a tile, a `div` with a background color, padding and corner radius, rebuilt by `parseTileStyle`) and the stylesheet. `useMemoDecorations` is the one flow for tag colors and resolved mentions, with one redecorate effect. Both surfaces load `MemoMarkdown.css` for rich-text layout and typography beyond the theme tokens. Keep these rules scoped to the memo roots and out of source mode. The tag and mention classes memos hands the editor apply in source mode too, so the parts that draw an inline tint take the `rich:` variant (index.css), which is everything outside the editor's `.mbe-source-mode` root; source mode shows a tag as text in its color.
- **`view/`** is the read-only surface over `MemoMarkdown`: tags and mentions navigate, in-memo anchors scroll, a paragraph that is one bare link becomes a preview card through the editor's block view (`linkCards.ts`), the page's search matches are painted, and heading ids match the outline. Tag and mention clicks arrive through the editor's `onClick` callbacks. Read-only tags with a click handler are focusable buttons; Enter activates on press and Space on release through the same click callback. Editable tags remain text. The view does not mutate the editor DOM. Previews that have Markdown but no memo query (the link-memo search, the share image) use `MemoContentView` directly.
- **`edit/`** is the editing surface: `EditSession` renders the chrome (timestamp, attachments, suggestions, toolbar, focus mode, audio recording) over the draft store `MemoEditor` provides, persists the draft while open, and saves through the memo mutations. `Editor.tsx` is the composer's editor: `MemoMarkdown` editable with the composer's own extensions (`#tag` and `:emoji` autocomplete, file paste and drop), behind the `EditorController` contract in `controller.ts`.

Reading and editing use 16px text on 24px lines. Headings sit 6px above their first paragraph. Consecutive paragraphs, including standalone tags, sit 8px apart. Lists keep 8px above them after a heading or paragraph. Code blocks, quotes, tables and images keep the default 12px block gap. Task rows sit 4px apart. Rich-text code blocks use the full `well` fill so they remain distinct from the surrounding surface in Dark; Markdown source mode stays transparent. Task items use `control-edge` for their checkbox border and darken Dark's pale accent behind the editor's white checkmark. Callouts use the app's accent, success, warning and danger colors. Custom tag tints bound lightness and sRGB channels so black and white remain visible across themes without coloring the text.

Code blocks use lazy-loaded `@pierre/highlights` tokens as editor decorations, without an HTML conversion. GitHub Light and GitHub Dark Dimmed follow the document's color scheme. Selected light colors are darkened for the Light and Paper wells. Ordinary text and structural punctuation keep the editor's text color. Unsupported languages, unavailable WebAssembly, or browsers without `light-dark()` colors leave the code as plain text. Highlighting never changes the saved Markdown.

When sanitization would discard content such as a script or an untrusted iframe, `sanitizeMemoHtml` returns `null`. The editor shows the original HTML block as text. For inline HTML it shows the original tags and still renders Markdown between them. Ordinary wrappers such as `<picture>` go through DOMPurify so allowed children such as `<img>` can render.

## Data

- **Reads are by name.** `useMemoByName` (`hooks/useMemoQueries.ts`) returns the freshest copy of the memo any query holds (a list, a comment page, the calendar month, a detail, a shared memo) and fetches the detail only when nothing holds it. A card in a list therefore costs no request beyond the list's, follows the list's refetches, and never refetches on its own.
- **Writes are mutations.** A ticked task, a save and a new memo go through `useUpdateMemo` and `useCreateMemo`, which patch and refresh every query holding the memo, so the saved text shows wherever the memo is on the page as soon as the server answers. A tick is repeated on the server's current text (`editContent`), because the page may still show an older one. A new memo or comment is written to the outbox first (`web/src/lib/offline`) and shows at once, marked as not sent until the server confirms it. It takes its new files along, and an image placed in the text while the server gave no answer stays in the draft under the ID the text refers to. An edit of a memo still in the outbox rewrites it there; an edit of a saved memo goes straight to the server.
- **The draft is UI state keyed by identity.** `edit/draftKey.ts` derives the key from what is edited: `edit:<name>`, `comment:<parent>`, `new:<scope>[:<space>]`. `initialEditorState` computes the store's first state once, from the memo or the persisted draft over the host's defaults; `useAutoSave` persists it while the session is open. A draft restores local files and their order, uploaded attachments, references, audience, Space, location and custom timestamps. An edit of an existing memo is stamped with the memo's `update_time`; when the memo was saved again since, the session says so and offers the draft or the current memo. A new identity is a new session (`key`).

## The editing session

### State

A reducer (`edit/state/reducer.ts`) drives an external store; consumers subscribe to one slice via `useEditorSelector`, so typing re-renders only what reads `content`. `state.content` is the document as Markdown and the single source of truth. UI flags (focus mode, loading, pending inline images), metadata (visibility, Space, attachments, relations, location), timestamps, local files awaiting upload, the shared order of saved attachments and new files (`attachmentOrder`) and accepted suggestions live beside it.

### The editor contract

`edit/types/editorController.ts` defines `EditorController`: document access (`getMarkdown`, `setMarkdown`, `insertMarkdown`), selection and focus, the upload-anchor group, `getTags`, `hasChecklist`, `insertTag` and `toggleTaskList`. The chrome uses this interface and never reaches into the editor's own API. `edit/controller.ts` implements it over the live editor; calls before mount or after destroy do nothing.

### Formatting and source mode

Formatting is the editor's own: its toolbar appears over selected text, the slash menu and Markdown shortcuts change block types, and its keys cover the rest. The editor's `mode` option shows the whole memo as Markdown text, with its syntax highlighted, and edits it as text; `useSourceMode` (`@/hooks/useSourceMode`) keeps the choice in the account's `EDITOR` user setting (`source_mode`), so it follows the user to every device; a switch applies at once and reverts if saving fails, and Settings → Editor changes the same value. To people it is "Markdown mode", the ＋ menu's item with the code glyph (Lucide `CodeXml`), checked while on; in code it keeps the editor's name, source mode. Switching changes no text and emits no change. In source mode the toolbar, slash menu, block handle and link card do not show; the `#tag` and `:emoji` popups open as in rich mode, the formatting keys edit the Markdown, and the checklist chip toggles the task marker on the caret's line through the same `toggleTaskList` command. The controller reads tags and checklists from the text parsed as a memo. The source text is in the body font (the editor's `sourceFont` token is left at its default) so a switch keeps the text's rhythm; nothing in memos targets the editor's source classes.

### Saving

`useMemoSave` validates the draft, uploads local files, and hands the save to `memoService.save` with the operations it runs: the server's current copy (fetched into the detail cache), `useUpdateMemo` and `useCreateMemo`. An edit sends only the fields the draft changed from the memo as the session began (after **Keep draft**, the memo as it was then), so an attachment or audience saved elsewhere while the session was open stays. A field changed both here and elsewhere takes this draft's value. Choosing the Space audience for a memo moved to another Space meanwhile also sends the Space this editor shows, so the audience is that Space's. When a save lands the memo but not an edited drawing, the session stays open and diffs from then on against the memo as that save left it. Text typed into an edit while its save runs keeps the session open the same way, so another save sends it. A successful save resets the session and notifies the host immediately; editing and comment hosts close without a timed confirmation, and the in-place composer is ready for the next memo. The commit button stays mounted with its original label through validation and saving; its spinner and any drawing-save error use the same leading slot. Uploads that landed before a failed save stay on the draft as attachments so a retry does not upload them again. The save keeps the draft's attachment order (`edit/utils/attachmentOrder.ts`): new files land where they were dragged among the saved ones, not after them.

### Attachments, links and place

The draft's attachments take the saved memo's shape: images, videos and drawings are a gallery with the saved memo's arrangement at the composer's 10rem height (`resolveEditorGalleryLayout`), and audio and files are rows in one headerless list that continues with the draft's links and place. The rows' glyphs say what each is. Saved attachments and new files share one order, a list of keys (an attachment's name, a new file's preview URL, or for an edited drawing the name of the attachment it replaces); it stays empty until the first reorder. Tiles reorder by drag (a long press on touch) or Alt + arrow keys; rows by their grip (drag, or arrow keys on the focused grip). `useDragReorder` does this on pointer events, without a drag library. Links and the place have no order. A tile's actions (insert into the text, edit a drawing, remove) are dark keys in its corner on hover, or one More menu on touch; "New" and "Edited" labels mark files not saved yet. While a memo is edited in place, the memos that link to it stay listed, read-only.

### Drawings

The contract and acceptance cases are in
[`docs/design/drawing-annotation-and-recovery.md`](../../../../docs/design/drawing-annotation-and-recovery.md).
Canvas is pinned to `26.12.5`. Its editable PNG remains an ordinary image outside the drawing UI.
After pen contact, **Color and width** offers **Draw with finger** for the rest of the sheet session while editing.

The insert menu starts a drawing. Ordinary local and instance-hosted images offer **Markup**; editable PNGs offer
**Edit markup**. Annotation loads the original bytes, opens a locked background with a clean undo baseline, and starts with red
ink. Applying it keeps the original and inserts a new `.canvas.png` beside it. Saved image previews provide the same annotation
flow, with **Save copy** binding directly to that memo. External images and motion-photo groups are excluded.

The sheet has one short commit action: **Add** for new work, **Save** for edits, and **Save copy** for direct annotation or a copy
required by ownership. The editor's own save uploads pending files. An owned saved drawing uses `LocalFile.replaces`, preserving
its attachment name and links. Input is frozen before export until the host accepts or rejects it. Retries retain acknowledged
uploads in memory and finish the remaining bind or timestamp update; partial failures show an exception icon and tooltip.

This first release has no Memos markup-draft UI or persistence. **Close** confirms discarding unsaved changes; it does not retain a
recoverable markup. There is no Continue entry, no markup-dependent memo-save blocker, and no permanent More/Download/Discard menu.
Normal states add no copy or badges to the canvas. Viewing and editing share one dialog and Canvas instance, retaining the visible content, pan and zoom across mode changes. Both modes keep a ghost X at the top left and the current action at the top right, without bordered action containers or a visible mode heading. A live zoom percentage opens the same four-action zoom menu in both modes (zoom in, zoom out, fit, reset to 100%). The trigger stays at the bottom left, above the phone tools bar and clear of the safe area. Editing adds the tools bar at the top center on desktop and at the bottom on phones. Available phone Undo/Redo actions follow X as quiet ghost icons; unavailable history actions are omitted. Returning to view focuses Edit; discarding restores the accepted scene.

Canvas provides checkpoints for a future recovery integration. Once added to the editor, a drawing is kept in IndexedDB with the memo draft, including the attachment it replaces. The server preserves editable PNGs unchanged (`server/fileserver/drawing_png_test.go`).
Browser regressions live in `tests/browser/`: run `pnpm test:drawings` after `pnpm exec playwright install chromium`. They verify
image preparation, original bytes/order, active Chinese text at export, desktop/360px controls, and view/edit content, viewport, focus and discard behavior.

### Suggestions

Hosts of a new top-level memo pass `useMemoSuggestions()` into `suggestions`; edits and comments show none. `EditorSuggestions` hides until the draft has text, drops suggestions already satisfied or accepted, and shows at most three. Acceptance history lives in the store so Undo does not immediately resuggest, and clears with the draft.

When text generation is configured, the `#` picker in new and existing top-level memos also offers **Suggest tags with AI** below the saved tags it lists (comments exclude it); with no tag to list it shows the command only when the picker is asked for (Ctrl+Space). Choosing it removes the active search token and sends the draft with up to 64 frequently used personal tags. Returned tags are added after the contextual tags, checklist and visibility suggestions already in the row, beyond their three slots, so a late answer moves nothing. An empty answer stays until the draft is cleared and offers Retry once the draft has changed; a spent hourly budget says so without Retry. Each click applies one suggestion to the draft.

### Presentation: in a card, inline, hosted

- **In a card** (`frameless`): `MemoView` keeps the reading card mounted until the session has loaded and restored its draft. The session reports its initial focus mode before its first paint, when the card replaces the reading header and body with the editor. Inline editing shares the card’s frame and the gap between the timestamp and the first block.
- **Inline** (Home, panels): the session brings its own frame. Choosing **Focus mode** from the `+` menu opens a modal in place. The editor stays mounted through expansion and collapse so selection, undo and attachments survive. Escape, the backdrop and the minimize button return to the inline editor.
- **Hosted** (`onFocusModeExit`): the global composer opens directly in a dialog (`contexts/GlobalMemoEditorContext.tsx`). Closing it keeps the independent global draft and returns focus to its trigger. It stays open during a save and while a voice recording is unfinished, because a recording joins the draft only when it stops.

**Preferences → This device → Edit in focus mode** controls how an existing top-level memo opens for editing. It defaults to inline editing. Choosing **Focus mode** or clicking the minimize button during an edit updates the same browser preference. Escape and backdrop clicks return to inline editing for this session only. Saving, cancelling, composing a new memo and editing comments leave the preference unchanged.

Escape dismisses the innermost editor popup first. Leaving focus mode in a calendar or map panel keeps the panel open. The inline toolbar and attachment previews sit outside the closed focus dialog so their own dialogs can show a backdrop.

Both use the reading typography and column width (42rem, or the available content width with Full width). The frame grows down until its body has to scroll. On mobile it fills the visual viewport. The header names a fixed Space when the audience menu cannot change it.

For new memos, `DraftTime` shows Now, a calendar day, or a manually fixed local date and time. Only confirming the picker changes the draft. The first two take the wall-clock time of saving. An explicit selection sets creation and modification together and follows the timeline sort instead of being hoisted. The confirmation for an overridden time includes the destination and date. When the server is unreachable it says the memo is saved on this device. Resetting to Now overrides a calendar seed for this draft (`null` in the cache). Existing memos use `TimestampPopover` to edit both timestamps independently to the second.

The session's code is a chunk of its own, loaded when a memo is first edited or composed, and renders without suspending once loaded. A host that knows an editor is coming calls `preloadMemoEditing()`: the router loads it with the Home page for a signed-in user, so the composer renders with the page, and the comment section loads it while the pointer is on its button. Until it is loaded a new draft shows a still of the empty composer, the same frame, placeholder line and toolbar height, so nothing moves when the session takes its place.

### Destination and visibility

`AudienceMenu` is one dropdown for a memo's visibility and, where allowed, its Space. The toolbar button and menu use the same audience name. When the toolbar is narrow, the Space name shortens first; the open menu wraps long labels. New top-level memos and edits of top-level memos the user can manage offer the Space row; a draft seed's `space` fixes a new memo's placement; comments never offer it because their Space is their parent's.

A new draft starts with the audience of where it is written (`defaultVisibilityFor` in `edit/initialState.ts`), and returns to it after each save: a memo composed into a Space is for the Space's members, a comment takes its parent's audience, and anything else takes the author's default. Choosing a Space in a new memo's menu moves an untouched audience to the Space's members, and leaving the Space moves it back. A comment that takes the Space audience is saved in its parent's Space; the parent is read from whatever query holds it, so a comment whose parent is not loaded starts from the author's default. A restored draft keeps its own audience; the draft of an edit has one only when the edit changed the audience or the Space, and otherwise takes the memo's. It also names which of its attachments, references and location the edit left alone (`untouched`); those are the memo's own when restored. An edit that changes the Space sends `space` and `visibility` together so the server validates the move as one transition.

## Directory structure

```
MemoEditor/
├── index.ts                # MemoEditor, preloadMemoEditing, prop types
├── MemoEditor.tsx          # The memo-level component: modes, data, draft store, lazy session
├── MemoMarkdown.tsx        # The editor binding
├── useMemoDecorations.ts   # Tag colors and resolved mentions, one redecorate
├── view/                   # Read-only surface: MemoContentView, linkCards, headings, navigation, search highlight
└── edit/                   # Editing surface
    ├── EditSession.tsx         # The chrome over the draft store
    ├── Editor.tsx              # MemoMarkdown editable + composer extensions + controller
    ├── controller.ts, extensions.ts, uploadAnchors.ts, editor.css
    ├── draftKey.ts             # Identity → draft key, legacy migration
    ├── initialState.ts         # The store's first state, from the memo or the draft
    ├── state/, services/, hooks/, components/, Toolbar/, types/, utils/
    └── constants.ts
```

## Testing

- `tests/memo-record.test.tsx`: reads by name, freshness, optimistic patches, the comment mutations.
- `tests/browser/editor-style.spec.ts`: source-mode transparency and rich-text code backgrounds in Light, Dark and Paper; run `pnpm exec playwright test --config tests/browser/editor-style.config.ts` from `web/`.
- `tests/memo-editor-view.test.tsx`: view mode by name, task ticking through the mutation.
- `tests/memo-content-view.test.tsx`, `tests/editor.test.tsx`: the surfaces over the binding.
- `tests/use-memo-init.test.tsx`, `tests/draft-key.test.ts`, `tests/use-auto-save.test.tsx`, `tests/edit-draft.test.tsx`: drafts and keys.
- `tests/memo-save-queue.test.ts`: a save that goes to the outbox with its files.
- `tests/use-memo-save.test.tsx`, `tests/memo-editor-*.test.ts*`: the session and its save path; `tests/memo-editor-stale-edit*.test.ts*` cover a memo saved elsewhere while it is being edited. Tests that mount the session call `await preloadMemoEditing()` first so it renders without suspending.

## Optional link descriptions

On an expanded, saved memo owned by the viewer, a title-only link card can offer a
Context.dev description. The server operator must set `MEMOS_CONTEXT_API_KEY` and
list each approved public HTTPS page on its own line in `MEMOS_CONTEXT_PUBLIC_URLS`.
Keep the key on the server. Both settings are optional. Demo mode disables lookups.

The card checks availability with the Memos server. The user must review the exact
URL and possible cost before a provider request. The dialog lets the user edit and
copy the returned text. Closing the dialog discards the draft. The action never
updates the memo, the shared metadata cache or the offline outbox.

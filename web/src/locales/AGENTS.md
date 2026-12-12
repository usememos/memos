# Locale guidelines

Use `en.json` for meaning and key structure. Read the component that renders the message before translating an
ambiguous term. Check related labels, hints, confirmations, and errors together.

## English source

- In `en.json`, write `Memos` for the product and `memo` or `memos` for items within a sentence. Use sentence
  case for headings, labels, and actions. Keep code identifiers out of user-facing labels.
- Use `…` for work in progress and straight apostrophes in contractions. Omit final periods on labels and
  short status phrases. Punctuate complete sentences.
- State what happened (`Link copied`). For destructive actions, name the object and explain what will be lost.
  Check claims about defaults, access, and data loss against the code before other locales translate them.

## Names and terminology

- Always write the product name as `Memos`. Keep `Memos Web Clipper` intact.
- Keep `Memo` and `Memos` untranslated, including in sentences where English uses lowercase `memo` or `memos`.
  Use `Memo` for one item and `Memos` where the language uses the English plural. Translate ordinary words such
  as the “Note” callout in the editor by meaning.
- Keep official spellings such as `GitHub`, `OpenAI`, `Markdown`, `OAuth`, and `gRPC`. Preserve qualifiers such as
  “compatible” in “OpenAI-compatible” and “S3-compatible”.
- Translate feature names consistently across navigation, settings, onboarding, and help. Use the same term for
  the same concept, allowing for grammar. Check the meaning before reusing a translation.

| Concept                              | Meaning in Memos                                              |
| ------------------------------------ | ------------------------------------------------------------- |
| Instance / Space                     | A deployment / a shared place within it                       |
| View / Filter                        | A saved filter / the criteria it applies                      |
| Timeline / Tag                       | The chronological list / a label used to filter it            |
| Referencing / Referenced by          | Links from this Memo / links to it                            |
| Account / Username / Nickname        | The account / sign-in name / display name                     |
| AI provider / API key / Access token | The service / its credential / a credential for the Memos API |

## Meaning that must survive translation

- Review `memo.audience.*` and `memo.visibility.*` together against `../utils/memo.ts`. Keep all four choices distinct,
  even in short labels. Private means only me, Space means members of that Space, Protected means anyone signed
  in to the instance, and Public includes signed-out visitors. Distinguish Space admins from instance admins.
- Name the action, object, and consequence. Leaving a Space removes your access. Deleting it permanently deletes
  the Space and its Memos. Keep archive, unlink, revoke, discard, and delete distinct.
- Preserve where data goes and what remains. Turning off offline reading clears the reading copy and keeps unsynced
  items. AI search sends Memo text, including private content, to the selected provider.
- Keep limits, units, defaults, exclusions, and recovery steps. For example, usage limits count comments and archived
  Memos, and an empty limit field means unlimited.

## UI copy

- Use natural phrasing and a consistent form of address. Follow the locale’s punctuation and spacing conventions.
- Use short action verbs on buttons. Distinguish actions, progress, and results. Keep empty states distinct from
  no matches and load failures.
- Read composed text in display order, including accessible labels. Check who did what in inbox messages and which
  words are emphasized in `welcome.sample.write-*`. For new messages, prefer complete sentences with placeholders.
- Check every caller of shared keys. For example, `common.memos` serves both the sidebar brand and item counts.
  Use separate keys when the contexts need different wording. Check runtime casing and surrounding punctuation.

## Editing and verification

- Add, rename, and remove keys across locales together. When English meaning changes under an existing key, review
  every translation. Never copy English prose into other locales just to satisfy key checks.
- Preserve each placeholder and its frequency. Reorder for grammar. Keep `@{{username}}` intact. Translate filter
  labels, preserve executable expressions, and keep literal examples such as `assets/{timestamp}_{uuid}_{filename}`.
- For plurals, pass `count` to the base key. Keep all English forms and add the categories the locale needs.
  Read the result with zero, one, and representative plural counts.
- Keep diffs local to the changed messages. From the repository root, run
  `cd web && pnpm test tests/locale-resources.test.ts tests/memo-view-locales.test.ts`. These tests check keys,
  placeholders, and selected literals. Review the changed values for leftover English, stale meaning, and terminology.

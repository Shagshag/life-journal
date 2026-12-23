# Agent instructions

## Project scope

`life-journal` is a local-first SPA for recording life events and preparing psychology sessions. The server uses only the Node.js standard library; the browser client uses vanilla JavaScript, HTML, CSS, and SVG. Preserve the zero-dependency design unless a dependency is explicitly approved.

The default security and privacy boundary is non-negotiable:

- the local server listens on `127.0.0.1` only;
- network access and cloud AI are disabled by default;
- personal data must never leave the machine unless the user explicitly enables the relevant feature;
- cloud AI prompts contain only the current event text and generic rules; names, aliases, tags, emotion history, birth year, and other journal context are local-only;
- this GitHub repository is public and must contain code, documentation, and synthetic fixtures only.

## Protected local data

Never commit, print, upload, or include in logs or screenshots:

- `data/journal.json` or any real export/copy of it;
- `data/attachments/`;
- `data/sauvegardes/`;
- `data/prive/`, API keys, pairing tokens, session tokens, or passphrases;
- local archives and agent configuration excluded by `.gitignore`.

Use synthetic data for every test and example. `JOURNAL_DATA_DIR` must point to a temporary directory for integration tests. Do not run a test server against the real data directory.

## Commands

```bash
npm start
node --check server.js
for file in public/*.js; do node --check "$file"; done
```

When automated tests are present, run `npm test` before committing. Integration tests must use temporary directories and dynamically allocated ports, and must stop every child process they start.

## Coding conventions

- Write all new code comments, identifiers, documentation aimed at developers, and commit messages in English.
- Rename existing French comments and identifiers when touching the relevant code; do not translate persisted JSON field names, API routes, DOM IDs, storage keys, or user data without a compatibility migration.
- Follow Conventional Commits, for example `fix: serialize journal mutations`, `feat: add browser language detection`, or `test: cover concurrent updates`.
- Keep functions small and avoid unnecessary abstractions or dependencies.
- Preserve existing behavior unless a task explicitly requires a change.

## Internationalization

- Supported UI languages are French and English.
- Select the initial UI language from `navigator.languages`/`navigator.language`, falling back to French.
- Route all user-facing strings through the i18n catalog; do not hard-code new French or English UI strings in templates.
- Keep user-generated event content unchanged by translation.
- Keep persisted date labels language-independent: use `fmtPrettyFR()` and French preset labels for stored values; reserve `fmtPretty()` and `translate()` for display-only output.
- Set the document `lang` attribute and translate dynamic messages, labels, placeholders, titles, and confirmation dialogs.
- Keep the shared catalog in `public/i18n.js`: French source strings are keys, English strings are values, and `{{placeholder}}` sets must match exactly.
- Use `getCurrentLanguage()` for locale-sensitive date formatting and collation; do not hard-code `fr` or `fr-FR` in the UI.
- Add or update both catalogs in the same change and run the FR/EN rendering tests.

## Persistence and compatibility

- Back up the real journal before any schema migration or destructive persistence change.
- Existing JSON field names and stored offline data are compatibility boundaries.
- Serialize mutations and reload the latest state inside the mutation critical section.
- Keep `modifieLe` revisions strictly increasing, even for writes in the same millisecond, and check `X-Base-Modif` after reloading.
- Use unique temporary files followed by atomic rename; never share one fixed temporary filename across concurrent writes.
- Read and validate backup sources before rotation, preserve them until the atomic restore succeeds, and rotate only afterward.
- Multi-entity workflows must be atomic from the caller’s perspective.
- Use `POST /api/agenda/reorder` for agenda order changes and `POST /api/session-reports` for report creation; do not split them into independent CRUD requests. Keep a new report ID stable for the form’s lifetime so retries are idempotent; an already-applied agenda order is a successful no-op. Check `baseProchaineSeance` before changing the next-session date.
- Offline combined workflows must remain one queue/conflict unit; later writes wait until a combined conflict is resolved. Only revision/missing-entity responses become conflicts; permanent rejections restore the PC snapshot and propagate an error.
- Propagate storage and server errors; never display success before durable persistence or server acceptance.
- On phones, persist the offline queue before the journal snapshot and merge server acknowledgements before dequeuing. Reapply pending operations after a crash, serialize local read-modify-write sections, and discard journal responses whose generation is stale.
- Keep offline results only for active callers. Distinguish timeouts from network loss and stop automatic synchronization after passphrase refusal until a manual retry.
- Stage and validate the complete service-worker interface before promotion, keep a restorable backup during promotion, and never cache pairing or closed pages as the app shell.

## Browser correctness

- Apply only the latest reload response; suppress stale responses and failures without letting them overwrite newer state.
- Lock form and settings controls while their mutation is pending, always release the lock, and surface failures instead of reporting success or leaving an unhandled rejection.
- Invalidate asynchronous settings responses and timers when a newer render or request supersedes them.
- Use structured maps and normalized keys for cross-reference aggregation; never concatenate user text with delimiter characters such as `|`.
- Keep click-through filters consistent with the events counted in cross-reference tables.
- Parse date-only values strictly and use UTC midnights/getters for date arithmetic; reserve local formatters for the current local day.
- Validate new editor and chapter dates/ranges before persistence, and isolate malformed legacy dates as unknown at the display boundary.
- Generate timeline ticks from calendar day/month/year units, not fixed 30-day or 365-day increments.

## Browser performance

- Treat `state.journal` and its entities as immutable between reloads; replace the journal object rather than mutating indexed data in place.
- Coalesce high-frequency SVG redraws with `requestAnimationFrame`.
- Cache derived dates and ID lookups; avoid repeated full-collection scans in render loops.
- Debounce high-frequency text input with generation invalidation, while keeping filter state current for immediate exports.
- Bound generated SVG node counts and aggregate long histories without changing exact statistics.
- Build expensive option lists lazily and share them across repeated renders.
- Limit rendering to visible timeline items and paginate large result sets when measurements show a need.
- Avoid repeated full-journal network transfers and offline re-encryption when a local patch is sufficient.

## Verification

Before declaring work complete:

1. run syntax checks and all automated tests;
2. exercise the actual user workflow affected by the change;
3. include a concurrency or failure-path test for persistence fixes;
4. verify French and English rendering for i18n changes;
5. inspect `git status` and the staged diff to ensure no local data is included;
6. report any unrun check or remaining limitation explicitly.

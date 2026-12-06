# Design site

A reading page for a Markdown design document, with comments, plus a separate note on its own tab.
It is meant to be published as a private (or team) app; it refuses to serve anything to a caller
the host has not identified.

The document, the step-run note, the Journey markdown, and the comments live in the app's
Postgres database. The step-run note and the Journey markdown also ship in `content/` so the
page can serve them before a database row exists. Comments belong to the main document.
Uploading the step-run note (`PUT /api/step-run`) or the Journey markdown (`PUT /api/journey`)
does not replace that document and does not change comments.

## What is here

| Path | What it is |
|---|---|
| `public/` | The reading page: plain HTML, CSS and JavaScript. Renders the Markdown in the browser (marked, mermaid, highlight.js), builds the table of contents, and holds the commenting UI. |
| `app/doc.md/route.js` | `GET /doc.md`: the document, or a placeholder until one is uploaded. |
| `app/api/document/route.js` | `GET` when the document was saved and uploaded. `PUT` replaces it. |
| `content/step-run.md` | The "How a step runs" note shipped with the app. A database row replaces it. |
| `app/step-run.md/route.js` | `GET /step-run.md`: that note, the database copy when one has been uploaded, or a placeholder. |
| `app/api/step-run/route.js` | `GET` metadata for that note. `PUT` replaces it and nothing else. |
| `content/journey.md` | The Journey tab as Markdown, shipped with the app. A database row replaces it. |
| `app/journey.md/route.js` | `GET /journey.md`: that note, the database copy when one has been uploaded, or a placeholder. |
| `app/api/journey/route.js` | `GET` metadata for that note. `PUT` replaces it and nothing else. |
| `app/api/feedback/route.js` | `GET` all comments. `POST` adds one. |
| `app/api/feedback/[id]/route.js` | `PATCH` changes a comment's text, status or response. `DELETE` removes it. |
| `server/` | Database access, validation, and the rules for who may do what. |
| `cursor/identity.js` | Written by the hosting platform's tooling; verifies who is calling. Do not edit. |
| `migrations/` | The database schema. Additive changes only; add a new file, never edit an old one. |
| `scripts/copy-vendor.mjs` | Copies the three browser libraries from `node_modules` into `public/vendor` (not committed). |
| `scripts/migrate.mjs` | Applies `migrations/` at the end of a build that has a database. |

## Who may do what

Every route requires a verified caller. On top of that:

- Anyone who can open the app can read the document and the comments, add comments, and edit or delete their own.
- Managers can also replace the document, set a comment's `status` (`open`, `addressed`, `declined`) and `response`,
  and edit or delete any comment. Managers are: API keys that were let into the app; on a private app, the people
  who can open it; on a team app, the team's admins.
- A preview build is read-only, because it shares the live database.
- Requests that change data must be JSON and must not come from another site.

## Using it from a script

Send a Cursor API key that may open the app in the `x-cursor-app-token` header.

```bash
APP=https://<your-app-address>

# Replace the document (saved_at is when the file was last saved)
jq -n --rawfile markdown design.md --arg saved_at "$(date -u -r design.md +%Y-%m-%dT%H:%M:%SZ)" \
  '{markdown: $markdown, saved_at: $saved_at}' |
  curl -sS -X PUT "$APP/api/document" -H "x-cursor-app-token: $CURSOR_API_KEY" \
    -H 'Content-Type: application/json' --data-binary @-

# Replace the Journey markdown only (does not replace the document above)
jq -n --rawfile markdown journey.md --arg saved_at "$(date -u -r journey.md +%Y-%m-%dT%H:%M:%SZ)" \
  '{markdown: $markdown, saved_at: $saved_at}' |
  curl -sS -X PUT "$APP/api/journey" -H "x-cursor-app-token: $CURSOR_API_KEY" \
    -H 'Content-Type: application/json' --data-binary @-

# Replace the step-run note only (does not replace the document above)
jq -n --rawfile markdown step-run.md --arg saved_at "$(date -u -r step-run.md +%Y-%m-%dT%H:%M:%SZ)" \
  '{markdown: $markdown, saved_at: $saved_at}' |
  curl -sS -X PUT "$APP/api/step-run" -H "x-cursor-app-token: $CURSOR_API_KEY" \
    -H 'Content-Type: application/json' --data-binary @-

# Read the comments
curl -sS "$APP/api/feedback" -H "x-cursor-app-token: $CURSOR_API_KEY"

# Mark one addressed
curl -sS -X PATCH "$APP/api/feedback/fb-3" -H "x-cursor-app-token: $CURSOR_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"status": "addressed", "response": "What changed, and where."}'
```

Each comment has `id`, `created_at`, `updated_at`, `status`, `kind` (`passage`, `section`, `general`),
`section_number`, `section_heading`, `section_anchor`, `quote`, `context_before`, `context_after`, `comment`,
`document_saved_at`, `response`, `author_name` and `can_edit`. Comments are tied to the document by section and
quoted text, not by position, so they survive a new upload; when the quoted text is gone the page says so.

## Running it locally

```bash
npm install
npm run dev        # or: npm run build && npm start
npm test
```

Without `DATABASE_URL` the app uses an in-memory database that starts empty on every run, and the caller is the
invented viewer in `cursor/identity.dev.js`. Nothing local reaches the published app or its data.

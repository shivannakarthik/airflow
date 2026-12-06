// Server-only. Documents the page shows. They live in the database, never in this repository.
// "main" is the architecture document comments are attached to.
// "step-run" and "journey" are separate notes. Comments are not attached to them.
import { sql } from "./db.js";
import { formatTime, parseTime } from "./feedback.js";
import { HttpError } from "./http.js";

export const DOCUMENT_ID = "main";
export const STEP_RUN_ID = "step-run";
export const JOURNEY_ID = "journey";
export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
// JSON escaping makes the request body somewhat larger than the Markdown inside it.
export const MAX_UPLOAD_BODY_BYTES = MAX_DOCUMENT_BYTES + 256 * 1024;

const KNOWN_IDS = new Set([DOCUMENT_ID, STEP_RUN_ID, JOURNEY_ID]);

export async function findDocument(id = DOCUMENT_ID) {
  if (!KNOWN_IDS.has(id)) return null;
  const rows = await sql("select markdown, saved_at, uploaded_at, uploaded_by from documents where id = $1", [id]);
  return rows[0] ?? null;
}

/** Replace one document row. Comments are a different table and are not touched. */
export async function replaceDocument(id, fields, uploadedBy) {
  if (!KNOWN_IDS.has(id)) throw new HttpError(404, "No document with that id.");
  const { markdown } = fields;
  if (typeof markdown !== "string" || markdown.trim() === "") {
    throw new HttpError(400, '"markdown" must hold the document text.');
  }
  if (Buffer.byteLength(markdown, "utf8") > MAX_DOCUMENT_BYTES) {
    throw new HttpError(413, `The document is limited to ${MAX_DOCUMENT_BYTES} bytes.`);
  }
  const savedAt = parseTime(fields.saved_at) ?? new Date();
  const [row] = await sql(
    `insert into documents (id, markdown, saved_at, uploaded_at, uploaded_by)
     values ($1, $2, $3, now(), $4)
     on conflict (id) do update
       set markdown = excluded.markdown,
           saved_at = excluded.saved_at,
           uploaded_at = excluded.uploaded_at,
           uploaded_by = excluded.uploaded_by
     returning markdown, saved_at, uploaded_at, uploaded_by`,
    [id, markdown, savedAt, uploadedBy],
  );
  return describeDocument(row);
}

export function describeDocument(row) {
  if (!row) return { uploaded: false };
  return {
    uploaded: true,
    saved_at: formatTime(row.saved_at),
    uploaded_at: formatTime(row.uploaded_at),
    uploaded_by: row.uploaded_by,
    bytes: Buffer.byteLength(row.markdown, "utf8"),
  };
}

// Shown until a document is uploaded. It doubles as a check that tables, code and diagrams render.
export const WELCOME_MARKDOWN = `# No document yet

This page shows one Markdown document and collects comments on it. Nothing has been uploaded so far.

## 1. Add the document

| Who | How |
|---|---|
| You, in the browser | Open **Feedback** in the top bar, choose **Upload document…** and pick the Markdown file. |
| An agent or a script | Send the file to \`/api/document\` with an API key that may open this app. |

Uploading again replaces the document. Comments are kept: they are matched to the new text by section and by the words they quote.

## 2. What the page does

\`\`\`mermaid
flowchart LR
  A["Upload Markdown"] --> B["Read it here"]
  B --> C["Select text, comment"]
  C --> D["Revise the document"]
  D --> A
\`\`\`

- Select any text to comment on it, or use the comment button beside a heading to comment on a whole section.
- Comments, and the replies to them, are listed in the Feedback panel.

\`\`\`yaml
status: waiting-for-a-document
\`\`\`
`;

export const STEP_RUN_PLACEHOLDER = `# How a step runs

This note has not been uploaded yet.
`;

export const JOURNEY_PLACEHOLDER = `# End-to-end: schedule a workflow

This note has not been uploaded yet.
`;

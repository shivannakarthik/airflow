// Server-only. The one document the page shows. It lives in the database, never in this repository.
import { sql } from "./db.js";
import { formatTime } from "./feedback.js";

export const DOCUMENT_ID = "main";
export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
// JSON escaping makes the request body somewhat larger than the Markdown inside it.
export const MAX_UPLOAD_BODY_BYTES = MAX_DOCUMENT_BYTES + 256 * 1024;

export async function findDocument() {
  const rows = await sql("select markdown, saved_at, uploaded_at, uploaded_by from documents where id = $1", [DOCUMENT_ID]);
  return rows[0] ?? null;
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

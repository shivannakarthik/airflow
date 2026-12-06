import { readFile } from "node:fs/promises";

import { JOURNEY_MARKDOWN } from "../../content/journey.bundled.js";
import { JOURNEY_ID, JOURNEY_PLACEHOLDER, findDocument } from "../../server/document.js";
import { handle, text } from "../../server/http.js";

export const dynamic = "force-dynamic";

const MARKDOWN = { "content-type": "text/markdown; charset=utf-8" };

// Local preview only: JOURNEY_FILE overrides the copy shipped in this app.
async function readLocalFile() {
  if (process.env.DATABASE_URL?.trim()) return null;
  const file = process.env.JOURNEY_FILE?.trim();
  if (!file) return null;
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

/** The Journey tab as Markdown. A database row replaces the copy shipped with the app. */
export async function GET(request) {
  return handle(request, {}, async () => {
    const document = await findDocument(JOURNEY_ID);
    if (document) {
      return text(200, document.markdown, { ...MARKDOWN, "last-modified": new Date(document.saved_at).toUTCString() });
    }
    const local = await readLocalFile();
    if (local) return text(200, local, MARKDOWN);
    if (JOURNEY_MARKDOWN.trim()) return text(200, JOURNEY_MARKDOWN, MARKDOWN);
    return text(200, JOURNEY_PLACEHOLDER, MARKDOWN);
  });
}

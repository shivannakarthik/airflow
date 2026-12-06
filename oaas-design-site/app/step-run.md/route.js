import { readFile } from "node:fs/promises";

import { STEP_RUN_MARKDOWN } from "../../content/step-run.bundled.js";
import { STEP_RUN_ID, STEP_RUN_PLACEHOLDER, findDocument } from "../../server/document.js";
import { handle, text } from "../../server/http.js";

export const dynamic = "force-dynamic";

const MARKDOWN = { "content-type": "text/markdown; charset=utf-8" };

// Local preview only: STEP_RUN_FILE overrides the copy shipped in this app.
async function readLocalFile() {
  if (process.env.DATABASE_URL?.trim()) return null;
  const file = process.env.STEP_RUN_FILE?.trim();
  if (!file) return null;
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

/** The step-run note. A database row replaces the copy shipped with the app. */
export async function GET(request) {
  return handle(request, {}, async () => {
    const document = await findDocument(STEP_RUN_ID);
    if (document) {
      return text(200, document.markdown, { ...MARKDOWN, "last-modified": new Date(document.saved_at).toUTCString() });
    }
    const local = await readLocalFile();
    if (local) return text(200, local, MARKDOWN);
    if (STEP_RUN_MARKDOWN.trim()) return text(200, STEP_RUN_MARKDOWN, MARKDOWN);
    return text(200, STEP_RUN_PLACEHOLDER, MARKDOWN);
  });
}

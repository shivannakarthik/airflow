import { readFile } from "node:fs/promises";

import { STEP_RUN_ID, STEP_RUN_PLACEHOLDER, findDocument } from "../../server/document.js";
import { handle, text } from "../../server/http.js";

export const dynamic = "force-dynamic";

const MARKDOWN = { "content-type": "text/markdown; charset=utf-8" };

// Local preview only (no database): read the note from STEP_RUN_FILE. The published app uses the database.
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

/** The step-run note as Markdown. Until one is uploaded, a short placeholder. */
export async function GET(request) {
  return handle(request, {}, async () => {
    const document = await findDocument(STEP_RUN_ID);
    if (document) {
      return text(200, document.markdown, { ...MARKDOWN, "last-modified": new Date(document.saved_at).toUTCString() });
    }
    const local = await readLocalFile();
    if (local) return text(200, local, MARKDOWN);
    return text(200, STEP_RUN_PLACEHOLDER, MARKDOWN);
  });
}

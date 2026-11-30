import { WELCOME_MARKDOWN, findDocument } from "../../server/document.js";
import { handle, text } from "../../server/http.js";

export const dynamic = "force-dynamic";

const MARKDOWN = { "content-type": "text/markdown; charset=utf-8" };

/** The document as Markdown, for the reading page. Until one is uploaded, a short placeholder. */
export async function GET(request) {
  return handle(request, {}, async () => {
    const document = await findDocument();
    if (!document) return text(200, WELCOME_MARKDOWN, MARKDOWN);
    return text(200, document.markdown, { ...MARKDOWN, "last-modified": new Date(document.saved_at).toUTCString() });
  });
}

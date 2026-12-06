import { canManage, getAuthorName } from "../../../server/access.js";
import { DOCUMENT_ID, MAX_UPLOAD_BODY_BYTES, describeDocument, findDocument, replaceDocument } from "../../../server/document.js";
import { HttpError, handle, json, readJson } from "../../../server/http.js";

export const dynamic = "force-dynamic";

/** When the document was last saved and uploaded; never its text. */
export async function GET(request) {
  return handle(request, {}, async () => json(200, describeDocument(await findDocument())));
}

/** Replace the document. Body: { "markdown": "...", "saved_at": "<ISO 8601 time the file was last saved>" }. */
export async function PUT(request) {
  return handle(request, { write: true }, async (identity) => {
    if (!canManage(identity)) {
      throw new HttpError(403, "Only the people or API keys that manage this document can replace it.");
    }
    const fields = await readJson(request, MAX_UPLOAD_BODY_BYTES);
    return json(200, await replaceDocument(DOCUMENT_ID, fields, getAuthorName(identity)));
  });
}

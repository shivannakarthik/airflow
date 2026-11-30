import { canManage, getAuthorName } from "../../../server/access.js";
import { sql } from "../../../server/db.js";
import { DOCUMENT_ID, MAX_DOCUMENT_BYTES, MAX_UPLOAD_BODY_BYTES, describeDocument, findDocument } from "../../../server/document.js";
import { parseTime } from "../../../server/feedback.js";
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
      [DOCUMENT_ID, markdown, savedAt, getAuthorName(identity)],
    );
    return json(200, describeDocument(row));
  });
}

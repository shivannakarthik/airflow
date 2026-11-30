import { getAuthorName } from "../../../server/access.js";
import { sql } from "../../../server/db.js";
import { MAX_BODY_BYTES, MAX_COMMENTS, buildNewComment, listFeedback, toComment } from "../../../server/feedback.js";
import { HttpError, handle, json, readJson } from "../../../server/http.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  return handle(request, {}, async (identity) => json(200, await listFeedback(identity)));
}

export async function POST(request) {
  return handle(request, { write: true }, async (identity) => {
    const input = buildNewComment(await readJson(request, MAX_BODY_BYTES));
    const [{ total }] = await sql("select count(*)::int as total from comments");
    if (total >= MAX_COMMENTS) throw new HttpError(409, `This document already has ${MAX_COMMENTS} comments.`);
    const [row] = await sql(
      `insert into comments
         (kind, section_number, section_heading, section_anchor, quote, context_before, context_after,
          comment, document_saved_at, author_sub, author_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       returning *`,
      [
        input.kind,
        input.section_number,
        input.section_heading,
        input.section_anchor,
        input.quote,
        input.context_before,
        input.context_after,
        input.comment,
        input.document_saved_at,
        identity.sub,
        getAuthorName(identity),
      ],
    );
    return json(201, { ...(await listFeedback(identity)), comment: toComment(row, identity) });
  });
}

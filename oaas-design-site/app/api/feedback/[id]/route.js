import { canEditComment } from "../../../../server/access.js";
import { sql } from "../../../../server/db.js";
import { MAX_BODY_BYTES, buildCommentChanges, findComment, listFeedback, toComment } from "../../../../server/feedback.js";
import { HttpError, handle, json, readJson } from "../../../../server/http.js";

export const dynamic = "force-dynamic";

export async function PATCH(request, context) {
  return handle(request, { write: true }, async (identity) => {
    const { id } = await context.params;
    const changes = buildCommentChanges(await readJson(request, MAX_BODY_BYTES), identity);
    const existing = await findComment(id);
    if ("comment" in changes && !canEditComment(identity, existing)) {
      throw new HttpError(403, "Only the person who wrote a comment can change its text.");
    }
    const [row] = await sql(
      `update comments
          set comment = $2, status = $3, response = $4, updated_at = now()
        where number = $1
        returning *`,
      [
        existing.number,
        "comment" in changes ? changes.comment : existing.comment,
        "status" in changes ? changes.status : existing.status,
        "response" in changes ? changes.response : existing.response,
      ],
    );
    return json(200, { ...(await listFeedback(identity)), comment: toComment(row, identity) });
  });
}

export async function DELETE(request, context) {
  return handle(request, { write: true }, async (identity) => {
    const { id } = await context.params;
    const existing = await findComment(id);
    if (!canEditComment(identity, existing)) {
      throw new HttpError(403, "Only the person who wrote a comment can delete it.");
    }
    await sql("delete from comments where number = $1", [existing.number]);
    return json(200, { ...(await listFeedback(identity)), comment: toComment(existing, identity) });
  });
}

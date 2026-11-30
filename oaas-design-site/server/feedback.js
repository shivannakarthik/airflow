// Server-only. Comments: validation of what callers send, and the JSON shape the reading page and
// agents receive. The shape matches the local feedback file the page was first built against.
import { canEditComment, canManage, getAuthorName } from "./access.js";
import { sql } from "./db.js";
import { HttpError } from "./http.js";

export const STATUSES = ["open", "addressed", "declined"];
export const KINDS = ["passage", "section", "general"];
export const MAX_BODY_BYTES = 256 * 1024;
export const MAX_COMMENTS = 5000;
const TEXT_LIMITS = {
  comment: 10_000,
  response: 10_000,
  quote: 5_000,
  context_before: 400,
  context_after: 400,
  section_number: 40,
  section_heading: 400,
  section_anchor: 400,
};
const ID_PATTERN = /^fb-(\d{1,15})$/;

/** A trimmed string within its limit, or null when absent or empty. */
export function getText(fields, key, { required = false } = {}) {
  const value = fields[key] ?? "";
  if (typeof value !== "string") throw new HttpError(400, `"${key}" must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > TEXT_LIMITS[key]) throw new HttpError(400, `"${key}" is longer than ${TEXT_LIMITS[key]} characters.`);
  if (required && trimmed === "") throw new HttpError(400, `"${key}" must not be empty.`);
  return trimmed === "" ? null : trimmed;
}

/** A Date from an ISO 8601 string, or null when it is absent or not a date. */
export function parseTime(value) {
  if (typeof value !== "string") return null;
  const moment = new Date(value);
  return Number.isNaN(moment.getTime()) ? null : moment;
}

export function formatTime(value) {
  if (value === null || value === undefined) return null;
  return new Date(value).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** The comment number behind a public id such as "fb-12". */
export function parseCommentId(id) {
  const match = ID_PATTERN.exec(id);
  if (!match) throw new HttpError(404, `There is no comment ${id}.`);
  return match[1];
}

/** Validate a new comment as sent by the page. */
export function buildNewComment(fields) {
  const comment = getText(fields, "comment", { required: true });
  const quote = getText(fields, "quote");
  const sectionHeading = getText(fields, "section_heading");
  const kind = fields.kind ?? (quote ? "passage" : sectionHeading ? "section" : "general");
  if (!KINDS.includes(kind)) throw new HttpError(400, `"kind" must be one of ${KINDS.join(", ")}.`);
  if (kind === "passage" && !quote) throw new HttpError(400, 'A "passage" comment needs the quoted text in "quote".');
  if (kind !== "general" && !sectionHeading) throw new HttpError(400, `A "${kind}" comment needs "section_heading".`);
  const onPassage = kind === "passage";
  const inSection = kind !== "general";
  return {
    kind,
    section_number: inSection ? getText(fields, "section_number") : null,
    section_heading: inSection ? sectionHeading : null,
    section_anchor: inSection ? getText(fields, "section_anchor") : null,
    quote: onPassage ? quote : null,
    context_before: onPassage ? getText(fields, "context_before") : null,
    context_after: onPassage ? getText(fields, "context_after") : null,
    comment,
    document_saved_at: parseTime(fields.document_saved_at),
  };
}

/** Validate a change to an existing comment and check the caller may make it. */
export function buildCommentChanges(fields, identity) {
  const keys = Object.keys(fields);
  if (keys.length === 0 || keys.some((key) => !["comment", "status", "response"].includes(key))) {
    throw new HttpError(400, 'Only "comment", "status" and "response" can be changed.');
  }
  const changes = {};
  if ("comment" in fields) changes.comment = getText(fields, "comment", { required: true });
  if ("status" in fields) {
    if (!STATUSES.includes(fields.status)) throw new HttpError(400, `"status" must be one of ${STATUSES.join(", ")}.`);
    changes.status = fields.status;
  }
  if ("response" in fields) changes.response = getText(fields, "response");
  if (("status" in changes || "response" in changes) && !canManage(identity)) {
    throw new HttpError(403, "Only the people or API keys that manage this document can set a status or a response.");
  }
  return changes;
}

export function toComment(row, identity) {
  return {
    id: `fb-${row.number}`,
    created_at: formatTime(row.created_at),
    updated_at: formatTime(row.updated_at),
    status: row.status,
    kind: row.kind,
    section_number: row.section_number,
    section_heading: row.section_heading,
    section_anchor: row.section_anchor,
    quote: row.quote,
    context_before: row.context_before,
    context_after: row.context_after,
    comment: row.comment,
    document_saved_at: formatTime(row.document_saved_at),
    response: row.response,
    author_name: row.author_name,
    can_edit: canEditComment(identity, row),
  };
}

/** Everything the reading page needs in one answer; also what each change answers with. */
export async function listFeedback(identity) {
  const rows = await sql("select * from comments order by number");
  return {
    version: 1,
    comments: rows.map((row) => toComment(row, identity)),
    viewer: { name: getAuthorName(identity), can_manage: canManage(identity) },
  };
}

export async function findComment(id) {
  const rows = await sql("select * from comments where number = $1", [parseCommentId(id)]);
  if (rows.length === 0) throw new HttpError(404, `There is no comment ${id}.`);
  return rows[0];
}

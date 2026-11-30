import assert from "node:assert/strict";
import { test } from "node:test";

import { canEditComment, canManage, getAuthorName } from "../server/access.js";
import { buildCommentChanges, buildNewComment, formatTime, parseCommentId } from "../server/feedback.js";

const person = (extra) => ({ kind: "person", sub: "user:1", name: "Ada", email: "ada@example.com", ...extra });
const owner = person({ appVisibility: "private" });
const teamAdmin = person({ appVisibility: "team", teamId: 7, teamRole: "admin" });
const teamMember = person({ sub: "user:2", appVisibility: "team", teamId: 7, teamRole: "member" });
const teamKey = { kind: "key", sub: "key:9", name: "revision-bot", email: "", appVisibility: "team", teamId: 7, teamRole: "service" };
const privateKey = { kind: "key", sub: "key:8", name: "", email: "", appVisibility: "private" };

const refuses = (status, run) => assert.throws(run, (error) => error.status === status);

test("who manages the document", () => {
  assert.equal(canManage(owner), true);
  assert.equal(canManage(teamAdmin), true);
  assert.equal(canManage(teamKey), true);
  assert.equal(canManage(privateKey), true);
  assert.equal(canManage(teamMember), false);
});

test("a comment is editable by its author and by managers only", () => {
  const row = { author_sub: "user:2" };
  assert.equal(canEditComment(teamMember, row), true);
  assert.equal(canEditComment(person({ sub: "user:3", appVisibility: "team", teamId: 7, teamRole: "member" }), row), false);
  assert.equal(canEditComment(teamAdmin, row), true);
  assert.equal(canEditComment(teamKey, row), true);
});

test("status and response are for managers", () => {
  refuses(403, () => buildCommentChanges({ status: "addressed" }, teamMember));
  refuses(403, () => buildCommentChanges({ response: "done" }, teamMember));
  assert.deepEqual(buildCommentChanges({ comment: " reworded " }, teamMember), { comment: "reworded" });
  assert.deepEqual(buildCommentChanges({ status: "declined", response: "" }, teamKey), { status: "declined", response: null });
  refuses(400, () => buildCommentChanges({ status: "done" }, owner));
  refuses(400, () => buildCommentChanges({ id: "fb-2" }, owner));
  refuses(400, () => buildCommentChanges({}, owner));
});

test("new comments are validated and trimmed to their kind", () => {
  refuses(400, () => buildNewComment({ kind: "passage", section_heading: "One", comment: "c" }));
  refuses(400, () => buildNewComment({ kind: "section", comment: "c" }));
  refuses(400, () => buildNewComment({ kind: "general", comment: "   " }));
  refuses(400, () => buildNewComment({ kind: "note", comment: "c" }));
  refuses(400, () => buildNewComment({ kind: "general", comment: "x".repeat(10_001) }));
  const general = buildNewComment({ kind: "general", comment: " hello ", section_heading: "ignored", quote: "ignored" });
  assert.deepEqual([general.comment, general.section_heading, general.quote], ["hello", null, null]);
  assert.equal(buildNewComment({ section_heading: "One", quote: "q", comment: "c" }).kind, "passage");
  assert.equal(buildNewComment({ section_heading: "One", comment: "c" }).kind, "section");
  assert.equal(buildNewComment({ comment: "c", document_saved_at: "not a date" }).document_saved_at, null);
});

test("ids, names and times", () => {
  assert.equal(parseCommentId("fb-12"), "12");
  refuses(404, () => parseCommentId("fb-1; drop table comments"));
  refuses(404, () => parseCommentId("12"));
  assert.equal(getAuthorName(teamKey), "API key: revision-bot");
  assert.equal(getAuthorName(privateKey), "API key");
  assert.equal(getAuthorName(owner), "Ada");
  assert.equal(formatTime(new Date("2026-11-30T15:07:57.123Z")), "2026-11-30T15:07:57Z");
  assert.equal(formatTime(null), null);
});

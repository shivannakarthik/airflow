import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { JOURNEY_MARKDOWN } from "../content/journey.bundled.js";
import { sql } from "../server/db.js";
import { DOCUMENT_ID, JOURNEY_ID, STEP_RUN_ID, findDocument, replaceDocument } from "../server/document.js";

test("the journey note is a different document from the architecture page and the step-run note", () => {
  assert.equal(JOURNEY_ID, "journey");
  assert.notEqual(JOURNEY_ID, DOCUMENT_ID);
  assert.notEqual(JOURNEY_ID, STEP_RUN_ID);
});

test("uploading the journey note leaves the architecture document and comments in place", async (t) => {
  if (process.env.DATABASE_URL?.trim()) {
    t.skip("this check uses the empty local database only");
    return;
  }
  const architecture = "# Architecture\n\nKeep this.\n";
  const journey = "# End-to-end: schedule a workflow\n\nStages.\n";
  await replaceDocument(DOCUMENT_ID, { markdown: architecture, saved_at: "2026-01-01T00:00:00Z" }, "Ada");
  await sql(
    "insert into comments (kind, comment, author_sub, author_name) values ('general', 'do not drop', 'user:1', 'Ada')",
  );
  await replaceDocument(JOURNEY_ID, { markdown: journey, saved_at: "2026-03-03T00:00:00Z" }, "Ada");
  const main = await findDocument(DOCUMENT_ID);
  const note = await findDocument(JOURNEY_ID);
  const [{ total }] = await sql("select count(*)::int as total from comments");
  assert.equal(main.markdown, architecture);
  assert.equal(note.markdown, journey);
  assert.equal(total, 1);
});

test("the shipped journey follows the ten stages and includes the onboarding and stub callouts", () => {
  const md = readFileSync(new URL("../content/journey.md", import.meta.url), "utf8");
  assert.equal(JOURNEY_MARKDOWN, md);
  const titles = [
    "## Stage 1. Author the plan",
    "## Stage 2. Publish to OaaS",
    "## Stage 3. Generate the Dag",
    "## Stage 4. Schedule fires",
    "## Stage 5. Dispatcher receives the task",
    "## Stage 6. Team runner pulls work",
    "## Stage 7. Run the task (three flavours)",
    "## Stage 8. Report result + logs",
    "## Stage 9. Next tasks until Dag run ends",
    "## Stage 10. Observe & charge",
  ];
  let at = -1;
  for (const title of titles) {
    const next = md.indexOf(title);
    assert.ok(next > at, title);
    at = next;
  }
  assert.match(md, /Prerequisite: team onboarding/);
  assert.match(md, /Dedicated escape hatch/);
  assert.match(md, /dag = build_dag\(__file__\)/);
  assert.match(md, /"dag_id": "retail-analytics__nightly-sales-report"/);
  assert.match(md, /Re-parse is publish-only/);
  assert.equal(md.split(/^## Stage /m).length - 1, 10);
});

test("the journey routes only name that document", () => {
  const api = readFileSync(new URL("../app/api/journey/route.js", import.meta.url), "utf8");
  const read = readFileSync(new URL("../app/journey.md/route.js", import.meta.url), "utf8");
  assert.match(api, /JOURNEY_ID/);
  assert.doesNotMatch(api, /DOCUMENT_ID|STEP_RUN_ID|comments/);
  assert.match(read, /JOURNEY_ID/);
  assert.doesNotMatch(read, /DOCUMENT_ID|STEP_RUN_ID|comments/);
});

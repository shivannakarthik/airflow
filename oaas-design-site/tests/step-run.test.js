import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { STEP_RUN_MARKDOWN } from "../content/step-run.bundled.js";
import { sql } from "../server/db.js";
import { DOCUMENT_ID, STEP_RUN_ID, findDocument, replaceDocument } from "../server/document.js";

const refuses = (status, run) => assert.rejects(run, (error) => error.status === status);

test("the step-run note is a different document from the one comments belong to", () => {
  assert.equal(STEP_RUN_ID, "step-run");
  assert.notEqual(STEP_RUN_ID, DOCUMENT_ID);
});

test("replacing a document rejects an unknown id and empty text before any write", async () => {
  await refuses(404, () => replaceDocument("main'; drop table comments", { markdown: "# Hi\n" }, "Ada"));
  await refuses(404, () => replaceDocument("comments", { markdown: "# Hi\n" }, "Ada"));
  await refuses(400, () => replaceDocument(STEP_RUN_ID, { markdown: "   " }, "Ada"));
  await refuses(400, () => replaceDocument(DOCUMENT_ID, {}, "Ada"));
});

test("uploading the step-run note leaves the architecture document and comments in place", async (t) => {
  if (process.env.DATABASE_URL?.trim()) {
    t.skip("this check uses the empty local database only");
    return;
  }
  const architecture = "# Architecture\n\nKeep this.\n";
  const note = "# How a step runs\n\nNote.\n";
  await replaceDocument(DOCUMENT_ID, { markdown: architecture, saved_at: "2026-01-01T00:00:00Z" }, "Ada");
  await sql(
    "insert into comments (kind, comment, author_sub, author_name) values ('general', 'do not drop', 'user:1', 'Ada')",
  );
  await replaceDocument(STEP_RUN_ID, { markdown: note, saved_at: "2026-02-02T00:00:00Z" }, "Ada");
  const main = await findDocument(DOCUMENT_ID);
  const step = await findDocument(STEP_RUN_ID);
  const [{ total }] = await sql("select count(*)::int as total from comments");
  const [{ comment }] = await sql("select comment from comments");
  assert.equal(main.markdown, architecture);
  assert.equal(step.markdown, note);
  assert.equal(total, 1);
  assert.equal(comment, "do not drop");
});

test("the shipped step-run note includes the stub, the plan, and cross-cell waits", () => {
  const md = readFileSync(new URL("../content/step-run.md", import.meta.url), "utf8");
  assert.equal(STEP_RUN_MARKDOWN, md);
  assert.match(md, /We do not use Airflow operators as they are\./);
  assert.match(md, /dag = build_dag\(__file__\)/);
  assert.match(md, /"task_id": "wait_for_sales_load"/);
  assert.match(md, /"dag_id": "retail-analytics__nightly-sales-report"/);
  assert.match(md, /"cell_id": "cell-b"/);
  assert.match(md, /"upstream": \["wait_for_sales_load"\]/);
  assert.match(md, /"upstream": \["create_cluster", "prepare_config"\]/);
  assert.match(md, /Option A\. The platform creates the step pod\./);
  assert.match(md, /Option B\. A runner in the namespace pulls\./);
  assert.match(md, /What removes the disadvantage/);
  assert.match(md, /### 4\.2\.1 Connections/);
  assert.match(md, /### 4\.3 How to read the edges/);
  assert.match(md, /### 4\.6 Who starts the pod/);
  assert.match(md, /The cell's Airflow database stores no team connection\./);
  assert.match(md, /names only connections that belong to its own team/);
  assert.match(md, /type: google_dataproc/);
  assert.match(md, /dataproc-runner@retail-analytics-prod\.iam\.gserviceaccount\.com/);
  assert.match(md, /"step": "submit_spark"/);
  assert.match(md, /There is no key in the ticket\./);
  assert.match(md, /narrow create-and-annotate right/);
  assert.match(md, /The team, or the namespace template, creates the account\./);
  assert.match(md, /It cannot mint the Google identity from the namespace grant alone\./);
  assert.match(md, /AIRFLOW_CONN_SALES_WAREHOUSE/);
  assert.match(md, /The cell never stores an Airflow connection row\./);
  assert.match(md, /The team owns both\./);
  assert.match(md, /It does not own the account\./);
});

test("the step-run routes only name that document", () => {
  const api = readFileSync(new URL("../app/api/step-run/route.js", import.meta.url), "utf8");
  const read = readFileSync(new URL("../app/step-run.md/route.js", import.meta.url), "utf8");
  assert.match(api, /STEP_RUN_ID/);
  assert.doesNotMatch(api, /DOCUMENT_ID|comments/);
  assert.match(read, /STEP_RUN_ID/);
  assert.doesNotMatch(read, /DOCUMENT_ID|comments/);
  const store = readFileSync(new URL("../server/document.js", import.meta.url), "utf8");
  assert.doesNotMatch(store, /delete\s+from\s+comments/i);
  assert.match(store, /where id = \$1/);
});

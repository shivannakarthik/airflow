# End-to-end: schedule a workflow

Example: Retail Analytics publishes nightly-sales-report. The Journey tab walks the same ten stages, in this order. OaaS terms are paired with Airflow terms on every stage.

**Grain reminder.** Workflow = Dag. Step = Task. One OaaS step pod = one TaskInstance attempt (not a whole Dag).

Based on OaaS architecture sections 6–9.5, 8 and 20 (onboarding, pull runner; push variant at stage 7).

```mermaid
flowchart TD
  S1["1. Author the plan"] --> S2["2. Publish to OaaS"]
  S2 --> S3["3. Generate the Dag"]
  S3 --> S4["4. Schedule fires"]
  S4 --> S5["5. Dispatcher receives the task"]
  S5 --> S6["6. Team runner pulls work"]
  S6 --> S7["7. Run the task"]
  S7 --> S8["8. Report result and logs"]
  S8 --> S9["9. Next tasks until the Dag run ends"]
  S9 --> S10["10. Observe and charge"]
```

Three parts of the system light up as the stages move. A part not listed as active for that stage is idle.

| Stages | Control plane | Cell (Airflow core and dispatcher) | Team namespace (runner / step pod) |
|---|---|---|---|
| 1–2 | Active | Idle | Idle |
| 3 | Active | Active | Idle |
| 4–5 | Idle | Active | Idle |
| 6–9 | Idle | Active | Active |
| 10 | Active | Idle | Idle |

## Stage 1. Author the plan

| | |
|---|---|
| OaaS | Workflow YAML (or visual builder → same YAML) |
| Airflow | Not a Dag file yet — no Airflow Python |
| Where | Team laptop / Git / OaaS UI |
| Who acts | Team (Retail Analytics) |

**What happens**

- Assumes team onboarding already done (§9.5): namespace, Entra mapping, placement on pooled cell, runner installed.
- Team writes oaas/v1 YAML for nightly-sales-report: schedule 02:00, steps extract → transform → notify.
- Each step declares a type (sql / git / http) and a named connection (retail_warehouse).
- Optional: LLM drafts YAML; a person must approve before publish.

**Prerequisite: team onboarding (doc §9.5)**

Pooled (default): central K8s gives a namespace → OaaS creates the team, maps Entra groups, placement registry records team → pooled cell → installs or registers the team runner (pull) or records a push service account → team publishes YAML. Airflow cell: shared scheduler, Dag processor, dispatchers — no Helm change per team.

**Dedicated escape hatch**

Same namespace and identity steps → placement assigns or creates a dedicated cell (own metadata DB and keys) → choose execution: keep dispatcher plus runner (recommended) or native Airflow workers for that cell only (Celery, KubernetesExecutor, Edge). Higher cost and ops; optional Airflow UI more plausible. Promotion to dedicated later does not move the namespace.

**Path.** Team → Control plane only. Cell and team runner idle.

Next: Publish to the OaaS control plane.

## Stage 2. Publish to OaaS

| | |
|---|---|
| OaaS | Control plane validates and stores the workflow |
| Airflow | Still no Dag in the cell |
| Where | Control plane (platform cluster) |
| Who acts | Platform software |

**What happens**

- API checks schema, guardrails, team ownership, connection names belong to this team.
- YAML lands in the control plane's definition Git (sharded). The cell does not read that YAML repo — Airflow never parses team YAML.
- Cell placement is not guessed at publish time: when Retail Analytics was onboarded, the control plane wrote team → cell A into its placement registry (and may later move them). Publishing only looks that mapping up.

**How does the control plane already know the cell?**

At team onboarding (or when load forces a move), a placement service assigns the team to a cell and stores team_id → cell_id in the control plane's own database. Publishing a workflow only reads that registry. Airflow itself is not asked “where is this team?” — the cell only ever sees Dag IDs that already belong there.

**Does the cell read the YAML Git repo?**

No. Definition Git holds team YAML for the control plane. The cell only sees a separate Dag bundle Git that the generator writes in the next stage (Airflow GitDagBundle). The Dag processor parses that bundle — not the YAML — after the platform triggers a refresh. Teams do not edit that generated Dag; they edit YAML and republish (see stage 3).

**Path.** Team → Control plane only. Cell and team runner idle.

Next: Generate the Dag into the cell.

## Stage 3. Generate the Dag

| | |
|---|---|
| OaaS | Deterministic generator + versioned engine adapter |
| Airflow | Creates / updates a Dag (dag_id) in cell A |
| Where | Control plane → cell A Dag bundle (GitDagBundle) |
| Who acts | Platform |

**What happens**

- Control plane reads YAML from Definition Git, runs the adapter, and writes two files into Dag bundle Git — teams never commit there.
- Example paths: teams/retail-analytics/nightly-sales-report/dag.py (constant stub) + workflow.json (companion plan).
- Stub calls build_dag(__file__); oaas-engine reads neighbouring workflow.json and materializes tasks with airflow.sdk.
- Engine adapter forces parseDagFile once after publish when only JSON changed (stub mtime does not move). Re-parse is publish-only: the scheduler uses the serialized Dag at 02:00, not a fresh import.
- Publish-to-schedulable latency (seconds–low minutes) is unrelated to run latency at schedule time.
- Scheduler in cell A now knows the Dag, its timetable, and its tasks.

**Bundle artifacts (retail nightly-sales-report)**

```python
# Platform stub (dag.py) — same bytes for every workflow
from airflow import DAG  # dag_discovery_safe_mode
from oaas_engine import build_dag

dag = build_dag(__file__)
```

```json
{
  "dag_id": "retail-analytics__nightly-sales-report",
  "schedule": { "cron": "0 2 * * *", "timezone": "Asia/Kolkata" },
  "max_active_runs": 1,
  "tasks": [
    {
      "task_id": "extract_orders",
      "type": "oaas_sql",
      "connection": "sales-warehouse",
      "statement_literal": "INSERT INTO staging.orders_daily …"
    },
    {
      "task_id": "build_report",
      "type": "oaas_code",
      "upstream": ["extract_orders"],
      "code_ref": { "repo": "git.example.com/retail-analytics/sales-report", "commit": "abc123" }
    },
    {
      "task_id": "notify_finance",
      "type": "oaas_http",
      "upstream": ["build_report"],
      "method": "POST",
      "path_literal": "/api/reports/ready"
    }
  ]
}
```

**Re-parse is publish-only.** parseDagFile runs once after the publisher commits. At 02:00 the scheduler reads the serialized Dag already in the metadata database — no Dag-processor import, no Git fetch, no parse cost on the run path.

**Publish latency ≠ run latency.** Publish-to-schedulable (Git commit, bundle refresh, forced parse, version marked live) targets seconds to low minutes and is a Phase 0 metric. A scheduled run does not wait on that path again; confusing publish delay with “why is my 02:00 run late” is a common mistake.

**vs Airflow 2 KubernetesExecutor (run-time cold start).** K8sExecutor starts a full Airflow worker pod per task attempt (engine image, providers, plugins). OaaS keeps Celery dispatchers warm as couriers; built-in sql/http run in the team runner with no pod; only code steps start a thin step pod — still a Kubernetes cold start, but not “load all of Airflow” every time.

**Who owns the Git repos?** Platform owns both Definition Git and Dag bundle Git. Cells clone only the bundle via GitDagBundle.

**Path.** Control plane writes Dag bundle → Dag processor parse (publish only) → serialized Dag in DB → Scheduler knows the Dag.

Next: Wait for the schedule (or a manual trigger).

## Stage 4. Schedule fires

| | |
|---|---|
| OaaS | A workflow run is recorded in the control-plane ledger |
| Airflow | Scheduler creates a Dag run + task instances |
| Where | Cell A scheduler + metadata DB; mirrored to OaaS ledger |
| Who acts | Airflow scheduler (platform) |

**What happens**

- At 02:00, scheduler creates DagRun for nightly-sales-report and TaskInstances for each task.
- First task (extract) becomes ready / queued for a dispatcher (Celery queue in the cell).
- OaaS run page shows the run; team still never opens Airflow UI.

**Path.** Cell scheduler → metadata DB (DagRun + TaskInstances). OaaS ledger mirrors the run.

Next: Dispatcher picks up the ready task.

## Stage 5. Dispatcher receives the task

| | |
|---|---|
| OaaS | Platform-only worker acts as courier |
| Airflow | Airflow worker / Celery worker runs a platform operator task |
| Where | Cell A (platform cluster) — dispatchers namespace |
| Who acts | Platform |

**What happens**

- Dispatcher holds the short-lived Execution API task token — it never leaves the platform cluster.
- It does NOT run SQL or team Python. It posts a job ticket to the runner gateway for team Retail Analytics.
- Then it defers (triggerer waits) so the dispatcher is not blocked while the team works.

**Path.** Cell queue → Dispatcher (holds task token) → Runner gateway (job ticket). Dispatcher defers.

Next: Team runner pulls the job.

## Stage 6. Team runner pulls work

| | |
|---|---|
| OaaS | Runner gateway hands out the job ticket |
| Airflow | No Airflow worker in the team namespace |
| Where | Team namespace retail-analytics-ns (central K8s cluster) |
| Who acts | Team runner (platform image; team capacity) |

**What happens**

- Runner proves team identity (cluster token) to one platform HTTPS address.
- Gateway returns only this team's jobs — extract task attempt #1.
- Ticket names step type, connection name, and params — not Airflow DB credentials.

**Path.** Team runner → HTTPS → Runner gateway → job ticket for this team only.

Next: Execute the task in the team namespace.

## Stage 7. Run the task (three flavours)

| | |
|---|---|
| OaaS | Step execution = one Airflow task attempt |
| Airflow | Same grain as one TaskInstance attempt |
| Where | Always in the team namespace |
| Who acts | Team runner (± a step pod) |

**What happens**

- Built-in sql/http: runs inside the runner process — no new pod. Uses connector libraries; resolves connection retail_warehouse to a Secret / Workload Identity in the namespace.
- Git code step (transform): runner starts an OaaS step pod (one task attempt) with platform-standard image + team code. Same grain as KubernetesPodOperator for one task.
- Team image step: same, but team's image tag. Credentials still only from the namespace.
- Push variant (if K8s team allows): platform creates that same OaaS step pod instead of the runner creating it — still not an Airflow worker image.

**Path.** Runner (± OaaS step pod) → named connection Secret / identity → team data. No Airflow credential in namespace.

Next: Report success or failure.

## Stage 8. Report result + logs

| | |
|---|---|
| OaaS | Runner → gateway → ledger + log store |
| Airflow | Deferred task resumes; TaskInstance → success/failed |
| Where | Gateway + cell triggerer/dispatcher; Cloud Storage logs |
| Who acts | Platform + runner |

**What happens**

- Runner sends status, metrics, and step stdout to the gateway.
- Gateway wakes the deferred task; dispatcher records the TaskInstance state in cell A.
- Logs filed for the attempt (Airflow task log + team step output). Retention/archive rules apply later.

**Path.** Runner → gateway → resume deferred task → TaskInstance state in cell + logs stored.

Next: Next task in the Dag, or finish the run.

## Stage 9. Next tasks until Dag run ends

| | |
|---|---|
| OaaS | Workflow run progresses task by task |
| Airflow | Downstream TaskInstances scheduled as deps clear |
| Where | Cell A + team namespace (repeat 4–7) |
| Who acts | Same path each task |

**What happens**

- extract success → transform queued → same dispatcher → runner → step pod → report.
- transform success → notify (built-in http inside runner) → report.
- Cross-team wait (if any) is resolved by the control plane using its ledger — not by sharing one cell.

**Path.** Repeat dispatcher → gateway → runner for each downstream task until Dag run ends.

Next: Team sees the finished run in OaaS.

## Stage 10. Observe & charge

| | |
|---|---|
| OaaS | Run page, showback, platform fee |
| Airflow | Cell holds short operational history (~7 days) |
| Where | OaaS UI + metering; K8s namespace bill |
| Who acts | Team views; platform meters; central K8s bills compute |

**What happens**

- Team sees status, retries, logs in OaaS — not Airflow.
- Compute in the namespace: charged by central Kubernetes team (showback in OaaS).
- OaaS charges a platform fee per task attempt for cell core + control plane.
- Upgrades: platform upgrades cell A; YAML unchanged; team does not rewrite Dags.

**Path.** Team uses OaaS UI. Central K8s bills namespace compute. OaaS bills platform fee per task attempt.

Next: Journey complete — step through again or jump.

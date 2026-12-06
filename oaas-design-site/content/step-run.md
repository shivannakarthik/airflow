# How a step runs: courier in the cell, program in the team namespace

This note is one design option for people who already run Airflow. It is written to explain the idea, not to close every choice. Points still open are labeled as design considerations.

The running example is a Dag that already exists in production: every night at midnight, create a Dataproc cluster, submit a Spark job, delete the cluster. Today those are three Airflow operators on a worker in the team's namespace. This option keeps Airflow for schedule, order, and task state, and moves the Dataproc work into programs the platform maintains beside the team.

| Product word | Airflow word |
|---|---|
| Workflow | Dag |
| Step | Task |
| Step attempt | One try of a task instance |
| Cell | One Airflow installation: scheduler, metadata database, API, a small set of workers |
| Step program | The code that does what an operator's `execute()` does today |

## 1. Context

The enterprise already runs several Airflow offerings, for different kinds of teams. The aim of this platform is to replace those with one internal product: teams describe work, run it, and watch it through one API and UI, with a strict boundary around each team's execution. Airflow stays underneath as the engine. Teams do not author Dags, install providers, or open the Airflow UI as the normal path.

The platform (control plane and Airflow cells) runs on WCNP single-tenant clusters. Each team's steps run in that team's namespace on WCNP multi-tenant clusters. WCNP is the central Kubernetes platform. The design stays portable Kubernetes, because GCP capacity is not always available. Authentication and authorization use Workload Identity, with access managed through AD groups. Databases are a managed offering from another team. Chargeback for a workflow is per workflow; how a shared cell's platform fee is computed from cloud billing is still an open question.

Today, for the Dataproc Dag, one process does both jobs. Airflow marks the task due and runs the operator, and that same process calls Dataproc and waits. The worker image holds Airflow, the Google provider, plugins, and credentials that belong to that installation. The task instance and the cloud call are the same container. That is simple, and it is also why a team namespace that can read those credentials can see more than its own work, and why an Airflow upgrade forces teams to move operator code.

Production today is not a small catalog. There are thousands of Dags, a wide mix of community operators, and many team-specific operators. Any design that says "use our YAML instead" has to say what happens to that variety. Tooling can draft a conversion. It does not make a custom operator free.

## 2. What we are doing

We split the two jobs that one worker does today.

| | Stays in the Airflow cell | Moves to the team namespace |
|---|---|---|
| Who | Platform | Platform programs, on capacity the team owns |
| What | When it runs, in what order, task-instance state, retries, "this attempt is waiting" | Create the cluster, submit Spark, delete the cluster, and the same for SQL, HTTP, and every other catalog step |
| What Airflow runs | One courier operator, the same shape for every step. It does not import Dataproc. | No Airflow process. No task instance. No Execution API token. |

A workflow is still a Dag. A step is still a task. One step attempt is still one task-instance try. The cell still creates those objects. The task instance "runs," but what it runs is the courier: post a job ticket, defer, and later mark success or failure.

We do not use Airflow operators as they are. `DataprocCreateClusterOperator`, `DataprocSubmitJobOperator`, and the rest do not run on the cell worker. For each operator the catalog needs, the platform team rewrites that `execute()` behavior as a step program and ships it in the team's namespace, where the step pod runs it. The team never installs the provider and never names the operator. They name a step type such as `dataproc_create`. The program that talks to Dataproc is platform code, available in their namespace, not an Airflow operator loaded in the cell.

The team submits a short YAML spec. The platform generates two files, shown in section 4.1. Teams do not edit them. Every generated task uses the same courier. The JSON names the step program and the edges between steps.

```yaml
steps:
  - id: create_cluster
    type: dataproc_create
    connection: gcp-dataproc
  - id: submit_spark
    type: spark
    after: [create_cluster]
    connection: gcp-dataproc
  - id: delete_cluster
    type: dataproc_delete
    after: [submit_spark]
    connection: gcp-dataproc
```

"Team code never runs inside an Airflow process" means it does not run in the scheduler, the Dag processor, the triggerer, or the cell worker. Those processes only courier a job and record the result.

"Tokens and keys stay in the platform cluster" means the short-lived token Airflow issues for one task instance, and the keys that sign those tokens, are never placed in the team namespace. Someone who can read pods there cannot use them against the cell database or the Execution API.

A connection name such as `gcp-dataproc` is not an Airflow Connection and it holds no password in the cell. The team records: when a step says this name, use this Workload Identity or Secret in our namespace. The step program resolves it only while it runs there. The Dag on the cell never sees the credential, which is how a Dag that lives on the platform still uses a secret that lives with the team.

## 3. Why we are doing it this way

Three pressures showed up in review and in the Dataproc walkthrough. They pull in different directions, and the design should say so.

**One product, a hard execution boundary.** Several Airflow estates should become one offering, with each team's work and credentials kept in that team's namespace. Hiding Airflow is part of that, so a cell upgrade does not force every team to rewrite Dags. It is not only an upgrade story. The stronger reason is one place to author, run, and watch work, with the same boundary for every team. A later pass will fold in the feature lists from the three current offerings. Those lists may change the catalog. They do not change the split between courier and step program.

**The operator's `execute()` does not come for free.** If the cell worker no longer runs `DataprocCreateClusterOperator`, somebody still has to create the cluster, poll, map errors, and return the cluster name. That somebody is the platform, in a step program. Using the Google client or a provider hook inside that program avoids rewriting HTTP. It does not remove ownership of parameters, namespace auth, waiting, outputs, the image, and upgrades. For each catalog type the platform promises, that maintenance is real. SQL and HTTP are the same shape of cost, not a special case for Dataproc. What Airflow still owns, and what we do not rebuild, is the scheduler, the graph, task-instance state, retries, and the defer wait.

**About 200 such programs cannot live in one image.** A single runner image that imports every client is large, slow to roll, and couples unrelated fixes: a Dataproc patch would redeploy the SQL programs. Programs are grouped into pack images by dependency set (on the order of 15 to 30 images, not 200 and not 1). The cell courier does not change when a pack changes.

Review also fixed the surrounding words. Decisions in a paper for others should be design considerations until they are agreed. Where an option is set aside, the reason should be the boundary above, not a flat rejection. Existing Airflow 2 installs are expected to move forward as well, so this note does not rest on leaving them unpatched. Migration of custom operators is called out as heavy, with tooling owned by the platform and sign-off owned by the team.

## 4. How we intend to do it

### 4.1 What the cell actually loads

Publish writes two files into the platform's Dag bundle. The cell never reads the team's YAML.

The stub is the same bytes for every workflow. It is the only Python Airflow imports. It does not mention Dataproc, SQL, or the team's steps.

```python
# teams/data-platform/nightly-dataproc-spark/dag.py
from oaas_engine import build_dag

dag = build_dag(__file__)
```

`build_dag` reads the JSON file next to the stub and builds one task per entry. Each task is the courier operator. The JSON is data: step type, connection name, and which steps must finish first. A new publish changes the JSON. The stub file does not change, so the platform forces one re-parse at publish time. After that, midnight uses the serialized Dag already in the cell database.

```json
{
  "dag_id": "data-platform__nightly-dataproc-spark",
  "team": "data-platform",
  "cell_id": "cell-a",
  "schedule": { "cron": "0 0 * * *", "timezone": "Asia/Kolkata" },
  "tasks": [
    {
      "task_id": "wait_for_sales_load",
      "step_type": "wait",
      "upstream": [],
      "wait": {
        "kind": "workflow",
        "team": "retail-analytics",
        "workflow": "nightly-sales-report",
        "dag_id": "retail-analytics__nightly-sales-report",
        "cell_id": "cell-b",
        "run": "same-date",
        "state": "succeeded",
        "timeout_seconds": 21600
      }
    },
    {
      "task_id": "create_cluster",
      "step_type": "dataproc_create",
      "connection": "gcp-dataproc",
      "upstream": ["wait_for_sales_load"]
    },
    {
      "task_id": "prepare_config",
      "step_type": "sql",
      "connection": "sales-warehouse",
      "upstream": ["wait_for_sales_load"]
    },
    {
      "task_id": "submit_spark",
      "step_type": "spark",
      "connection": "gcp-dataproc",
      "upstream": ["create_cluster", "prepare_config"]
    },
    {
      "task_id": "delete_cluster",
      "step_type": "dataproc_delete",
      "connection": "gcp-dataproc",
      "upstream": ["submit_spark"]
    }
  ]
}
```

`wait_for_sales_load` is a normal task in this cell's plan. `cell_id: cell-b` is the other installation. This cell never opens cell B's database. The courier for this task asks the control plane whether `retail-analytics__nightly-sales-report` has a successful run for the same date, then defers. `create_cluster` and `prepare_config` both list that wait, so neither starts until the other cell's Dag has succeeded.

`upstream` is the whole dependency graph inside this workflow. Airflow does not need a different operator for a chain or a fan-out. It schedules a task when every id in `upstream` has succeeded.

### 4.2 Serial steps, parallel steps, and a workflow in another cell

**Serial.** `delete_cluster` lists only `submit_spark`. It stays queued until that one task succeeds, then the courier runs and a step pod deletes the cluster. `submit_spark` then `delete_cluster` is a chain. Same as `task_b >> task_c` in a Dag today.

**Parallel, then join.** `create_cluster` and `prepare_config` have no `upstream`, so both become ready at midnight. Two couriers run. Two step programs run in the team namespace, possibly at the same time, from different pack images (`steps-dataproc` and `steps-warehouse`). `submit_spark` lists both ids, so it waits until both have succeeded. That is a fan-out and a join. Adding another branch is another task with the same upstream list, not a new Airflow feature.

**Another workflow, including one in a different cell.** Airflow can wait for another Dag only when both Dags are in the same installation. Cells do not share a database, so a wait that crosses a project or a team does not use `TriggerDagRunOperator` or an external task sensor.

The team writes the wait in the spec. The generator puts a `wait` task in this cell's JSON. That task is still the courier: it asks the control plane one question and defers. It does not call the other cell.

```yaml
- id: wait_for_sales_load
  type: wait
  for:
    workflow: retail-analytics/nightly-sales-report
    run: same-date
    state: succeeded
  timeout: 6h
```

Retail Analytics may be on another cell. When their run finishes, that cell reports the outcome to the control plane, which already keeps every team's run history. The waiting step is answered from that history. The downstream team sees status and who to contact. They do not see the other team's logs or credentials. If the upstream run failed, the wait stays open until its timeout. If the control plane is briefly down, the event waits and the downstream step starts late. Work that is only on a schedule does not stop.

Inside one project, steps stay in one cell, so the `upstream` list above is enough. Across projects, the control plane is the link, which is why moving a team to another cell does not break who waits on whom.

A workflow can also start because another one succeeded, with no step sitting in between. The control plane sees the upstream success and starts this workflow on its own cell. The new run id is derived from the run that caused it, so a repeated event does not start a second run.

### 4.3 One midnight run

The workflow is already published. The cell holds the serialized Dag. The team namespace can run a step pod.

1. At midnight the scheduler creates a Dag run and three task instances. `create_cluster` is queued.
2. A cell worker runs the courier operator.
3. The courier reads the plan on the task: step type `dataproc_create`, connection name, cluster settings. It posts a job ticket to the platform gateway, receives a ticket id, and defers. The worker slot is free within seconds. A triggerer remembers that the ticket is open.
4. A pod in the team namespace runs the Dataproc create program from the Dataproc pack image. It uses Workload Identity in that namespace, waits until the cluster exists or fails clearly, and reports status and logs to the gateway. It does not talk to the Airflow database.
5. The gateway wakes the triggerer. A worker marks the task instance success or failed. `submit_spark` and `delete_cluster` follow the same path.

While Spark runs for an hour, no cell worker is held for that hour. The cell only stores that the task is deferred on that ticket. Holding a worker for the whole wait is possible and would pin a scarce cell slot for the duration. That fights a small dispatcher pool, so defer is the shape this option uses.

The step pod is not an Airflow worker and it does not execute the task instance. The task instance is the courier in the cell. The pod is the Dataproc call.

### 4.4 Who writes the program, and where it is deployed

| Kind | Who writes it | Where it is deployed |
|---|---|---|
| Catalog built-in (`dataproc_create`, `sql`, `http`, …) | Platform team | A pack image, started in the team namespace, one pod per attempt |
| Code or container step | The team, as a script or their own image | A short-lived pod in the same namespace |

A custom operator does not move across as a class on the worker. A common one becomes a catalog type the platform agrees to own, or a code or container step the team owns. Both stay in the proposal. Putting a full Airflow worker and cell credentials into a shared multi-tenant namespace does not: one team could then read another team's tasks. That is the guiding line, not a preference about style.

Packaging:

- A thin launcher reads the ticket and selects the image. It does not contain Dataproc or warehouse clients.
- A catalog row maps `step_type` to image and command. Teams do not pick the image.
- `dataproc_create` runs from `steps-dataproc` and exits when it reports. A Dataproc fix rolls that image, not the cell and not the SQL pack.
- Programs that return immediately could later run inside a small process. Dataproc and Spark should not, because they wait.

### 4.5 Who starts the pod

This is open. Review preference is that the platform creates the pod.

| Option | How work starts | Trade-off |
|---|---|---|
| Platform creates the step pod | A platform component, using Workload Identity, creates a pod in the team namespace when the ticket is ready. This matches a pattern already used: a central API in one namespace creates pods in another. | The step starts when the schedule fires. The platform holds a narrow create-pod right in that namespace. |
| Runner in the namespace pulls | A long-lived platform Deployment long-polls the gateway and starts the work. | No create-pod right. A healthy runner starts work in seconds. If it is down and nobody notices, the task stays queued. That needs an alert. |

Both use the same ticket and the same pack images. Pull is not dropped. It is the fallback if WCNP will not grant create rights.

The platform can automate install of the launcher and image pull. The team owns namespace quota. If that namespace can also run unrelated apps, steps can be starved. If WCNP cannot reserve it for this platform, the shared-responsibility statement has to say that a busy namespace delays steps, and that delay is capacity, not a scheduler failure.

### 4.6 Onboarding, then the first workflow

Once per team, before anyone publishes.

**WCNP.** Creates the namespace on a multi-tenant cluster, with quota and network policy. Binds the Workload Identity the step programs may use. If the platform will create pods, grants an identity that may create and watch pods in that namespace and nothing else.

**Platform.** Creates the team in the control plane. Maps AD groups to author, viewer, and admin. Records which cell holds the team's Dags and which namespace runs steps. The team does not choose a cell per workflow. Registers the namespace with the gateway. Installs the launcher, or records the identity used to create pods. Does not edit the Airflow install for each new team.

**Team.** Confirms the namespace and identities. Creates connection names in the product. Writes or reviews YAML. A person approves the publish. A model, a linter, or tests may draft or check the spec; none of them publish alone. The team watches runs and logs in the product UI and owns the pods' capacity and cost.

**First publish.** The control plane checks the spec and the connection names, stores the YAML, writes the stub and JSON into the cell bundle, and forces one re-parse so the Dag is schedulable. That wait is publish time. Midnight does not parse the file again. The next midnight follows section 4.3. A wait on a workflow in another cell follows section 4.2.

## 5. What an Airflow audience should take away

- Airflow still decides when the Dag runs, in what order, and whether the attempt succeeded.
- The task instance in the cell is a courier. It does not call Dataproc.
- The platform writes and ships the step programs, in pack images in the team namespace, because one image cannot hold the catalog we expect.
- Teams bring YAML and a connection name. The credential stays in the namespace and is used with Workload Identity.
- The platform runs on WCNP single-tenant clusters. Team namespaces run on WCNP multi-tenant clusters.
- Still open: platform-created pod versus a pulling runner; how the shared-cell fee is billed; which operator families are catalog types in the first release and which stay as team code.

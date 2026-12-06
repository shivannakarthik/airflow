# How a step runs: courier in the cell, program in the team namespace

This note is one design option for people who already run Airflow. It explains the idea in the order a reader needs: where we are today, what changes, why, then how a team is onboarded, how a workflow is stored, how a midnight run proceeds, and the one choice still open.

The running example is a Dag that already exists in production. Every night at midnight it creates a Dataproc cluster, submits a Spark job, and deletes the cluster. It also waits for another team's nightly load, which may run in a different Airflow installation. Today the Dataproc work is three Airflow operators on a worker in the team's namespace.

| Product word | Airflow word |
|---|---|
| Workflow | Dag |
| Step | Task |
| Step attempt | One try of a task instance |
| Cell | One Airflow installation: scheduler, metadata database, API, a small set of workers |
| Step program | The code that does what an operator's `execute()` does today |

## 1. Context

The enterprise already runs several Airflow offerings, for different kinds of teams. The aim is one internal product. Teams describe work, run it, and watch it through one API and UI, with a strict boundary around each team's execution. Airflow stays underneath as the engine. Teams do not author Dags, install providers, or open the Airflow UI as the normal path.

The platform (control plane and Airflow cells) runs on WCNP single-tenant clusters. Each team's steps run in that team's namespace on WCNP multi-tenant clusters. WCNP is the central Kubernetes platform. The design stays portable Kubernetes, because GCP capacity is not always available. Authentication and authorization use Workload Identity, with access managed through AD groups. Databases are a managed offering from another team. Chargeback for a workflow is per workflow. How a shared cell's platform fee is computed from cloud billing is still an open question, separate from the choice in section 4.6.

Today, for the Dataproc Dag, one process does both jobs. Airflow marks the task due and runs the operator, and that same process calls Dataproc and waits. The worker image holds Airflow, the Google provider, plugins, and credentials that belong to that installation. The task instance and the cloud call are the same container. That is simple. It is also why a team namespace that can read those credentials can see more than its own work, and why an Airflow upgrade forces teams to move operator code.

Production is not a small catalog. There are thousands of Dags, a wide mix of community operators, and many team-specific operators. Tooling can draft a conversion to YAML. It does not make a custom operator free.

## 2. What we are doing

We split the two jobs that one worker does today.

| | Stays in the Airflow cell | Moves to the team namespace |
|---|---|---|
| Who | Platform | Platform programs, on capacity the team owns |
| What | When it runs, in what order, task-instance state, retries, "this attempt is waiting" | Create the cluster, submit Spark, delete the cluster, and the same for SQL, HTTP, and every other catalog step |
| What Airflow runs | One courier operator, the same shape for every step. It does not import Dataproc. | No Airflow process. No task instance. No Execution API token. |

A workflow is still a Dag. A step is still a task. One step attempt is still one task-instance try. The cell still creates those objects. The task instance "runs," but what it runs is the courier: post a job ticket, defer, and later mark success or failure.

We do not use Airflow operators as they are. `DataprocCreateClusterOperator`, `DataprocSubmitJobOperator`, and the rest do not run on the cell worker. For each operator the catalog needs, the platform team rewrites that `execute()` behavior as a step program and ships it in the team's namespace, where the step pod runs it. The team never installs the provider and never names the operator. They name a step type such as `dataproc_create`. The program that talks to Dataproc is platform code, available in their namespace, not an Airflow operator loaded in the cell.

"Team code never runs inside an Airflow process" means it does not run in the scheduler, the Dag processor, the triggerer, or the cell worker. Those processes only courier a job and record the result.

"Tokens and keys stay in the platform cluster" means the short-lived token Airflow issues for one task instance, and the keys that sign those tokens, are never placed in the team namespace. Someone who can read pods there cannot use them against the cell database or the Execution API.

A connection name such as `gcp-dataproc` is not an Airflow Connection and it holds no password in the cell. The team records: when a step says this name, use this Workload Identity or Secret in our namespace. The runner builds the form the program already understands, inside the namespace, at the start of the step. Section 4.2.1 says where the name, the pointer, and the secret each live.

## 3. Why we are doing it this way

**One product, a hard execution boundary.** Several Airflow estates should become one offering, with each team's work and credentials kept in that team's namespace. Hiding Airflow is part of that, so a cell upgrade does not force every team to rewrite Dags. The stronger reason is one place to author, run, and watch work, with the same boundary for every team. A later pass will fold in the feature lists from the three current offerings. Those lists may change the catalog. They do not change the split between courier and step program.

**The operator's `execute()` does not come for free.** If the cell worker no longer runs `DataprocCreateClusterOperator`, somebody still has to create the cluster, poll, map errors, and return the cluster name. That somebody is the platform, in a step program. Using the Google client or a provider hook inside that program avoids rewriting HTTP. It does not remove ownership of parameters, namespace auth, waiting, outputs, the image, and upgrades. For each catalog type the platform promises, that maintenance is real. What Airflow still owns, and what we do not rebuild, is the scheduler, the graph, task-instance state, retries, and the defer wait.

**About 200 such programs cannot live in one image.** A single image that imports every client is large, slow to roll, and couples unrelated fixes. Programs are grouped into pack images by dependency set (on the order of 15 to 30 images, not 200 and not 1).

Where an option is set aside later in this note, the reason is that boundary: team work and cell credentials do not share a process. Existing Airflow installs are expected to move forward as well. Migration of custom operators is heavy. Tooling is owned by the platform. Sign-off is owned by the team.

## 4. How we intend to do it

Read this section in order. A team is onboarded once. They publish a workflow. The cell stores a stub and a JSON plan. Section 4.2.1 says what a connection name in that plan points at. At midnight the cell couriers each step. The step program runs in the team namespace. Section 4.6 is the open choice of how that program gets started.

### 4.1 Onboarding, once per team

**WCNP.** Creates the namespace on a multi-tenant cluster, with quota and network policy. Binds the Workload Identity the step programs may use. What else WCNP grants depends on section 4.6.

**Platform.** Creates the team in the control plane. Maps AD groups to author, viewer, and admin. Records which cell holds the team's Dags and which namespace runs steps. The team does not choose a cell per workflow. Registers the namespace with the gateway. Does not edit the Airflow install for each new team.

**Team.** Confirms the namespace and identities. Creates connection names in the product. Writes or reviews YAML. A person approves the publish. A model, a linter, or tests may draft or check the spec. None of them publish alone. The team watches runs and logs in the product UI and owns the pods' capacity and cost.

If the namespace can also run unrelated apps, steps can be starved. If WCNP cannot reserve it for this platform, say so in the shared-responsibility statement: a busy namespace delays steps, and that delay is capacity, not a scheduler failure.

### 4.2 What the team writes, and what the cell loads

The team submits YAML. The platform stores it and generates two files into the cell's Dag bundle. The cell never reads the YAML. Teams do not edit the generated files.

```yaml
steps:
  - id: wait_for_sales_load
    type: wait
    for:
      workflow: retail-analytics/nightly-sales-report
      run: same-date
      state: succeeded
    timeout: 6h
  - id: create_cluster
    type: dataproc_create
    after: [wait_for_sales_load]
    connection: gcp-dataproc
  - id: prepare_config
    type: sql
    after: [wait_for_sales_load]
    connection: sales-warehouse
  - id: submit_spark
    type: spark
    after: [create_cluster, prepare_config]
    connection: gcp-dataproc
  - id: delete_cluster
    type: dataproc_delete
    after: [submit_spark]
    connection: gcp-dataproc
```

The stub is the same bytes for every workflow. It is the only Python Airflow imports.

```python
# teams/data-platform/nightly-dataproc-spark/dag.py
from oaas_engine import build_dag

dag = build_dag(__file__)
```

`build_dag` reads the JSON next to the stub and builds one courier task per entry. A new publish changes the JSON. The stub file does not change, so the platform forces one re-parse at publish time. After that, midnight uses the serialized Dag already in the cell database. That wait is publish time. Midnight does not parse the file again.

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

`wait_for_sales_load` is a normal task in this cell's plan. `cell_id: cell-b` is the other installation. This cell never opens cell B's database.

### 4.2.1 Connections

A connection is a name the team creates in the product. The credential stays in the team namespace.

The platform record holds the name, the type, the address, and a pointer to a Workload Identity or a Kubernetes Secret name. The address is a project and a region, or a host and a database. The record does not hold the password or the key. The cell and the courier ticket carry the name and that pointer only.

The workflow YAML and the JSON plan carry the name only. `submit_spark` says `connection: gcp-dataproc`. The SQL step says `sales-warehouse`.

The cell's Airflow database stores no team connection. On a shared cell, a connection stored there could be read by any task in that cell. Connections Airflow itself keeps are platform-only, such as the runner gateway.

Publish checks that a workflow names only connections that belong to its own team.

**One Dataproc connection.** Team `data-platform`, namespace `data-platform`, workflow `nightly-dataproc-spark`, connection `gcp-dataproc`.

The product record:

```yaml
name: gcp-dataproc
type: google_dataproc
project: retail-analytics-prod
region: asia-south1
identity:
  kind: workload_identity
  namespace: data-platform
  service_account: dataproc-runner
```

The ServiceAccount is already in that namespace:

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: dataproc-runner
  namespace: data-platform
  annotations:
    iam.gke.io/gcp-service-account: dataproc-runner@retail-analytics-prod.iam.gserviceaccount.com
```

That Google account may create clusters, submit jobs, and delete clusters in `retail-analytics-prod`.

The workflow step names the connection and nothing else about the credential:

```yaml
- id: submit_spark
  type: spark
  after: [create_cluster, prepare_config]
  connection: gcp-dataproc
```

At midnight the courier posts this ticket. The connection object is the name and the pointer: type, project, region, and service account. There is no key in the ticket.

```json
{
  "team": "data-platform",
  "namespace": "data-platform",
  "workflow": "nightly-dataproc-spark",
  "run_id": "scheduled__2026-12-06T00:00:00+05:30",
  "step": "submit_spark",
  "step_type": "spark",
  "connection": {
    "name": "gcp-dataproc",
    "type": "google_dataproc",
    "project": "retail-analytics-prod",
    "region": "asia-south1",
    "service_account": "dataproc-runner"
  },
  "params": {
    "cluster": "nightly-sales",
    "job": "sales-rollup"
  }
}
```

**How the step program uses the connection.** The program's format does not change. The platform builds the format the program already understands, inside the namespace, at the start of the step. The product record stays the name, the type, the address, and the pointer. The cell never stores an Airflow connection row.

Dataproc has no connection URI. The program uses the pod identity, Application Default Credentials. The platform creates or checks `dataproc-runner` and the Workload Identity annotation, and starts the pod as that account. The ticket supplies project `retail-analytics-prod` and region `asia-south1`. Rotating the Google binding does not change the program.

Password connections such as `sales-warehouse` use a variable the catalog SQL program already reads: `AIRFLOW_CONN_SALES_WAREHOUSE`, the shape `SQLExecuteQueryOperator`'s hook already uses. The runner, inside the namespace, reads the host and the database from the product record and the password from the named Secret, when that name is on the team's namespace allow-list. It sets that one environment variable and starts the program. The program does not call the cell, and it does not know the Secret name. It cannot see another team's secrets.

The format change is the platform's job, once per step start, in the namespace. A new connector shape is absorbed in the runner's translator, not in every workflow.

**Who creates the Kubernetes service account.** This choice is open. It is separate from who starts the pod (section 4.6).

The platform creates the account during onboarding, if WCNP grants a narrow create-and-annotate right in each served namespace. That right is smaller than create-pod. The Google identity is outside the namespace. A cloud admin or WCNP must create `dataproc-runner@retail-analytics-prod.iam.gserviceaccount.com` and grant Dataproc on the project. The platform can request that account and record the name. It cannot mint the Google identity from the namespace grant alone.

The team, or the namespace template, creates the account. The platform needs no extra right. The team names the account on the connection. A missing binding shows up as a failed step.

**Who owns the accounts.** The team owns both.

The Kubernetes ServiceAccount `dataproc-runner` lives in namespace `data-platform`, which the team owns. The platform may create that object during onboarding. The team can see it, rotate it, or remove it.

The Google account `dataproc-runner@retail-analytics-prod.iam.gserviceaccount.com` lives in the team's project. The team's cloud admin, or WCNP acting for them, creates it and grants Dataproc. The platform records the name.

The platform owns the step program that runs as that account. It does not own the account.

### 4.3 How to read the edges

**Serial.** `delete_cluster` lists only `submit_spark`. It stays queued until that task succeeds. Same as `task_b >> task_c` today.

**Parallel, then join.** `create_cluster` and `prepare_config` share the same single upstream, the wait. When the wait succeeds, both become ready together. Two couriers run. Two step programs can run at the same time, from different pack images. `submit_spark` lists both, so it waits for both. That is a fan-out and a join.

**Another Dag, including one in a different cell.** Airflow can wait for another Dag only inside one installation. Cells do not share a database, so this wait does not use `TriggerDagRunOperator` or an external task sensor. The courier asks the control plane whether `retail-analytics__nightly-sales-report` has a successful run for the same date, then defers. When that run finishes, cell B reports the outcome to the control plane, which already keeps every team's run history. The downstream team sees status and who to contact. They do not see the other team's logs. If the upstream run failed, the wait stays open until its timeout. If the control plane is briefly down, the event waits and the downstream step starts late. Scheduled work that does not depend on another team does not stop.

A workflow can also start because another one succeeded, with no waiting step. The control plane starts it on its own cell. The new run id is derived from the run that caused it, so a repeated event does not start a second run. Moving a team to another cell does not change who waits on whom.

### 4.4 One midnight run

1. The scheduler creates a Dag run and a task instance per JSON task. `wait_for_sales_load` is first.
2. A cell worker runs the courier for that wait, asks the control plane, and defers. No step pod starts yet.
3. When the other cell's Dag has succeeded, the wait is marked success. `create_cluster` and `prepare_config` are queued together.
4. For `create_cluster`, a cell worker runs the courier, posts a job ticket, and defers. The worker slot is free within seconds. A triggerer remembers the ticket.
5. The Dataproc program runs in the team namespace from the Dataproc pack image (section 4.6 is how that pod is started). It uses Workload Identity, waits until the cluster exists or fails clearly, and reports to the gateway. It does not talk to the Airflow database.
6. The gateway wakes the triggerer. A worker marks the task instance success or failed. `submit_spark`, then `delete_cluster`, follow the same path. `prepare_config` uses the warehouse pack in parallel with cluster create.

While Spark runs for an hour, no cell worker is held for that hour. The cell only stores that the task is deferred on that ticket. Holding a worker for the whole wait would pin a scarce cell slot. Defer is the shape this option uses.

The step pod is not an Airflow worker and it does not execute the task instance. The task instance is the courier in the cell. The pod is the Dataproc call.

### 4.5 Who writes the program, and where it lives

| Kind | Who writes it | Where it is deployed |
|---|---|---|
| Catalog built-in (`dataproc_create`, `sql`, `http`, …) | Platform team | A pack image, run in the team namespace, one pod per attempt |
| Code or container step | The team, as a script or their own image | A short-lived pod in the same namespace |

A custom operator does not move across as a class on the worker. A common one becomes a catalog type the platform agrees to own, or a code or container step the team owns. Putting a full Airflow worker and cell credentials into a shared multi-tenant namespace does not: one team could then read another team's tasks.

- A catalog row maps `step_type` to image and command. Teams do not pick the image.
- `dataproc_create` runs from `steps-dataproc` and exits when it reports. A Dataproc fix rolls that image, not the cell and not the SQL pack.
- Short programs could later run inside a small process. Dataproc and Spark should not, because they wait.

### 4.6 Who starts the pod

This choice is open. Both options use the same ticket, the same JSON, and the same pack images. A team can move from one to the other without rewriting YAML. Review asked for the platform to be able to create pods, because Workload Identity across namespaces is a pattern already used. That does not close the choice. Each option has a performance cost, and each cost has a specific fix.

**Option A. The platform creates the step pod.** When the ticket is ready, a platform component uses Workload Identity to create a pod in the team namespace. This matches a central API that already creates pods in another namespace.

| | |
|---|---|
| Pros | The step starts when the schedule fires. Nothing in the namespace has to be awake and polling. No extra Deployment to keep healthy per team. The platform can see the pod if the start fails. |
| Cons | The platform holds a credential that can create pods in every team namespace it serves. A compromised cell can reach those namespaces. The platform must reach each cluster's API, which fails across some networks and during GCP capacity trouble. Every step pays a pod start, including a short SQL or HTTP call, unless something else is added. The cell must not sit and watch every pod. |
| Performance | Start latency is pod-create time plus image pull if the node is cold: often tens of seconds, sometimes more. It is not the courier, which returns in seconds. At many teams and many short steps, the expensive part is Kubernetes API calls and image pulls, not Airflow scheduling. Watching every pod from the cell would pin triggerers and load every cluster's API. |
| What removes the disadvantage | Grant a narrow identity per namespace: create, watch, and delete pods, and nothing else. Admission policy limits which images and service accounts that identity may use. Do not watch the pod from the cell. The pod reports to the gateway, and the courier stays deferred, same as option B. Keep pack images pre-pulled on the node pool. For short built-ins, allow a small helper already in the namespace so push creates a pod only for work that waits (Dataproc, Spark). Rotate the create-pod identity. If a cluster API is unreachable, the task stays queued with a visible timeout, not a silent skip. |

**Option B. A runner in the namespace pulls.** A long-lived platform Deployment in the team namespace long-polls the gateway and starts the pack pod, or runs a short program in-process.

| | |
|---|---|
| Pros | The platform holds no right to create pods and no credential for the team cluster. A call only goes out from the namespace to one platform address. Short built-ins can run inside the runner with no new pod. Each team only affects its own runner. |
| Cons | Something must be installed and upgraded in every namespace. If the runner is down, the schedule still fires and the task sits queued. A slow poll (every few minutes) delays every step. The platform cannot look inside the cluster when a start fails. The team, or WCNP, must keep that Deployment in the namespace template. |
| Performance | A long-poll or stream adds about a second on top of the courier, not minutes. A naive timer poll adds the whole timer. In-process SQL or HTTP avoids pod start, so those steps are faster than option A. Dataproc and Spark still pay a pod start, same as option A. One runner that is too small becomes a queue inside the namespace even when the cell is idle. |
| What removes the disadvantage | Long-poll or stream, not a timer. Two replicas, a heartbeat, and an alert when no runner is connected. A visible timeout on the task so "never started" becomes a failed attempt with an owner, not a mystery. Put the runner in the WCNP namespace template so it arrives with the namespace and rolls with one image. Size the runner for the team's concurrency cap, and let it start pack pods for long steps rather than doing Dataproc inside the runner process. Pre-pull pack images. |

Neither option puts an Airflow worker image, a task token, or a cell signing key in the namespace. That line is not one of the two choices. It is the rule both have to keep.

## 5. What to take away

- Airflow still decides when the Dag runs, in what order, and whether the attempt succeeded.
- The task instance in the cell is a courier. It does not call Dataproc. The platform rewrites the operators it needs as step programs in the team namespace.
- Those programs ship as pack images, because one image cannot hold the catalog.
- Teams bring YAML and a connection name. The credential stays in the namespace and is used with Workload Identity.
- Serial, parallel, and join are `upstream` lists in the JSON. A wait on a Dag in another cell is a task in this cell's JSON. The control plane answers it.
- Who starts the pod is open. Option A starts sooner and needs a narrow create-pod right plus a way to avoid a pod for every short step. Option B needs no such right and needs a healthy runner, a long-poll, and an alert. Both can be made fast. Neither is free.

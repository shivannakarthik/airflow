# Apache Airflow OSS Contribution Packet — `DataprocDeleteClusterOperator` Idempotency Gaps

## How to use this document

This is a **self-contained handoff packet**. It was produced while investigating
Walmart-internal ticket `GDAPFNBDCM-99011` against the internal `bfdms-dpaas`
repo, but everything below has been **genericized for a public Apache Airflow
contribution** — no internal ticket numbers, cluster names, file paths, or CHG
numbers should appear in anything you actually post to GitHub. Do not link back
to the internal design doc (`docs/GDAPFNBDCM-99011-delete-cluster-design.md`)
from the public issue/PR.

Goal: raise **2 GitHub issues** and **2 corresponding PRs** against
`apache/airflow` (the `google` provider package). Each of the two sections
below (Contribution 1, Contribution 2) contains everything needed for one
issue + one PR: problem statement, a concrete example, why it matters, what
happens if it's left unaddressed, the proposed fix, backward-compatibility
analysis, and ready-to-paste issue/PR text with a code diff.

**Before submitting, whoever picks this up should:**
1. Re-fetch the current `airflow/providers/google/cloud/operators/dataproc.py`
   from `apache/airflow` `main` and diff it against the reconstructed snippets
   below — this packet was built from a manual code review during the original
   session, not a live fetch at hand-off time, so line numbers/exact structure
   may have shifted.
2. Search `apache/airflow` issues and PRs (open and closed) for prior art on
   both topics before opening anything new — a check was done during the
   original review with no hits, but time has passed.
3. Follow `apache/airflow`'s `CONTRIBUTING.md`: pre-commit hooks, required
   unit tests, a changelog/newsfragment entry if the project still requires
   one, and docstring conventions (`versionadded::` directives, Google-style
   docstrings).
4. Genericize any remaining internal-sounding details — this packet has
   already had that pass applied, but double-check.

---

## Target

- **Repo:** https://github.com/apache/airflow
- **Package:** `apache-airflow-providers-google`
- **Primary file:** `providers/google/src/airflow/providers/google/cloud/operators/dataproc.py`
- **Class:** `DataprocDeleteClusterOperator`
- **Related file (deferrable path):** `providers/google/src/airflow/providers/google/cloud/triggers/dataproc.py` — `DataprocDeleteClusterTrigger`

## Background — current behavior (as reviewed)

`DataprocDeleteClusterOperator.execute()` follows this structure (reconstructed
from review — **verify against current upstream source before drafting the
final diff**):

```python
def execute(self, context: Context) -> None:
    hook = DataprocHook(gcp_conn_id=self.gcp_conn_id, impersonation_chain=self.impersonation_chain)
    self.log.info("Deleting cluster: %s", self.cluster_name)
    operation = hook.delete_cluster(
        project_id=self.project_id,
        region=self.region,
        cluster_name=self.cluster_name,
        cluster_uuid=self.cluster_uuid,
        request_id=self.request_id,
        retry=self.retry,
        timeout=self.timeout,
        metadata=self.metadata,
    )
    if not self.deferrable:
        try:
            hook.wait_for_operation(timeout=self.timeout, result_retry=self.retry, operation=operation)
            self.log.info("Cluster deleted.")
        except NotFound:
            self.log.info("Cluster %s not found in region %s. Assuming already deleted.",
                           self.cluster_name, self.region)
        except Exception as e:
            raise AirflowException(str(e))
    else:
        end_time: float = time.time() + self.timeout
        self.defer(
            trigger=DataprocDeleteClusterTrigger(
                gcp_conn_id=self.gcp_conn_id,
                project_id=self.project_id,
                region=self.region,
                cluster_name=self.cluster_name,
                request_id=self.request_id,
                retry=self.retry,
                timeout=self.timeout,
                metadata=self.metadata,
                impersonation_chain=self.impersonation_chain,
                end_time=end_time,
            ),
            method_name="execute_complete",
        )
```

Two independent gaps exist in this method, addressed by the two contributions below.

---

## Contribution 1 — Preserve original exception identity instead of flattening it

### Precise problem statement
When `hook.wait_for_operation()` raises anything other than `NotFound`, `execute()`
converts it via `raise AirflowException(str(e))` — a bare string message, with the
original exception's **type** discarded as far as any `isinstance()` check downstream
is concerned. Python's implicit exception chaining (PEP 3134) still attaches the
original exception object to `airflow_exception.__context__`, but that is:
- **not a documented, stable public API** for this operator — it's a side effect
  of how Python's `raise` statement inside an `except` block happens to work;
- **fragile** — it silently stops working the moment anyone adds
  `raise AirflowException(str(e)) from None` (a very common "clean up my traceback"
  edit), or if the exception is ever constructed outside an active `except` block;
- **not discoverable** — a reader/consumer has no way to know this chaining
  exists without reading CPython's exception semantics documentation, since
  nothing in `DataprocDeleteClusterOperator`'s docstring or type hints mentions it.

### Example
```
1. hook.delete_cluster() + wait_for_operation() raises:
   google.api_core.exceptions.FailedPrecondition(
       "400 Cannot delete cluster 'my-cluster' while it has other pending delete operations")

2. execute()'s `except Exception as e: raise AirflowException(str(e))` fires.
   -> The caller (Airflow's task runner, or any code that catches this
      operator's exception) now only ever sees:
      AirflowException("400 Cannot delete cluster 'my-cluster' while it has "
                        "other pending delete operations")

3. Any downstream consumer that wants to react differently depending on the
   real cause — e.g. "retry automatically on quota errors (ResourceExhausted),
   but not on a conflicting-operation error (FailedPrecondition)", or the
   idempotency handling proposed in Contribution 2 below — has exactly two
   options today:
     a) String-match the exception message (explicitly discouraged for GCP
        API errors, since message text is not a stable contract across
        google-api-core / googleapis client library versions), or
     b) Reach into `airflow_exception.__context__` and hope it's populated —
        an implementation detail of Python's exception system, not a
        documented feature of this operator.
```

### Why this matters
- Message-string-matching against GCP API errors is precisely the anti-pattern
  Airflow's own provider-development guidance steers contributors away from —
  wording is not version-stable.
- This gap blocks clean implementation of **any** downstream logic that needs
  to distinguish delete-failure causes, including Contribution 2 below, which
  currently has no better option than to also lean on `__context__` chaining.

### What happens if this is not addressed
- Every downstream user/subclass author who needs to distinguish delete
  failure causes is forced into fragile string-matching, or into relying on
  an undocumented Python implementation detail that can silently break with
  an unrelated, well-intentioned future edit (e.g., someone "cleans up" the
  traceback with `from None`).
- Contribution 2 (and any similar future idempotency work from any other
  contributor) inherits this same fragility rather than building on a
  documented, intentional exception-chaining contract.

### Proposed fix
Minimal, fully backward-compatible — use **explicit** exception chaining:
```python
except Exception as e:
    raise AirflowException(str(e)) from e
```
This does not change today's runtime behavior for existing consumers (the
exception was already implicitly chained via `__context__`); it makes that
chaining an intentional, documented part of the code, and additionally
populates `__cause__` — the more idiomatic, discoverable attribute for
"this exception was directly caused by that one" — which today is left unset.

### Backward compatibility
Fully additive. `AirflowException`'s message and type are unchanged for every
existing consumer; only the exception-chaining metadata becomes explicit
(`__cause__` populated) instead of purely implicit (`__context__` only).

### GitHub Issue #1 — ready to paste

**Title:** `DataprocDeleteClusterOperator discards original exception identity on non-NotFound failures`

**Body:**
```markdown
### Apache Airflow version
main (also present in released versions — reproduced against providers/google's
`DataprocDeleteClusterOperator.execute()`)

### What happened
When `DataprocDeleteClusterOperator.execute()` catches any exception other than
`google.api_core.exceptions.NotFound` during the non-deferrable delete-and-wait
path, it re-raises via:

```python
except Exception as e:
    raise AirflowException(str(e))
```

This discards the original exception's type entirely as far as `isinstance()`
is concerned — only a flattened string message survives on the raised
`AirflowException`. The original exception object is still reachable via
Python's implicit exception chaining (`airflow_exception.__context__`, per
PEP 3134), but this is an undocumented side effect, not a supported API, and
it silently breaks if the `raise` statement is ever changed to
`raise AirflowException(str(e)) from None`.

### What you think should happen instead
Use explicit exception chaining (`raise AirflowException(str(e)) from e`) so
that:
- The original exception remains recoverable via the documented, idiomatic
  `__cause__` attribute, not just the implicit `__context__` side effect.
- The chaining behavior becomes an intentional part of the code rather than
  an accident of how the `raise` statement happens to be written.

This is a small, backward-compatible hygiene fix that also unblocks cleaner
downstream error-handling for subclasses/consumers that need to distinguish
delete-failure causes (see a related, larger proposal: #<link Issue 2 here
once filed>).

### How to reproduce
1. Configure a `DataprocDeleteClusterOperator` targeting a cluster.
2. Cause `hook.wait_for_operation()` to raise any non-`NotFound` exception
   (e.g. mock `hook.wait_for_operation` to raise
   `google.api_core.exceptions.FailedPrecondition("...")`).
3. Observe that `type(airflow_exception.__cause__)` is `None`, and the only
   way to recover the original exception type is via `__context__`.

### Operating System
N/A (library-level issue)

### Versions of Apache Airflow Providers
apache-airflow-providers-google (current main)

### Deployment
Other

### Deployment details
N/A

### Anything else
Companion PR will be submitted alongside this issue.
```

### PR #1 — ready to paste

**Title:** `Preserve exception chaining in DataprocDeleteClusterOperator.execute()`

**Description:**
```markdown
### Related issue
Closes #<Issue 1 number>

### What
`DataprocDeleteClusterOperator.execute()`'s non-deferrable delete path
currently does:

```python
except Exception as e:
    raise AirflowException(str(e))
```

This PR changes it to:

```python
except Exception as e:
    raise AirflowException(str(e)) from e
```

### Why
The original exception's type is currently only recoverable via Python's
implicit `__context__` chaining — an undocumented side effect, not a stable
API, and one that silently breaks if a future edit adds `from None`. Explicit
chaining (`from e`) makes this an intentional, documented contract
(`__cause__`) instead of relying on incidental behavior.

### Backward compatibility
No behavior change for existing consumers. `AirflowException`'s type and
message are identical; only the (previously-unset) `__cause__` attribute is
now populated, and `__context__` continues to be populated exactly as before
(Python sets both `__context__` and `__cause__` when `from e` is used).

### Testing
- Existing unit tests for `DataprocDeleteClusterOperator.execute()` continue
  to pass unchanged (message/type of the raised exception is unchanged).
- New unit test added: mock `hook.wait_for_operation` to raise a distinctive
  exception (e.g. `FailedPrecondition("boom")`), assert
  `pytest.raises(AirflowException)` and that `excinfo.value.__cause__` is the
  original exception instance.
```

**Files changed:**
- `providers/google/src/airflow/providers/google/cloud/operators/dataproc.py`

**Diff (illustrative — confirm exact current line numbers before submitting):**
```diff
             except NotFound:
                 self.log.info(
                     "Cluster %s not found in region %s. Assuming already deleted.",
                     self.cluster_name,
                     self.region,
                 )
             except Exception as e:
-                raise AirflowException(str(e))
+                raise AirflowException(str(e)) from e
```

**Suggested test location:** `providers/google/tests/.../cloud/operators/test_dataproc.py`, in the `DataprocDeleteClusterOperator` test class, alongside existing `execute()` coverage.

---

## Contribution 2 — Opt-in tolerance for concurrent-delete races

### Precise problem statement
`DataprocDeleteClusterOperator` has no built-in way to distinguish "another
operation is already independently converging this cluster toward the desired
end state (deleted)" from "a genuine, actionable failure." Both currently
surface identically: a bare `AirflowException` from the generic
`except Exception` branch, whenever the underlying GCP call raises
`google.api_core.exceptions.FailedPrecondition` — the error Dataproc's API
returns when a cluster already has another operation (create/update/delete)
in flight, since only one such operation is allowed per cluster at a time.

Any user whose infrastructure has more than one thing capable of deleting or
modifying a cluster — which includes **every** user who enables Dataproc's own,
first-party `lifecycle_config.idle_delete_ttl` scheduled-deletion feature
(https://cloud.google.com/dataproc/docs/concepts/configuring-clusters/scheduled-deletion)
and also schedules an Airflow `delete_cluster` task on the same cluster — has no
supported way to make the delete idempotent against this race without
subclassing the operator and reimplementing its delete-and-wait logic from
scratch.

### Example (generic — reproducible by any Airflow + Dataproc user)
```
T+0     Cluster's own lifecycle_config.idle_delete_ttl expires. This is a
        standard, opt-in, first-party Dataproc feature — not custom
        infrastructure — and GCP itself calls DeleteCluster on the cluster.
        Cluster state transitions to DELETING.

T+X     A scheduled DataprocDeleteClusterOperator task runs (delayed for any
        reason at all: scheduler backlog, a retry after an unrelated earlier
        failure, a manually re-triggered task, DAG catch-up, etc.) and calls
        DeleteCluster itself.

        -> GCP rejects the second call:
           FailedPrecondition (400): "Cannot delete cluster 'my-cluster'
           while it has other pending delete operations"
        -> execute()'s `except Exception as e: raise AirflowException(str(e))`
           catches this.
        -> Task FAILS — even though the cluster is already being deleted by
           GCP's own auto-delete feature, and the task's actual goal ("this
           cluster should not exist") is already being achieved.
```
This is not an edge case specific to any one organization's infrastructure —
`idle_delete_ttl` ships with the Dataproc API itself, publicly documented, and
any Airflow user who both (a) enables it for cost control and (b) also
schedules a cleanup `delete_cluster` task — a very ordinary pattern for
ephemeral-cluster DAGs — is exposed to this exact race.

### Why this matters
- Two independent, both first-party mechanisms (Dataproc's own idle-TTL
  auto-delete, and Airflow's scheduled task) can legitimately target the same
  cluster; nothing in the public API prevents this overlap by design — it is
  an expected consequence of combining two supported features.
- The operator's current behavior actively penalizes users for using a
  Dataproc cost-control feature (`idle_delete_ttl`) alongside standard Airflow
  scheduling.

### What happens if this is not addressed
Every user who hits this combination is left with three unappealing choices:
1. Tolerate spurious task failures and manual re-runs indefinitely.
2. Subclass `DataprocDeleteClusterOperator` and reimplement its delete/wait
   logic just to add exception tolerance — duplicating and diverging from the
   upstream implementation over time, and inheriting Contribution 1's
   `__context__`-chaining fragility to even recover the real exception type.
3. Disable `idle_delete_ttl` entirely, giving up a legitimate, supported
   cost-control feature purely to avoid an operator-level conflict that has
   nothing to do with the feature itself.

### Proposed fix
A new **opt-in** constructor parameter, default `False` (zero behavior change
unless explicitly enabled):

```python
treat_concurrent_delete_as_success: bool = False
```

When `True`, on catching `FailedPrecondition` specifically, re-verify the
cluster's actual current state via a fresh `GetCluster` call and branch three
ways — rather than blanket-swallowing the exception, which would risk masking
genuine conflicts (see "Rejected alternative" below):

```python
# Only recognized when treat_concurrent_delete_as_success=True.
# Cluster states where another operation is verifiably still in-flight —
# an immediate delete retry would almost certainly bounce off
# FailedPrecondition again.
_TRANSITIONAL_STATES = frozenset({
    ClusterStatus.State.CREATING,
    ClusterStatus.State.DELETING,
    ClusterStatus.State.UPDATING,
    ClusterStatus.State.STOPPING,
    ClusterStatus.State.STARTING,
    ClusterStatus.State.REPAIRING,
})

# Cluster states where nothing is currently contesting the resource —
# retrying delete here is identical to what a fresh, first-attempt
# invocation would do.
_STABLE_STATES = frozenset({
    ClusterStatus.State.RUNNING,
    ClusterStatus.State.ERROR,
    ClusterStatus.State.STOPPED,
})

def _handle_possible_concurrent_delete(self, hook: DataprocHook, airflow_exception: AirflowException) -> None:
    # Safety valve (not a branch): only engage this logic for the one
    # conflict we understand. Anything else, fail loud exactly as today.
    original = airflow_exception.__cause__ or airflow_exception.__context__
    if not isinstance(original, FailedPrecondition):
        raise airflow_exception

    self.log.warning(
        "delete_cluster for %s hit FailedPrecondition (likely a concurrent "
        "operation, e.g. a scheduled idle_delete_ttl deletion): %s. "
        "Re-checking cluster state before deciding.",
        self.cluster_name, original,
    )
    time_left = self.timeout
    for time_to_sleep in exponential_sleep_generator(initial=10, maximum=30):
        try:
            state = hook.get_cluster(
                project_id=self.project_id, region=self.region,
                cluster_name=self.cluster_name, retry=self.retry,
                timeout=self.timeout, metadata=self.metadata,
            ).status.state
        except NotFound:
            # Branch A: already converging — the cluster is gone. Success.
            self.log.warning("Cluster %s no longer exists. Treating task as successful.", self.cluster_name)
            return

        if state in self._STABLE_STATES:
            # Branch B: stable and actionable — nothing is contesting the
            # cluster anymore. Retry delete directly, once.
            self.log.warning("Cluster %s is %s with no operation in flight; retrying delete directly.",
                              self.cluster_name, state.name)
            operation = hook.delete_cluster(
                project_id=self.project_id, region=self.region,
                cluster_name=self.cluster_name, cluster_uuid=self.cluster_uuid,
                request_id=self.request_id, retry=self.retry,
                timeout=self.timeout, metadata=self.metadata,
            )
            hook.wait_for_operation(timeout=self.timeout, result_retry=self.retry, operation=operation)
            return  # single retry — a second failure propagates normally, uncaught

        if state in self._TRANSITIONAL_STATES:
            # Branch C (still blocked): another operation is verifiably
            # still in-flight. Wait, bounded by self.timeout, then re-check.
            if time_left < 0:
                raise airflow_exception
            self.log.info("Cluster %s still %s; waiting for it to settle.", self.cluster_name, state.name)
            time.sleep(time_to_sleep)
            time_left -= time_to_sleep
            continue

        # Branch C (unrecognized): a state we don't classify — don't guess.
        raise airflow_exception

    raise airflow_exception  # Branch C (loop exhausted)
```

Wired into `execute()`:
```python
except Exception as e:
    if self.treat_concurrent_delete_as_success:
        return self._handle_possible_concurrent_delete(hook, AirflowException(str(e)) from e)  # relies on Contribution 1
    raise AirflowException(str(e)) from e
```

**Rejected alternative considered:** blanket-catch `FailedPrecondition` and
unconditionally treat it as success, with no re-check. Rejected because
`FailedPrecondition` only indicates "something else currently holds this
resource" — not *why*. It could equally mean a legitimate, unrelated
in-progress operation (e.g., another DAG run's update, a manual operation)
rather than a benign auto-delete. Blindly swallowing it risks marking the
task successful while the cluster is still alive — worse than today's loud
failure, since nothing would alert anyone. The re-verify-then-branch design
above is the one actually proposed.

### Backward compatibility
- Default `False` → **zero** behavior change for every existing consumer of
  this operator.
- This is the correct conservative default: OSS's current "fail loud on
  anything but bare `NotFound`" posture remains the default for a community
  operator serving orgs with very different cluster lifecycle policies — the
  new tolerance is strictly opt-in.
- Depends on Contribution 1 for a clean way to recover the original exception
  (`__cause__`) rather than relying on `__context__`.

### GitHub Issue #2 — ready to paste

**Title:** `DataprocDeleteClusterOperator has no way to tolerate a concurrent delete race (e.g. idle_delete_ttl)`

**Body:**
```markdown
### Description
`DataprocDeleteClusterOperator` fails the task whenever Dataproc's `DeleteCluster`
API returns `FailedPrecondition` because another operation is already in
flight on the same cluster — even when that other operation is Dataproc's own,
first-party `lifecycle_config.idle_delete_ttl` scheduled-deletion feature
(https://cloud.google.com/dataproc/docs/concepts/configuring-clusters/scheduled-deletion)
already converging the cluster to the exact end state the task wants.

### Use case / motivation
Any user who both (a) enables `idle_delete_ttl` on a cluster for cost control,
and (b) schedules a `DataprocDeleteClusterOperator` cleanup task on that same
cluster — a very ordinary ephemeral-cluster DAG pattern — is exposed to a race
where GCP's own auto-delete and Airflow's scheduled delete can both target the
cluster. Whichever one loses the race gets `FailedPrecondition`, and today
that always fails the Airflow task, even though the cluster is already being
deleted.

### Example
```
T+0   idle_delete_ttl expires -> GCP calls DeleteCluster -> cluster state: DELETING
T+X   Airflow's delete_cluster task runs (delayed for any reason) -> calls
      DeleteCluster -> FailedPrecondition("... other pending delete operations")
      -> AirflowException -> task FAILS, despite the cluster already being deleted.
```

### Describe the solution you'd like
An opt-in constructor parameter (e.g. `treat_concurrent_delete_as_success:
bool = False`) that, when enabled, re-verifies the cluster's actual state via
a fresh `GetCluster` call on `FailedPrecondition`, and only treats the task as
successful if that independent check confirms the cluster is genuinely
converging toward deletion (`DELETING`→gone, or already gone) — retrying the
delete directly if the cluster is in a stable state with nothing contesting
it (`RUNNING`/`ERROR`/`STOPPED`), and continuing to fail loud if a conflicting
operation is still genuinely in flight or the state is unrecognized. Default
`False` preserves all existing behavior.

A full proposed implementation is included in the companion PR.

### Describe alternatives you've considered
Blanket-catching `FailedPrecondition` and always treating it as success was
considered and rejected — it can't distinguish a benign auto-delete race from
a genuine conflicting operation (e.g. another DAG run mid-update on the same
cluster), and would risk silently marking a delete task successful while the
cluster is still alive.

### Are you willing to submit a PR?
Yes — see companion PR.
```

### PR #2 — ready to paste

**Title:** `Add opt-in tolerance for concurrent-delete races in DataprocDeleteClusterOperator`

**Description:**
```markdown
### Related issue
Closes #<Issue 2 number>
Builds on #<Issue 1 / PR 1 number> (exception chaining)

### What
Adds a new, opt-in constructor parameter to `DataprocDeleteClusterOperator`:

```python
treat_concurrent_delete_as_success: bool = False
```

When `True`, on catching `FailedPrecondition` from the delete call, the
operator re-verifies the cluster's actual state via `GetCluster` before
deciding what to do, rather than either (a) always failing (today's only
behavior) or (b) blindly treating the error as success:

- Cluster gone (`NotFound`) → treat as success.
- Cluster in a stable state with nothing contesting it (`RUNNING`, `ERROR`,
  `STOPPED`) → retry the delete directly, once.
- Cluster still in a transitional state where another operation is verifiably
  in flight (`CREATING`, `DELETING`, `UPDATING`, `STOPPING`, `STARTING`,
  `REPAIRING`) → wait, bounded by the operator's existing `timeout`, then
  re-classify.
- Anything unrecognized, or still unresolved after the timeout budget →
  re-raise the original exception, exactly as today.

### Why
See linked issue — `idle_delete_ttl` (a first-party Dataproc feature) racing
a scheduled Airflow delete is a routine, reproducible scenario for any user
combining both features, and today's only outcome is a hard task failure with
no supported opt-out.

### Backward compatibility
Default `False` → zero behavior change for all existing users. The new
parameter and code path are entirely inert unless explicitly enabled.

### Testing
- New unit tests covering all four outcomes: `NotFound` (success),
  `RUNNING`/`ERROR`/`STOPPED` (retry-success and retry-failure-propagates),
  `DELETING`/`CREATING`/etc. resolving within timeout, and timeout exhaustion
  (re-raise).
- Existing tests for the `treat_concurrent_delete_as_success=False` (default)
  path continue to pass unchanged.

### Docs
Adds a `.. versionadded::` note and parameter documentation to the operator's
docstring, plus a short example in the Dataproc how-to guide if one exists
for this operator.
```

**Files changed:**
- `providers/google/src/airflow/providers/google/cloud/operators/dataproc.py` (new parameter, new private helper, `execute()` wiring)
- `providers/google/tests/.../cloud/operators/test_dataproc.py` (new test cases)
- Provider docs / operator docstring (parameter documentation, `versionadded`)

**Diff:** see the full proposed implementation in "Proposed fix" above — apply
as a new private method plus a small change to the `except Exception` branch
of `execute()`. Confirm exact insertion points against current upstream
source before finalizing the diff.

---

## Appendix — reference material

- GCP `idle_delete_ttl` / scheduled deletion docs: https://cloud.google.com/dataproc/docs/concepts/configuring-clusters/scheduled-deletion
- `google-api-core` exception reference (for `FailedPrecondition`, `NotFound`, etc.): https://googleapis.dev/python/google-api-core/latest/exceptions.html
- Python exception chaining (PEP 3134): https://peps.python.org/pep-3134/
- Target file (verify current path/line numbers before submitting):
  `providers/google/src/airflow/providers/google/cloud/operators/dataproc.py`

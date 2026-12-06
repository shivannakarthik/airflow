// Interactive OaaS "schedule a workflow" journey (stages 0–9).
// Content matches the Cursor canvas "OaaS schedule-a-workflow journey".
(function () {
  'use strict';

  const VIEW_KEY = 'design-site:view';
  const STEP_KEY = 'design-site:journey-step';

  const STUB_EXAMPLE = `# Platform stub (dag.py) — same bytes for every workflow
from airflow import DAG  # dag_discovery_safe_mode
from oaas_engine import build_dag

dag = build_dag(__file__)
`;

  const PLAN_EXAMPLE = `{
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
}`;

  const STAGES = [
    {
      id: 0,
      title: 'Author the plan',
      oaas: 'Workflow YAML (or visual builder → same YAML)',
      airflow: 'Not a Dag file yet — no Airflow Python',
      where: 'Team laptop / Git / OaaS UI',
      who: 'Team (Retail Analytics)',
      detail: [
        'Assumes team onboarding already done (§9.5): namespace, Entra mapping, placement on pooled cell, runner installed.',
        'Team writes oaas/v1 YAML for nightly-sales-report: schedule 02:00, steps extract → transform → notify.',
        'Each step declares a type (sql / git / http) and a named connection (retail_warehouse).',
        'Optional: LLM drafts YAML; a person must approve before publish.',
      ],
      nextHint: 'Publish to the OaaS control plane',
      path: 'Team → Control plane only. Cell and team runner idle.',
    },
    {
      id: 1,
      title: 'Publish to OaaS',
      oaas: 'Control plane validates and stores the workflow',
      airflow: 'Still no Dag in the cell',
      where: 'Control plane (platform cluster)',
      who: 'Platform software',
      detail: [
        'API checks schema, guardrails, team ownership, connection names belong to this team.',
        "YAML lands in the control plane's definition Git (sharded). The cell does not read that YAML repo — Airflow never parses team YAML.",
        'Cell placement is not guessed at publish time: when Retail Analytics was onboarded, the control plane wrote team → cell A into its placement registry (and may later move them). Publishing only looks that mapping up.',
      ],
      nextHint: 'Generate the Dag into the cell',
      path: 'Team → Control plane only. Cell and team runner idle.',
    },
    {
      id: 2,
      title: 'Generate the Dag',
      oaas: 'Deterministic generator + versioned engine adapter',
      airflow: 'Creates / updates a Dag (dag_id) in cell A',
      where: 'Control plane → cell A Dag bundle (GitDagBundle)',
      who: 'Platform',
      detail: [
        'Control plane reads YAML from Definition Git, runs the adapter, and writes two files into Dag bundle Git — teams never commit there.',
        'Example paths: teams/retail-analytics/nightly-sales-report/dag.py (constant stub) + workflow.json (companion plan).',
        'Stub calls build_dag(__file__); oaas-engine reads neighbouring workflow.json and materializes tasks with airflow.sdk.',
        'Engine adapter forces parseDagFile once after publish when only JSON changed (stub mtime does not move). Re-parse is publish-only: the scheduler uses the serialized Dag at 02:00, not a fresh import.',
        'Publish-to-schedulable latency (seconds–low minutes) is unrelated to run latency at schedule time.',
        'Scheduler in cell A now knows the Dag, its timetable, and its tasks.',
      ],
      nextHint: 'Wait for the schedule (or a manual trigger)',
      path: 'Control plane writes Dag bundle → Dag processor parse (publish only) → serialized Dag in DB → Scheduler knows the Dag.',
    },
    {
      id: 3,
      title: 'Schedule fires',
      oaas: 'A workflow run is recorded in the control-plane ledger',
      airflow: 'Scheduler creates a Dag run + task instances',
      where: 'Cell A scheduler + metadata DB; mirrored to OaaS ledger',
      who: 'Airflow scheduler (platform)',
      detail: [
        'At 02:00, scheduler creates DagRun for nightly-sales-report and TaskInstances for each task.',
        'First task (extract) becomes ready / queued for a dispatcher (Celery queue in the cell).',
        'OaaS run page shows the run; team still never opens Airflow UI.',
      ],
      nextHint: 'Dispatcher picks up the ready task',
      path: 'Cell scheduler → metadata DB (DagRun + TaskInstances). OaaS ledger mirrors the run.',
    },
    {
      id: 4,
      title: 'Dispatcher receives the task',
      oaas: 'Platform-only worker acts as courier',
      airflow: 'Airflow worker / Celery worker runs a platform operator task',
      where: 'Cell A (platform cluster) — dispatchers namespace',
      who: 'Platform',
      detail: [
        'Dispatcher holds the short-lived Execution API task token — it never leaves the platform cluster.',
        'It does NOT run SQL or team Python. It posts a job ticket to the runner gateway for team Retail Analytics.',
        'Then it defers (triggerer waits) so the dispatcher is not blocked while the team works.',
      ],
      nextHint: 'Team runner pulls the job',
      path: 'Cell queue → Dispatcher (holds task token) → Runner gateway (job ticket). Dispatcher defers.',
    },
    {
      id: 5,
      title: 'Team runner pulls work',
      oaas: 'Runner gateway hands out the job ticket',
      airflow: 'No Airflow worker in the team namespace',
      where: 'Team namespace retail-analytics-ns (central K8s cluster)',
      who: 'Team runner (platform image; team capacity)',
      detail: [
        'Runner proves team identity (cluster token) to one platform HTTPS address.',
        "Gateway returns only this team's jobs — extract task attempt #1.",
        'Ticket names step type, connection name, and params — not Airflow DB credentials.',
      ],
      nextHint: 'Execute the task in the team namespace',
      path: 'Team runner → HTTPS → Runner gateway → job ticket for this team only.',
    },
    {
      id: 6,
      title: 'Run the task (three flavours)',
      oaas: 'Step execution = one Airflow task attempt',
      airflow: 'Same grain as one TaskInstance attempt',
      where: 'Always in the team namespace',
      who: 'Team runner (± a step pod)',
      detail: [
        'Built-in sql/http: runs inside the runner process — no new pod. Uses connector libraries; resolves connection retail_warehouse to a Secret / Workload Identity in the namespace.',
        'Git code step (transform): runner starts an OaaS step pod (one task attempt) with platform-standard image + team code. Same grain as KubernetesPodOperator for one task.',
        "Team image step: same, but team's image tag. Credentials still only from the namespace.",
        "Push variant (if K8s team allows): platform creates that same OaaS step pod instead of the runner creating it — still not an Airflow worker image.",
      ],
      nextHint: 'Report success or failure',
      path: 'Runner (± OaaS step pod) → named connection Secret / identity → team data. No Airflow credential in namespace.',
    },
    {
      id: 7,
      title: 'Report result + logs',
      oaas: 'Runner → gateway → ledger + log store',
      airflow: 'Deferred task resumes; TaskInstance → success/failed',
      where: 'Gateway + cell triggerer/dispatcher; Cloud Storage logs',
      who: 'Platform + runner',
      detail: [
        'Runner sends status, metrics, and step stdout to the gateway.',
        'Gateway wakes the deferred task; dispatcher records the TaskInstance state in cell A.',
        'Logs filed for the attempt (Airflow task log + team step output). Retention/archive rules apply later.',
      ],
      nextHint: 'Next task in the Dag, or finish the run',
      path: 'Runner → gateway → resume deferred task → TaskInstance state in cell + logs stored.',
    },
    {
      id: 8,
      title: 'Next tasks until Dag run ends',
      oaas: 'Workflow run progresses task by task',
      airflow: 'Downstream TaskInstances scheduled as deps clear',
      where: 'Cell A + team namespace (repeat 4–7)',
      who: 'Same path each task',
      detail: [
        'extract success → transform queued → same dispatcher → runner → step pod → report.',
        'transform success → notify (built-in http inside runner) → report.',
        'Cross-team wait (if any) is resolved by the control plane using its ledger — not by sharing one cell.',
      ],
      nextHint: 'Team sees the finished run in OaaS',
      path: 'Repeat dispatcher → gateway → runner for each downstream task until Dag run ends.',
    },
    {
      id: 9,
      title: 'Observe & charge',
      oaas: 'Run page, showback, platform fee',
      airflow: 'Cell holds short operational history (~7 days)',
      where: 'OaaS UI + metering; K8s namespace bill',
      who: 'Team views; platform meters; central K8s bills compute',
      detail: [
        'Team sees status, retries, logs in OaaS — not Airflow.',
        'Compute in the namespace: charged by central Kubernetes team (showback in OaaS).',
        'OaaS charges a platform fee per task attempt for cell core + control plane.',
        'Upgrades: platform upgrades cell A; YAML unchanged; team does not rewrite Dags.',
      ],
      nextHint: 'Journey complete — step through again or jump',
      path: 'Team uses OaaS UI. Central K8s bills namespace compute. OaaS bills platform fee per task attempt.',
    },
  ];

  const ZONES = [
    { key: 'cp', label: 'Control plane', active: (id) => id <= 2 || id === 9 },
    { key: 'cell', label: 'Cell (Airflow core + dispatcher)', active: (id) => id >= 2 && id <= 8 },
    { key: 'team', label: 'Team namespace (runner / step pod)', active: (id) => id >= 5 && id <= 8 },
  ];

  const root = document.documentElement;
  const body = document.body;
  const VIEWS = ['document', 'journey', 'prototype', 'step-run'];
  const journeyRoot = document.getElementById('journey');
  const prototypeRoot = document.getElementById('prototype');
  const stageList = document.getElementById('journey-stage-list');
  const stagePanel = document.getElementById('journey-stage-panel');
  const pathPanel = document.getElementById('journey-path-text');
  const btnBack = document.getElementById('journey-back');
  const btnNext = document.getElementById('journey-next');
  const btnRestart = document.getElementById('journey-restart');
  const viewTabs = document.querySelectorAll('[data-view-tab]');
  const floatButton = document.getElementById('fb-float');

  let step = 0;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function readStoredStep() {
    try {
      const raw = localStorage.getItem(STEP_KEY);
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 0 && n <= 9) return n;
    } catch (error) {
      // Private browsing: ignore.
    }
    return 0;
  }

  function storeStep(id) {
    try {
      localStorage.setItem(STEP_KEY, String(id));
    } catch (error) {
      // ignore
    }
  }

  function readStoredView() {
    const fromHash = viewFromHash(location.hash);
    if (fromHash === 'journey' || fromHash === 'prototype' || fromHash === 'step-run') return fromHash;
    // Any other hash (including section anchors) keeps Document visible.
    if (location.hash && fromHash !== 'journey' && fromHash !== 'prototype' && fromHash !== 'step-run') return 'document';
    try {
      const stored = localStorage.getItem(VIEW_KEY);
      if (VIEWS.includes(stored)) return stored;
    } catch (error) {
      // ignore
    }
    return 'document';
  }

  function storeView(view) {
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch (error) {
      // ignore
    }
  }

  function setView(view, options) {
    const next = VIEWS.includes(view) ? view : 'document';
    body.dataset.view = next;
    viewTabs.forEach((tab) => {
      const active = tab.getAttribute('data-view-tab') === next;
      tab.setAttribute('aria-pressed', active ? 'true' : 'false');
      tab.classList.toggle('is-active', active);
    });
    const docLayout = document.getElementById('top');
    const stepLayout = document.getElementById('step-run-layout');
    if (docLayout) docLayout.hidden = next !== 'document';
    if (stepLayout) stepLayout.hidden = next !== 'step-run';
    if (journeyRoot) journeyRoot.hidden = next !== 'journey';
    if (prototypeRoot) prototypeRoot.hidden = next !== 'prototype';
    if ((next === 'journey' || next === 'prototype' || next === 'step-run') && floatButton) floatButton.hidden = true;
    storeView(next);
    if (!options || options.updateHash !== false) {
      const current = viewFromHash(location.hash);
      // Never replace a document section anchor (e.g. #9-5-...) with #document.
      // A step-run section anchor (#step-run-...) stays put so the note can scroll to it.
      if (next === 'journey') {
        if (location.hash !== '#journey') history.replaceState(null, '', '#journey');
      } else if (next === 'prototype') {
        if (location.hash !== '#prototype') history.replaceState(null, '', '#prototype');
      } else if (next === 'step-run') {
        if (location.hash !== '#step-run' && !location.hash.startsWith('#step-run-')) {
          history.replaceState(null, '', '#step-run');
        }
      } else if (current === 'journey' || current === 'prototype' || current === 'step-run' || current === 'document') {
        if (location.hash !== '#document' && location.hash !== '' && location.hash !== '#top') {
          history.replaceState(null, '', '#document');
        }
      }
    }
    if (next === 'journey') renderStage();
    if (next === 'prototype' && window.DesignPrototype && typeof window.DesignPrototype.onShow === 'function') {
      window.DesignPrototype.onShow();
    }
    if (window.DesignStepRun && typeof window.DesignStepRun.onView === 'function') {
      window.DesignStepRun.onView(next);
    }
  }

  function go(id) {
    step = Math.max(0, Math.min(9, id));
    storeStep(step);
    renderStage();
  }

  function renderStageList() {
    stageList.replaceChildren();
    STAGES.forEach((stage) => {
      const button = element('button', 'journey-stage-item');
      button.type = 'button';
      button.setAttribute('data-stage-id', String(stage.id));
      const pill = element('span', 'journey-stage-pill', String(stage.id + 1));
      const title = element('span', 'journey-stage-title', stage.title);
      button.append(pill, title);
      button.addEventListener('click', () => go(stage.id));
      stageList.append(button);
    });
  }

  function mapBox(label, value) {
    const box = element('div', 'journey-map');
    box.append(element('div', 'journey-map-label', label), element('div', 'journey-map-value', value));
    return box;
  }

  function callout(tone, title, text) {
    const node = element('aside', `journey-callout journey-callout-${tone}`);
    node.append(element('strong', 'journey-callout-title', title), element('p', null, text));
    return node;
  }

  function codeBlock(title, code) {
    const wrap = element('div', 'journey-code');
    wrap.append(element('div', 'journey-code-title', title));
    const pre = element('pre');
    pre.textContent = code;
    wrap.append(pre);
    return wrap;
  }

  function renderExtras(stage) {
    const extras = element('div', 'journey-extras');
    if (stage.id === 0) {
      extras.append(
        callout(
          'info',
          'Prerequisite: team onboarding (doc §9.5)',
          'Pooled (default): central K8s gives a namespace → OaaS creates the team, maps Entra groups, placement registry records team → pooled cell → installs or registers the team runner (pull) or records a push service account → team publishes YAML. Airflow cell: shared scheduler, Dag processor, dispatchers — no Helm change per team.'
        ),
        callout(
          'neutral',
          'Dedicated escape hatch',
          'Same namespace and identity steps → placement assigns or creates a dedicated cell (own metadata DB and keys) → choose execution: keep dispatcher plus runner (recommended) or native Airflow workers for that cell only (Celery, KubernetesExecutor, Edge). Higher cost and ops; optional Airflow UI more plausible. Promotion to dedicated later does not move the namespace.'
        )
      );
    } else if (stage.id === 1) {
      extras.append(
        callout(
          'neutral',
          'How does the control plane already know the cell?',
          "At team onboarding (or when load forces a move), a placement service assigns the team to a cell and stores team_id → cell_id in the control plane's own database. Publishing a workflow only reads that registry. Airflow itself is not asked “where is this team?” — the cell only ever sees Dag IDs that already belong there."
        ),
        callout(
          'neutral',
          'Does the cell read the YAML Git repo?',
          'No. Definition Git holds team YAML for the control plane. The cell only sees a separate Dag bundle Git that the generator writes in the next stage (Airflow GitDagBundle). The Dag processor parses that bundle — not the YAML — after the platform triggers a refresh. Teams do not edit that generated Dag; they edit YAML and republish (see stage 3).'
        )
      );
    } else if (stage.id === 2) {
      const heading = element('h3', null, 'Bundle artifacts (retail nightly-sales-report)');
      extras.append(
        heading,
        codeBlock('teams/retail-analytics/nightly-sales-report/dag.py', STUB_EXAMPLE),
        codeBlock('teams/retail-analytics/nightly-sales-report/workflow.json', PLAN_EXAMPLE),
        callout(
          'neutral',
          'Re-parse is publish-only',
          'parseDagFile runs once after the publisher commits. At 02:00 the scheduler reads the serialized Dag already in the metadata database — no Dag-processor import, no Git fetch, no parse cost on the run path.'
        ),
        callout(
          'neutral',
          'Publish latency ≠ run latency',
          'Publish-to-schedulable (Git commit, bundle refresh, forced parse, version marked live) targets seconds to low minutes and is a Phase 0 metric. A scheduled run does not wait on that path again; confusing publish delay with “why is my 02:00 run late” is a common mistake.'
        ),
        callout(
          'neutral',
          'vs Airflow 2 KubernetesExecutor (run-time cold start)',
          'K8sExecutor starts a full Airflow worker pod per task attempt (engine image, providers, plugins). OaaS keeps Celery dispatchers warm as couriers; built-in sql/http run in the team runner with no pod; only code steps start a thin step pod — still a Kubernetes cold start, but not “load all of Airflow” every time.'
        ),
        callout(
          'neutral',
          'Who owns the Git repos?',
          'Platform owns both Definition Git and Dag bundle Git. Cells clone only the bundle via GitDagBundle.'
        )
      );
    }
    return extras.childNodes.length ? extras : null;
  }

  function renderStage() {
    const stage = STAGES[step];
    Array.from(stageList.children).forEach((button) => {
      const id = Number(button.getAttribute('data-stage-id'));
      const active = id === step;
      const done = id < step;
      button.classList.toggle('is-active', active);
      button.classList.toggle('is-done', done);
      const pill = button.querySelector('.journey-stage-pill');
      if (pill) {
        pill.classList.toggle('is-active', active);
        pill.classList.toggle('is-done', done);
      }
    });

    stagePanel.replaceChildren();

    const header = element('div', 'journey-stage-head');
    header.append(
      element('h2', 'journey-stage-heading', stage.title),
      element('span', 'journey-stage-badge', `Stage ${step + 1} / 10`)
    );
    stagePanel.append(header);

    const zones = element('div', 'journey-zones');
    ZONES.forEach((zone) => {
      const on = zone.active(step);
      const card = element('div', on ? 'journey-zone is-on' : 'journey-zone');
      card.append(element('div', 'journey-zone-label', zone.label), element('div', 'journey-zone-state', on ? 'Active this stage' : 'Idle'));
      zones.append(card);
    });
    stagePanel.append(zones);

    const maps = element('div', 'journey-maps');
    maps.append(mapBox('OaaS', stage.oaas), mapBox('Airflow term', stage.airflow));
    stagePanel.append(maps);

    const meta = element('div', 'journey-maps');
    meta.append(mapBox('Where', stage.where), mapBox('Who acts', stage.who));
    stagePanel.append(meta);

    stagePanel.append(element('h3', null, 'What happens'));
    const list = element('ul', 'journey-detail');
    stage.detail.forEach((line) => list.append(element('li', null, line)));
    stagePanel.append(list);

    const extras = renderExtras(stage);
    if (extras) stagePanel.append(extras);

    stagePanel.append(element('p', 'journey-next-hint', `Next: ${stage.nextHint}`));

    btnBack.disabled = step === 0;
    btnNext.disabled = step === 9;
    pathPanel.textContent = stage.path;
  }

  // Only explicit view hashes switch the pane. Section anchors (e.g. #12-5-...) stay on Document.
  function viewFromHash(hash) {
    const value = (hash || '').replace(/^#/, '').toLowerCase();
    if (value === 'journey' || value.startsWith('journey')) return 'journey';
    if (value === 'prototype' || value.startsWith('prototype')) return 'prototype';
    if (value === 'step-run' || value.startsWith('step-run-')) return 'step-run';
    if (value === 'document' || value === 'doc' || value === 'top' || value === '') return 'document';
    return null;
  }

  function bindNav() {
    viewTabs.forEach((tab) => {
      tab.addEventListener('click', () => setView(tab.getAttribute('data-view-tab')));
    });
    btnBack.addEventListener('click', () => go(step - 1));
    btnNext.addEventListener('click', () => go(step + 1));
    btnRestart.addEventListener('click', () => go(0));
    window.addEventListener('hashchange', () => {
      const view = viewFromHash(location.hash);
      if (view) setView(view, { updateHash: false });
    });
  }

  if (!journeyRoot || !stageList || !stagePanel) return;

  step = readStoredStep();
  renderStageList();
  bindNav();
  // Honour #journey / #prototype on first paint; otherwise keep Document (and any section anchor).
  const initialView = readStoredView();
  const hashView = viewFromHash(location.hash);
  setView(initialView, {
    updateHash: hashView === 'journey' || hashView === 'prototype' || hashView === 'step-run',
  });
  go(step);

  // Expose for smoke tests / console checks without leaking architecture secrets.
  window.DesignJourney = {
    stages: STAGES.length,
    getStep: () => step,
    setView,
    go,
  };
  window.DesignViews = { setView, views: VIEWS.slice() };
})();

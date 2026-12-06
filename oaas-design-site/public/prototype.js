// Simulated OaaS product UI click-through (nightly-sales-report).
// Not connected to Airflow, cells, runners, or a real database.
(function () {
  'use strict';

  const STATE_KEY = 'design-site:prototype-state';
  const FEE_PER_ATTEMPT = 0.012;
  const MONTHLY_ATTEMPTS = 90; // 3 steps × ~30 nights

  const WORKFLOW_YAML = `apiVersion: oaas/v1
kind: Workflow
metadata:
  team: retail-analytics
  name: nightly-sales-report
  contact: retail-analytics-oncall@example.com
  compliance:
    scope: sox
spec:
  schedule:
    cron: "0 2 * * *"
    timezone: Asia/Kolkata
  inputs:
    report_date:
      type: date
      default: "\${run.scheduled_date}"
  steps:
    - id: extract_orders
      type: sql
      connection: sales-warehouse
      statement: |
        INSERT INTO staging.orders_daily
        SELECT * FROM sales.orders WHERE order_date = :report_date
      parameters:
        report_date: "\${inputs.report_date}"
      timeout: 20m

    - id: build_report
      type: code
      after: [extract_orders]
      source:
        repo: git.example.com/retail-analytics/sales-report
        ref: main
      runtime: python-3.12
      command: ["python", "jobs/build_report.py", "--date", "\${inputs.report_date}"]
      resources:
        cpu: "1"
        memory: 2Gi
      retries: 2
      timeout: 30m

    - id: notify_finance
      type: http
      after: [build_report]
      connection: finance-portal
      method: POST
      path: /api/reports/ready
      body:
        report_url: "\${steps.build_report.output.report_url}"
`;

  const STEPS = [
    {
      id: 'extract_orders',
      type: 'sql',
      title: 'extract_orders',
      summary: 'Built-in SQL against sales-warehouse',
      airflow: 'task / task instance attempt',
      durationMs: 1600,
      logs: [
        '2026-12-06T02:00:04+05:30 INFO  step attempt 1 started (type=sql)',
        '2026-12-06T02:00:04+05:30 INFO  connection sales-warehouse resolved in retail-analytics-ns',
        '2026-12-06T02:00:05+05:30 INFO  executing parameterized statement',
        '2026-12-06T02:00:07+05:30 INFO  rows_affected=18432',
        '2026-12-06T02:00:07+05:30 INFO  step attempt succeeded',
      ].join('\n'),
      showbackCpu: '0.4 CPU-min (runner; no step pod)',
    },
    {
      id: 'build_report',
      type: 'code',
      title: 'build_report',
      summary: 'Team Git code in platform Python image',
      airflow: 'task / task instance attempt',
      durationMs: 2200,
      logs: [
        '2026-12-06T02:00:08+05:30 INFO  step attempt 1 started (type=code)',
        '2026-12-06T02:00:08+05:30 INFO  starting step pod build-report-7f2a in retail-analytics-ns',
        '2026-12-06T02:00:11+05:30 INFO  cloned git.example.com/retail-analytics/sales-report@abc123',
        '2026-12-06T02:00:14+05:30 INFO  python jobs/build_report.py --date 2026-12-05',
        '2026-12-06T02:00:18+05:30 INFO  wrote gs://retail-analytics-reports/2026-12-05/sales.pdf',
        '2026-12-06T02:00:18+05:30 INFO  step attempt succeeded',
      ].join('\n'),
      showbackCpu: '1.1 CPU-min · 2Gi step pod',
    },
    {
      id: 'notify_finance',
      type: 'http',
      title: 'notify_finance',
      summary: 'Built-in HTTP POST to finance-portal',
      airflow: 'task / task instance attempt',
      durationMs: 1200,
      logs: [
        '2026-12-06T02:00:19+05:30 INFO  step attempt 1 started (type=http)',
        '2026-12-06T02:00:19+05:30 INFO  connection finance-portal resolved in retail-analytics-ns',
        '2026-12-06T02:00:19+05:30 INFO  POST /api/reports/ready',
        '2026-12-06T02:00:20+05:30 INFO  response 202 Accepted',
        '2026-12-06T02:00:20+05:30 INFO  step attempt succeeded',
      ].join('\n'),
      showbackCpu: '0.2 CPU-min (runner; no step pod)',
    },
  ];

  const defaultState = () => ({
    screen: 'workflows',
    editorMode: 'yaml',
    yaml: WORKFLOW_YAML,
    workflowStatus: 'draft', // draft | publishing | published
    version: null,
    runStatus: 'idle', // idle | queued | running | success
    stepIndex: -1,
    stepStatuses: STEPS.map(() => 'pending'),
    selectedStep: null,
    runStartedAt: null,
    timers: [],
  });

  let state = defaultState();
  const root = document.getElementById('prototype-root');
  if (!root) return;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function money(n) {
    return `$${n.toFixed(2)}`;
  }

  function clearTimers() {
    (state.timers || []).forEach((id) => clearTimeout(id));
    state.timers = [];
  }

  function persist() {
    try {
      const copy = {
        screen: state.screen,
        editorMode: state.editorMode,
        yaml: state.yaml,
        workflowStatus: state.workflowStatus === 'publishing' ? 'draft' : state.workflowStatus,
        version: state.version,
        runStatus: state.runStatus === 'running' || state.runStatus === 'queued' ? 'idle' : state.runStatus,
        stepIndex: state.runStatus === 'success' ? state.stepIndex : -1,
        stepStatuses:
          state.runStatus === 'success' ? state.stepStatuses.slice() : STEPS.map(() => 'pending'),
        selectedStep: state.selectedStep,
        runStartedAt: state.runStatus === 'success' ? state.runStartedAt : null,
      };
      localStorage.setItem(STATE_KEY, JSON.stringify(copy));
    } catch (error) {
      // Private browsing: ignore.
    }
  }

  function restore() {
    try {
      const raw = localStorage.getItem(STATE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      state = Object.assign(defaultState(), saved, { timers: [] });
      if (!Array.isArray(state.stepStatuses) || state.stepStatuses.length !== STEPS.length) {
        state.stepStatuses = STEPS.map(() => 'pending');
      }
    } catch (error) {
      state = defaultState();
    }
  }

  function go(screen) {
    state.screen = screen;
    persist();
    render();
  }

  function resetDemo() {
    clearTimers();
    state = defaultState();
    persist();
    render();
  }

  function monthlyCost() {
    return MONTHLY_ATTEMPTS * FEE_PER_ATTEMPT;
  }

  function runCharge() {
    const attempts = state.runStatus === 'success' ? STEPS.length : Math.max(0, state.stepIndex + 1);
    return attempts * FEE_PER_ATTEMPT;
  }

  function statusChip(label, tone) {
    const chip = element('span', `prototype-chip${tone ? ` is-${tone}` : ''}`);
    chip.append(element('strong', null, label));
    return chip;
  }

  function button(label, opts) {
    const btn = element('button', `prototype-btn${opts && opts.primary ? ' prototype-btn-primary' : ''}${opts && opts.ghost ? ' prototype-btn-ghost' : ''}`, label);
    btn.type = 'button';
    if (opts && opts.disabled) btn.disabled = true;
    if (opts && opts.onClick) btn.addEventListener('click', opts.onClick);
    return btn;
  }

  function renderBanner(actions) {
    const banner = element('div', 'prototype-banner');
    const text = element('div');
    text.append(element('strong', null, 'Simulated prototype'));
    text.append(document.createTextNode(' · '));
    text.append(element('span', null, 'Fake UX for the settled design. No Airflow cells, runners, or database behind this screen.'));
    banner.append(text);
    if (actions && actions.length) {
      const wrap = element('div', 'prototype-banner-actions');
      actions.forEach((node) => wrap.append(node));
      banner.append(wrap);
    }
    return banner;
  }

  function renderRail() {
    const rail = element('aside', 'prototype-rail');
    const brand = element('div', 'prototype-brand');
    brand.append(element('div', 'prototype-brand-mark', 'OaaS'));
    brand.append(element('div', 'prototype-brand-sub', 'Orchestration as a Service'));
    rail.append(brand);

    const team = element('div', 'prototype-team');
    team.append(element('div', 'prototype-team-label', 'Team'));
    team.append(element('div', 'prototype-team-name', 'Retail Analytics'));
    rail.append(team);

    const nav = element('nav', 'prototype-nav', undefined);
    nav.setAttribute('aria-label', 'Prototype sections');
    [
      { id: 'workflows', label: 'Workflows' },
      { id: 'author', label: 'Author' },
      { id: 'runs', label: 'Runs' },
      { id: 'usage', label: 'Usage' },
    ].forEach((item) => {
      const active =
        (item.id === 'workflows' && state.screen === 'workflows') ||
        (item.id === 'author' && (state.screen === 'author' || state.screen === 'publish')) ||
        (item.id === 'runs' && (state.screen === 'runs' || state.screen === 'run')) ||
        (item.id === 'usage' && state.screen === 'usage');
      const btn = element('button', `prototype-nav-btn${active ? ' is-active' : ''}`, item.label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        if (item.id === 'workflows') go('workflows');
        else if (item.id === 'author') go('author');
        else if (item.id === 'runs') go(state.runStatus === 'idle' ? 'runs' : 'run');
        else go('usage');
      });
      nav.append(btn);
    });
    rail.append(nav);

    const note = element('p', 'prototype-rail-note', 'Vocabulary: workflow · step · run · step attempt. Airflow Dag / task mapping stays secondary.');
    rail.append(note);
    return rail;
  }

  function renderWorkflows() {
    const wrap = element('div');
    const head = element('div', 'prototype-page-head');
    const titles = element('div');
    titles.append(element('h1', null, 'Workflows'));
    titles.append(element('p', null, 'Published specs for Retail Analytics. Teams never open Airflow.'));
    head.append(titles);
    const actions = element('div', 'prototype-actions');
    actions.append(
      button('New from template', {
        onClick: () => {
          state.workflowStatus = 'draft';
          state.version = null;
          state.runStatus = 'idle';
          state.stepIndex = -1;
          state.stepStatuses = STEPS.map(() => 'pending');
          go('author');
        },
      })
    );
    actions.append(
      button('Open nightly-sales-report', {
        primary: true,
        onClick: () => go('author'),
      })
    );
    head.append(actions);
    wrap.append(head);

    const card = element('div', 'prototype-card prototype-card-pad');
    const table = element('table', 'prototype-table');
    const thead = element('thead');
    const hr = element('tr');
    ['Workflow', 'Schedule', 'Status', 'Compliance', ''].forEach((label) => hr.append(element('th', null, label)));
    thead.append(hr);
    table.append(thead);
    const tbody = element('tbody');
    const row = element('tr');
    const nameCell = element('td');
    const open = element('button', 'prototype-linkish', 'nightly-sales-report');
    open.type = 'button';
    open.addEventListener('click', () => go('author'));
    nameCell.append(open);
    nameCell.append(element('div', 'prototype-hint', 'maps to Dag retail-analytics__nightly-sales-report'));
    row.append(nameCell);
    row.append(element('td', null, '0 2 * * * · Asia/Kolkata'));
    const statusCell = element('td');
    if (state.workflowStatus === 'published') statusCell.append(statusChip(state.version || 'v1 live', 'ok'));
    else statusCell.append(statusChip('Draft', 'warn'));
    row.append(statusCell);
    row.append(element('td', null, 'SOX'));
    const actionCell = element('td');
    actionCell.append(
      button(state.workflowStatus === 'published' ? 'View run' : 'Continue authoring', {
        ghost: true,
        onClick: () => go(state.workflowStatus === 'published' ? (state.runStatus === 'idle' ? 'runs' : 'run') : 'author'),
      })
    );
    row.append(actionCell);
    tbody.append(row);
    table.append(tbody);
    card.append(table);
    wrap.append(card);
    return wrap;
  }

  function renderAuthor() {
    const wrap = element('div');
    const head = element('div', 'prototype-page-head');
    const titles = element('div');
    titles.append(element('h1', null, 'Author · nightly-sales-report'));
    titles.append(
      element(
        'p',
        null,
        'Edit the workflow YAML (or the simplified builder). Cost preview updates from the schedule and step count.'
      )
    );
    head.append(titles);
    const actions = element('div', 'prototype-actions');
    actions.append(button('Back to list', { ghost: true, onClick: () => go('workflows') }));
    actions.append(
      button('Review & publish', {
        primary: true,
        onClick: () => {
          state.yaml = readYamlFromDom() || state.yaml;
          go('publish');
        },
      })
    );
    head.append(actions);
    wrap.append(head);

    const meta = element('div', 'prototype-meta-row');
    meta.append(statusChip(state.workflowStatus === 'published' ? 'Published' : 'Draft', state.workflowStatus === 'published' ? 'ok' : 'warn'));
    meta.append(statusChip('Team retail-analytics'));
    meta.append(statusChip('3 steps'));
    meta.append(statusChip('SOX retention'));
    wrap.append(meta);

    const grid = element('div', 'prototype-grid');
    const editorCard = element('div', 'prototype-card prototype-card-pad');
    const tabs = element('div', 'prototype-editor-tabs');
    const yamlTab = element('button', `prototype-editor-tab${state.editorMode === 'yaml' ? ' is-active' : ''}`, 'YAML');
    yamlTab.type = 'button';
    yamlTab.addEventListener('click', () => {
      state.yaml = readYamlFromDom() || state.yaml;
      state.editorMode = 'yaml';
      persist();
      render();
    });
    const builderTab = element('button', `prototype-editor-tab${state.editorMode === 'builder' ? ' is-active' : ''}`, 'Simplified builder');
    builderTab.type = 'button';
    builderTab.addEventListener('click', () => {
      state.yaml = readYamlFromDom() || state.yaml;
      state.editorMode = 'builder';
      persist();
      render();
    });
    tabs.append(yamlTab, builderTab);
    editorCard.append(tabs);

    if (state.editorMode === 'yaml') {
      const area = element('textarea', 'prototype-yaml');
      area.id = 'prototype-yaml';
      area.spellcheck = false;
      area.value = state.yaml;
      area.setAttribute('aria-label', 'Workflow YAML');
      area.addEventListener('change', () => {
        state.yaml = area.value;
        persist();
      });
      editorCard.append(area);
    } else {
      const builder = element('div', 'prototype-builder');
      builder.append(element('p', 'prototype-hint', 'Same spec as YAML — builder is a sketch of the visual path. Schedule 02:00 Asia/Kolkata.'));
      STEPS.forEach((step, index) => {
        const card = element('div', 'prototype-step-card');
        const headRow = element('div', 'prototype-step-card-head');
        headRow.append(element('strong', null, `${index + 1}. ${step.title}`));
        headRow.append(statusChip(step.type));
        card.append(headRow);
        card.append(element('p', null, step.summary));
        card.append(element('p', 'prototype-hint', `Engine grain: ${step.airflow}`));
        builder.append(card);
      });
      editorCard.append(builder);
    }
    grid.append(editorCard);

    const costCard = element('div', 'prototype-card prototype-card-pad prototype-cost');
    costCard.append(element('h2', null, 'Cost preview'));
    const dl = element('dl');
    [
      ['Schedule', 'Nightly · ~30 runs / month'],
      ['Steps per run', String(STEPS.length)],
      ['Est. step attempts / month', String(MONTHLY_ATTEMPTS)],
      ['Platform fee / attempt', money(FEE_PER_ATTEMPT)],
    ].forEach(([k, v]) => {
      dl.append(element('dt', null, k));
      dl.append(element('dd', null, v));
    });
    costCard.append(dl);
    const total = element('div', 'prototype-cost-total');
    total.append(element('div', 'prototype-stat-label', 'Estimated OaaS charge / month'));
    total.append(element('strong', null, money(monthlyCost())));
    costCard.append(total);
    costCard.append(
      element(
        'p',
        'prototype-hint',
        'Chargeback is platform fee per step attempt, reported per workflow. Namespace CPU/memory is showback only — the central Kubernetes team already bills that compute.'
      )
    );
    grid.append(costCard);
    wrap.append(grid);
    return wrap;
  }

  function readYamlFromDom() {
    const area = document.getElementById('prototype-yaml');
    return area ? area.value : null;
  }

  function renderPublish() {
    const wrap = element('div');
    const head = element('div', 'prototype-page-head');
    const titles = element('div');
    titles.append(element('h1', null, 'Publish workflow'));
    titles.append(element('p', null, 'Validate, store the spec, generate the plan, mark version live. Teams still never touch Airflow.'));
    head.append(titles);
    const actions = element('div', 'prototype-actions');
    actions.append(button('Back to author', { ghost: true, onClick: () => go('author') }));
    if (state.workflowStatus !== 'published') {
      actions.append(
        button(state.workflowStatus === 'publishing' ? 'Publishing…' : 'Publish version', {
          primary: true,
          disabled: state.workflowStatus === 'publishing',
          onClick: startPublish,
        })
      );
    } else {
      actions.append(button('Simulate tonight’s run', { primary: true, onClick: () => startRun() }));
    }
    head.append(actions);
    wrap.append(head);

    const split = element('div', 'prototype-split');
    const checks = element('div', 'prototype-card prototype-card-pad');
    checks.append(element('h2', null, 'Governance checks'));
    const list = element('ul', 'prototype-checklist');
    [
      'Schema and step graph (no cycles)',
      'Connections belong to Retail Analytics',
      'SOX scope set (retention 14 months)',
      'Cost preview acknowledged',
      'Placement: pooled cell A (from onboarding registry)',
    ].forEach((line) => {
      const li = element('li');
      li.append(element('span', 'prototype-check', '✓'), document.createTextNode(line));
      list.append(li);
    });
    checks.append(list);
    checks.append(
      element(
        'p',
        'prototype-hint',
        'On publish the control plane commits Definition Git, writes the constant stub + plan into Dag bundle Git, and forces a one-time re-parse. That latency is publish-only — not paid again at 02:00.'
      )
    );
    split.append(checks);

    const summary = element('div', 'prototype-card prototype-card-pad');
    summary.append(element('h2', null, 'What teams see after publish'));
    if (state.workflowStatus === 'published') {
      summary.append(statusChip(`${state.version} live`, 'ok'));
      summary.append(
        element(
          'p',
          'prototype-hint',
          'Version stored. Next schedule: 02:00 Asia/Kolkata. Use Simulate to watch a run timeline now.'
        )
      );
    } else if (state.workflowStatus === 'publishing') {
      summary.append(statusChip('Publishing…', 'run'));
      summary.append(element('p', 'prototype-hint', 'Validating → Definition Git → generator → bundle commit → parse…'));
    } else {
      summary.append(statusChip('Ready to publish', 'warn'));
      summary.append(
        element(
          'p',
          'prototype-hint',
          `Estimated ${money(monthlyCost())}/month platform fee at current schedule (${MONTHLY_ATTEMPTS} attempts × ${money(FEE_PER_ATTEMPT)}).`
        )
      );
    }
    const costBox = element('div', 'prototype-cost');
    const costDl = element('dl');
    [
      ['Workflow', 'nightly-sales-report'],
      ['Version after publish', state.version || 'v3 (next)'],
      ['Steps', 'extract_orders → build_report → notify_finance'],
    ].forEach(([k, v]) => {
      costDl.append(element('dt', null, k));
      costDl.append(element('dd', null, v));
    });
    costBox.append(costDl);
    summary.append(costBox);
    split.append(summary);
    wrap.append(split);
    return wrap;
  }

  function startPublish() {
    if (state.workflowStatus === 'publishing' || state.workflowStatus === 'published') return;
    state.workflowStatus = 'publishing';
    persist();
    render();
    const t = setTimeout(() => {
      state.workflowStatus = 'published';
      state.version = 'v3';
      persist();
      render();
    }, 1100);
    state.timers.push(t);
  }

  function renderRunsList() {
    const wrap = element('div');
    const head = element('div', 'prototype-page-head');
    const titles = element('div');
    titles.append(element('h1', null, 'Runs'));
    titles.append(element('p', null, 'Run history is served from the OaaS ledger — not by proxying the Airflow UI.'));
    head.append(titles);
    const actions = element('div', 'prototype-actions');
    if (state.workflowStatus === 'published') {
      actions.append(
        button(state.runStatus === 'idle' ? 'Simulate scheduled run' : 'Open latest run', {
          primary: true,
          onClick: () => (state.runStatus === 'idle' ? startRun() : go('run')),
        })
      );
    }
    head.append(actions);
    wrap.append(head);

    if (state.workflowStatus !== 'published') {
      wrap.append(element('div', 'prototype-empty', 'Publish nightly-sales-report first, then simulate the 02:00 run.'));
      return wrap;
    }

    if (state.runStatus === 'idle') {
      wrap.append(element('div', 'prototype-empty', 'No runs yet. Simulate the scheduled 02:00 Asia/Kolkata fire to watch step progress.'));
      return wrap;
    }

    const card = element('div', 'prototype-card prototype-card-pad');
    const table = element('table', 'prototype-table');
    const thead = element('thead');
    const hr = element('tr');
    ['Run', 'Trigger', 'Status', 'Attempts', ''].forEach((label) => hr.append(element('th', null, label)));
    thead.append(hr);
    table.append(thead);
    const tbody = element('tbody');
    const row = element('tr');
    const name = element('td');
    const link = element('button', 'prototype-linkish', 'run-2026-12-06-0200');
    link.type = 'button';
    link.addEventListener('click', () => go('run'));
    name.append(link);
    name.append(element('div', 'prototype-hint', 'maps to one Dag run'));
    row.append(name);
    row.append(element('td', null, 'Schedule · 02:00 Asia/Kolkata'));
    const st = element('td');
    if (state.runStatus === 'success') st.append(statusChip('Succeeded', 'ok'));
    else if (state.runStatus === 'running' || state.runStatus === 'queued') st.append(statusChip('Running', 'run'));
    else st.append(statusChip(state.runStatus));
    row.append(st);
    row.append(element('td', null, `${state.runStatus === 'success' ? 3 : Math.max(0, state.stepIndex + 1)} / 3`));
    const act = element('td');
    act.append(button('Open', { ghost: true, onClick: () => go('run') }));
    row.append(act);
    tbody.append(row);
    table.append(tbody);
    card.append(table);
    wrap.append(card);
    return wrap;
  }

  function startRun() {
    clearTimers();
    state.screen = 'run';
    state.runStatus = 'queued';
    state.stepIndex = -1;
    state.stepStatuses = STEPS.map(() => 'pending');
    state.selectedStep = null;
    state.runStartedAt = '02:00 Asia/Kolkata';
    persist();
    render();

    const kick = setTimeout(() => {
      state.runStatus = 'running';
      advanceStep(0);
    }, 700);
    state.timers.push(kick);
  }

  function advanceStep(index) {
    if (index >= STEPS.length) {
      state.runStatus = 'success';
      state.stepIndex = STEPS.length - 1;
      persist();
      render();
      return;
    }
    state.stepIndex = index;
    state.stepStatuses = STEPS.map((_, i) => {
      if (i < index) return 'success';
      if (i === index) return 'running';
      return 'pending';
    });
    state.selectedStep = STEPS[index].id;
    persist();
    render();
    const t = setTimeout(() => {
      state.stepStatuses[index] = 'success';
      advanceStep(index + 1);
    }, STEPS[index].durationMs);
    state.timers.push(t);
  }

  function renderRun() {
    const wrap = element('div');
    const head = element('div', 'prototype-page-head');
    const titles = element('div');
    titles.append(element('h1', null, 'Run · nightly-sales-report'));
    titles.append(element('p', null, 'Scheduled 02:00 Asia/Kolkata · version v3 · SOX'));
    head.append(titles);
    const actions = element('div', 'prototype-actions');
    actions.append(button('All runs', { ghost: true, onClick: () => go('runs') }));
    actions.append(button('Usage for this run', { onClick: () => go('usage') }));
    if (state.runStatus === 'success' || state.runStatus === 'idle') {
      actions.append(button('Replay simulation', { primary: true, onClick: () => startRun() }));
    }
    head.append(actions);
    wrap.append(head);

    const meta = element('div', 'prototype-meta-row');
    if (state.runStatus === 'success') meta.append(statusChip('Succeeded', 'ok'));
    else if (state.runStatus === 'running' || state.runStatus === 'queued') meta.append(statusChip('In progress', 'run'));
    else meta.append(statusChip('Waiting'));
    meta.append(statusChip(`Platform fee so far ${money(runCharge())}`));
    meta.append(statusChip('3 step attempts when complete'));
    wrap.append(meta);

    const grid = element('div', 'prototype-grid');
    const timelineCard = element('div', 'prototype-card prototype-card-pad');
    timelineCard.append(element('h2', null, 'Step timeline'));
    const list = element('ol', 'prototype-timeline');
    STEPS.forEach((step, index) => {
      const status = state.stepStatuses[index] || 'pending';
      const item = element('li', `prototype-timeline-item is-${status}`);
      const mark =
        status === 'success' ? '✓' : status === 'running' ? String(index + 1) : String(index + 1);
      item.append(element('div', 'prototype-timeline-dot', mark));
      const body = element('div', 'prototype-timeline-body');
      const title = element('div', 'prototype-timeline-title');
      title.append(document.createTextNode(step.title));
      title.append(statusChip(step.type));
      if (status === 'running') title.append(statusChip('attempt 1', 'run'));
      if (status === 'success') title.append(statusChip('attempt 1 ok', 'ok'));
      body.append(title);
      body.append(element('p', 'prototype-timeline-meta', `${step.summary} · ${step.airflow}`));
      const logBtn = button(state.selectedStep === step.id ? 'Hide logs' : 'Show logs', {
        ghost: true,
        onClick: () => {
          state.selectedStep = state.selectedStep === step.id ? null : step.id;
          persist();
          render();
        },
      });
      if (status === 'pending') logBtn.disabled = true;
      body.append(logBtn);
      if (state.selectedStep === step.id && status !== 'pending') {
        body.append(element('pre', 'prototype-log', step.logs));
      }
      item.append(body);
      list.append(item);
    });
    timelineCard.append(list);
    grid.append(timelineCard);

    const side = element('div', 'prototype-card prototype-card-pad');
    side.append(element('h2', null, 'Observe'));
    side.append(
      element(
        'p',
        'prototype-hint',
        'Status and logs come from the OaaS run history and log archive. Airflow keeps a short window; OaaS keeps 90 days (14 months for SOX).'
      )
    );
    const dl = element('div', 'prototype-cost');
    const costDl = element('dl');
    [
      ['Run id', 'run-2026-12-06-0200'],
      ['Trigger', 'Schedule'],
      ['Started', state.runStartedAt || '—'],
      ['Namespace', 'retail-analytics-ns'],
      ['Selected step', state.selectedStep || '—'],
    ].forEach(([k, v]) => {
      costDl.append(element('dt', null, k));
      costDl.append(element('dd', null, v));
    });
    dl.append(costDl);
    side.append(dl);
    if (state.runStatus === 'success') {
      side.append(
        element(
          'p',
          'prototype-hint',
          `This run: ${STEPS.length} step attempts × ${money(FEE_PER_ATTEMPT)} = ${money(runCharge())} platform fee. Open Usage for chargeback vs showback.`
        )
      );
    }
    grid.append(side);
    wrap.append(grid);
    return wrap;
  }

  function renderUsage() {
    const wrap = element('div');
    const head = element('div', 'prototype-page-head');
    const titles = element('div');
    titles.append(element('h1', null, 'Usage · Retail Analytics'));
    titles.append(
      element('p', null, 'OaaS charges the shared platform. Namespace compute is shown for information (showback).')
    );
    head.append(titles);
    const actions = element('div', 'prototype-actions');
    if (state.runStatus !== 'idle') {
      actions.append(button('Back to run', { ghost: true, onClick: () => go('run') }));
    }
    actions.append(button('Author workflow', { onClick: () => go('author') }));
    head.append(actions);
    wrap.append(head);

    const stats = element('div', 'prototype-usage-grid');
    const fee = element('div', 'prototype-stat');
    fee.append(element('div', 'prototype-stat-label', 'OaaS chargeback (this run)'));
    fee.append(element('div', 'prototype-stat-value', money(state.runStatus === 'success' ? runCharge() : runCharge())));
    fee.append(element('div', 'prototype-stat-note', `${state.runStatus === 'success' ? 3 : Math.max(0, state.stepIndex + 1)} step attempts × ${money(FEE_PER_ATTEMPT)}`));
    stats.append(fee);

    const month = element('div', 'prototype-stat');
    month.append(element('div', 'prototype-stat-label', 'Est. monthly platform fee'));
    month.append(element('div', 'prototype-stat-value', money(monthlyCost())));
    month.append(element('div', 'prototype-stat-note', `${MONTHLY_ATTEMPTS} attempts at current schedule`));
    stats.append(month);

    const show = element('div', 'prototype-stat');
    show.append(element('div', 'prototype-stat-label', 'Namespace showback (info)'));
    show.append(element('div', 'prototype-stat-value', '~1.7 CPU-min'));
    show.append(element('div', 'prototype-stat-note', 'Billed by central Kubernetes team, not OaaS'));
    stats.append(show);
    wrap.append(stats);

    const card = element('div', 'prototype-card prototype-card-pad');
    card.style.marginTop = '14px';
    card.append(element('h2', null, 'Per-step metering (illustrative)'));
    const table = element('table', 'prototype-table');
    const thead = element('thead');
    const hr = element('tr');
    ['Step', 'Attempts', 'Platform fee', 'Compute showback'].forEach((label) => hr.append(element('th', null, label)));
    thead.append(hr);
    table.append(thead);
    const tbody = element('tbody');
    STEPS.forEach((step, index) => {
      const done = state.stepStatuses[index] === 'success' || state.runStatus === 'success';
      const row = element('tr');
      row.append(element('td', null, step.title));
      row.append(element('td', null, done ? '1' : state.stepStatuses[index] === 'running' ? '1 (open)' : '0'));
      row.append(element('td', null, done || state.stepStatuses[index] === 'running' ? money(FEE_PER_ATTEMPT) : money(0)));
      row.append(element('td', null, step.showbackCpu));
      tbody.append(row);
    });
    table.append(tbody);
    card.append(table);
    card.append(
      element(
        'p',
        'prototype-hint',
        'Retries would add another attempt (and fee). Platform faults are marked and not charged. Dedicated-cell core cost is a separate line when a team is promoted out of the pool.'
      )
    );
    wrap.append(card);
    return wrap;
  }

  function renderScreen() {
    switch (state.screen) {
      case 'author':
        return renderAuthor();
      case 'publish':
        return renderPublish();
      case 'runs':
        return renderRunsList();
      case 'run':
        return renderRun();
      case 'usage':
        return renderUsage();
      case 'workflows':
      default:
        return renderWorkflows();
    }
  }

  function render() {
    root.replaceChildren();
    const shell = element('div', 'prototype-shell');
    shell.append(renderRail());
    const main = element('div', 'prototype-main');
    main.append(
      renderBanner([
        button('Reset demo', {
          ghost: true,
          onClick: resetDemo,
        }),
      ])
    );
    main.append(renderScreen());
    shell.append(main);
    root.append(shell);
  }

  restore();
  render();

  window.DesignPrototype = {
    onShow: function onShow() {
      render();
    },
    reset: resetDemo,
    getState: function getState() {
      return {
        screen: state.screen,
        workflowStatus: state.workflowStatus,
        runStatus: state.runStatus,
      };
    },
  };
})();

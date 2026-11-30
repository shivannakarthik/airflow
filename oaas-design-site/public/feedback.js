// Feedback on the design document: comment on a selected passage, on a section, or in general.
// Comments live in one JSON file behind the server's /api/feedback (see design-feedback/README.md).
(function () {
  'use strict';

  const API = 'api/feedback';
  const STATUSES = ['open', 'addressed', 'declined'];
  const STATUS_LABELS = { open: 'Open', addressed: 'Addressed', declined: 'Declined' };
  const SECTION_HEADING = /^(\d+(?:\.\d+)*)\.?\s+(.+)$/;
  const BLOCK_SELECTOR = 'p, li, td, th, h1, h2, h3, h4, h5, h6, pre, blockquote, dt, dd';
  // Text that is page furniture or redrawn at any time (diagrams) is not quotable.
  const SKIP_SELECTOR = '.anchor, .fb-heading-tools, figure.diagram';
  const CONTEXT_CHARS = 80;
  const MAX_QUOTE_CHARS = 4000;
  const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
  const LONG_QUOTE_CHARS = 60;
  const SIDE_CONTEXT_MATCH = 12;
  const TOTAL_CONTEXT_MATCH = 40;
  const PENDING = 'pending';
  const COMMENT_ICON =
    '<svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true"><path d="M4 3.5h12a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H9.2L5.5 17.4v-2.9H4A1.5 1.5 0 0 1 2.5 13V5A1.5 1.5 0 0 1 4 3.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M10 6.6v4.8M7.6 9h4.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

  const root = document.documentElement;
  const content = document.getElementById('content');
  const toggle = document.getElementById('fb-toggle');
  const openCount = document.getElementById('fb-open-count');
  const panel = document.getElementById('fb-panel');
  const filters = document.getElementById('fb-filters');
  const list = document.getElementById('fb-list');
  const copyButton = document.getElementById('fb-copy');
  const copyStatus = document.getElementById('fb-copy-status');
  const uploadButton = document.getElementById('fb-upload');
  const uploadFile = document.getElementById('fb-upload-file');
  const floatButton = document.getElementById('fb-float');
  const composer = document.getElementById('fb-composer');
  const composerTitle = document.getElementById('fb-composer-title');
  const composerQuote = document.getElementById('fb-composer-quote');
  const composerText = document.getElementById('fb-composer-text');
  const composerError = document.getElementById('fb-composer-error');
  const composerSave = document.getElementById('fb-composer-save');
  const toast = document.getElementById('fb-toast');
  const narrowScreen = window.matchMedia('(max-width: 700px)');

  const state = {
    documentReady: false,
    title: document.title,
    savedAt: null,
    sections: [],
    comments: [],
    // Set only by the hosted app: who is signed in and whether they may replace the document.
    viewer: null,
    loadError: null,
    index: null,
    anchors: new Map(),
    filter: 'all',
    pending: null,
    editingId: null,
    deletingId: null,
    cardError: null,
  };

  // ---------- Small helpers ----------

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function statusOf(comment) {
    return STATUSES.includes(comment.status) ? comment.status : 'open';
  }

  function kindOf(comment) {
    if (['passage', 'section', 'general'].includes(comment.kind)) return comment.kind;
    if (comment.quote) return 'passage';
    return comment.section_heading ? 'section' : 'general';
  }

  function normalise(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  function shorten(text, limit) {
    return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
  }

  function formatTime(value) {
    const moment = value ? new Date(value) : null;
    if (!moment || Number.isNaN(moment.getTime())) return '';
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(moment);
  }

  function sectionLabel(section) {
    return section.number ? `${section.number} ${section.title}` : section.title;
  }

  function recordedSectionLabel(comment) {
    return [comment.section_number, comment.section_heading].filter(Boolean).join(' ');
  }

  let toastTimer = 0;
  function showToast(message) {
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 2600);
  }

  function flash(node) {
    node.classList.remove('fb-flash');
    void node.offsetWidth;
    node.classList.add('fb-flash');
  }

  async function api(method, url, body) {
    const options = { method, cache: 'no-store', headers: {} };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(url, options);
    } catch (error) {
      throw new Error('The design-site server is not answering, so feedback cannot be saved right now.');
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch (error) {
      payload = null;
    }
    if (!response.ok || !payload) throw new Error((payload && payload.error) || `The server answered ${response.status}.`);
    return payload;
  }

  // ---------- Text index: the document as one string, with each character mapped back to the DOM ----------

  // Whitespace runs and block boundaries become a single space, so a quote reads naturally and still
  // matches after the document is re-rendered. Those spaces are "virtual": they have no character of
  // their own and carry the position of the character that follows.
  function buildIndex() {
    const chars = [];
    const nodes = [];
    const offsets = [];
    const virtual = [];
    const headingStarts = new Map();
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (node.parentElement.closest(SKIP_SELECTOR) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    let lastBlock = null;
    let needSpace = false;

    while (walker.nextNode()) {
      const node = walker.currentNode;
      const block = node.parentElement.closest(BLOCK_SELECTOR) || content;
      const heading = /^H[1-6]$/.test(block.tagName) ? block : null;
      if (block !== lastBlock) {
        needSpace = true;
        lastBlock = block;
      }
      const value = node.nodeValue;
      for (let offset = 0; offset < value.length; offset++) {
        const code = value.charCodeAt(offset);
        if (code === 32 || code === 160 || (code >= 9 && code <= 13)) {
          needSpace = true;
          continue;
        }
        if (needSpace && chars.length) {
          chars.push(' ');
          nodes.push(node);
          offsets.push(offset);
          virtual.push(1);
        }
        needSpace = false;
        if (heading && !headingStarts.has(heading)) headingStarts.set(heading, chars.length);
        chars.push(value[offset]);
        nodes.push(node);
        offsets.push(offset);
        virtual.push(0);
      }
    }

    const text = chars.join('');
    let previousStart = 0;
    state.sections.forEach((section) => {
      section.start = headingStarts.has(section.element) ? headingStarts.get(section.element) : previousStart;
      previousStart = section.start;
    });
    state.sections.forEach((section, position) => {
      const next = state.sections[position + 1];
      section.end = next ? next.start : text.length;
    });
    state.index = { text, nodes, offsets, virtual };
  }

  function sectionAt(position) {
    let low = 0;
    let high = state.sections.length - 1;
    let found = null;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (state.sections[middle].start <= position) {
        found = state.sections[middle];
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return found;
  }

  // Index range covered by a DOM range, or null when it holds no quotable text.
  function locate(range) {
    const { nodes, offsets, virtual } = state.index;
    const firstWhere = (test) => {
      let low = 0;
      let high = nodes.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (test(middle)) high = middle;
        else low = middle + 1;
      }
      return low;
    };
    let start;
    let end;
    try {
      start = firstWhere((i) => range.comparePoint(nodes[i], offsets[i]) >= 0);
      end = firstWhere((i) => range.comparePoint(nodes[i], offsets[i] + 1) > 0);
    } catch (error) {
      return null;
    }
    end = Math.min(end, start + MAX_QUOTE_CHARS);
    while (start < end && virtual[start]) start++;
    while (end > start && virtual[end - 1]) end--;
    return end > start ? { start, end } : null;
  }

  // ---------- Anchoring comments to the current document ----------

  function findSection(comment) {
    const number = comment.section_number || null;
    const title = comment.section_heading || null;
    const sections = state.sections;
    return (
      (number && title && sections.find((section) => section.number === number && section.title === title)) ||
      (title && sections.find((section) => section.title === title)) ||
      (number && sections.find((section) => section.number === number)) ||
      (comment.section_anchor && sections.find((section) => section.id === comment.section_anchor)) ||
      null
    );
  }

  // How well the text around a candidate position matches what surrounded the quote originally.
  function scoreContext(comment, start, end) {
    const { text } = state.index;
    const wantedBefore = normalise(comment.context_before);
    const wantedAfter = normalise(comment.context_after);
    const before = text.slice(Math.max(0, start - wantedBefore.length - 2), start).trimEnd();
    const after = text.slice(end, end + wantedAfter.length + 2).trimStart();
    let backward = 0;
    while (backward < wantedBefore.length && backward < before.length && before[before.length - 1 - backward] === wantedBefore[wantedBefore.length - 1 - backward]) backward++;
    let forward = 0;
    while (forward < wantedAfter.length && forward < after.length && after[forward] === wantedAfter[forward]) forward++;
    return { backward, forward, total: backward + forward };
  }

  // A match outside the comment's own section counts only when it is clearly the same passage that
  // moved: a long quote, or one whose surroundings came with it. A short phrase that merely recurs
  // elsewhere is not the commented text.
  function isSamePassage(comment, hit) {
    const { backward, forward, total } = hit.context;
    return normalise(comment.quote).length >= LONG_QUOTE_CHARS || (backward >= SIDE_CONTEXT_MATCH && forward >= SIDE_CONTEXT_MATCH) || total >= TOTAL_CONTEXT_MATCH;
  }

  function findQuote(comment, from, to) {
    const { text } = state.index;
    const quote = normalise(comment.quote);
    if (!quote) return null;
    let best = null;
    let position = text.indexOf(quote, from);
    while (position !== -1 && position + quote.length <= to) {
      const context = scoreContext(comment, position, position + quote.length);
      if (!best || context.total > best.context.total) best = { start: position, end: position + quote.length, context };
      position = text.indexOf(quote, position + 1);
    }
    return best;
  }

  // anchor.state: 'general' | 'section' | 'anchored' (quote found) | 'changed' (quote gone).
  // anchor.section is null when the section itself is no longer in the document.
  function resolveAnchors() {
    state.anchors = new Map();
    state.comments.forEach((comment) => {
      const kind = kindOf(comment);
      const anchor = { state: kind === 'general' ? 'general' : 'section', section: null, start: -1, end: -1 };
      if (kind !== 'general') anchor.section = findSection(comment);
      if (kind === 'passage') {
        let hit = anchor.section && findQuote(comment, anchor.section.start, anchor.section.end);
        if (!hit) {
          const elsewhere = findQuote(comment, 0, state.index.text.length);
          if (elsewhere && isSamePassage(comment, elsewhere)) hit = elsewhere;
        }
        if (hit) {
          anchor.state = 'anchored';
          anchor.start = hit.start;
          anchor.end = hit.end;
          anchor.section = sectionAt(hit.start) || anchor.section;
        } else {
          anchor.state = 'changed';
        }
      }
      state.anchors.set(comment.id, anchor);
    });
  }

  // ---------- Marks ----------

  function clearMarks() {
    content.querySelectorAll('mark.fb-mark').forEach((mark) => {
      const parent = mark.parentNode;
      mark.replaceWith(...mark.childNodes);
      parent.normalize();
    });
  }

  function applyMarks() {
    const { nodes, offsets, virtual } = state.index;
    const byId = new Map(state.comments.map((comment) => [comment.id, comment]));
    const perNode = new Map();

    const collect = (start, end, id) => {
      let i = start;
      while (i < end) {
        const node = nodes[i];
        let from = -1;
        let to = -1;
        while (i < end && nodes[i] === node) {
          if (!virtual[i]) {
            if (from < 0) from = offsets[i];
            to = offsets[i] + 1;
          }
          i++;
        }
        if (from >= 0) {
          if (!perNode.has(node)) perNode.set(node, []);
          perNode.get(node).push({ from, to, id });
        }
      }
    };

    state.anchors.forEach((anchor, id) => {
      if (anchor.state === 'anchored') collect(anchor.start, anchor.end, id);
    });
    if (state.pending && state.pending.kind === 'passage') collect(state.pending.start, state.pending.end, PENDING);

    perNode.forEach((segments, node) => {
      const cuts = [...new Set(segments.flatMap((segment) => [segment.from, segment.to]))].sort((a, b) => a - b);
      // Last piece first: wrapping splits the text node and keeps the earlier part in `node`.
      for (let piece = cuts.length - 2; piece >= 0; piece--) {
        const from = cuts[piece];
        const to = cuts[piece + 1];
        const ids = segments.filter((segment) => segment.from <= from && segment.to >= to).map((segment) => segment.id);
        if (!ids.length) continue;
        const comments = ids.map((id) => byId.get(id)).filter(Boolean);
        let status = PENDING;
        if (comments.length) status = STATUSES.find((name) => comments.some((comment) => statusOf(comment) === name));
        const mark = element('mark', `fb-mark fb-${status}`);
        mark.dataset.fb = ids.join(' ');
        if (comments.length) mark.title = shorten(comments.map((comment) => comment.comment).join('\n\n'), 300);
        const range = document.createRange();
        range.setStart(node, from);
        range.setEnd(node, to);
        range.surroundContents(mark);
      }
    });
  }

  function findMark(id) {
    return [...content.querySelectorAll('mark.fb-mark')].find((mark) => mark.dataset.fb.split(' ').includes(id)) || null;
  }

  // ---------- Controls beside headings ----------

  function addHeadingTools() {
    state.sections.forEach((section) => {
      if (section.level < 2) return;
      const tools = element('span', 'fb-heading-tools');
      const add = element('button', 'fb-add');
      add.type = 'button';
      add.innerHTML = COMMENT_ICON;
      add.title = 'Comment on this section';
      add.setAttribute('aria-label', `Comment on section ${sectionLabel(section)}`);
      add.addEventListener('click', () => openComposer({ kind: 'section', section }, add.getBoundingClientRect()));
      const count = element('button', 'fb-count');
      count.type = 'button';
      count.hidden = true;
      count.addEventListener('click', () => {
        setPanelOpen(true);
        focusGroup(section.id);
      });
      tools.append(count, add);
      section.element.insertBefore(tools, section.element.querySelector('.anchor'));
      section.count = count;
    });
  }

  function updateHeadingTools() {
    state.sections.forEach((section) => {
      if (!section.count) return;
      const here = state.comments.filter((comment) => state.anchors.get(comment.id).section === section);
      const open = here.filter((comment) => statusOf(comment) === 'open').length;
      section.count.hidden = !here.length;
      section.count.textContent = String(here.length);
      section.count.classList.toggle('has-open', open > 0);
      section.count.title = `${here.length} comment${here.length === 1 ? '' : 's'} on this section, ${open} open. Show in the feedback panel.`;
    });
  }

  // ---------- Panel ----------

  // Comments in reading order: general first, then by section, then those whose section is gone.
  function groupComments(comments) {
    const groups = [];
    const general = comments.filter((comment) => state.anchors.get(comment.id).state === 'general');
    if (general.length) groups.push({ key: 'general', title: 'General feedback', section: null, comments: general });

    const rank = (comment) => {
      const anchor = state.anchors.get(comment.id);
      if (anchor.state === 'section') return -1;
      return anchor.state === 'anchored' ? anchor.start : Number.MAX_SAFE_INTEGER;
    };
    state.sections.forEach((section) => {
      const here = comments.filter((comment) => state.anchors.get(comment.id).section === section);
      if (!here.length) return;
      here.sort((a, b) => rank(a) - rank(b));
      groups.push({ key: section.id, title: sectionLabel(section), section, comments: here });
    });

    const orphaned = comments.filter((comment) => {
      const anchor = state.anchors.get(comment.id);
      return anchor.state !== 'general' && !anchor.section;
    });
    if (orphaned.length) groups.push({ key: 'orphaned', title: 'Section no longer in the document', section: null, comments: orphaned });
    return groups;
  }

  function renderFilters() {
    const counts = { all: state.comments.length };
    STATUSES.forEach((status) => {
      counts[status] = state.comments.filter((comment) => statusOf(comment) === status).length;
    });
    filters.replaceChildren(
      ...['all', ...STATUSES].map((name) => {
        const button = element('button', 'fb-filter', `${name === 'all' ? 'All' : STATUS_LABELS[name]} ${counts[name]}`);
        button.type = 'button';
        button.dataset.filter = name;
        button.setAttribute('aria-pressed', String(state.filter === name));
        button.addEventListener('click', () => {
          state.filter = name;
          renderPanel();
        });
        return button;
      })
    );
  }

  function jumpTo(comment) {
    const anchor = state.anchors.get(comment.id);
    const mark = anchor.state === 'anchored' ? findMark(comment.id) : null;
    const target = mark || (anchor.section && anchor.section.element);
    if (!target) return;
    if (narrowScreen.matches) setPanelOpen(false);
    target.scrollIntoView({ block: mark ? 'center' : 'start' });
    flash(target);
  }

  function buildCard(comment) {
    const anchor = state.anchors.get(comment.id);
    const status = statusOf(comment);
    const kind = kindOf(comment);
    const card = element('article', `fb-card fb-${status}`);
    card.dataset.id = comment.id;

    const head = element('div', 'fb-card-head');
    head.append(element('span', `fb-pill fb-${status}`, STATUS_LABELS[status]), element('span', 'fb-meta', [comment.id, comment.author_name, formatTime(comment.created_at)].filter(Boolean).join(' · ')));
    card.append(head);

    if (kind === 'passage' && comment.quote) {
      const quote = element('span', 'fb-quote', `“${comment.quote}”`);
      if (anchor.state === 'anchored') {
        const button = element('button', 'fb-quote-button');
        button.type = 'button';
        button.title = 'Show this passage in the document';
        button.append(quote);
        button.addEventListener('click', () => jumpTo(comment));
        card.append(button);
      } else {
        card.append(quote);
        card.append(element('p', 'fb-warning', 'This text is no longer in the document: it has changed since the comment was made.'));
      }
    } else if (kind === 'section') {
      card.append(element('p', 'fb-meta', 'On the whole section'));
    }
    if (kind !== 'general' && !anchor.section) {
      card.append(element('p', 'fb-warning', `Was on section “${recordedSectionLabel(comment)}”, which is no longer in the document.`));
    }

    if (state.editingId === comment.id) {
      const area = element('textarea');
      area.rows = 4;
      area.maxLength = 10000;
      // After a failed save, keep what was typed rather than the stored text.
      const failed = state.cardError && state.cardError.id === comment.id ? state.cardError.draft : null;
      area.value = failed || comment.comment || '';
      area.setAttribute('aria-label', `Edit comment ${comment.id}`);
      area.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) saveEdit(comment, area.value);
      });
      card.append(area);
    } else {
      card.append(element('p', 'fb-comment', comment.comment || ''));
    }

    if (comment.response) {
      const response = element('div', 'fb-response');
      response.append(element('div', 'fb-response-label', 'Response'), element('p', '', comment.response));
      card.append(response);
    }

    if (state.cardError && state.cardError.id === comment.id) card.append(element('p', 'fb-error', state.cardError.message));

    const actions = element('div', 'fb-card-actions');
    const action = (label, handler, className) => {
      const button = element('button', `fb-link-button${className ? ` ${className}` : ''}`, label);
      button.type = 'button';
      button.addEventListener('click', handler);
      return button;
    };
    if (state.editingId === comment.id) {
      actions.append(
        action('Cancel', () => setCardMode(null, null)),
        action('Save', () => saveEdit(comment, card.querySelector('textarea').value))
      );
    } else if (state.deletingId === comment.id) {
      actions.append(
        element('span', 'fb-confirm', 'Delete this comment?'),
        action('Keep', () => setCardMode(null, null)),
        action('Delete', () => deleteComment(comment), 'fb-danger')
      );
    } else if (comment.can_edit !== false) {
      // The hosted app marks other people's comments as not editable; the local file has no such field.
      actions.append(
        action('Edit', () => setCardMode(comment.id, null)),
        action('Delete', () => setCardMode(null, comment.id), 'fb-danger')
      );
    }
    if (actions.childNodes.length) card.append(actions);
    return card;
  }

  function renderPanel() {
    renderFilters();
    list.replaceChildren();
    if (state.loadError) {
      list.append(element('p', 'fb-error', state.loadError));
      return;
    }
    if (!state.comments.length) {
      list.append(
        element('p', 'fb-empty', 'No feedback yet. Select any text in the document and press “Comment”, use the comment button beside a section heading, or press “General feedback” above.')
      );
      return;
    }
    const visible = state.comments.filter((comment) => state.filter === 'all' || statusOf(comment) === state.filter);
    if (!visible.length) {
      list.append(element('p', 'fb-empty', `No ${STATUS_LABELS[state.filter].toLowerCase()} comments.`));
      return;
    }
    groupComments(visible).forEach((group) => {
      const box = element('section', 'fb-group');
      box.dataset.group = group.key;
      const title = element('h3', 'fb-group-title');
      if (group.section) {
        const link = element('a', '', group.title);
        link.href = `#${group.section.id}`;
        link.addEventListener('click', () => {
          if (narrowScreen.matches) setPanelOpen(false);
        });
        title.append(link);
      } else {
        title.textContent = group.title;
      }
      box.append(title, ...group.comments.map(buildCard));
      list.append(box);
    });
    const editor = list.querySelector('textarea');
    if (editor) editor.focus({ preventScroll: true });
  }

  function setCardMode(editingId, deletingId) {
    state.editingId = editingId;
    state.deletingId = deletingId;
    state.cardError = null;
    renderPanel();
  }

  function setPanelOpen(open) {
    if (panel.hidden === !open) return;
    panel.hidden = !open;
    document.body.classList.toggle('fb-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    // The reading column changes width; let the page re-measure what depends on it.
    window.dispatchEvent(new Event('resize'));
  }

  function showCard(id) {
    if (!list.querySelector(`.fb-card[data-id="${CSS.escape(id)}"]`)) {
      state.filter = 'all';
      renderPanel();
    }
    const card = list.querySelector(`.fb-card[data-id="${CSS.escape(id)}"]`);
    if (!card) return;
    card.scrollIntoView({ block: 'nearest' });
    flash(card);
  }

  function focusGroup(key) {
    if (!list.querySelector(`.fb-group[data-group="${CSS.escape(key)}"]`)) {
      state.filter = 'all';
      renderPanel();
    }
    const group = list.querySelector(`.fb-group[data-group="${CSS.escape(key)}"]`);
    if (!group) return;
    group.scrollIntoView({ block: 'start' });
    group.querySelectorAll('.fb-card').forEach(flash);
  }

  function updateToggle() {
    const open = state.comments.filter((comment) => statusOf(comment) === 'open').length;
    openCount.hidden = open === 0;
    openCount.textContent = String(open);
    const total = state.comments.length;
    toggle.setAttribute('aria-label', `Feedback: ${total} comment${total === 1 ? '' : 's'}, ${open} open`);
  }

  // ---------- Redraw everything that depends on the comments ----------

  function refresh() {
    if (!state.documentReady) return;
    clearMarks();
    buildIndex();
    resolveAnchors();
    applyMarks();
    // Marking splits text nodes, so index again for the next selection.
    buildIndex();
    updateHeadingTools();
    renderPanel();
    updateToggle();
  }

  function applyServerState(payload) {
    state.comments = Array.isArray(payload.comments) ? payload.comments : [];
    if (payload.viewer) state.viewer = payload.viewer;
    uploadButton.hidden = !(state.viewer && state.viewer.can_manage);
    state.loadError = null;
    state.editingId = null;
    state.deletingId = null;
    state.cardError = null;
    refresh();
  }

  // Saving can take a second or two; show that something is happening and block a second click.
  function showCardBusy(id, label) {
    const card = list.querySelector(`.fb-card[data-id="${CSS.escape(id)}"]`);
    if (!card) return;
    card.querySelector('.fb-card-actions').replaceChildren(element('span', 'fb-confirm', label));
    const editor = card.querySelector('textarea');
    if (editor) editor.disabled = true;
  }

  async function saveEdit(comment, value) {
    const text = value.trim();
    if (!text) {
      state.cardError = { id: comment.id, message: 'A comment cannot be empty. Delete it instead.' };
      renderPanel();
      return;
    }
    showCardBusy(comment.id, 'Saving…');
    try {
      applyServerState(await api('PATCH', `${API}/${encodeURIComponent(comment.id)}`, { comment: text }));
    } catch (error) {
      state.cardError = { id: comment.id, message: error.message, draft: text };
      renderPanel();
    }
  }

  async function deleteComment(comment) {
    showCardBusy(comment.id, 'Deleting…');
    try {
      applyServerState(await api('DELETE', `${API}/${encodeURIComponent(comment.id)}`));
    } catch (error) {
      state.cardError = { id: comment.id, message: error.message };
      renderPanel();
    }
  }

  // ---------- Comment box ----------

  function placeComposer(rect) {
    ['top', 'left', 'right', 'bottom'].forEach((side) => { composer.style[side] = ''; });
    if (!rect || narrowScreen.matches) return;
    const margin = 12;
    const width = composer.offsetWidth;
    const height = composer.offsetHeight;
    const topLimit = document.querySelector('.topbar').getBoundingClientRect().bottom + margin;
    let top = rect.bottom + 10;
    if (top + height > window.innerHeight - margin) top = rect.top - height - 10;
    top = Math.max(topLimit, Math.min(top, window.innerHeight - height - margin));
    const left = Math.max(margin, Math.min(rect.left, document.documentElement.clientWidth - width - margin));
    composer.style.top = `${Math.round(top)}px`;
    composer.style.left = `${Math.round(left)}px`;
    composer.style.right = 'auto';
    composer.style.bottom = 'auto';
  }

  function openComposer(target, rect) {
    state.pending = target;
    floatButton.hidden = true;
    if (target.kind === 'general') composerTitle.textContent = 'General feedback';
    else if (target.kind === 'section') composerTitle.textContent = `Comment on section ${sectionLabel(target.section)}`;
    else composerTitle.textContent = target.section ? `Comment on a passage in ${sectionLabel(target.section)}` : 'Comment on a passage';
    composerQuote.hidden = target.kind !== 'passage';
    composerQuote.textContent = target.kind === 'passage' ? `“${target.quote}”` : '';
    composerText.value = '';
    composerError.hidden = true;
    composerSave.disabled = false;
    composer.hidden = false;
    placeComposer(rect);
    refresh();
    composerText.focus({ preventScroll: true });
  }

  function closeComposer() {
    if (!state.pending) return;
    state.pending = null;
    composer.hidden = true;
    refresh();
  }

  composer.addEventListener('submit', async (event) => {
    event.preventDefault();
    const target = state.pending;
    const text = composerText.value.trim();
    if (!target) return;
    if (!text) {
      composerError.textContent = 'Write your comment first.';
      composerError.hidden = false;
      composerText.focus();
      return;
    }
    const body = { kind: target.kind, comment: text, document_saved_at: state.savedAt };
    if (target.section) {
      body.section_number = target.section.number;
      body.section_heading = target.section.title;
      body.section_anchor = target.section.id;
    }
    if (target.kind === 'passage') {
      body.quote = target.quote;
      body.context_before = target.contextBefore;
      body.context_after = target.contextAfter;
    }
    composerSave.disabled = true;
    composerSave.textContent = 'Saving…';
    composerError.hidden = true;
    try {
      const payload = await api('POST', API, body);
      state.pending = null;
      composer.hidden = true;
      applyServerState(payload);
      showToast(`Comment saved (${payload.comment.id})`);
    } catch (error) {
      composerError.textContent = `${error.message} Your comment is still here; try Save again.`;
      composerError.hidden = false;
    } finally {
      composerSave.disabled = false;
      composerSave.textContent = 'Save';
    }
  });

  composerText.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) composer.requestSubmit();
  });
  document.getElementById('fb-composer-cancel').addEventListener('click', closeComposer);

  // ---------- Comment button on a text selection ----------

  function getSelectedRange() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    return range.intersectsNode(content) ? range : null;
  }

  let mouseDown = false;
  function updateFloatButton() {
    const range = state.documentReady && !state.pending && !mouseDown ? getSelectedRange() : null;
    const located = range && locate(range);
    if (!located) {
      floatButton.hidden = true;
      return;
    }
    const rects = range.getClientRects();
    const rect = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
    floatButton.hidden = false;
    const width = floatButton.offsetWidth;
    const left = Math.max(8, Math.min(rect.right - width / 2, document.documentElement.clientWidth - width - 8));
    floatButton.style.left = `${Math.round(left + window.scrollX)}px`;
    floatButton.style.top = `${Math.round(rect.bottom + 8 + window.scrollY)}px`;
  }

  let selectionTimer = 0;
  document.addEventListener('selectionchange', () => {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(updateFloatButton, 200);
  });
  document.addEventListener('mousedown', (event) => {
    if (event.target === floatButton) return;
    mouseDown = true;
    floatButton.hidden = true;
  });
  document.addEventListener('mouseup', () => {
    mouseDown = false;
    setTimeout(updateFloatButton, 0);
  });

  // Keep the selection alive while the button is pressed.
  floatButton.addEventListener('mousedown', (event) => event.preventDefault());
  floatButton.addEventListener('click', () => {
    const range = getSelectedRange();
    const located = range && locate(range);
    if (!located) {
      floatButton.hidden = true;
      return;
    }
    const { text } = state.index;
    const rects = range.getClientRects();
    const rect = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
    const target = {
      kind: 'passage',
      section: sectionAt(located.start),
      start: located.start,
      end: located.end,
      quote: text.slice(located.start, located.end),
      contextBefore: text.slice(Math.max(0, located.start - CONTEXT_CHARS), located.start),
      contextAfter: text.slice(located.end, located.end + CONTEXT_CHARS),
    };
    window.getSelection().removeAllRanges();
    openComposer(target, rect);
  });

  // ---------- Panel buttons ----------

  toggle.addEventListener('click', () => setPanelOpen(panel.hidden));
  document.getElementById('fb-close').addEventListener('click', () => setPanelOpen(false));
  document.getElementById('fb-general').addEventListener('click', (event) => {
    openComposer({ kind: 'general', section: null }, event.currentTarget.getBoundingClientRect());
  });

  function buildOpenFeedbackText() {
    const open = state.comments.filter((comment) => statusOf(comment) === 'open');
    const lines = [`Open feedback on "${state.title}": ${open.length} comment${open.length === 1 ? '' : 's'}`];
    let number = 0;
    groupComments(open).forEach((group) => {
      group.comments.forEach((comment) => {
        const anchor = state.anchors.get(comment.id);
        const kind = kindOf(comment);
        let where = 'General feedback';
        if (kind !== 'general') where = `Section ${recordedSectionLabel(comment)}${kind === 'section' ? ' (whole section)' : ''}`;
        number += 1;
        lines.push('', `${number}. [${comment.id}] ${where}`);
        if (kind === 'passage' && comment.quote) {
          lines.push(`   Quote: "${comment.quote}"${anchor.state === 'changed' ? ' (this text has since changed in the document)' : ''}`);
        }
        lines.push(`   Comment: ${String(comment.comment || '').replace(/\r?\n/g, '\n   ')}`);
      });
    });
    return { text: `${lines.join('\n')}\n`, count: open.length };
  }

  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      // Fall through to the older copy command.
    }
    const area = element('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch (error) {
      copied = false;
    }
    area.remove();
    return copied;
  }

  copyButton.addEventListener('click', async () => {
    const existing = panel.querySelector('.fb-copy-fallback');
    if (existing) existing.remove();
    const { text, count } = buildOpenFeedbackText();
    copyStatus.hidden = false;
    if (!count) {
      copyStatus.textContent = 'There are no open comments to copy.';
      return;
    }
    if (await copyToClipboard(text)) {
      copyStatus.textContent = `Copied ${count} open comment${count === 1 ? '' : 's'} to the clipboard.`;
      return;
    }
    copyStatus.textContent = 'The browser did not allow copying. Select the text below and copy it yourself.';
    const area = element('textarea', 'fb-copy-fallback');
    area.readOnly = true;
    area.rows = 8;
    area.value = text;
    copyStatus.after(area);
    area.select();
  });

  // ---------- Replacing the document (hosted app only; the local page reads the file from disk) ----------

  uploadButton.addEventListener('click', () => uploadFile.click());
  uploadFile.addEventListener('change', async () => {
    const file = uploadFile.files[0];
    uploadFile.value = '';
    if (!file) return;
    copyStatus.hidden = false;
    if (file.size > MAX_DOCUMENT_BYTES) {
      copyStatus.textContent = 'That file is larger than 4 MB, which is more than the page accepts.';
      return;
    }
    copyStatus.textContent = `Uploading ${file.name}…`;
    uploadButton.disabled = true;
    try {
      const markdown = await file.text();
      await api('PUT', 'api/document', { markdown, saved_at: new Date(file.lastModified).toISOString() });
      copyStatus.textContent = 'Uploaded. Reloading…';
      window.location.reload();
    } catch (error) {
      copyStatus.textContent = `The document was not uploaded. ${error.message}`;
      uploadButton.disabled = false;
    }
  });

  // ---------- Page events ----------

  content.addEventListener('click', (event) => {
    const mark = event.target.closest('mark.fb-mark');
    if (!mark || event.target.closest('a, button') || !window.getSelection().isCollapsed) return;
    const id = mark.dataset.fb.split(' ').find((value) => value !== PENDING);
    if (!id) return;
    setPanelOpen(true);
    showCard(id);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || root.classList.contains('viewer-open')) return;
    if (state.pending) closeComposer();
    else if (state.editingId || state.deletingId) setCardMode(null, null);
    else setPanelOpen(false);
  });

  document.addEventListener('design-site:rendered', (event) => {
    const { headings, lastModified, title } = event.detail;
    const saved = lastModified ? new Date(lastModified) : null;
    state.savedAt = saved && !Number.isNaN(saved.getTime()) ? saved.toISOString() : null;
    state.title = title;
    state.sections = headings.map((heading) => {
      const match = heading.text.match(SECTION_HEADING);
      return {
        id: heading.id,
        level: heading.level,
        element: heading.element,
        number: match ? match[1] : null,
        title: match ? match[2] : heading.text,
        start: 0,
        end: 0,
        count: null,
      };
    });
    addHeadingTools();
    state.documentReady = true;
    refresh();
  });

  api('GET', API)
    .then(applyServerState)
    .catch((error) => {
      state.loadError = `Your feedback could not be loaded. ${error.message}`;
      refresh();
    });
  renderFilters();
  updateToggle();
})();

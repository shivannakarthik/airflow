(function () {
  'use strict';

  const SOURCE_URL = 'doc.md';
  const STEP_URL = 'step-run.md';
  const MERMAID_URL = 'vendor/mermaid/mermaid.min.js';
  const THEME_KEY = 'design-site:theme';
  const POSITION_KEY = 'design-site:position';
  // Distance from the viewport top at which a heading counts as "current"; clears the sticky top bar.
  const HEADING_LINE = 76;
  const INLINE_MIN_SCALE = 0.72;
  const VIEWER_MIN_SCALE = 0.9;

  // Mermaid's "base" theme, coloured to match the page palette in style.css.
  const DIAGRAM_COLORS_LIGHT = {
    background: '#f6f7f9',
    primaryColor: '#ffffff',
    primaryTextColor: '#1f2328',
    primaryBorderColor: '#98a3b3',
    secondaryColor: '#e8effd',
    secondaryTextColor: '#1f2328',
    secondaryBorderColor: '#98a3b3',
    tertiaryColor: '#eceff3',
    tertiaryTextColor: '#1f2328',
    tertiaryBorderColor: '#c9d0da',
    lineColor: '#5d6772',
    textColor: '#1f2328',
    clusterBkg: '#eceff3',
    clusterBorder: '#c9d0da',
    edgeLabelBackground: '#f6f7f9',
    actorBkg: '#ffffff',
    actorBorder: '#98a3b3',
    actorTextColor: '#1f2328',
    actorLineColor: '#98a3b3',
    signalColor: '#3d4650',
    signalTextColor: '#1f2328',
    labelBoxBkgColor: '#ffffff',
    labelBoxBorderColor: '#98a3b3',
    labelTextColor: '#1f2328',
    loopTextColor: '#1f2328',
    noteBkgColor: '#fff6d1',
    noteBorderColor: '#d9c06a',
    noteTextColor: '#1f2328',
    activationBkgColor: '#e8effd',
    activationBorderColor: '#98a3b3',
    sequenceNumberColor: '#ffffff',
  };
  const DIAGRAM_COLORS_DARK = {
    background: '#151a20',
    primaryColor: '#232b36',
    primaryTextColor: '#dde3ea',
    primaryBorderColor: '#5c6878',
    secondaryColor: '#1b2942',
    secondaryTextColor: '#dde3ea',
    secondaryBorderColor: '#5c6878',
    tertiaryColor: '#1a2028',
    tertiaryTextColor: '#dde3ea',
    tertiaryBorderColor: '#3b4553',
    lineColor: '#9aa5b2',
    textColor: '#dde3ea',
    clusterBkg: '#1a2028',
    clusterBorder: '#3b4553',
    edgeLabelBackground: '#151a20',
    actorBkg: '#232b36',
    actorBorder: '#5c6878',
    actorTextColor: '#dde3ea',
    actorLineColor: '#5c6878',
    signalColor: '#b3bdc9',
    signalTextColor: '#dde3ea',
    labelBoxBkgColor: '#232b36',
    labelBoxBorderColor: '#5c6878',
    labelTextColor: '#dde3ea',
    loopTextColor: '#dde3ea',
    noteBkgColor: '#3a3320',
    noteBorderColor: '#74683a',
    noteTextColor: '#ece3c4',
    activationBkgColor: '#1b2942',
    activationBorderColor: '#5c6878',
    sequenceNumberColor: '#0f1216',
  };
  const SECTION_NUMBER = /^(\d+(?:\.\d+)*)\.?\s/;
  const SECTION_REFERENCE = /\b([Ss]ection(s?)\s+)(\d+(?:\.\d+)*)((?:(?:\s*,\s*|\s+and\s+|\s+or\s+|\s+to\s+)\d+(?:\.\d+)*)*)/g;

  const root = document.documentElement;
  const content = document.getElementById('content');
  const tocNav = document.getElementById('toc');
  const tocList = document.getElementById('toc-list');
  const stepContent = document.getElementById('step-content');
  const stepTocNav = document.getElementById('step-toc');
  const stepTocList = document.getElementById('step-toc-list');
  const tocToggle = document.getElementById('toc-toggle');
  const tocExpand = document.getElementById('toc-expand');
  const docTitle = document.getElementById('doc-title');
  const docMeta = document.getElementById('doc-meta');
  const viewer = document.getElementById('diagram-viewer');
  const viewerStage = document.getElementById('diagram-viewer-stage');
  const viewerClose = document.getElementById('diagram-viewer-close');

  let headings = [];
  let tocLinks = new Map();
  let stepHeadings = [];
  let stepTocLinks = new Map();
  let documentTitleText = 'Design document';
  let stepTitleText = 'How a step runs';
  let documentMetaText = '';
  let stepMetaText = '';
  let diagrams = [];
  let diagramPass = 0;
  let mermaidLoading = null;
  let activeId = null;
  let readerMoved = false;
  let viewerReturnFocus = null;

  // ---------- Theme ----------

  function readStoredTheme() {
    try {
      const stored = localStorage.getItem(THEME_KEY);
      return stored === 'light' || stored === 'dark' ? stored : null;
    } catch (error) {
      return null;
    }
  }

  function applyTheme(theme) {
    if (root.dataset.theme === theme) return;
    root.dataset.theme = theme;
    renderDiagrams();
  }

  document.getElementById('theme-toggle').addEventListener('click', () => {
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch (error) {
      // Private browsing: the choice simply lasts for this page view.
    }
    applyTheme(next);
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (event) => {
    if (!readStoredTheme()) applyTheme(event.matches ? 'dark' : 'light');
  });

  // ---------- Markdown ----------

  function escapeHtml(text) {
    return text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  }

  function stripFrontmatter(markdown) {
    return markdown.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  }

  function slugify(text, used) {
    const base = text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-') || 'section';
    let slug = base;
    let suffix = 0;
    while (used.has(slug)) slug = `${base}-${++suffix}`;
    used.add(slug);
    return slug;
  }

  function prepareHeadings(holder, idPrefix = '') {
    const used = new Set(['top', 'toc', 'content', 'step-run', 'step-run-layout', 'step-content', 'step-toc']);
    const found = [];
    holder.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((heading) => {
      const text = heading.textContent.trim();
      const slug = slugify(text, used);
      heading.id = idPrefix ? `${idPrefix}${slug}` : slug;
      const anchor = document.createElement('a');
      anchor.className = 'anchor';
      anchor.href = `#${heading.id}`;
      anchor.textContent = '#';
      anchor.setAttribute('aria-label', `Link to "${text}"`);
      heading.append(anchor);
      found.push({ element: heading, id: heading.id, level: Number(heading.tagName[1]), text });
    });
    return found;
  }

  function prepareTables(holder) {
    holder.querySelectorAll('table').forEach((table) => {
      const headerCells = [...table.querySelectorAll('thead th')];
      if (headerCells.length && headerCells.every((cell) => !cell.textContent.trim())) table.classList.add('no-head');
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      table.replaceWith(wrap);
      wrap.append(table);
    });
  }

  function prepareCode(holder) {
    const found = [];
    holder.querySelectorAll('pre > code').forEach((code) => {
      const pre = code.parentElement;
      const language = (code.className.match(/language-([\w+-]+)/) || [])[1] || '';

      if (language === 'mermaid') {
        const figure = document.createElement('figure');
        figure.className = 'diagram';
        const canvas = document.createElement('div');
        canvas.className = 'diagram-canvas';
        canvas.innerHTML = '<span class="diagram-status">Rendering diagram…</span>';
        const enlarge = document.createElement('button');
        enlarge.type = 'button';
        enlarge.className = 'diagram-enlarge';
        enlarge.textContent = 'Enlarge';
        enlarge.hidden = true;
        figure.append(enlarge, canvas);
        pre.replaceWith(figure);
        const diagram = { figure, canvas, enlarge, source: code.textContent, naturalWidth: 0 };
        enlarge.addEventListener('click', () => openViewer(diagram));
        found.push(diagram);
        return;
      }

      const block = document.createElement('div');
      block.className = 'code-block';
      if (language) block.dataset.lang = language;
      pre.replaceWith(block);
      block.append(pre);
      if (language && window.hljs && window.hljs.getLanguage(language)) window.hljs.highlightElement(code);
    });
    return found;
  }

  function prepareLinks(holder) {
    holder.querySelectorAll('a[href]').forEach((link) => {
      const href = link.getAttribute('href');
      if (href.startsWith('#')) return;
      let url;
      try {
        url = new URL(href, window.location.href);
      } catch (error) {
        link.removeAttribute('href');
        return;
      }
      if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) {
        link.removeAttribute('href');
      } else if (url.origin !== window.location.origin) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
    });
  }

  // The document cites its own sections as plain text ("section 12.8"); turn those into anchor links.
  function linkSectionReferences(holder, found) {
    const sections = new Map();
    found.forEach((heading) => {
      const match = heading.text.match(SECTION_NUMBER);
      if (match && !sections.has(match[1])) sections.set(match[1], heading);
    });
    if (!sections.size) return;

    const makeLink = (label, number) => {
      const target = sections.get(number);
      if (!target) return document.createTextNode(label);
      const link = document.createElement('a');
      link.className = 'xref';
      link.href = `#${target.id}`;
      link.title = target.text;
      link.textContent = label;
      return link;
    };

    const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement.closest('a, code, pre, h1, h2, h3, h4, h5, h6, figure')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
    const textNodes = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode);

    textNodes.forEach((node) => {
      const text = node.nodeValue;
      SECTION_REFERENCE.lastIndex = 0;
      if (!SECTION_REFERENCE.test(text)) return;
      SECTION_REFERENCE.lastIndex = 0;

      const fragment = document.createDocumentFragment();
      let cursor = 0;
      let match;
      while ((match = SECTION_REFERENCE.exec(text))) {
        const [, word, plural, first, rest] = match;
        fragment.append(text.slice(cursor, match.index), makeLink(word + first, first));
        cursor = match.index + word.length + first.length;
        // "sections 10 and 11": only the plural form may claim the numbers that follow.
        if (plural && rest) {
          rest.split(/(\d+(?:\.\d+)*)/).forEach((part, index) => {
            fragment.append(index % 2 ? makeLink(part, part) : part);
          });
          cursor += rest.length;
        }
        SECTION_REFERENCE.lastIndex = cursor;
      }
      fragment.append(text.slice(cursor));
      node.replaceWith(fragment);
    });
  }

  // ---------- Table of contents ----------

  function fillToc(list, linkMap, found) {
    list.replaceChildren();
    linkMap.clear();
    let currentSection = null;

    found.forEach((heading) => {
      if (heading.level !== 2 && heading.level !== 3) return;
      const item = document.createElement('li');
      item.className = `toc-h${heading.level}`;
      const link = document.createElement('a');
      link.href = `#${heading.id}`;
      link.textContent = heading.text;
      item.append(link);
      linkMap.set(heading.id, link);

      if (heading.level === 2 || !currentSection) {
        list.append(item);
        if (heading.level === 2) {
          currentSection = document.createElement('ol');
          item.append(currentSection);
        }
      } else {
        currentSection.append(item);
      }
    });
  }

  function buildToc() {
    fillToc(tocList, tocLinks, headings);
  }

  function paneState() {
    if (document.body.dataset.view === 'step-run' && stepTocNav && stepHeadings.length) {
      return { headings: stepHeadings, tocLinks: stepTocLinks, tocNav: stepTocNav };
    }
    return { headings, tocLinks, tocNav };
  }

  function findCurrentHeading() {
    const list = paneState().headings;
    let low = 0;
    let high = list.length - 1;
    let current = null;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (list[middle].element.getBoundingClientRect().top <= HEADING_LINE + 1) {
        current = list[middle];
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return current;
  }

  function updateActiveHeading() {
    const pane = paneState();
    const current = findCurrentHeading();
    const id = current ? current.id : null;
    if (id === activeId) return;
    activeId = id;

    pane.tocNav.querySelectorAll('a.active').forEach((link) => link.classList.remove('active'));
    pane.tocNav.querySelectorAll('.toc-h2.open').forEach((item) => item.classList.remove('open'));

    const link = id ? pane.tocLinks.get(id) : null;
    if (!link) return;
    link.classList.add('active');
    const section = link.closest('.toc-h2');
    if (section) section.classList.add('open');

    const linkBox = link.getBoundingClientRect();
    const navBox = pane.tocNav.getBoundingClientRect();
    if (linkBox.top < navBox.top + 48 || linkBox.bottom > navBox.bottom - 48) {
      pane.tocNav.scrollTop += linkBox.top - navBox.top - navBox.height / 2;
    }
  }

  function setTocOpen(open) {
    document.body.classList.toggle('toc-open', open);
    tocToggle.setAttribute('aria-expanded', String(open));
  }

  tocToggle.addEventListener('click', () => setTocOpen(!document.body.classList.contains('toc-open')));
  document.getElementById('toc-backdrop').addEventListener('click', () => setTocOpen(false));
  tocList.addEventListener('click', (event) => {
    if (event.target.closest('a')) setTocOpen(false);
  });
  const stepTocBackdrop = document.getElementById('step-toc-backdrop');
  if (stepTocBackdrop) stepTocBackdrop.addEventListener('click', () => setTocOpen(false));
  if (stepTocList) {
    stepTocList.addEventListener('click', (event) => {
      if (event.target.closest('a')) setTocOpen(false);
    });
  }
  const stepTocExpand = document.getElementById('step-toc-expand');
  if (stepTocExpand && stepTocNav) {
    stepTocExpand.addEventListener('click', () => {
      const expanded = stepTocNav.classList.toggle('expand-all');
      stepTocExpand.textContent = expanded ? 'Collapse' : 'Expand all';
      stepTocExpand.setAttribute('aria-pressed', String(expanded));
    });
  }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setTocOpen(false);
  });

  tocExpand.addEventListener('click', () => {
    const expanded = tocNav.classList.toggle('expand-all');
    tocExpand.textContent = expanded ? 'Collapse' : 'Expand all';
    tocExpand.setAttribute('aria-pressed', String(expanded));
  });

  // ---------- Reading position ----------

  function savePosition() {
    if (document.body.dataset.view === 'step-run') return;
    if (!headings.length) return;
    const current = findCurrentHeading();
    const position = current
      ? { id: current.id, offset: Math.round(HEADING_LINE - current.element.getBoundingClientRect().top) }
      : { id: null, offset: Math.round(window.scrollY) };
    try {
      sessionStorage.setItem(POSITION_KEY, JSON.stringify(position));
    } catch (error) {
      // Storage unavailable: a reload starts from the top or the URL hash.
    }
  }

  function readSavedPosition() {
    try {
      return JSON.parse(sessionStorage.getItem(POSITION_KEY));
    } catch (error) {
      return null;
    }
  }

  function scrollToHash() {
    if (window.location.hash.length < 2) return;
    let id;
    try {
      id = decodeURIComponent(window.location.hash.slice(1));
    } catch (error) {
      return;
    }
    const target = document.getElementById(id);
    if (target) target.scrollIntoView();
  }

  // A reload returns to where the reader was, measured from the nearest heading so it survives
  // edits elsewhere in the document; a fresh visit follows the URL hash.
  function applyInitialPosition() {
    if (document.body.dataset.view === 'step-run') {
      updateActiveHeading();
      return;
    }
    const navigation = performance.getEntriesByType('navigation')[0];
    const saved = navigation && navigation.type === 'reload' ? readSavedPosition() : null;
    if (!saved) {
      scrollToHash();
    } else if (saved.id) {
      const target = document.getElementById(saved.id);
      if (target) window.scrollTo(0, target.getBoundingClientRect().top + window.scrollY - HEADING_LINE + saved.offset);
    } else {
      window.scrollTo(0, saved.offset);
    }
    updateActiveHeading();
  }

  let scrollFrame = 0;
  let saveTimer = 0;
  window.addEventListener(
    'scroll',
    () => {
      if (!scrollFrame) {
        scrollFrame = requestAnimationFrame(() => {
          scrollFrame = 0;
          updateActiveHeading();
        });
      }
      clearTimeout(saveTimer);
      saveTimer = setTimeout(savePosition, 200);
    },
    { passive: true }
  );
  window.addEventListener('pagehide', savePosition);
  ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach((type) => {
    window.addEventListener(type, () => { readerMoved = true; }, { passive: true });
  });

  // ---------- Diagrams ----------

  function loadMermaid() {
    if (!mermaidLoading) {
      mermaidLoading = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = MERMAID_URL;
        script.onload = () => (window.mermaid ? resolve(window.mermaid) : reject(new Error('mermaid did not initialise')));
        script.onerror = () => reject(new Error(`could not load ${MERMAID_URL}`));
        document.head.append(script);
      });
    }
    return mermaidLoading;
  }

  // Mermaid shrinks a diagram to the column width, which makes wide ones unreadable. Keep labels at
  // INLINE_MIN_SCALE of their natural size or more and let the figure scroll sideways instead.
  function sizeDiagram(diagram) {
    const svg = diagram.canvas.querySelector('svg');
    const viewBox = svg && svg.viewBox.baseVal;
    diagram.naturalWidth = viewBox && viewBox.width ? viewBox.width : 0;
    if (!diagram.naturalWidth) return;
    const natural = diagram.naturalWidth;
    svg.removeAttribute('height');
    svg.style.maxWidth = 'none';
    svg.style.width = `min(${natural}px, max(100%, ${natural * INLINE_MIN_SCALE}px))`;
    svg.style.height = 'auto';
  }

  function updateEnlargeButtons() {
    diagrams.forEach((diagram) => {
      const svg = diagram.canvas.querySelector('svg');
      diagram.enlarge.hidden = !svg || diagram.naturalWidth <= svg.getBoundingClientRect().width + 1;
    });
  }

  function openViewer(diagram) {
    const svg = diagram.canvas.querySelector('svg');
    if (!svg) return;
    const copy = svg.cloneNode(true);
    const natural = diagram.naturalWidth;
    copy.style.width = `max(min(${natural}px, 100%), ${natural * VIEWER_MIN_SCALE}px)`;
    viewerStage.replaceChildren(copy);
    viewerReturnFocus = diagram.enlarge;
    viewer.hidden = false;
    root.classList.add('viewer-open');
    viewerClose.focus();
  }

  function closeViewer() {
    if (viewer.hidden) return;
    viewer.hidden = true;
    root.classList.remove('viewer-open');
    viewerStage.replaceChildren();
    if (viewerReturnFocus) viewerReturnFocus.focus({ preventScroll: true });
    viewerReturnFocus = null;
  }

  viewerClose.addEventListener('click', closeViewer);
  viewer.addEventListener('click', (event) => {
    if (!event.target.closest('svg, button')) closeViewer();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeViewer();
  });
  window.addEventListener('resize', updateEnlargeButtons);

  function showDiagramFailure(diagram, message) {
    diagram.figure.classList.add('failed');
    diagram.enlarge.hidden = true;
    diagram.naturalWidth = 0;
    const status = document.createElement('div');
    status.className = 'diagram-status';
    status.textContent = `This diagram could not be rendered: ${message}`;
    const pre = document.createElement('pre');
    pre.textContent = diagram.source;
    diagram.canvas.replaceChildren(status, pre);
  }

  async function renderDiagrams() {
    if (!diagrams.length) return;
    const pass = ++diagramPass;
    root.dataset.diagrams = 'rendering';

    let mermaid;
    try {
      mermaid = await loadMermaid();
    } catch (error) {
      console.error('Mermaid failed to load:', error);
      diagrams.forEach((diagram) => showDiagramFailure(diagram, error.message));
      root.dataset.diagrams = 'failed';
      return;
    }
    if (pass !== diagramPass) return;

    const dark = root.dataset.theme === 'dark';
    const fontFamily = getComputedStyle(document.body).fontFamily;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: 'base',
      fontFamily,
      themeVariables: { ...(dark ? DIAGRAM_COLORS_DARK : DIAGRAM_COLORS_LIGHT), darkMode: dark, fontFamily },
    });

    let failures = 0;
    for (const [index, diagram] of diagrams.entries()) {
      try {
        const { svg } = await mermaid.render(`diagram-${pass}-${index}`, diagram.source);
        if (pass !== diagramPass) return;
        diagram.figure.classList.remove('failed');
        diagram.canvas.innerHTML = svg;
        sizeDiagram(diagram);
      } catch (error) {
        if (pass !== diagramPass) return;
        failures += 1;
        console.error(`Mermaid diagram ${index + 1} failed to render:`, error);
        showDiagramFailure(diagram, error && error.message ? error.message : String(error));
      }
    }
    updateEnlargeButtons();
    root.dataset.diagrams = failures ? 'failed' : 'ready';

    // Diagrams change the page height; re-anchor unless the reader has already started scrolling.
    if (!readerMoved) applyInitialPosition();
  }

  // ---------- Load ----------

  function showError(title, detail) {
    const box = document.createElement('div');
    box.className = 'error-box';
    const heading = document.createElement('h2');
    heading.textContent = title;
    const text = document.createElement('p');
    text.textContent = detail;
    box.append(heading, text);
    content.replaceChildren(box);
  }

  function formatSaved(lastModified) {
    const saved = lastModified ? new Date(lastModified) : null;
    if (!saved || Number.isNaN(saved.getTime())) return '';
    return `Source saved ${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(saved)}`;
  }

  function showSourceTime(lastModified) {
    documentMetaText = formatSaved(lastModified);
    if (!documentMetaText) return;
    docMeta.title = 'The Markdown file is read fresh on every page load. Reload to see the latest revision.';
    if (document.body.dataset.view !== 'step-run') docMeta.textContent = documentMetaText;
  }

  function syncChrome() {
    const onStep = document.body.dataset.view === 'step-run';
    const title = onStep ? stepTitleText : documentTitleText;
    document.title = title;
    docTitle.textContent = title;
    docTitle.href = onStep ? '#step-run' : '#top';
    docMeta.textContent = onStep ? stepMetaText : documentMetaText;
  }

  function scrollStepHash() {
    if (!location.hash.startsWith('#step-run-')) return;
    let id;
    try {
      id = decodeURIComponent(location.hash.slice(1));
    } catch (error) {
      return;
    }
    const target = document.getElementById(id);
    if (target) target.scrollIntoView();
  }

  function onStepView(view) {
    activeId = null;
    syncChrome();
    if (view === 'step-run') {
      if (location.hash.startsWith('#step-run-')) scrollStepHash();
      else window.scrollTo(0, 0);
    } else if (view === 'document' && location.hash === '#document') {
      window.scrollTo(0, 0);
    }
    updateActiveHeading();
  }

  // The architecture document and the step-run note share the renderer. Only the document
  // announces design-site:rendered, so comments stay attached to that text.
  function parseMarkdown(markdown, idPrefix) {
    window.marked.use({
      gfm: true,
      renderer: { html: (token) => escapeHtml(token.text) },
    });

    const holder = document.createElement('div');
    holder.innerHTML = window.marked.parse(stripFrontmatter(markdown));

    const found = prepareHeadings(holder, idPrefix);
    prepareTables(holder);
    const foundDiagrams = prepareCode(holder);
    prepareLinks(holder);
    linkSectionReferences(holder, found);
    return { found, diagrams: foundDiagrams, nodes: [...holder.childNodes] };
  }

  function render(markdown, lastModified) {
    const parsed = parseMarkdown(markdown, '');
    content.replaceChildren(...parsed.nodes);
    headings = parsed.found;
    diagrams = parsed.diagrams;

    const title = headings.find((heading) => heading.level === 1);
    if (title) documentTitleText = title.text;

    buildToc();
    document.dispatchEvent(
      new CustomEvent('design-site:rendered', {
        detail: { headings, lastModified, title: title ? title.text : documentTitleText },
      })
    );
    syncChrome();
    applyInitialPosition();
    renderDiagrams();
  }

  function renderStep(markdown, lastModified) {
    if (!stepContent || !stepTocList) return;
    const parsed = parseMarkdown(markdown, 'step-run-');
    stepContent.replaceChildren(...parsed.nodes);
    stepHeadings = parsed.found;
    diagrams = diagrams.concat(parsed.diagrams);

    const title = stepHeadings.find((heading) => heading.level === 1);
    if (title) stepTitleText = title.text;
    stepMetaText = formatSaved(lastModified);
    fillToc(stepTocList, stepTocLinks, stepHeadings);
    syncChrome();
    if (parsed.diagrams.length) renderDiagrams();
    if (document.body.dataset.view === 'step-run') onStepView('step-run');
  }

  function showStepError(title, detail) {
    if (!stepContent) return;
    const box = document.createElement('div');
    box.className = 'error-box';
    const heading = document.createElement('h2');
    heading.textContent = title;
    const text = document.createElement('p');
    text.textContent = detail;
    box.append(heading, text);
    stepContent.replaceChildren(box);
  }

  async function loadStep() {
    if (!window.marked || !stepContent) return;
    let response;
    try {
      response = await fetch(STEP_URL, { cache: 'no-store' });
    } catch (error) {
      showStepError('The note could not be loaded', 'The design-site server is not answering. Restart it and reload this page.');
      return;
    }
    if (!response.ok) {
      showStepError('The note could not be loaded', `The server answered ${response.status} ${response.statusText} for the step-run note.`);
      return;
    }
    try {
      renderStep(await response.text(), response.headers.get('Last-Modified'));
    } catch (error) {
      console.error('Rendering the step-run note failed:', error);
      showStepError('The note could not be rendered', error && error.message ? error.message : String(error));
    }
  }

  async function load() {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

    if (!window.marked) {
      showError('The Markdown renderer did not load', 'vendor/marked/marked.umd.js is missing or failed to load. Check the server and reload.');
      return;
    }

    let response;
    try {
      response = await fetch(SOURCE_URL, { cache: 'no-store' });
    } catch (error) {
      showError('The document could not be loaded', 'The design-site server is not answering. Restart it and reload this page.');
      return;
    }
    if (!response.ok) {
      showError('The document could not be loaded', `The server answered ${response.status} ${response.statusText} for the Markdown source.`);
      return;
    }

    const markdown = await response.text();
    try {
      render(markdown, response.headers.get('Last-Modified'));
    } catch (error) {
      console.error('Rendering failed:', error);
      showError('The document could not be rendered', error && error.message ? error.message : String(error));
      return;
    }
    showSourceTime(response.headers.get('Last-Modified'));
    syncChrome();
  }

  window.DesignStepRun = { onView: onStepView };

  load().then(loadStep);
})();

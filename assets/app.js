/* IVPEK File Browser — v2
 * Manifest-driven static file explorer for GitHub Pages.
 *
 * v2 changes:
 *  - DOCX/DOC: download only (no inline viewer)
 *  - Markdown (.md): rendered to HTML via marked.js
 *  - PDF viewer: text layer for selection + zoom + page navigation
 *  - Favorites (localStorage, star in card / modal)
 *  - Recently viewed (localStorage)
 *  - Light/dark theme toggle (persisted)
 *  - Keyboard navigation: / focus search, V select mode, Esc close, etc.
 *  - Filter chips (file types in current folder)
 *  - Total selected size in selection bar
 *  - Search results show full path
 *  - "Copy path" + "Open in new tab" in modal
 */
(() => {
  'use strict';

  // ===== Config =====
  const FILES_BASE = 'files/';
  const MANIFEST_URL = 'manifest.json';
  const PDF_JS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  const YANDEX_FORM_URL = 'https://forms.yandex.ru/u/6aaa681a5056902f5335bc48';

  const LS_KEYS = {
    view: 'ivpek-view',
    sort: 'ivpek-sort',
    theme: 'ivpek-theme',
    recent: 'ivpek-recent',
  };
  const RECENT_LIMIT = 8;

  // ===== State =====
  const state = {
    manifest: null,
    currentPath: [],
    view: localStorage.getItem(LS_KEYS.view) || 'grid',
    sort: localStorage.getItem(LS_KEYS.sort) || 'name-asc',
    selected: new Set(),
    selectMode: false,
    searchQuery: '',
    searchResults: null,
    recent: loadRecent(),
    filterType: null,    // null = all, or an extension
    currentFile: null,   // file open in modal
    pdfState: null,      // { pdf, currentPage, totalPages, scale, renderTask, textEnabled }
  };

  function loadRecent() {
    try { return JSON.parse(localStorage.getItem(LS_KEYS.recent) || '[]'); }
    catch { return []; }
  }
  function saveRecent() {
    localStorage.setItem(LS_KEYS.recent, JSON.stringify(state.recent));
  }
  function addToRecent(file, path) {
    // Remove if already present
    state.recent = state.recent.filter(r => r.path !== path);
    state.recent.unshift({
      name: file.name,
      path,
      size: file.size,
      type: typeMeta(file.name).label,
      ts: Date.now(),
    });
    state.recent = state.recent.slice(0, RECENT_LIMIT);
    saveRecent();
    renderRecent();
  }

  // ===== DOM =====
  const $ = (id) => document.getElementById(id);
  const treeEl = $('tree');
  const recentEl = $('recent');
  const fileArea = $('file-area');
  const breadcrumbsEl = $('breadcrumbs');
  const statsBarEl = $('stats-bar');
  const filterBarEl = $('filter-bar');
  const searchInput = $('search');
  const sortSelect = $('sort');
  const viewGridBtn = $('view-grid');
  const viewListBtn = $('view-list');
  const btnSelect = $('btn-select');
  const btnDownloadAll = $('btn-download-all');
  const btnTheme = $('btn-theme');
  const btnSubmitWorks = $('btn-submit-works');
  const selBar = $('selection-bar');
  const selCount = $('sel-count');
  const selSize = $('sel-size');
  const selClear = $('sel-clear');
  const selDownload = $('sel-download');
  const modal = $('modal');
  const modalTitle = $('modal-title');
  const modalMeta = $('modal-meta');
  const modalBody = $('modal-body');
  const modalDownload = $('modal-download');
  const modalClose = $('modal-close');
  const modalCopyPath = $('modal-copy-path');
  const modalOpenNew = $('modal-open-new');
  const pdfControls = $('pdf-controls');
  const pdfPrev = $('pdf-prev');
  const pdfNext = $('pdf-next');
  const pdfZoomIn = $('pdf-zoom-in');
  const pdfZoomOut = $('pdf-zoom-out');
  const pdfFit = $('pdf-fit');
  const pdfZoomInfo = $('pdf-zoom-info');
  const pdfCurrent = $('pdf-current');
  const pdfTotal = $('pdf-total');
  const pdfTextToggleInput = $('pdf-text-toggle-input');
  const progressOverlay = $('progress-overlay');
  const progressFill = $('progress-fill');
  const progressText = $('progress-text');
  const progressTitle = $('progress-title');
  const toastsEl = $('toasts');

  // ===== Utils =====
  function fmtSize(bytes) {
    if (bytes == null) return '';
    if (bytes < 1024) return bytes + ' B';
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = bytes / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return v.toFixed(v < 10 ? 1 : 0) + ' ' + units[i];
  }
  function fmtDate(ts) {
    if (!ts) return '';
    const d = new Date(ts * 1000);
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  function extOf(name) {
    const m = /\.([^.]+)$/.exec(name);
    return m ? m[1].toLowerCase() : '';
  }
  function joinPath(segs) { return segs.filter(Boolean).join('/'); }
  function fileUrl(relPath) {
    return FILES_BASE + relPath.split('/').map(encodeURIComponent).join('/');
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  function toast(msg, type = 'info', ms = 3000) {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    toastsEl.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 300); }, ms);
  }
  function debounce(fn, ms) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  }

  // ===== File type metadata =====
  // doc/docx: viewer 'none' — download only (per user request)
  const TYPE_META = {
    pdf:    { icon: '📕', label: 'PDF',    viewer: 'pdf' },
    doc:    { icon: '📘', label: 'DOC',    viewer: 'none' },
    docx:   { icon: '📘', label: 'DOCX',   viewer: 'none' },
    xls:    { icon: '📗', label: 'XLS',    viewer: 'xlsx' },
    xlsx:   { icon: '📗', label: 'XLSX',   viewer: 'xlsx' },
    ppt:    { icon: '📙', label: 'PPT',    viewer: 'none' },
    pptx:   { icon: '📙', label: 'PPTX',   viewer: 'none' },
    jpg:    { icon: '🖼', label: 'JPG',    viewer: 'image' },
    jpeg:   { icon: '🖼', label: 'JPEG',   viewer: 'image' },
    png:    { icon: '🖼', label: 'PNG',    viewer: 'image' },
    gif:    { icon: '🖼', label: 'GIF',    viewer: 'image' },
    svg:    { icon: '🖼', label: 'SVG',    viewer: 'image' },
    webp:   { icon: '🖼', label: 'WEBP',   viewer: 'image' },
    bmp:    { icon: '🖼', label: 'BMP',    viewer: 'image' },
    mp4:    { icon: '🎬', label: 'MP4',    viewer: 'video' },
    webm:   { icon: '🎬', label: 'WEBM',   viewer: 'video' },
    mov:    { icon: '🎬', label: 'MOV',    viewer: 'video' },
    mkv:    { icon: '🎬', label: 'MKV',    viewer: 'video' },
    avi:    { icon: '🎬', label: 'AVI',    viewer: 'video' },
    mp3:    { icon: '🎵', label: 'MP3',    viewer: 'audio' },
    wav:    { icon: '🎵', label: 'WAV',    viewer: 'audio' },
    ogg:    { icon: '🎵', label: 'OGG',    viewer: 'audio' },
    m4a:    { icon: '🎵', label: 'M4A',    viewer: 'audio' },
    txt:    { icon: '📄', label: 'TXT',    viewer: 'text' },
    md:     { icon: '📝', label: 'MD',     viewer: 'markdown' },
    markdown:{ icon: '📝', label: 'MD',    viewer: 'markdown' },
    log:    { icon: '📄', label: 'LOG',    viewer: 'text' },
    csv:    { icon: '📄', label: 'CSV',    viewer: 'text' },
    json:   { icon: '📄', label: 'JSON',   viewer: 'text' },
    yml:    { icon: '⚙', label: 'YML',    viewer: 'text' },
    yaml:   { icon: '⚙', label: 'YAML',   viewer: 'text' },
    ini:    { icon: '⚙', label: 'INI',    viewer: 'text' },
    conf:   { icon: '⚙', label: 'CONF',   viewer: 'text' },
    html:   { icon: '🌐', label: 'HTML',   viewer: 'html' },
    htm:    { icon: '🌐', label: 'HTM',    viewer: 'html' },
    css:    { icon: '🎨', label: 'CSS',    viewer: 'text' },
    js:     { icon: '📜', label: 'JS',     viewer: 'text' },
    xml:    { icon: '📄', label: 'XML',    viewer: 'text' },
    sql:    { icon: '🗄', label: 'SQL',    viewer: 'text' },
    py:     { icon: '🐍', label: 'PY',     viewer: 'text' },
    zip:    { icon: '🗜', label: 'ZIP',    viewer: 'none' },
    rar:    { icon: '🗜', label: 'RAR',    viewer: 'none' },
    '7z':   { icon: '🗜', label: '7Z',     viewer: 'none' },
    tar:    { icon: '🗜', label: 'TAR',    viewer: 'none' },
    gz:     { icon: '🗜', label: 'GZ',     viewer: 'none' },
    db:     { icon: '🗄', label: 'DB',     viewer: 'none' },
    default:{ icon: '📦', label: 'FILE',   viewer: 'none' },
  };
  function typeMeta(name) {
    return TYPE_META[extOf(name)] || TYPE_META.default;
  }

  // ===== Theme =====
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const isLight = theme === 'light';
    $('theme-icon-moon').style.display = isLight ? 'none' : '';
    $('theme-icon-sun').style.display = isLight ? '' : 'none';
  }
  applyTheme(localStorage.getItem(LS_KEYS.theme) || 'dark');
  btnTheme.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'dark';
    const next = cur === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    localStorage.setItem(LS_KEYS.theme, next);
  });

  // Yandex form opens in new tab (already via target="_blank" + href)
  btnSubmitWorks.addEventListener('click', (e) => {
    // The <a> handles navigation; just track
  });

  // ===== Manifest loading =====
  async function loadManifest() {
    try {
      const res = await fetch(MANIFEST_URL + '?t=' + Date.now());
      if (!res.ok) throw new Error('HTTP ' + res.status);
      state.manifest = await res.json();
    } catch (e) {
      fileArea.className = 'file-area empty';
      fileArea.innerHTML = `
        <div class="empty-state">
          <svg width="56" height="56" viewBox="0 0 16 16" fill="currentColor"><path d="M1.75 1.5a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h12.5a.25.25 0 0 0 .25-.25V1.75a.25.25 0 0 0-.25-.25H1.75ZM0 1.75A1.75 1.75 0 0 1 1.75 0h12.5A1.75 1.75 0 0 1 16 1.75v12.5A1.75 1.75 0 0 1 14.25 16H1.75A1.75 1.75 0 0 1 0 14.25Zm4.5 8a.75.75 0 0 1 .75-.75h5a.75.75 0 0 1 0 1.5h-5A.75.75 0 0 1 4.5 9.75Z"/></svg>
          <h3>manifest.json не найден</h3>
          <p>Запустите <code>scripts/generate-manifest.py</code> или дождитесь срабатывания GitHub Action.</p>
          <p style="margin-top:12px;font-size:12px;color:var(--text-dim)">${escapeHtml(String(e))}</p>
        </div>`;
      return;
    }
    renderTree();
    renderStats();
    renderRecent();
    renderCurrent();
  }

  // ===== Tree navigation =====
  function getNodeAtPath(segs) {
    let node = state.manifest.tree;
    for (const s of segs) {
      if (!node.children) return null;
      const found = node.children.find(c => c.name === s && c.type === 'dir');
      if (!found) return null;
      node = found;
    }
    return node;
  }
  function getChildren(segs) {
    const n = getNodeAtPath(segs);
    return n && n.children ? n.children : [];
  }
  function findNodeByPath(path) {
    if (!path) return state.manifest.tree;
    const segs = path.split('/');
    if (segs[segs.length - 1] === '') segs.pop();
    let node = state.manifest.tree;
    for (const s of segs) {
      if (!node || !node.children) return null;
      const found = node.children.find(c => c.name === s);
      if (!found) return null;
      node = found;
    }
    return node;
  }

  function renderTree() {
    if (!state.manifest) return;
    treeEl.innerHTML = '';
    const root = state.manifest.tree;
    const topDirs = (root.children || []).filter(c => c.type === 'dir');
    topDirs.forEach(d => treeEl.appendChild(buildTreeNode(d, [d.name], true)));
    if (topDirs.length === 0) {
      treeEl.innerHTML = '<div class="sidebar-empty">Нет папок</div>';
    }
  }

  function buildTreeNode(node, pathSegs, expanded) {
    const wrap = document.createElement('div');
    const item = document.createElement('div');
    item.className = 'tree-item' + (expanded ? ' expanded' : '');
    item.dataset.path = joinPath(pathSegs);
    item.innerHTML = `
      <span class="tree-toggle">▶</span>
      <span class="ti-icon">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M1.75 1A1.75 1.75 0 0 0 0 2.75v10.5C0 14.216.784 15 1.75 15h12.5A1.75 1.75 0 0 0 16 13.25v-8.5A1.75 1.75 0 0 0 14.25 3H7.5L5.22 1.22A.75.75 0 0 0 4.75 1H1.75Z"/></svg>
      </span>
      <span class="ti-label">${escapeHtml(node.name)}</span>`;
    let childWrap = null;
    const toggle = () => {
      expanded = !expanded;
      item.classList.toggle('expanded', expanded);
      if (expanded) {
        if (!childWrap) {
          childWrap = document.createElement('div');
          childWrap.className = 'tree-children';
          (node.children || []).filter(c => c.type === 'dir').forEach(c => {
            childWrap.appendChild(buildTreeNode(c, [...pathSegs, c.name], false));
          });
          item.after(childWrap);
        }
        childWrap.style.display = '';
      } else if (childWrap) {
        childWrap.style.display = 'none';
      }
    };
    item.addEventListener('click', (e) => {
      if (e.target.closest('.tree-toggle')) { toggle(); return; }
      navigateTo(pathSegs);
    });
    wrap.appendChild(item);
    return wrap;
  }

  function navigateTo(pathSegs) {
    state.currentPath = pathSegs;
    state.searchQuery = '';
    searchInput.value = '';
    state.searchResults = null;
    state.filterType = null;
    updateActiveTree();
    renderBreadcrumbs();
    renderCurrent();
  }

  function updateActiveTree() {
    const currentKey = joinPath(state.currentPath);
    document.querySelectorAll('.tree-item').forEach(el => {
      el.classList.toggle('active', el.dataset.path === currentKey);
    });
  }

  // ===== Recent =====
  function renderRecent() {
    recentEl.innerHTML = '';
    if (state.recent.length === 0) {
      recentEl.innerHTML = '<div class="sidebar-empty">Нет недавно открытых файлов</div>';
      return;
    }
    state.recent.forEach(r => {
      const item = document.createElement('div');
      item.className = 'recent-item';
      const tm = TYPE_META[r.name.split('.').pop().toLowerCase()] || TYPE_META.default;
      item.innerHTML = `
        <span class="ri-icon">${tm.icon}</span>
        <span class="ri-label" title="${escapeHtml(r.path)}">${escapeHtml(r.name)}</span>
        <button class="ri-remove" title="Убрать из списка">×</button>`;
      item.addEventListener('click', (e) => {
        if (e.target.closest('.ri-remove')) {
          state.recent = state.recent.filter(x => x.path !== r.path);
          saveRecent();
          renderRecent();
          return;
        }
        openFileByPath(r.path);
      });
      recentEl.appendChild(item);
    });
  }

  function openFileByPath(path) {
    const node = findNodeByPath(path);
    if (!node || node.type !== 'file') {
      toast('Файл не найден', 'error');
      return;
    }
    openViewer(node, path);
  }

  // ===== Breadcrumbs =====
  function renderBreadcrumbs() {
    breadcrumbsEl.innerHTML = '';
    const mkCrumb = (label, idx) => {
      const el = document.createElement('span');
      el.className = 'crumb';
      el.textContent = label;
      el.addEventListener('click', () => {
        navigateTo(state.currentPath.slice(0, idx));
      });
      return el;
    };
    breadcrumbsEl.appendChild(mkCrumb('🏠 Главная', 0));
    state.currentPath.forEach((seg, i) => {
      const sep = document.createElement('span');
      sep.className = 'crumb-sep';
      sep.textContent = '/';
      breadcrumbsEl.appendChild(sep);
      breadcrumbsEl.appendChild(mkCrumb(seg, i + 1));
    });
  }

  // ===== Stats =====
  function renderStats() {
    if (!state.manifest) return;
    const m = state.manifest;
    const genDate = m.generatedAt ? new Date(m.generatedAt).toLocaleString('ru-RU') : '—';
    statsBarEl.innerHTML = `
      <div class="stat"><span class="stat-dot"></span>Файлов: <span class="stat-value">${m.totalFiles}</span></div>
      <div class="stat">Папок: <span class="stat-value">${m.totalFolders}</span></div>
      <div class="stat">Объём: <span class="stat-value">${fmtSize(m.totalSize)}</span></div>
      <div class="stat">Обновлено: <span class="stat-value">${genDate}</span></div>
      <div class="stat" style="margin-left:auto">Источник: GitHub Pages · обновляется автоматически через GitHub Action</div>
    `;
  }

  // ===== Sorting =====
  function sortChildren(items) {
    const dir = state.sort.endsWith('asc') ? 1 : -1;
    const key = state.sort.split('-')[0];
    const foldersFirst = (a, b) => (b.type === 'dir' ? 1 : 0) - (a.type === 'dir' ? 1 : 0);
    const cmp = {
      name: (a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }),
      size: (a, b) => (a.size || 0) - (b.size || 0),
      modified: (a, b) => (a.modified || 0) - (b.modified || 0),
      type: (a, b) => extOf(a.name).localeCompare(extOf(b.name)),
    }[key] || ((a, b) => a.name.localeCompare(b.name, 'ru'));
    return [...items].sort((a, b) => foldersFirst(a, b) || cmp(a, b) * dir);
  }

  // ===== Filter chips =====
  function renderFilterBar(items) {
    if (state.searchQuery) {
      filterBarEl.innerHTML = '';
      filterBarEl.style.display = 'none';
      return;
    }
    // count file types in current folder
    const counts = {};
    items.forEach(it => {
      if (it.type === 'file') {
        const e = extOf(it.name);
        const label = e.toUpperCase() || 'FILE';
        counts[label] = (counts[label] || 0) + 1;
      }
    });
    const types = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
    if (types.length <= 1) {
      filterBarEl.innerHTML = '';
      filterBarEl.style.display = 'none';
      return;
    }
    filterBarEl.style.display = '';
    filterBarEl.innerHTML = '';
    const allChip = document.createElement('div');
    allChip.className = 'filter-chip all' + (state.filterType === null ? ' active' : '');
    allChip.innerHTML = `Все <span class="chip-count">${items.filter(i => i.type === 'file').length}</span>`;
    allChip.addEventListener('click', () => { state.filterType = null; renderCurrent(); });
    filterBarEl.appendChild(allChip);
    types.forEach(t => {
      const chip = document.createElement('div');
      chip.className = 'filter-chip' + (state.filterType === t ? ' active' : '');
      chip.innerHTML = `${escapeHtml(t)} <span class="chip-count">${counts[t]}</span>`;
      chip.addEventListener('click', () => {
        state.filterType = (state.filterType === t ? null : t);
        renderCurrent();
      });
      filterBarEl.appendChild(chip);
    });
  }

  // ===== Render current folder =====
  function renderCurrent() {
    if (!state.manifest) return;
    fileArea.className = 'file-area';
    fileArea.innerHTML = '';

    let items;
    if (state.searchQuery) {
      items = state.searchResults || [];
    } else {
      items = sortChildren(getChildren(state.currentPath));
    }

    // Filter chips
    if (!state.searchQuery) {
      renderFilterBar(items);
      if (state.filterType) {
        items = items.filter(it => it.type === 'dir' || (extOf(it.name).toUpperCase() === state.filterType));
      }
    } else {
      filterBarEl.innerHTML = '';
      filterBarEl.style.display = 'none';
    }

    if (items.length === 0) {
      fileArea.className = 'file-area empty';
      fileArea.innerHTML = `
        <div class="empty-state">
          <svg width="56" height="56" viewBox="0 0 16 16" fill="currentColor"><path d="M1.75 1.5a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h12.5a.25.25 0 0 0 .25-.25V1.75a.25.25 0 0 0-.25-.25H1.75ZM0 1.75A1.75 1.75 0 0 1 1.75 0h12.5A1.75 1.75 0 0 1 16 1.75v12.5A1.75 1.75 0 0 1 14.25 16H1.75A1.75 1.75 0 0 1 0 14.25Zm4.5 8a.75.75 0 0 1 .75-.75h5a.75.75 0 0 1 0 1.5h-5A.75.75 0 0 1 4.5 9.75Z"/></svg>
          <h3>${state.searchQuery ? 'Ничего не найдено' : (state.filterType ? 'Нет файлов этого типа' : 'Папка пуста')}</h3>
          <p>${state.searchQuery ? 'Попробуйте другой запрос' : (state.filterType ? 'Выберите другой тип' : 'В этой папке нет файлов')}</p>
        </div>`;
      return;
    }

    if (state.view === 'grid') {
      const grid = document.createElement('div');
      grid.className = 'file-grid';
      items.forEach(it => grid.appendChild(buildCard(it)));
      fileArea.appendChild(grid);
    } else {
      const list = document.createElement('div');
      list.className = 'file-list';
      list.appendChild(buildListHeader());
      items.forEach(it => list.appendChild(buildRow(it)));
      fileArea.appendChild(list);
    }
  }

  function buildListHeader() {
    const h = document.createElement('div');
    h.className = 'list-header';
    h.innerHTML = `
      <div>Имя</div>
      <div>Размер</div>
      <div class="lh-type">Тип</div>
      <div class="lh-modified">Изменён</div>
      <div style="text-align:right">Действия</div>`;
    return h;
  }

  function itemPath(it) {
    // In search results, items carry their own _fullPath
    if (state.searchQuery && it._fullPath) return it._fullPath;
    return joinPath([...state.currentPath, it.name]);
  }

  function buildCard(it) {
    const card = document.createElement('div');
    card.className = 'file-card';
    const path = itemPath(it);
    card.dataset.path = path;
    if (state.selected.has(path)) card.classList.add('selected');

    if (it.type === 'dir') {
      const subCount = (it.children || []).length;
      card.innerHTML = `
        <div class="fc-thumb"><span class="fc-icon">📁</span></div>
        <div class="fc-name">${escapeHtml(it.name)}</div>
        <div class="fc-meta"><span>${subCount} элем.</span><span>${fmtSize(it.size || 0)}</span></div>
        <div class="fc-checkbox"></div>`;
      card.addEventListener('click', (e) => {
        if (state.selectMode) { toggleSelect(path, card); return; }
        navigateTo([...state.currentPath, it.name]);
      });
      return card;
    }

    const tm = typeMeta(it.name);
    let thumb = `<span class="fc-icon">${tm.icon}</span>`;
    if (tm.viewer === 'image' && (it.size || 0) < 3 * 1024 * 1024) {
      thumb = `<img loading="lazy" src="${fileUrl(path)}" alt="" onerror="this.parentNode.innerHTML='<span class=&quot;fc-icon&quot;>${tm.icon}</span>'">`;
    }
    const isSearch = !!state.searchQuery;
    card.innerHTML = `
      <div class="fc-thumb">${thumb}</div>
      <div class="fc-name">${escapeHtml(it.name)}</div>
      ${isSearch ? `<div class="fc-path" title="${escapeHtml(path)}">${escapeHtml(path)}</div>` : ''}
      <div class="fc-meta"><span>${tm.label}</span><span>${fmtSize(it.size || 0)}</span></div>
      <div class="fc-checkbox"></div>`;
    card.addEventListener('click', (e) => {
      if (state.selectMode) { toggleSelect(path, card); return; }
      openViewer(it, path);
    });
    return card;
  }

  function buildRow(it) {
    const row = document.createElement('div');
    row.className = 'list-row';
    const path = itemPath(it);
    row.dataset.path = path;
    if (state.selected.has(path)) row.classList.add('selected');

    if (it.type === 'dir') {
      row.innerHTML = `
        <div class="lr-name"><span class="lr-icon">📁</span><span>${escapeHtml(it.name)}</span></div>
        <div class="lr-size">${fmtSize(it.size || 0)}</div>
        <div class="lr-type">Папка</div>
        <div class="lr-modified">${fmtDate(it.modified)}</div>
        <div class="lr-actions"><button class="icon ghost" title="Скачать ZIP" data-act="dl-folder">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M7.25 7.689V1.75a.75.75 0 0 1 1.5 0v5.939l2.030-2.030a.749.749 0 1 1 1.06 1.06l-3.31 3.31a.75.75 0 0 1-1.06 0L4.16 6.719a.749.749 0 1 1 1.06-1.06Z"/><path d="M2.75 14A1.75 1.75 0 0 1 1 12.25v-2.5a.75.75 0 0 1 1.5 0v2.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25v-2.5a.75.75 0 0 1 1.5 0v2.5A1.75 1.75 0 0 1 13.25 14Z"/></svg>
        </button></div>`;
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-act="dl-folder"]')) { e.stopPropagation(); downloadFolderAsZip(it, path); return; }
        if (state.selectMode) { toggleSelect(path, row); return; }
        navigateTo([...state.currentPath, it.name]);
      });
      return row;
    }

    const tm = typeMeta(it.name);
    const isSearch = !!state.searchQuery;
    if (isSearch) row.classList.add('has-path');

    row.innerHTML = `
      <div class="lr-name">
        <div style="display:flex;align-items:center;gap:10px;width:100%">
          <span class="lr-icon">${tm.icon}</span>
          <span>${escapeHtml(it.name)}</span>
        </div>
        ${isSearch ? `<div class="lr-path">${escapeHtml(path)}</div>` : ''}
      </div>
      <div class="lr-size">${fmtSize(it.size || 0)}</div>
      <div class="lr-type">${tm.label}</div>
      <div class="lr-modified">${fmtDate(it.modified)}</div>
      <div class="lr-actions">
        ${tm.viewer !== 'none' ? `<button class="icon ghost" title="Открыть" data-act="open"><svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M3.22 3.22a.75.75 0 0 1 1.06 0L8 6.94l3.72-3.72a.749.749 0 1 1 1.06 1.06L9.06 8l3.72 3.72a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L8 9.06l-3.72 3.72a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z" transform="rotate(45 8 8)"/></svg></button>` : ''}
        <a class="icon ghost" title="Скачать" data-act="download" href="${fileUrl(path)}" download="${escapeHtml(it.name)}" style="display:inline-flex;align-items:center;justify-content:center;text-decoration:none;color:var(--text)">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M7.25 7.689V1.75a.75.75 0 0 1 1.5 0v5.939l2.030-2.030a.749.749 0 1 1 1.06 1.06l-3.31 3.31a.75.75 0 0 1-1.06 0L4.16 6.719a.749.749 0 1 1 1.06-1.06Z"/><path d="M2.75 14A1.75 1.75 0 0 1 1 12.25v-2.5a.75.75 0 0 1 1.5 0v2.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25v-2.5a.75.75 0 0 1 1.5 0v2.5A1.75 1.75 0 0 1 13.25 14Z"/></svg>
        </a>
      </div>`;

    row.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'download') { return; }
      if (act === 'open') { e.stopPropagation(); openViewer(it, path); return; }
      if (state.selectMode) { toggleSelect(path, row); return; }
      if (tm.viewer !== 'none') openViewer(it, path);
      else window.open(fileUrl(path), '_blank');
    });
    return row;
  }

  function countFiles(node) {
    if (node.type === 'file') return 1;
    return (node.children || []).reduce((acc, c) => acc + countFiles(c), 0);
  }

  // ===== Selection =====
  function toggleSelect(path, el) {
    if (state.selected.has(path)) {
      state.selected.delete(path);
      el.classList.remove('selected');
    } else {
      state.selected.add(path);
      el.classList.add('selected');
    }
    updateSelectionBar();
  }
  function computeSelectedSize() {
    let total = 0;
    for (const p of state.selected) {
      const node = findNodeByPath(p);
      if (!node) continue;
      if (node.type === 'file') total += (node.size || 0);
      else total += (node.size || 0);
    }
    return total;
  }
  function updateSelectionBar() {
    const n = state.selected.size;
    if (n === 0) {
      selBar.classList.remove('show');
      state.selectMode = false;
      document.body.classList.remove('select-mode');
      btnSelect.classList.remove('primary');
    } else {
      selBar.classList.add('show');
      selCount.textContent = n + ' выбрано';
      selSize.textContent = '· ' + fmtSize(computeSelectedSize());
    }
  }
  btnSelect.addEventListener('click', () => {
    state.selectMode = !state.selectMode;
    document.body.classList.toggle('select-mode', state.selectMode);
    btnSelect.classList.toggle('primary', state.selectMode);
    if (!state.selectMode) {
      state.selected.clear();
      document.querySelectorAll('.file-card.selected, .list-row.selected').forEach(el => el.classList.remove('selected'));
      updateSelectionBar();
    }
  });
  selClear.addEventListener('click', () => {
    state.selected.clear();
    document.querySelectorAll('.file-card.selected, .list-row.selected').forEach(el => el.classList.remove('selected'));
    updateSelectionBar();
  });
  selDownload.addEventListener('click', () => downloadSelectedAsZip());

  // ===== ZIP download =====
  function showProgress(title) {
    progressTitle.textContent = title;
    progressFill.style.width = '0%';
    progressText.textContent = '0%';
    progressOverlay.classList.add('open');
  }
  function hideProgress() { progressOverlay.classList.remove('open'); }
  function setProgress(p, label) {
    const pct = Math.round(p * 100);
    progressFill.style.width = pct + '%';
    progressText.textContent = label || (pct + '%');
  }

  function flattenDir(node, basePath) {
    const out = [];
    const walk = (n, p) => {
      if (n.type === 'file') {
        out.push({ path: p, name: n.name, url: fileUrl(p), size: n.size });
      } else {
        (n.children || []).forEach(c => walk(c, p ? p + '/' + c.name : c.name));
      }
    };
    walk(node, basePath);
    return out;
  }

  async function buildZip(files, zipName) {
    if (!window.JSZip) { toast('JSZip не загружен', 'error'); return; }
    showProgress('Сборка ZIP: ' + zipName);
    const zip = new JSZip();
    let done = 0;
    const total = files.length;
    for (const f of files) {
      try {
        const blob = await fetch(f.url).then(r => {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.blob();
        });
        zip.file(f.path, blob);
      } catch (e) {
        console.warn('Skip', f.path, e);
      }
      done++;
      setProgress(done / total, `${done} / ${total} файлов`);
    }
    const content = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } }, (meta) => {
      setProgress(meta.percent / 100, 'Сжатие: ' + Math.round(meta.percent) + '%');
    });
    hideProgress();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(content);
    a.download = zipName;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast(`Скачано ${files.length} файлов`, 'success');
  }

  async function downloadFolderAsZip(dirNode, folderPath) {
    const files = flattenDir(dirNode, folderPath);
    if (files.length === 0) { toast('Папка пуста', 'info'); return; }
    const zipName = (dirNode.name || 'archive') + '.zip';
    await buildZip(files, zipName);
  }

  async function downloadCurrentFolder() {
    const node = getNodeAtPath(state.currentPath);
    if (!node) return;
    const basePath = joinPath(state.currentPath);
    const files = flattenDir(node, basePath);
    if (files.length === 0) { toast('Папка пуста', 'info'); return; }
    const zipName = (state.currentPath[state.currentPath.length - 1] || 'Материалы ИВПЭКа') + '.zip';
    await buildZip(files, zipName);
  }

  async function downloadSelectedAsZip() {
    if (state.selected.size === 0) return;
    const files = [];
    for (const p of state.selected) {
      const node = findNodeByPath(p);
      if (!node) continue;
      if (node.type === 'file') {
        files.push({ path: p, name: node.name, url: fileUrl(p), size: node.size });
      } else {
        files.push(...flattenDir(node, p));
      }
    }
    if (files.length === 0) { toast('Нет файлов для скачивания', 'info'); return; }
    await buildZip(files, 'selected-' + new Date().toISOString().slice(0, 10) + '.zip');
  }

  btnDownloadAll.addEventListener('click', downloadCurrentFolder);

  // ===== Search =====
  const onSearch = debounce(() => {
    const q = searchInput.value.trim();
    if (!q) {
      state.searchQuery = '';
      state.searchResults = null;
      renderCurrent();
      return;
    }
    state.searchQuery = q;
    state.searchResults = searchInTree(state.manifest.tree, q);
    renderCurrent();
  }, 200);
  searchInput.addEventListener('input', onSearch);

  function searchInTree(root, query) {
    const ql = query.toLowerCase();
    const out = [];
    const walk = (node, parentPath) => {
      const path = parentPath ? parentPath + '/' + node.name : node.name;
      if (node.type === 'file' && node.name.toLowerCase().includes(ql)) {
        out.push({ ...node, _fullPath: path });
      }
      if (node.type === 'dir') {
        if (node.name.toLowerCase().includes(ql)) {
          out.push({ ...node, _fullPath: path });
        }
        (node.children || []).forEach(c => walk(c, path));
      }
    };
    (root.children || []).forEach(c => walk(c, c.name));
    return out;
  }

  // ===== Viewer =====
  async function openViewer(file, path) {
    const tm = typeMeta(file.name);
    // Track in recent regardless of viewer
    state.currentFile = { ...file, _path: path };
    addToRecent(file, path);

    if (tm.viewer === 'none') {
      // Direct download only
      window.open(fileUrl(path), '_blank');
      state.currentFile = null;
      return;
    }
    modalTitle.textContent = file.name;
    modalMeta.textContent = `${tm.label} · ${fmtSize(file.size || 0)} · ${fmtDate(file.modified)}`;
    modalDownload.href = fileUrl(path);
    modalDownload.setAttribute('download', file.name);
    modalOpenNew.href = fileUrl(path);
    modal.classList.add('open');
    modalBody.innerHTML = '<div class="loading"><div class="spinner"></div>Загрузка…</div>';
    pdfControls.style.display = 'none';
    state.pdfState = null;

    try {
      switch (tm.viewer) {
        case 'pdf':       await viewPdf(file, path); break;
        case 'xlsx':      await viewXlsx(file, path); break;
        case 'image':     viewImage(file, path); break;
        case 'video':     viewVideo(file, path); break;
        case 'audio':     viewAudio(file, path); break;
        case 'text':      await viewText(file, path); break;
        case 'markdown':  await viewMarkdown(file, path); break;
        case 'html':      viewHtml(file, path); break;
        default:          window.open(fileUrl(path), '_blank'); closeModal();
      }
    } catch (e) {
      modalBody.innerHTML = `<div class="error">
        <svg width="40" height="40" viewBox="0 0 16 16" fill="currentColor" style="color:var(--danger)"><path d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM7 4.75a.75.75 0 0 1 1.5 0V8a.75.75 0 0 1-1.5 0Zm.75 6.5a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Z"/></svg>
        <div>Не удалось открыть файл</div>
        <div style="font-size:12px;color:var(--text-dim)">${escapeHtml(String(e))}</div>
        <a href="${fileUrl(path)}" download="${escapeHtml(file.name)}" style="margin-top:12px;color:var(--accent);font-size:13px">Скачать напрямую</a>
      </div>`;
    }
  }

  function closeModal() {
    modal.classList.remove('open');
    modalBody.innerHTML = '';
    pdfControls.style.display = 'none';
    // Cancel any pending PDF render task
    if (state.pdfState && state.pdfState.renderTask) {
      try { state.pdfState.renderTask.cancel(); } catch {}
    }
    state.pdfState = null;
    state.currentFile = null;
  }
  modalClose.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });

  modalCopyPath.addEventListener('click', () => {
    if (!state.currentFile) return;
    const text = state.currentFile._path;
    navigator.clipboard.writeText(text).then(() => {
      toast('Путь скопирован: ' + text, 'success', 2000);
    }).catch(() => {
      // Fallback
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast('Путь скопирован', 'success', 2000); }
      catch { toast('Не удалось скопировать', 'error'); }
      ta.remove();
    });
  });

  // ===== PDF viewer with text layer + zoom + page nav =====
  async function viewPdf(file, path) {
    if (!window.pdfjsLib) throw new Error('PDF.js не загружен');
    pdfjsLib.workerSrc = PDF_JS_WORKER;
    const res = await fetch(fileUrl(path));
    const buf = await res.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    state.pdfState = {
      pdf,
      currentPage: 1,
      totalPages: pdf.numPages,
      scale: 1.2,
      textEnabled: pdfTextToggleInput.checked,
      renderTask: null,
    };
    pdfTotal.textContent = pdf.numPages;
    pdfControls.style.display = 'flex';
    modalBody.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'pdf-page-wrap';
    modalBody.appendChild(wrap);
    await renderPdfPage();
  }

  async function renderPdfPage() {
    const ps = state.pdfState;
    if (!ps) return;
    const wrap = modalBody.querySelector('.pdf-page-wrap');
    if (!wrap) return;
    wrap.innerHTML = '<div class="loading"><div class="spinner"></div>Рендеринг страницы…</div>';
    pdfCurrent.textContent = ps.currentPage;
    pdfZoomInfo.textContent = Math.round(ps.scale * 100) + '%';
    try {
      const page = await ps.pdf.getPage(ps.currentPage);
      const viewport = page.getViewport({ scale: ps.scale });
      const pageDiv = document.createElement('div');
      pageDiv.className = 'pdf-page' + (ps.textEnabled ? '' : ' no-text');
      pageDiv.style.width = viewport.width + 'px';
      pageDiv.style.height = viewport.height + 'px';

      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      pageDiv.appendChild(canvas);

      const ctx = canvas.getContext('2d');
      const renderTask = page.render({ canvasContext: ctx, viewport });
      ps.renderTask = renderTask;
      await renderTask.promise;
      ps.renderTask = null;

      // Text layer — built manually for reliability across PDF.js versions.
      // Each text item from getTextContent() becomes a transparent <span>
      // positioned over its rendered pixels on the canvas, so the mouse
      // can select real text.
      if (ps.textEnabled) {
        try {
          const textContent = await page.getTextContent();
          const textLayer = document.createElement('div');
          textLayer.className = 'text-layer';
          // CSS uses viewport-relative units, but to be safe we set explicit size
          textLayer.style.width = viewport.width + 'px';
          textLayer.style.height = viewport.height + 'px';
          pageDiv.appendChild(textLayer);

          // Combine page viewport transform with each item's transform.
          // viewport.transform = [a, b, c, d, e, f] mapping PDF user space → pixels.
          // item.transform = same matrix shape for the text run.
          // Combined = viewport.transform ∘ item.transform.
          const vTransform = viewport.transform;
          for (const item of textContent.items) {
            if (!item.str) continue;
            // Combined transform: viewport ∘ item
            const tx = pdfjsLib.Util.transform(vTransform, item.transform);
            // Font height = magnitude of the Y-axis vector (c,d)
            const fontHeight = Math.hypot(tx[2], tx[3]);
            // Or font-ascent using the X axis (a,b) — sometimes needed
            const fontAscent = Math.hypot(tx[0], tx[1]);
            const fontSize = fontHeight || fontAscent || 10;
            // Position: top-left of the text run
            // tx[4] = x (left), tx[5] = y from bottom (PDF origin is bottom-left)
            // CSS top is from top of page, so we subtract fontHeight to align baseline.
            const left = tx[4];
            const top = tx[5] - fontSize;
            // Rotation angle: atan2(b, a) of the transform
            const angle = Math.atan2(tx[1], tx[0]);

            const span = document.createElement('span');
            // Trim trailing spaces to avoid layout quirks
            span.textContent = item.str;
            span.style.left = left + 'px';
            span.style.top = top + 'px';
            span.style.fontSize = fontSize + 'px';
            // Estimate width to prevent the span from being too wide
            if (item.width) {
              // item.width is in PDF units; scale to viewport
              const widthPx = item.width * viewport.scale;
              span.style.minWidth = widthPx + 'px';
            }
            if (angle) span.style.transform = `rotate(${angle}rad)`;
            span.style.transformOrigin = '0 0';
            textLayer.appendChild(span);
          }
        } catch (err) {
          // text layer is optional; canvas already rendered
          console.warn('Text layer failed:', err);
          pageDiv.classList.add('no-text');
        }
      }

      wrap.innerHTML = '';
      wrap.appendChild(pageDiv);
    } catch (err) {
      if (err && err.name === 'RenderingCancelledException') return;
      wrap.innerHTML = `<div class="error"><div>Не удалось отрендерить страницу</div><div style="font-size:12px;color:var(--text-dim)">${escapeHtml(String(err))}</div></div>`;
    }
  }

  pdfPrev.addEventListener('click', () => {
    const ps = state.pdfState;
    if (!ps || ps.currentPage <= 1) return;
    ps.currentPage--;
    renderPdfPage();
  });
  pdfNext.addEventListener('click', () => {
    const ps = state.pdfState;
    if (!ps || ps.currentPage >= ps.totalPages) return;
    ps.currentPage++;
    renderPdfPage();
  });
  pdfZoomIn.addEventListener('click', () => {
    const ps = state.pdfState;
    if (!ps) return;
    ps.scale = Math.min(3, ps.scale + 0.2);
    renderPdfPage();
  });
  pdfZoomOut.addEventListener('click', () => {
    const ps = state.pdfState;
    if (!ps) return;
    ps.scale = Math.max(0.4, ps.scale - 0.2);
    renderPdfPage();
  });
  pdfFit.addEventListener('click', () => {
    const ps = state.pdfState;
    if (!ps) return;
    // Fit to modal body width
    const bodyWidth = modalBody.clientWidth - 32;
    // Need to render page 1 to get natural size, then compute scale
    (async () => {
      const page = await ps.pdf.getPage(ps.currentPage);
      const vp1 = page.getViewport({ scale: 1 });
      ps.scale = Math.max(0.4, Math.min(3, bodyWidth / vp1.width));
      renderPdfPage();
    })();
  });
  pdfTextToggleInput.addEventListener('change', () => {
    const ps = state.pdfState;
    if (!ps) return;
    ps.textEnabled = pdfTextToggleInput.checked;
    renderPdfPage();
  });

  // ===== XLSX =====
  async function viewXlsx(file, path) {
    if (!window.XLSX) throw new Error('SheetJS не загружен');
    const res = await fetch(fileUrl(path));
    const buf = await res.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    modalBody.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'xlsx-content';
    const tabs = document.createElement('div');
    tabs.className = 'sheet-tabs';
    const tableWrap = document.createElement('div');
    wrap.appendChild(tabs);
    wrap.appendChild(tableWrap);
    modalBody.appendChild(wrap);
    const render = (sheetName) => {
      tabs.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.sheet === sheetName));
      const ws = wb.Sheets[sheetName];
      const html = XLSX.utils.sheet_to_html(ws, { editable: false });
      tableWrap.innerHTML = html;
      const tbl = tableWrap.querySelector('table');
      if (tbl) {
        const firstRow = tbl.querySelector('tr');
        if (firstRow) {
          firstRow.querySelectorAll('td').forEach(td => {
            const th = document.createElement('th');
            th.innerHTML = td.innerHTML;
            td.replaceWith(th);
          });
        }
      }
    };
    wb.SheetNames.forEach((name, i) => {
      const b = document.createElement('button');
      b.textContent = name;
      b.dataset.sheet = name;
      if (i === 0) b.classList.add('active');
      b.addEventListener('click', () => render(name));
      tabs.appendChild(b);
    });
    if (wb.SheetNames.length > 0) render(wb.SheetNames[0]);
  }

  // ===== Image / Video / Audio =====
  function viewImage(file, path) {
    modalBody.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'image-viewer';
    wrap.innerHTML = `<img src="${fileUrl(path)}" alt="${escapeHtml(file.name)}">`;
    modalBody.appendChild(wrap);
  }
  function viewVideo(file, path) {
    modalBody.innerHTML = `<video controls preload="metadata" src="${fileUrl(path)}"></video>`;
  }
  function viewAudio(file, path) {
    modalBody.innerHTML = `<div class="image-viewer" style="flex-direction:column;gap:16px">
      <svg width="64" height="64" viewBox="0 0 16 16" fill="currentColor" style="color:var(--accent)"><path d="M11.5 15a.75.75 0 0 1-.5-.18L7.06 11.5H4.75A1.75 1.75 0 0 1 3 9.75v-3.5A1.75 1.75 0 0 1 4.75 4.5h2.31L11 1.18a.75.75 0 0 1 1.25.57v12.5a.75.75 0 0 1-.75.75Z"/></svg>
      <audio controls src="${fileUrl(path)}" style="width:80%;max-width:500px"></audio>
    </div>`;
  }

  // ===== Text =====
  async function viewText(file, path) {
    const res = await fetch(fileUrl(path));
    const text = await res.text();
    const wrap = document.createElement('pre');
    wrap.className = 'text-content';
    wrap.textContent = text;
    modalBody.innerHTML = '';
    modalBody.appendChild(wrap);
  }

  // ===== Markdown =====
  async function viewMarkdown(file, path) {
    if (!window.marked) throw new Error('marked.js не загружен');
    const res = await fetch(fileUrl(path));
    const text = await res.text();
    // Configure marked
    if (marked.setOptions) {
      marked.setOptions({
        breaks: true,
        gfm: true,
      });
    }
    const html = marked.parse(text);
    const wrap = document.createElement('div');
    wrap.className = 'md-content';
    wrap.innerHTML = html;
    modalBody.innerHTML = '';
    modalBody.appendChild(wrap);
    // Make links open in new tab
    wrap.querySelectorAll('a').forEach(a => {
      a.target = '_blank';
      a.rel = 'noopener';
    });
  }

  function viewHtml(file, path) {
    modalBody.innerHTML = `<iframe src="${fileUrl(path)}" sandbox="allow-same-origin"></iframe>`;
  }

  // ===== View toggle =====
  function setView(v) {
    state.view = v;
    localStorage.setItem(LS_KEYS.view, v);
    viewGridBtn.classList.toggle('active', v === 'grid');
    viewListBtn.classList.toggle('active', v === 'list');
    renderCurrent();
  }
  viewGridBtn.addEventListener('click', () => setView('grid'));
  viewListBtn.addEventListener('click', () => setView('list'));
  setView(state.view);

  // ===== Sort =====
  sortSelect.value = state.sort;
  sortSelect.addEventListener('change', () => {
    state.sort = sortSelect.value;
    localStorage.setItem(LS_KEYS.sort, state.sort);
    renderCurrent();
  });

  // ===== Keyboard shortcuts =====
  document.addEventListener('keydown', (e) => {
    // Ignore if typing in input/textarea
    const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    if (e.key === 'Escape') {
      if (modal.classList.contains('open')) { closeModal(); return; }
      if (state.selectMode) { btnSelect.click(); return; }
      if (state.searchQuery) {
        searchInput.value = '';
        state.searchQuery = '';
        state.searchResults = null;
        renderCurrent();
        return;
      }
      if (state.currentPath.length > 0) {
        navigateTo(state.currentPath.slice(0, -1));
        return;
      }
    }
    if (inField) return;

    if (e.key === '/') {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
      return;
    }
    if (e.key === 'v' || e.key === 'V' || (e.ctrlKey && e.key === 'b')) {
      e.preventDefault();
      btnSelect.click();
      return;
    }
    if (e.key === 'g' || e.key === 'l') {
      e.preventDefault();
      setView(e.key === 'g' ? 'grid' : 'list');
      return;
    }
    if (e.key === 'Backspace' && state.currentPath.length > 0) {
      e.preventDefault();
      navigateTo(state.currentPath.slice(0, -1));
      return;
    }
    // PDF-specific shortcuts
    if (state.pdfState && modal.classList.contains('open')) {
      const ps = state.pdfState;
      if (e.key === 'ArrowLeft') { e.preventDefault(); if (ps.currentPage > 1) { ps.currentPage--; renderPdfPage(); } return; }
      if (e.key === 'ArrowRight') { e.preventDefault(); if (ps.currentPage < ps.totalPages) { ps.currentPage++; renderPdfPage(); } return; }
      if (e.key === '+' || e.key === '=') { e.preventDefault(); pdfZoomIn.click(); return; }
      if (e.key === '-') { e.preventDefault(); pdfZoomOut.click(); return; }
    }
  });

  // ===== Boot =====
  renderBreadcrumbs();
  loadManifest();
})();

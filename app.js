(() => {
  'use strict';

  const STORAGE_KEY = 'fffo-board-v1';
  const VALID_POS = ['QB', 'RB', 'WR', 'TE', 'K', 'DST'];

  /** @type {Array<Object>} the single source of truth — current overall order */
  let players = [];

  let filters = { search: '', pos: 'ALL', showDrafted: false };

  // ---------- DOM refs ----------
  const el = {
    uploadScreen: document.getElementById('upload-screen'),
    boardScreen: document.getElementById('board-screen'),
    headerStatus: document.getElementById('header-status'),
    availableCount: document.getElementById('available-count'),
    draftedCount: document.getElementById('drafted-count'),
    startOverBtn: document.getElementById('start-over-btn'),
    dropzone: document.getElementById('dropzone'),
    fileInput: document.getElementById('file-input'),
    uploadError: document.getElementById('upload-error'),
    downloadTemplateBtn: document.getElementById('download-template-btn'),
    resumeBanner: document.getElementById('resume-banner'),
    resumeBtn: document.getElementById('resume-btn'),
    discardResumeBtn: document.getElementById('discard-resume-btn'),
    searchInput: document.getElementById('search-input'),
    posFilters: document.getElementById('pos-filters'),
    showDraftedToggle: document.getElementById('show-drafted-toggle'),
    playerList: document.getElementById('player-list'),
    emptyState: document.getElementById('empty-state'),
  };

  // ---------- Init ----------
  function init() {
    const saved = loadFromStorage();
    if (saved && saved.length) {
      el.resumeBanner.hidden = false;
    }
    bindUploadEvents();
    bindBoardEvents();
  }

  // ---------- Storage ----------
  function saveToStorage() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(players));
    } catch (e) { /* storage full or unavailable — fail silently */ }
  }
  function loadFromStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function clearStorage() {
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* noop */ }
  }

  // ---------- Template download ----------
  function downloadTemplate() {
    const rows = [
      ['Overall Rank', 'Player', 'Position', 'Position Rank', 'Team', 'Bye Week'],
      ['1', "Ja'Marr Chase", 'WR', '1', 'CIN', '10'],
      ['2', 'Bijan Robinson', 'RB', '1', 'ATL', '5'],
      ['3', 'Justin Jefferson', 'WR', '2', 'MIN', '6'],
    ];
    const csv = rows.map(r => r.map(csvEscape).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'fffo-rankings-template.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
  function csvEscape(val) {
    const s = String(val);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  // ---------- Upload handling ----------
  function bindUploadEvents() {
    el.dropzone.addEventListener('click', () => el.fileInput.click());
    el.dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.fileInput.click(); }
    });
    el.dropzone.setAttribute('tabindex', '0');
    el.dropzone.setAttribute('role', 'button');

    el.dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      el.dropzone.classList.add('is-dragover');
    });
    el.dropzone.addEventListener('dragleave', () => el.dropzone.classList.remove('is-dragover'));
    el.dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      el.dropzone.classList.remove('is-dragover');
      if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
    });
    el.fileInput.addEventListener('change', () => {
      if (el.fileInput.files.length) handleFile(el.fileInput.files[0]);
    });

    el.downloadTemplateBtn.addEventListener('click', downloadTemplate);

    el.resumeBtn.addEventListener('click', () => {
      const saved = loadFromStorage();
      if (saved && saved.length) {
        players = saved;
        showBoard();
      }
    });
    el.discardResumeBtn.addEventListener('click', () => {
      clearStorage();
      el.resumeBanner.hidden = true;
    });

    el.startOverBtn.addEventListener('click', () => {
      if (!confirm('Start over with a new upload? This clears your current board.')) return;
      clearStorage();
      players = [];
      el.fileInput.value = '';
      showUpload();
    });
  }

  function showUploadError(msg) {
    el.uploadError.textContent = msg;
    el.uploadError.hidden = false;
  }
  function clearUploadError() {
    el.uploadError.hidden = true;
    el.uploadError.textContent = '';
  }

  function handleFile(file) {
    clearUploadError();
    const name = file.name.toLowerCase();
    if (name.endsWith('.csv')) {
      Papa.parse(file, {
        header: true,
        skipEmptyLines: true,
        complete: (results) => processRows(results.data),
        error: (err) => showUploadError('Could not read that CSV: ' + err.message),
      });
    } else if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const wb = XLSX.read(e.target.result, { type: 'array' });
          const sheet = wb.Sheets[wb.SheetNames[0]];
          const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
          processRows(rows);
        } catch (err) {
          showUploadError('Could not read that spreadsheet: ' + err.message);
        }
      };
      reader.readAsArrayBuffer(file);
    } else {
      showUploadError('Please upload a .csv, .xlsx, or .xls file.');
    }
  }

  function normalizeKey(k) {
    return String(k || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  }

  const COLUMN_MAP = {
    overallrank: 'overallRank',
    player: 'name',
    playername: 'name',
    position: 'position',
    pos: 'position',
    positionrank: 'positionRank',
    posrank: 'positionRank',
    team: 'team',
    byeweek: 'bye',
    bye: 'bye',
  };

  function processRows(rows) {
    if (!rows || !rows.length) {
      showUploadError('That file looks empty. Double check it has data rows below the header.');
      return;
    }

    // Map headers
    const firstRow = rows[0];
    const headerKeys = Object.keys(firstRow);
    const keyMap = {}; // original header -> normalized field
    headerKeys.forEach((h) => {
      const norm = normalizeKey(h);
      if (COLUMN_MAP[norm]) keyMap[h] = COLUMN_MAP[norm];
    });

    const required = ['name', 'position'];
    const mappedFields = new Set(Object.values(keyMap));
    const missing = required.filter(f => !mappedFields.has(f));
    if (missing.length) {
      showUploadError(
        'Missing required column(s): ' + (missing.includes('name') ? 'Player ' : '') + (missing.includes('position') ? 'Position' : '') +
        '. Download the template to see the expected format.'
      );
      return;
    }

    const parsed = [];
    let skipped = 0;
    rows.forEach((row, i) => {
      const obj = {};
      Object.keys(row).forEach((h) => {
        if (keyMap[h]) obj[keyMap[h]] = row[h];
      });
      const name = String(obj.name || '').trim();
      const position = String(obj.position || '').trim().toUpperCase();
      if (!name || !position) { skipped++; return; }
      parsed.push({
        id: 'p' + i + '_' + name.replace(/\W+/g, ''),
        name,
        position: VALID_POS.includes(position) ? position : position,
        team: String(obj.team || '').trim().toUpperCase(),
        bye: String(obj.bye || '').trim(),
        overallRankUploaded: Number(obj.overallRank) || (i + 1),
        positionRankUploaded: Number(obj.positionRank) || null,
        tag: null,          // null | 'target' | 'avoid'
        drafted: false,
      });
    });

    if (!parsed.length) {
      showUploadError('No valid player rows found. Make sure Player and Position columns are filled in.');
      return;
    }

    // Sort by uploaded overall rank to establish initial order
    parsed.sort((a, b) => a.overallRankUploaded - b.overallRankUploaded);

    players = parsed;
    clearStorage();
    saveToStorage();
    showBoard();
  }

  // ---------- Screen switching ----------
  function showUpload() {
    el.uploadScreen.hidden = false;
    el.boardScreen.hidden = true;
    el.headerStatus.hidden = true;
    const saved = loadFromStorage();
    el.resumeBanner.hidden = !(saved && saved.length);
  }
  function showBoard() {
    el.uploadScreen.hidden = true;
    el.boardScreen.hidden = false;
    el.headerStatus.hidden = false;
    render();
  }

  // ---------- Ranking mutations ----------
  function indexOfPlayer(p) { return players.indexOf(p); }

  function swapOverall(p, direction) {
    const idx = indexOfPlayer(p);
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= players.length) return;
    [players[idx], players[targetIdx]] = [players[targetIdx], players[idx]];
    commit();
  }

  function leapfrogPosition(p, direction) {
    const idx = indexOfPlayer(p);
    let j = -1;
    if (direction === -1) {
      for (let i = idx - 1; i >= 0; i--) {
        if (players[i].position === p.position) { j = i; break; }
      }
      if (j === -1) return; // already top of position
      players.splice(idx, 1);
      players.splice(j, 0, p);
    } else {
      for (let i = idx + 1; i < players.length; i++) {
        if (players[i].position === p.position) { j = i; break; }
      }
      if (j === -1) return; // already bottom of position
      players.splice(idx, 1);
      players.splice(j - 1, 0, p); // j-1 because array shifted after removal
    }
    commit();
  }

  function toggleTag(p, tag) {
    p.tag = p.tag === tag ? null : tag;
    commit();
  }

  function toggleDrafted(p) {
    p.drafted = !p.drafted;
    commit();
  }

  function commit() {
    saveToStorage();
    render();
  }

  // ---------- Derived data ----------
  function computeDisplayRanks() {
    // overall rank = index+1 among ALL players (drafted or not) to keep ranks stable/meaningful
    const posCounters = {};
    return players.map((p, idx) => {
      posCounters[p.position] = (posCounters[p.position] || 0) + 1;
      return {
        ...p,
        overallRank: idx + 1,
        positionRank: posCounters[p.position],
      };
    });
  }

  function getFilteredPlayers() {
    const withRanks = computeDisplayRanks();
    return withRanks.filter((p) => {
      if (!filters.showDrafted && p.drafted) return false;
      if (filters.pos !== 'ALL' && p.position !== filters.pos) return false;
      if (filters.search) {
        const q = filters.search.toLowerCase();
        if (!p.name.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }

  // ---------- Rendering ----------
  function render() {
    const list = getFilteredPlayers();
    const availableCount = players.filter(p => !p.drafted).length;
    const draftedCount = players.filter(p => p.drafted).length;
    el.availableCount.textContent = `${availableCount} AVAILABLE`;
    el.draftedCount.textContent = `${draftedCount} DRAFTED`;

    el.playerList.innerHTML = '';
    el.emptyState.hidden = list.length !== 0;

    const frag = document.createDocumentFragment();
    list.forEach((p) => frag.appendChild(renderRow(p)));
    el.playerList.appendChild(frag);
  }

  function renderRow(p) {
    const li = document.createElement('li');
    const posClass = VALID_POS.includes(p.position) ? `pos-${p.position}` : '';
    li.className = [
      'player-row',
      posClass,
      p.tag === 'target' ? 'is-target' : '',
      p.tag === 'avoid' ? 'is-avoid' : '',
      p.drafted ? 'is-drafted' : '',
    ].filter(Boolean).join(' ');

    const meta = [p.team, p.bye ? `Bye ${p.bye}` : ''].filter(Boolean).join(' · ');
    const tagBadge = p.tag
      ? `<span class="tag-badge tag-badge--${p.tag}">${p.tag === 'target' ? 'TARGET' : 'AVOID'}</span>`
      : '';

    li.innerHTML = `
      <div class="rank-chip">${p.overallRank}</div>
      <div class="player-main">
        <div class="player-name-row">
          <span class="player-name ${p.drafted ? 'is-drafted-text' : ''}">${escapeHtml(p.name)}</span>
          <span class="pos-tag">${escapeHtml(p.position)}${p.positionRank}</span>
          ${tagBadge}
        </div>
        <div class="player-meta">${escapeHtml(meta)}</div>
      </div>
      <div class="player-actions">
        <div class="act-group" aria-label="Overall rank">
          <button class="act-btn" data-action="overall-up" title="Increase overall ranking">${arrowSvg('up')}</button>
          <button class="act-btn" data-action="overall-down" title="Decrease overall ranking">${arrowSvg('down')}</button>
        </div>
        <div class="act-group" aria-label="Position rank">
          <button class="act-btn" data-action="pos-up" title="Increase position ranking">${arrowSvg('up')}<span style="font-size:9px;margin-left:1px;">P</span></button>
          <button class="act-btn" data-action="pos-down" title="Decrease position ranking">${arrowSvg('down')}<span style="font-size:9px;margin-left:1px;">P</span></button>
        </div>
        <button class="act-btn ${p.tag === 'target' ? 'is-on-target' : ''}" data-action="target" title="Mark as target">★</button>
        <button class="act-btn ${p.tag === 'avoid' ? 'is-on-avoid' : ''}" data-action="avoid" title="Mark as avoid">✕</button>
        <button class="act-btn act-btn--draft ${p.drafted ? 'is-drafted' : ''}" data-action="draft" title="Toggle drafted">${p.drafted ? 'Undo' : 'Drafted'}</button>
      </div>
    `;

    li.querySelectorAll('[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => handleAction(p.id, btn.getAttribute('data-action')));
    });

    return li;
  }

  function arrowSvg(dir) {
    const path = dir === 'up' ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6';
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="${path}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }

  function escapeHtml(str) {
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
  }

  function handleAction(id, action) {
    const p = players.find(pl => pl.id === id);
    if (!p) return;
    switch (action) {
      case 'overall-up': swapOverall(p, -1); break;
      case 'overall-down': swapOverall(p, 1); break;
      case 'pos-up': leapfrogPosition(p, -1); break;
      case 'pos-down': leapfrogPosition(p, 1); break;
      case 'target': toggleTag(p, 'target'); break;
      case 'avoid': toggleTag(p, 'avoid'); break;
      case 'draft': toggleDrafted(p); break;
    }
  }

  // ---------- Board controls ----------
  function bindBoardEvents() {
    el.searchInput.addEventListener('input', () => {
      filters.search = el.searchInput.value;
      render();
    });

    el.posFilters.addEventListener('click', (e) => {
      const btn = e.target.closest('.pos-pill');
      if (!btn) return;
      filters.pos = btn.getAttribute('data-pos');
      el.posFilters.querySelectorAll('.pos-pill').forEach(b => b.classList.toggle('is-active', b === btn));
      render();
    });

    el.showDraftedToggle.addEventListener('change', () => {
      filters.showDrafted = el.showDraftedToggle.checked;
      render();
    });
  }

  init();
})();

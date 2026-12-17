/* Moved out of templates/log_viewer.html (was inline). */
function utc8DateString() {
    // Compute calendar date in UTC+8 regardless of browser local timezone.
    return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
const todayStr = utc8DateString();
let currentDate = todayStr;
let logOffset = 0;
let lineCount = 0;
let pollTimer = null;
let streamEnabled = true;  // auto-start
let currentMode = 'web'; // only web log
let availableSources = [];
let selectedSources = new Set();
let sourceInitDone = false;

// Max lines to keep rendered in DOM (older lines trimmed from top)
const MAX_DISPLAY_LINES = 600;

// ── Level filter ──────────────────────────────────────────────────────
let levelFilter = 'all'; // 'all' | 'warn_up' | 'errors_only'

function setLevelFilter(mode) {
    levelFilter = mode;
    const wrap = document.getElementById('logWrap');
    wrap.classList.remove('filter-errors-only', 'filter-warn-up');
    if (mode === 'errors_only') wrap.classList.add('filter-errors-only');
    else if (mode === 'warn_up') wrap.classList.add('filter-warn-up');

    document.getElementById('lvlAll').classList.toggle('is-on', mode === 'all');
    document.getElementById('lvlWarnUp').classList.toggle('is-on', mode === 'warn_up');
    document.getElementById('lvlErrOnly').classList.toggle('is-on', mode === 'errors_only');

    // Re-apply search mask so hidden lines stay hidden
    if (searchQuery.trim()) applySearchMask();
}

// ── Search ────────────────────────────────────────────────────────────
let searchQuery = '';
let searchMatches = [];
let searchIdx = -1;

function onSearchInput() {
    searchQuery = document.getElementById('searchInput').value;
    applySearchMask();
}

function applySearchMask() {
    const pre = document.getElementById('logPre');
    const lines = pre.querySelectorAll('.log-line');
    searchMatches = [];

    const q = searchQuery.trim().toLowerCase();
    document.getElementById('searchClearBtn').style.display = q ? '' : 'none';

    lines.forEach(line => {
        line.classList.remove('search-match', 'search-current', 'search-hidden');
        if (!q) return;
        if (line.textContent.toLowerCase().includes(q)) {
            line.classList.add('search-match');
            searchMatches.push(line);
        } else {
            line.classList.add('search-hidden');
        }
    });

    searchIdx = searchMatches.length ? 0 : -1;
    if (searchIdx >= 0) {
        searchMatches[0].classList.add('search-current');
        searchMatches[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    updateSearchStatus();
}

function searchNav(dir) {
    if (!searchMatches.length) return;
    if (searchIdx >= 0) searchMatches[searchIdx].classList.remove('search-current');
    searchIdx = (searchIdx + dir + searchMatches.length) % searchMatches.length;
    searchMatches[searchIdx].classList.add('search-current');
    searchMatches[searchIdx].scrollIntoView({ block: 'center', behavior: 'smooth' });
    updateSearchStatus();
}

function clearSearch() {
    document.getElementById('searchInput').value = '';
    searchQuery = '';
    applySearchMask();
}

function updateSearchStatus() {
    const q = searchQuery.trim();
    const el = document.getElementById('searchStatus');
    if (!q) { el.textContent = ''; return; }
    if (!searchMatches.length) { el.textContent = 'No match'; el.style.color = '#ff7b72'; return; }
    el.style.color = 'var(--text-muted)';
    el.textContent = `${searchIdx + 1} / ${searchMatches.length}`;
}

// ── Copy errors ───────────────────────────────────────────────────────
function copyErrors() {
    const lines = document.getElementById('logPre').querySelectorAll('.line-error, .line-warning');
    if (!lines.length) { alert('No ERROR / WARNING lines found in current view.'); return; }
    const text = Array.from(lines).map(l => l.textContent).join('\n');
    navigator.clipboard.writeText(text).then(() => {
        const label = document.querySelector('.ctrl-btn-danger > span');
        const orig = label.textContent;
        label.textContent = `Copied ${lines.length} lines`;
        setTimeout(() => { label.textContent = orig; }, 2000);
    });
}

// ── Level stats ───────────────────────────────────────────────────────
function updateLevelStats() {
    const pre = document.getElementById('logPre');
    const errs  = pre.querySelectorAll('.line-error').length;
    const warns = pre.querySelectorAll('.line-warning').length;
    document.getElementById('statErrors').textContent = `Errors: ${errs}`;
    document.getElementById('statWarns').textContent  = `Warns: ${warns}`;
}

// ── Keyboard shortcuts ────────────────────────────────────────────────
document.addEventListener('keydown', e => {
    const inp = document.getElementById('searchInput');
    if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault(); inp.focus(); inp.select();
    }
    if (e.key === 'Escape' && document.activeElement === inp) {
        clearSearch(); inp.blur();
    }
    if (e.key === 'Enter' && document.activeElement === inp) {
        e.preventDefault(); searchNav(e.shiftKey ? -1 : 1);
    }
});

function esc(s) { return KW.esc(s); }

// Color palette for different log sources
const SRC_COLORS = [
    '#79c0ff', '#56d364', '#d2a8ff', '#ffa657',
    '#f78166', '#4ec9b0', '#f0883e', '#a5d6ff',
    '#ffcb6b', '#b3f0a8', '#89ddff', '#c792ea',
];

function sourceColor(name) {
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    return SRC_COLORS[h % SRC_COLORS.length];
}

// Web log: "YYYY-MM-DD HH:MM:SS [source] LEVEL message"
const WEB_LOG_RE = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) \[([^\]]+)](?: (DEBUG|INFO|WARNING|WARN|ERROR|CRITICAL))? ?(.*)$/;
// Daemon-like log: "YYYY-MM-DD HH:MM:SS,mmm LEVEL message"
const DAEMON_LOG_RE = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:,\d+)?) (\w+) (.*)/;

function colorizeStructured(msgEscaped) {
    return msgEscaped.replace(/\b(event|status|duration_ms|method|path|user)=([^\s]+)/g, (full, key, val) => {
        const k = `<span class="tok-key">${esc(key)}</span>`;
        const v = `<span class="tok-val">${esc(val)}</span>`;
        if (key === 'event') return `<span class="tok-event">${k}=${v}</span>`;
        if (key === 'status') {
            const num = Number(val);
            const ok = Number.isFinite(num) ? (num >= 200 && num < 400) : /^(ok|success)$/i.test(String(val));
            return `<span class="${ok ? 'tok-status-ok' : 'tok-status-bad'}">${k}=${v}</span>`;
        }
        if (key === 'duration_ms') {
            const d = Number(val);
            return `<span class="${Number.isFinite(d) && d >= 1000 ? 'tok-duration-slow' : ''}">${k}=${v}</span>`;
        }
        if (key === 'path') return `<span class="tok-path">${k}=${v}</span>`;
        if (key === 'user') return `<span class="tok-user">${k}=${v}</span>`;
        return `${k}=${v}`;
    });
}

function levelFromText(s) {
    const up = String(s || '').toUpperCase();
    if (up === 'WARN') return 'WARNING';
    if (!up) return '';
    return up;
}

function colorize(text) {
    return text.split('\n').map(line => {
        if (line === '') return '';
        let m = WEB_LOG_RE.exec(line);
        if (m) {
            const [, ts, src, lvlRaw, msgRaw] = m;
            const lvl = levelFromText(lvlRaw || (/\b(ERROR|CRITICAL|WARNING|WARN|INFO|DEBUG)\b/i.exec(msgRaw || '') || [,''])[1]);
            const msg = msgRaw || '';
            let lineCls = 'line-info';
            let msgCls = 'l-info';
            let badgeCls = 'lvl-info-badge';
            if (lvl === 'ERROR' || lvl === 'CRITICAL') { lineCls = 'line-error'; msgCls = 'l-error'; badgeCls = 'lvl-error-badge'; }
            else if (lvl === 'WARNING') { lineCls = 'line-warning'; msgCls = 'l-warning'; badgeCls = 'lvl-warning-badge'; }
            else if (lvl === 'DEBUG') { lineCls = 'line-debug'; msgCls = 'l-debug'; badgeCls = 'lvl-debug-badge'; }
            const sc = sourceColor(src);
            const badge = lvl ? `<span class="lvl-badge ${badgeCls}">${esc(lvl)}</span>` : '';
            return `<span class="log-line ${lineCls}"><span class="l-ts">${esc(ts)}</span> <span class="src" style="color:${sc}">[${esc(src)}]</span> ${badge}<span class="${msgCls}">${colorizeStructured(esc(msg))}</span></span>`;
        }
        m = DAEMON_LOG_RE.exec(line);
        if (m) {
            const [, ts, level, msg] = m;
            const lvlUp = level.toUpperCase();
            let lineCls = 'line-info';
            let msgCls = 'l-info';
            let badgeCls = 'lvl-info-badge';
            if (lvlUp === 'ERROR' || lvlUp === 'CRITICAL') { msgCls = 'l-error'; lineCls = 'line-error'; badgeCls = 'lvl-error-badge'; }
            else if (lvlUp === 'WARNING')                   { msgCls = 'l-warning'; lineCls = 'line-warning'; badgeCls = 'lvl-warning-badge'; }
            else if (lvlUp === 'DEBUG')                     { msgCls = 'l-debug'; lineCls = 'line-debug'; badgeCls = 'lvl-debug-badge'; }
            const lvlColor = {ERROR:'#ff7b72',CRITICAL:'#ff7b72',WARNING:'#e3b341',INFO:'rgba(255,255,255,0.55)',DEBUG:'rgba(255,255,255,0.3)'}[lvlUp] || 'rgba(255,255,255,0.55)';
            return `<span class="log-line ${lineCls}"><span class="l-ts">${esc(ts)}</span> <span class="lvl-badge ${badgeCls}" style="color:${lvlColor}">${esc(level)}</span> <span class="${msgCls}">${colorizeStructured(esc(msg))}</span></span>`;
        }
        let cls = 'l-info';
        if (/^[-=]{3}/.test(line)) cls = 'l-sep';
        return `<span class="log-line line-info ${cls}">${colorizeStructured(esc(line))}</span>`;
    }).join('\n');
}

function appendHtml(content) {
    if (!content) return;
    const pre = document.getElementById('logPre');
    const span = document.createElement('span');
    span.innerHTML = colorize(content);
    pre.appendChild(span);
    lineCount += content.split('\n').filter(l => l.trim()).length;
    document.getElementById('statLines').textContent = `Lines: ${lineCount}`;
    document.getElementById('statBytes').textContent = `${logOffset} B`;
    updateLevelStats();
    if (searchQuery.trim()) applySearchMask();

    // Trim oldest rendered lines to stay within MAX_DISPLAY_LINES
    const allLines = pre.querySelectorAll('.log-line');
    const excess = allLines.length - MAX_DISPLAY_LINES;
    if (excess > 0) {
        for (let i = 0; i < excess; i++) {
            allLines[i].remove();
        }
        lineCount = Math.max(0, lineCount - excess);
        document.getElementById('statLines').textContent = `Lines: ${lineCount}`;
    }
}

function scrollToBottom() {
    if (document.getElementById('followChk').checked) {
        const w = document.getElementById('logWrap');
        w.scrollTop = w.scrollHeight;
    }
}

function selectedSourceArray() {
    return Array.from(selectedSources);
}

function updateSourceSummary() {
    const count = selectedSources.size;
    document.getElementById('sourceSummary').textContent = `Sources: ${count} selected`;
}

function renderSourceList() {
    const wrap = document.getElementById('sourceList');
    wrap.innerHTML = '';
    if (!availableSources.length) {
        wrap.innerHTML = '<span class="source-item">No sources</span>';
        updateSourceSummary();
        return;
    }

    availableSources.forEach(src => {
        const label = document.createElement('label');
        label.className = 'source-item';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = selectedSources.has(src);
        cb.onchange = () => {
            if (cb.checked) selectedSources.add(src);
            else selectedSources.delete(src);
            updateSourceSummary();
            switchSourceFilters();
        };
        const text = document.createElement('span');
        text.textContent = src;
        label.appendChild(cb);
        label.appendChild(text);
        wrap.appendChild(label);
    });
    updateSourceSummary();
}

function selectAllSources() {
    selectedSources = new Set(availableSources);
    renderSourceList();
    switchSourceFilters();
}

function clearAllSources() {
    selectedSources = new Set();
    renderSourceList();
    switchSourceFilters();
}

async function fetchWebContent(date, offset, opts = {}) {
    const sel = selectedSourceArray();
    // If ALL sources selected or none selected → no filter (pass 'all' to avoid empty-filter bug)
    const sourceParam = (sel.length === 0 || sel.length === availableSources.length)
        ? 'all'
        : sel.join(',');
    const params = new URLSearchParams({
        date: date,
        offset: String(offset),
        sources: sourceParam,
    });
    if (opts.tailLines) params.set('tail_lines', String(opts.tailLines));
    if (opts.maxBytes) params.set('max_bytes', String(opts.maxBytes));
    const res = await fetch(`/api/log/content?${params.toString()}`);
    return await res.json();
}

async function loadSources(date) {
    try {
        const res = await fetch(`/api/log/sources?date=${encodeURIComponent(date)}`);
        const data = await res.json();
        const newSources = data.sources || [];

        if (!sourceInitDone) {
            availableSources = newSources;
            selectedSources = new Set(availableSources.filter(src => src !== 'web.request'));
            sourceInitDone = true;
        } else {
            // Auto-add any newly appeared sources to selection
            const added = newSources.filter(s => !availableSources.includes(s));
            if (added.length) {
                availableSources = newSources;
                added.forEach(s => { if (s !== 'web.request') selectedSources.add(s); });
            } else {
                availableSources = newSources;
                selectedSources = new Set(selectedSourceArray().filter(src => availableSources.includes(src)));
                if (!selectedSources.size) {
                    selectedSources = new Set(availableSources.filter(src => src !== 'web.request'));
                }
            }
        }
    } catch (e) {
        availableSources = [];
        selectedSources = new Set();
    }
    renderSourceList();
}

function showLoading(show) {
    const overlay = document.getElementById('loadingOverlay');
    if (show) overlay.classList.add('active');
    else overlay.classList.remove('active');
}

async function loadFull(date) {
    showLoading(true);
    logOffset = 0;
    lineCount = 0;
    document.getElementById('logPre').innerHTML = '';

    // Allow UI to update loading state before blocking thread
    await new Promise(r => setTimeout(r, 10));

    const selected = selectedSourceArray();
    const sourceLabel = !selected.length
        ? 'no source selected'
        : (selected.length === availableSources.length ? 'all selected' : `${selected.length} selected`);
    document.getElementById('statDate').textContent = sourceLabel === 'all selected'
        ? (date === todayStr ? `${date}  (Today)` : date)
        : `${date}  (${sourceLabel})`;
    document.getElementById('logFileName').textContent = `${date}.log · ${sourceLabel}`;
    document.getElementById('statLines').textContent = 'Lines: 0';
    document.getElementById('statBytes').textContent = '0 B';
    document.getElementById('statErrors').textContent = 'Errors: 0';
    document.getElementById('statWarns').textContent  = 'Warns: 0';

    try {
        const data = await fetchWebContent(date, 0, { tailLines: 300, maxBytes: 524288 });
        if (data.error) { appendHtml(`[Error: ${data.error}]`); return; }

        const content = data.content || '';
        lineCount = data.returned_lines || (content ? content.split('\n').filter(l => l.trim()).length : 0);

        const pre = document.getElementById('logPre');
        pre.innerHTML = colorize(content || '(No entries yet)');

        if (data.truncated) {
            const truncMsg = document.createElement('div');
            truncMsg.style.textAlign = 'center';
            truncMsg.style.padding = '8px';
            truncMsg.style.color = '#e3b341';
            truncMsg.style.fontSize = '0.85rem';
            truncMsg.style.borderBottom = '1px dashed rgba(255,255,255,0.1)';
            truncMsg.style.marginBottom = '10px';
            truncMsg.innerHTML = `<i>--- Showing recent lines only (use date/source filters to narrow further) ---</i>`;
            pre.insertBefore(truncMsg, pre.firstChild);
        }

        document.getElementById('statLines').textContent = `Lines: ${lineCount}`;
        document.getElementById('statBytes').textContent = `${data.file_size || data.offset || 0} B`;

        logOffset = data.offset || 0;
        updateLevelStats();
        if (searchQuery.trim()) applySearchMask();
        scrollToBottom();
    } finally {
        showLoading(false);
    }
}

let _pollCount = 0;
async function pollNew() {
    try {
        _pollCount++;
        // Every 30 seconds (30 polls × 1s interval), refresh source list
        // so newly appeared log sources get added automatically
        if (_pollCount % 30 === 0) {
            await loadSources(currentDate);
            renderSourceList();
        }
        const data = await fetchWebContent(currentDate, logOffset, { maxBytes: 65536 });
        if (data.content) {
            appendHtml(data.content);
            logOffset = data.offset;
            scrollToBottom();
        }
    } catch (e) { /* retry next tick */ }
}

function setLive(on) {
    document.getElementById('liveDot').className = on ? 'live-dot' : 'live-dot off';
}

function updateStreamToggleUi() {
    const btn = document.getElementById('streamToggleBtn');
    if (!btn) return;
    const icon = streamEnabled
        ? '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L8.5 4.64A1 1 0 0 0 7 5.5z"/></svg>';
    btn.innerHTML = icon + `<span>${streamEnabled ? 'Stop reading' : 'Start reading'}</span>`;
    btn.title = streamEnabled ? 'Stop log reading' : 'Start log reading';
}

function startPoll() {
    if (!streamEnabled) return;
    if (document.hidden) return;
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(pollNew, 1000);
    setLive(true);
}

function stopPoll() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    setLive(false);
}

document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        stopPoll();
        return;
    }
    if (streamEnabled && currentDate === todayStr) startPoll();
});

window.addEventListener('pagehide', stopPoll);
window.addEventListener('beforeunload', stopPoll);

function switchDate(date) {
    stopPoll();
    currentDate = date;
    document.getElementById('statDate').textContent = date === todayStr ? `${date}  (Today)` : date;
    document.getElementById('logFileName').textContent = `${date}.log`;
    if (!streamEnabled) return;
    loadSources(date).then(() => loadFull(date)).then(() => {
        if (streamEnabled && date === todayStr) startPoll();
    });
}

function switchSourceFilters() {
    stopPoll();
    if (!streamEnabled) return;
    loadFull(currentDate).then(() => {
        if (streamEnabled && currentDate === todayStr) startPoll();
    });
}

function manualRefresh() {
    loadSources(currentDate).then(() => loadFull(currentDate));
}

function toggleLogStream() {
    streamEnabled = !streamEnabled;
    if (!streamEnabled) {
        stopPoll();
        updateStreamToggleUi();
        return;
    }

    loadSources(currentDate).then(() => loadFull(currentDate)).then(() => {
        if (streamEnabled && currentDate === todayStr) startPoll();
    }).finally(() => {
        updateStreamToggleUi();
    });
}

function clearDisplay() {
    document.getElementById('logPre').innerHTML = '';
    lineCount = 0;
    logOffset = 0;
    document.getElementById('statLines').textContent = 'Lines: 0';
    document.getElementById('statBytes').textContent = '0 B';
    document.getElementById('statErrors').textContent = 'Errors: 0';
    document.getElementById('statWarns').textContent  = 'Warns: 0';
    clearSearch();
}

async function init() {
    const res = await fetch('/api/log/files');
    const data = await res.json();
    const sel = document.getElementById('dateSelect');
    const dates = data.dates || [];

    if (!dates.length) {
        sel.innerHTML = '<option value="">No logs available</option>';
    } else {
        dates.forEach(d => {
            const o = document.createElement('option');
            o.value = d;
            o.textContent = d === todayStr ? `${d}  (Today)` : d;
            if (d === todayStr) o.selected = true;
            sel.appendChild(o);
        });
        currentDate = dates.includes(todayStr) ? todayStr : dates[0];
        sel.value = currentDate;
    }

    document.getElementById('statDate').textContent = currentDate === todayStr ? `${currentDate}  (Today)` : currentDate;
    document.getElementById('logFileName').textContent = `${currentDate}.log · loading…`;
    updateStreamToggleUi();

    // Auto-start: load sources → full log → start polling
    await loadSources(currentDate);
    await loadFull(currentDate);
    if (streamEnabled && currentDate === todayStr) startPoll();
}

window.addEventListener('scroll', function() {
    const header = document.querySelector('header');
    if (header) header.classList.toggle('scrolled', window.scrollY > 20);
});

init();


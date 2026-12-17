/* Moved out of templates/finding_chart.html (was inline). */
// =========================================================================
// MINI TABS
// =========================================================================
document.querySelectorAll('.mini-tab').forEach(tab => {
    tab.addEventListener('click', function() {
        const parent = this.closest('.settings-section');
        parent.querySelectorAll('.mini-tab').forEach(t => t.classList.remove('active'));
        parent.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
        this.classList.add('active');
        document.getElementById(this.dataset.tab).classList.add('active');
    });
});

// =========================================================================
// CAMERA FOV CALCULATOR
// =========================================================================
function updateCameraFOV() {
    const fl = parseFloat(document.getElementById('focal-length').value);
    const sw = parseFloat(document.getElementById('sensor-width').value);
    const sh = parseFloat(document.getElementById('sensor-height').value);
    const result = document.getElementById('fov-result');
    if (fl > 0 && sw > 0 && sh > 0) {
        const fovW = 2 * Math.atan(sw / (2 * fl)) * 180 / Math.PI * 60;
        const fovH = 2 * Math.atan(sh / (2 * fl)) * 180 / Math.PI * 60;
        result.textContent = `Computed FOV: ${fovW.toFixed(1)}' × ${fovH.toFixed(1)}' (using larger: ${Math.max(fovW, fovH).toFixed(1)}')`;
        // Auto-fill direct FOV with the larger dimension
        document.getElementById('fov-arcmin').value = Math.max(fovW, fovH).toFixed(1);
    } else {
        result.textContent = 'Computed FOV: --';
    }
}
document.getElementById('focal-length').addEventListener('input', updateCameraFOV);
document.getElementById('sensor-width').addEventListener('input', updateCameraFOV);
document.getElementById('sensor-height').addEventListener('input', updateCameraFOV);

// =========================================================================
// INVERT TOGGLE VISIBILITY
// =========================================================================
function updateInvertVisibility() {
    const survey = document.getElementById('survey-select').value;
    const row = document.getElementById('invert-row');
    const isColor = survey.includes('color');
    row.style.display = isColor ? 'none' : 'flex';
    if (isColor) document.getElementById('invert-check').checked = false;
}
document.getElementById('survey-select').addEventListener('change', updateInvertVisibility);
updateInvertVisibility();

function escapeHtml(value) { return KW.esc(value); }

// =========================================================================
// URL PARAMS AUTO-FILL
// =========================================================================
document.addEventListener('DOMContentLoaded', function() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('object_name')) document.getElementById('target-name').value = params.get('object_name');
    if (params.get('ra'))  document.getElementById('target-ra').value  = params.get('ra');
    if (params.get('dec')) document.getElementById('target-dec').value = params.get('dec');
    if (params.get('fov')) {
        document.getElementById('fov-arcmin').value = parseFloat(params.get('fov'));
        document.querySelector('.mini-tab[data-tab="fov-direct"]').click();   // a FOV in the address wins over Lulin
    }
    if (params.get('survey')) {
        const sel = document.getElementById('survey-select');
        const target = params.get('survey');
        for (const opt of sel.options) {
            if (opt.value === target) { sel.value = target; break; }
        }
    }
    if (params.get('show_stars') === '0') {
        const showMagEl = document.getElementById('show-mag');
        const showNamesEl = document.getElementById('show-names');
        if (showMagEl) showMagEl.checked = false;
        if (showNamesEl) showNamesEl.checked = false;
        updateMagControls && updateMagControls();
    }
    if (params.get('auto') === '1' && (params.get('ra') || params.get('object_name'))) {
        document.getElementById('btn-generate').click();
    }
});

// =========================================================================
// LOG PANEL
// =========================================================================
function appendLog(lines) {
    const panel = document.getElementById('log-panel');
    const body  = document.getElementById('log-body');
    panel.style.display = 'block';
    const ts = new Date().toLocaleTimeString();
    lines.forEach(line => {
        const el = document.createElement('div');
        el.className = 'log-line' +
            (line.startsWith('[OK]')    ? ' log-ok'    :
             line.startsWith('[ERROR]') ? ' log-err'   :
             line.startsWith('[WARN]')  ? ' log-warn'  : '');
        el.textContent = `[${ts}] ${line}`;
        body.appendChild(el);
    });
    body.scrollTop = body.scrollHeight;
}
function clearLog() {
    document.getElementById('log-body').innerHTML = '';
}

// =========================================================================
// STAR ANNOTATION CONTROLS
// =========================================================================
function updateMagControls() {
    const showMag   = document.getElementById('show-mag').checked;
    const useMax    = document.getElementById('use-max-stars');
    const maxInput  = document.getElementById('max-stars');
    const maxRow    = document.getElementById('max-stars-row');

    // When show-mag is off, disable the whole "N brightest" row
    useMax.disabled  = !showMag;
    maxInput.disabled = !showMag || !useMax.checked;
    maxRow.style.opacity = showMag ? '1' : '0.4';

    // Also grey out show-names is independent, nothing to do
}

document.getElementById('show-mag').addEventListener('change', updateMagControls);
document.getElementById('use-max-stars').addEventListener('change', function() {
    const showMag = document.getElementById('show-mag').checked;
    document.getElementById('max-stars').disabled = !showMag || !this.checked;
});

// Slit controls visibility
document.getElementById('show-slit').addEventListener('change', function() {
    document.getElementById('slit-controls').style.display = this.checked ? 'block' : 'none';
});

// =========================================================================
// GENERATE
// =========================================================================
document.getElementById('btn-generate').addEventListener('click', generateChart);
let lastFindingChartPayload = null;

async function generateChart() {
    const name = document.getElementById('target-name').value.trim();
    const ra = document.getElementById('target-ra').value.trim();
    const dec = document.getElementById('target-dec').value.trim();
    const survey = document.getElementById('survey-select').value;
    const fov = parseFloat(document.getElementById('fov-arcmin').value);
    const invert = document.getElementById('invert-check').checked;
    const magLimit = parseFloat(document.getElementById('mag-limit').value);
    const nameLimit = parseFloat(document.getElementById('name-limit').value);
    const showMag   = document.getElementById('show-mag').checked;
    const showNames = document.getElementById('show-names').checked;
    const useMaxStars = document.getElementById('use-max-stars').checked;
    const maxStars  = (showMag && useMaxStars)
        ? parseInt(document.getElementById('max-stars').value) : null;
    const showSlit  = document.getElementById('show-slit').checked;
    const slitPa    = parseFloat(document.getElementById('slit-pa').value);
    const slitWidth = parseFloat(document.getElementById('slit-width').value);
    const slitLength = parseFloat(document.getElementById('slit-length').value);

    if (!ra && !dec && !name) {
        setStatus('Please provide target coordinates or name.', 'error');
        return;
    }

    setStatus('Generating finding chart... (this may take 10-30s)', 'loading');
    appendLog([`[INFO] Generating: survey=${survey}  FOV=${fov}'  invert=${invert}`]);
    document.getElementById('btn-generate').disabled = true;

    try {
        const payload = {
            name, ra, dec, survey, fov,
            invert, mag_limit: magLimit, name_limit: nameLimit,
            show_mag: showMag, show_names: showNames,
            max_stars: maxStars,
            show_slit: showSlit, slit_pa: slitPa,
            slit_width: slitWidth, slit_length: slitLength
        };

        const resp = await fetch('/api/finding_chart', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await resp.json();
        if (data.logs && data.logs.length) appendLog(data.logs);
        if (data.success) {
            const img = document.getElementById('chart-image');
            img.src = 'data:image/png;base64,' + data.image;
            img.style.display = 'block';
            document.getElementById('chart-placeholder').style.display = 'none';
            document.getElementById('chart-actions').style.display = 'flex';
            document.getElementById('chart-info').textContent =
                `RA: ${data.ra_deg.toFixed(4)}° Dec: ${data.dec_deg.toFixed(4)}° | FOV: ${data.fov_arcmin}'`;
            lastFindingChartPayload = payload;
            setStatus('', '');
        } else {
            appendLog([`[ERROR] ${data.error || 'Unknown error'}`]);
            setStatus(data.error || 'Error generating chart', 'error');
        }
    } catch (e) {
        setStatus('Network error: ' + e.message, 'error');
    } finally {
        document.getElementById('btn-generate').disabled = false;
    }
}

// =========================================================================
// DOWNLOAD
// =========================================================================
document.getElementById('btn-download-png').addEventListener('click', function() {
    const img = document.getElementById('chart-image');
    if (!img.src) return;
    const a = document.createElement('a');
    const name = document.getElementById('target-name').value.trim() || 'finding_chart';
    a.href = img.src;
    a.download = `finding_chart_${name.replace(/\s+/g, '_')}.png`;
    a.click();
});

document.getElementById('btn-download-fits').addEventListener('click', async function() {
    if (!lastFindingChartPayload) {
        setStatus('Generate chart first, then download FITS.', 'error');
        return;
    }

    const btn = document.getElementById('btn-download-fits');
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = 'Preparing FITS...';
    setStatus('Preparing raw FITS cutout...', 'loading');

    try {
        const resp = await fetch('/api/finding_chart/fits', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(lastFindingChartPayload)
        });

        if (!resp.ok) {
            let msg = 'Failed to download FITS';
            try {
                const err = await resp.json();
                msg = err.error || msg;
                if (Array.isArray(err.logs) && err.logs.length) appendLog(err.logs);
            } catch (_) {}
            setStatus(msg, 'error');
            return;
        }

        const blob = await resp.blob();
        const disposition = resp.headers.get('Content-Disposition') || '';
        const match = disposition.match(/filename="?([^";]+)"?/i);
        const filename = match ? match[1] : 'finding_chart_cutout.fits';

        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
        setStatus('', '');
    } catch (e) {
        setStatus('Network error: ' + e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = originalHtml;
    }
});

// =========================================================================
// STATUS
// =========================================================================
function setStatus(msg, type) {
    const el = document.getElementById('chart-status');
    el.textContent = msg;
    el.className = 'chart-status' + (type ? ' status-' + type : '');
}

// =========================================================================
// DB SEARCH AUTOCOMPLETE (TARGET SECTION)
// =========================================================================
(function() {
    const toggle   = document.getElementById('use-db-search');
    const wrap     = document.getElementById('db-search-wrap');
    const input    = document.getElementById('db-search-input');
    const clearBtn = document.getElementById('db-search-clear');
    let searchTimer = null;
    let activeIdx   = -1;
    let lastResults = [];

    // Portal dropdown created in JS to escape backdrop-filter stacking context
    const dropdown = document.createElement('div');
    dropdown.className = 'fc-db-dropdown';
    document.body.appendChild(dropdown);

    toggle.addEventListener('change', function() {
        wrap.style.display = this.checked ? 'block' : 'none';
        if (this.checked) input.focus();
        else closeDropdown();
    });

    function positionDropdown() {
        const rect = wrap.getBoundingClientRect();
        dropdown.style.top   = (rect.bottom + 4) + 'px';
        dropdown.style.left  = rect.left + 'px';
        dropdown.style.width = rect.width + 'px';
    }
    function openDropdown(html) {
        positionDropdown();
        dropdown.innerHTML = html;
        dropdown.classList.add('open');
    }
    function closeDropdown() {
        dropdown.classList.remove('open');
        dropdown.innerHTML = '';
        activeIdx = -1;
    }
    function highlight(idx) {
        dropdown.querySelectorAll('.db-dd-item').forEach((el, i) => el.classList.toggle('active', i === idx));
        activeIdx = idx;
    }
    function pickResult(r) {
        document.getElementById('target-name').value = r.name;
        // DB returns decimal degrees — send as-is; backend auto-detects decimal vs HMS
        document.getElementById('target-ra').value  = r.ra;
        document.getElementById('target-dec').value = r.dec;
        input.value = '';
        clearBtn.style.display = 'none';
        closeDropdown();
    }

    input.addEventListener('input', function() {
        const q = this.value.trim();
        clearBtn.style.display = q ? 'block' : 'none';
        clearTimeout(searchTimer);
        if (q.length < 2) { closeDropdown(); return; }
        openDropdown('<div class="db-dropdown-msg">Searching…</div>');
        searchTimer = setTimeout(async () => {
            try {
                const resp = await fetch(`/api/target_autocomplete?q=${encodeURIComponent(q)}`);
                lastResults = await resp.json();
                if (!lastResults.length) { openDropdown('<div class="db-dropdown-msg">No results found</div>'); return; }
                const html = lastResults.map((r, i) => {
                    const meta = [r.type, r.mag ? `mag ${r.mag}` : ''].filter(Boolean).join(' \u00b7 ');
                    const internal = r.internal_names ? `<span class="db-dd-internal">${escapeHtml(r.internal_names)}</span>` : '';
                    return `<div class="db-dd-item" data-idx="${i}">
                        <span class="db-dd-name">${escapeHtml(r.name)}</span>
                        ${meta ? `<span class="db-dd-meta">${escapeHtml(meta)}</span>` : ''}
                        <span class="db-dd-add">+ Fill</span>
                        ${internal}
                    </div>`;
                }).join('');
                openDropdown(html);
                dropdown.querySelectorAll('.db-dd-item').forEach(el => {
                    el.addEventListener('mousedown', function(e) {
                        e.preventDefault();
                        pickResult(lastResults[+this.dataset.idx]);
                    });
                });
            } catch(e) { openDropdown('<div class="db-dropdown-msg">Error fetching results</div>'); }
        }, 300);
    });

    input.addEventListener('keydown', function(e) {
        const items = dropdown.querySelectorAll('.db-dd-item');
        if (!items.length) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); highlight(Math.min(activeIdx+1, items.length-1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(Math.max(activeIdx-1, 0)); }
        else if (e.key === 'Enter' && activeIdx >= 0) { e.preventDefault(); pickResult(lastResults[activeIdx]); }
        else if (e.key === 'Escape') { closeDropdown(); }
    });

    clearBtn.addEventListener('click', function() {
        input.value = ''; this.style.display = 'none'; closeDropdown(); input.focus();
    });
    document.addEventListener('click', function(e) {
        if (!wrap.contains(e.target) && !dropdown.contains(e.target)) closeDropdown();
    });
    window.addEventListener('scroll', function() { if (dropdown.classList.contains('open')) positionDropdown(); }, true);
    window.addEventListener('resize',  function() { if (dropdown.classList.contains('open')) positionDropdown(); });
})();

// =========================================================================
// SCROLL EFFECT
// =========================================================================
window.addEventListener('scroll', function() {
    const header = document.querySelector('header');
    if (header) header.classList.toggle('scrolled', window.scrollY > 20);
});

// ── SIMBAD: name -> RA / Dec ─────────────────────────────────────────────
(function () {
    const btn = document.getElementById('btn-simbad');
    const nameEl = document.getElementById('target-name');
    const note = document.getElementById('simbad-note');
    async function lookUp() {
        const name = nameEl.value.trim();
        if (!name) { note.textContent = 'Type a name first.'; note.className = 'fc-simbad-note is-error'; return; }
        btn.disabled = true;
        note.textContent = 'Searching SIMBAD…'; note.className = 'fc-simbad-note';
        try {
            const resp = await fetch('/api/simbad/resolve?name=' + encodeURIComponent(name));
            const d = await resp.json();
            if (!resp.ok) throw new Error(d.error || ('HTTP ' + resp.status));
            document.getElementById('target-ra').value = d.ra.toFixed(6);
            document.getElementById('target-dec').value = (d.dec >= 0 ? '+' : '') + d.dec.toFixed(6);
            note.textContent = d.main_id + (d.otype ? ' · ' + d.otype : '');
            note.className = 'fc-simbad-note is-ok';
        } catch (e) {
            note.textContent = 'SIMBAD: ' + e.message;
            note.className = 'fc-simbad-note is-error';
        } finally {
            btn.disabled = false;
        }
    }
    btn.addEventListener('click', lookUp);
    nameEl.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); lookUp(); } });
})();

// Lulin instruments: picking one (or opening the tab) sets the FOV
(function () {
    const sel = document.getElementById('lulin-instrument');
    function apply() {
        document.getElementById('fov-arcmin').value = sel.value;
        document.getElementById('lulin-fov-result').textContent = 'FOV: ' + sel.value + '\u2032';
    }
    sel.addEventListener('change', apply);
    document.querySelector('.mini-tab[data-tab="fov-lulin"]').addEventListener('click', apply);
})();

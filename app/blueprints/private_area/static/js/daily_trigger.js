let obsFilters = [];
let isAutoExposure = false;  // tracks whether current obsFilters came from auto exposure
let logTriggerFilters = [];
let logObservedFilters = [];
let logDict = {};
let cachedLogData = [];
let cachedLogYear = null;
let cachedLogMonth = null;
let logDataCacheByMonth = {};
let latestLogRenderRequestId = 0;
let availableLogMonths = [];
let searchTimeout = null;
let targetCoordDisplayMode = 'sexagesimal';

// Escape any server/user-derived value before inserting it into HTML.
function escapeHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Only allow http(s) and same-site relative URLs in href/src; anything else becomes '#'.
function safeUrl(value) {
    const url = String(value == null ? '' : value).trim();
    if (/^https?:\/\//i.test(url)) return url;
    if (url.startsWith('/') && !url.startsWith('//')) return url;
    return '#';
}

// Same-origin API calls authenticate with the logged-in session cookie
// (the API key is never embedded in the page).
function _apiFetch(url, options) {
    options = Object.assign({ credentials: 'same-origin' }, options || {});
    return fetch(url, options);
}

function _limitApiPrecisionValue(value) {
    if (value === null || value === undefined) return value;

    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return value;
        return Number(value.toFixed(4));
    }

    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (/^-?\d+(\.\d+)?$/.test(trimmed) && trimmed.includes('.')) {
            const n = Number(trimmed);
            if (Number.isFinite(n)) return Number(n.toFixed(4)).toString();
        }
        return value;
    }

    if (Array.isArray(value)) {
        return value.map(_limitApiPrecisionValue);
    }

    if (typeof value === 'object') {
        const out = {};
        Object.keys(value).forEach(function(k) {
            out[k] = _limitApiPrecisionValue(value[k]);
        });
        return out;
    }

    return value;
}

function _apiStringify(payload) {
    return JSON.stringify(_limitApiPrecisionValue(payload));
}

document.addEventListener('DOMContentLoaded', function() {
    console.log("Private Area loaded.");
    loadTargets();
    initObservationLog();
    initTriggerChecklist();
    loadSentStatus();

    // Close search dropdown when clicking outside
    document.addEventListener('click', function(e) {
        const dropdown = document.getElementById('search-results-dropdown');
        const nameInput = document.getElementById('obs-name');
        if (dropdown && nameInput && !nameInput.contains(e.target) && !dropdown.contains(e.target)) {
            dropdown.style.display = 'none';
        }
    });
});

// Ensure filters are displayed in a fixed, preferred order.
function sortFiltersInPlace(arr) {
    if (!Array.isArray(arr) || arr.length <= 1) return;
    const order = ['up','gp','rp','ip','zp','yp','u','b','v','r','i','other'];
    arr.forEach((it, idx) => { it._origIndex = idx; });
    arr.sort((a, b) => {
        const ka = (a.filter || '').toString().trim().toLowerCase();
        const kb = (b.filter || '').toString().trim().toLowerCase();
        const ia = order.indexOf(ka);
        const ib = order.indexOf(kb);
        const ra = ia === -1 ? 999 : ia;
        const rb = ib === -1 ? 999 : ib;
        if (ra !== rb) return ra - rb;
        return a._origIndex - b._origIndex;
    });
    arr.forEach(it => { delete it._origIndex; });
}

// Sorting helper specifically for log display: supports calibration-only sorting
function sortLogFilters(arr, isCalibrationTarget) {
    if (!Array.isArray(arr) || arr.length <= 1) return;
    const order = ['up','gp','rp','ip','zp','yp','u','b','v','r','i','other'];
    arr.forEach((it, idx) => { it._origIndex = idx; });
    arr.sort((a, b) => {
        const fa = (a.filter || '').toString().trim().toLowerCase();
        const fb = (b.filter || '').toString().trim().toLowerCase();
        const ea = Number(a.exp) || 0;
        const eb = Number(b.exp) || 0;

        if (isCalibrationTarget) {
            // For calibration targets (DARK/BIAS) sort by exposure seconds ascending
            if (ea !== eb) return ea - eb;
            if (a.count !== b.count) return (Number(a.count)||0) - (Number(b.count)||0);
            return a._origIndex - b._origIndex;
        }

        // For normal targets: sort by preferred filter order, then by exposure seconds asc
        const ia = order.indexOf(fa);
        const ib = order.indexOf(fb);
        const ra = ia === -1 ? 999 : ia;
        const rb = ib === -1 ? 999 : ib;
        if (ra !== rb) return ra - rb;
        if (ea !== eb) return ea - eb;
        return a._origIndex - b._origIndex;
    });
    arr.forEach(it => { delete it._origIndex; });
}

function switchTab(tabId) {
    const tabs = ['SLT', 'LOT'];
    tabs.forEach(t => {
        document.getElementById('content-' + t).style.display = (t === tabId) ? 'block' : 'none';
        const btn = document.getElementById('tab-' + t);
        const addBtn = document.getElementById('btn-add-' + t.toLowerCase());
        
        if (t === tabId) {
            btn.classList.add('active');
            if(addBtn) addBtn.style.display = 'flex';
        } else {
            btn.classList.remove('active');
            if(addBtn) addBtn.style.display = 'none';
        }
    });
}

// ===================== Target Search =====================
function searchTarget(query) {
    const dropdown = document.getElementById('search-results-dropdown');
    if (!dropdown) return;

    if (query.length < 2) {
        dropdown.style.display = 'none';
        return;
    }

    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(async () => {
        try {
            // Search the database for SN / AT names and for LSST objects (LSST-<oid> or the oid digits);
            // other names must be entered manually
            const queryUpper = query.toUpperCase();
            const isSNorAT = queryUpper.startsWith('SN') || queryUpper.startsWith('AT');
            const isLSST = queryUpper.startsWith('LSST') || /^\d{4,}$/.test(query);

            if (!isSNorAT && !isLSST) {
                dropdown.innerHTML = '<div class="pa-search-empty">Enter name manually + coordinates for non-SN/AT/LSST targets</div>';
                dropdown.style.display = 'block';
                return;
            }

            const resp = await _apiFetch('/api/search_target?q=' + encodeURIComponent(query));
            const data = await resp.json();
            if (data.results && data.results.length > 0) {
                dropdown.innerHTML = '';
                data.results.forEach(obj => {
                    const item = document.createElement('div');
                    item.className = 'pa-search-item';

                    const raDeg  = obj.ra  != null ? parseFloat(obj.ra).toFixed(5)  : '';
                    const decDeg = obj.dec != null ? parseFloat(obj.dec).toFixed(5) : '';
                    const magStr = obj.mag != null ? parseFloat(obj.mag).toFixed(1)  : '';
                    const typeStr = obj.type ? obj.type : 'AT';
                    const internalStr = obj.internal_names ? obj.internal_names : '';

                    // Row 1: [Name type mag]  [RA]
                    // Row 2: [InternalName]   [DEC]
                    item.innerHTML =
                        '<div class="pa-search-item-main">' +
                            '<span class="pa-search-item-name">' + escapeHtml((obj.prefix || '') + (obj.name || '')) + '</span>' +
                            '<span class="pa-search-item-type">' + escapeHtml(typeStr) + '</span>' +
                            (magStr ? '<span class="pa-search-item-mag">mag&nbsp;' + magStr + '</span>' : '') +
                        '</div>' +
                        '<span class="pa-search-item-ra">' + raDeg + '</span>' +
                        '<span class="pa-search-item-internal">' + escapeHtml(internalStr) + '</span>' +
                        '<span class="pa-search-item-dec">' + decDeg + '</span>';

                    item.onclick = () => selectSearchResult(obj);
                    dropdown.appendChild(item);
                });
                dropdown.style.display = 'block';
            } else {
                dropdown.innerHTML = '<div class="pa-search-empty">No results found</div>';
                dropdown.style.display = 'block';
            }
        } catch (e) {
            console.error('Search error:', e);
            dropdown.style.display = 'none';
        }
    }, 300);
}

function selectSearchResult(obj) {
    document.getElementById('obs-name').value = obj.prefix + obj.name;

    // Convert RA from degrees to hh:mm:ss
    if (obj.ra != null) {
        document.getElementById('obs-ra').value = degToHMS(parseFloat(obj.ra));
    }
    // Convert Dec from degrees to dd:mm:ss
    if (obj.dec != null) {
        document.getElementById('obs-dec').value = degToDMS(parseFloat(obj.dec));
    }
    // Fill magnitude
    if (obj.mag != null) {
        document.getElementById('obs-mag').value = parseFloat(obj.mag).toFixed(2);
    } else if (obj.lsst_oid) {
        fillLsstMag(obj.lsst_oid);
    }

    document.getElementById('search-results-dropdown').style.display = 'none';
}

// An LSST object without a TNS name has no stored magnitude: use its latest LSST point (ALeRCE).
async function fillLsstMag(oid) {
    try {
        const resp = await _apiFetch('/api/detect/lsst/lightcurve/' + encodeURIComponent(oid));
        const data = await resp.json();
        const pts = (data.points || []).slice().sort((a, b) => a.mjd - b.mjd);
        const magInput = document.getElementById('obs-mag');
        if (pts.length && magInput && !magInput.value) {
            magInput.value = parseFloat(pts[pts.length - 1].mag).toFixed(1);
        }
    } catch (e) {
        console.error('LSST magnitude lookup failed:', e);
    }
}

function degToHMS(deg) {
    let h = deg / 15.0;
    let hh = Math.floor(h);
    let remainder = (h - hh) * 60;
    let mm = Math.floor(remainder);
    let ss = (remainder - mm) * 60;
    return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0') + ':' + ss.toFixed(2).padStart(5, '0');
}

function degToDMS(deg) {
    let sign = deg < 0 ? '-' : '+';
    let absDeg = Math.abs(deg);
    let dd = Math.floor(absDeg);
    let remainder = (absDeg - dd) * 60;
    let mm = Math.floor(remainder);
    let ss = (remainder - mm) * 60;
    return sign + String(dd).padStart(2, '0') + ':' + String(mm).padStart(2, '0') + ':' + ss.toFixed(1).padStart(4, '0');
}

function parseRAToDeg(rawRA) {
    if (rawRA == null) return null;
    const s = String(rawRA).trim();
    if (!s) return null;

    if (s.includes(':')) {
        const parts = s.split(':').map(p => parseFloat(p));
        if (parts.some(v => Number.isNaN(v))) return null;
        const hh = parts[0] || 0;
        const mm = parts[1] || 0;
        const ss = parts[2] || 0;
        return (hh + mm / 60 + ss / 3600) * 15;
    }

    const v = parseFloat(s);
    return Number.isNaN(v) ? null : v;
}

function parseDecToDeg(rawDec) {
    if (rawDec == null) return null;
    const s = String(rawDec).trim();
    if (!s) return null;

    if (s.includes(':')) {
        const sign = s.startsWith('-') ? -1 : 1;
        const clean = s.replace(/^[-+]/, '');
        const parts = clean.split(':').map(p => parseFloat(p));
        if (parts.some(v => Number.isNaN(v))) return null;
        const dd = parts[0] || 0;
        const mm = parts[1] || 0;
        const ss = parts[2] || 0;
        return sign * (dd + mm / 60 + ss / 3600);
    }

    const v = parseFloat(s);
    return Number.isNaN(v) ? null : v;
}

function formatTargetCoordValue(rawRA, rawDec) {
    const raDeg = parseRAToDeg(rawRA);
    const decDeg = parseDecToDeg(rawDec);

    if (targetCoordDisplayMode === 'decimal') {
        return {
            ra: raDeg != null ? raDeg.toFixed(5) : (rawRA || '-'),
            dec: decDeg != null ? decDeg.toFixed(5) : (rawDec || '-')
        };
    }

    return {
        ra: raDeg != null ? degToHMS(raDeg) : (rawRA || '-'),
        dec: decDeg != null ? degToDMS(decDeg) : (rawDec || '-')
    };
}

function toggleTargetCoordDisplayMode() {
    targetCoordDisplayMode = targetCoordDisplayMode === 'sexagesimal' ? 'decimal' : 'sexagesimal';
    if (!Array.isArray(allTargetsCache) || allTargetsCache.length === 0) return;
    
    ['SLT', 'LOT'].forEach(telescope => {
        let targets = allTargetsCache.filter(function(t) { return t.telescope === telescope; });
        let state = currentSortState[telescope];
        if (state) {
            targets = applySort(targets, state.column, state.dir);
        }
        renderTable(telescope, targets);
    });
}

// ===================== Modal =====================
function openTargetModal(telescope) {
    document.getElementById('targetModal').style.display = 'flex'; // Changed to flex for centering
    document.getElementById('obs-telescope').value = telescope;
    document.getElementById('add-target-form').reset();
    obsFilters = [];
    isAutoExposure = false;
    autoResult = null; autoSel = AUTO_ALL.slice(); autoPanelOpen = false;
    autoCamera = '';
    autoMags = {};
    photStack = {};
    { const c = document.getElementById('obs-phot-rescue'); if (c) c.checked = true; }
    autoNoMoon = false; _syncNoMoon();
    autoCond = {}; _syncCond(null);
    xpDraft = {}; xpSnr = {}; lastAutoKey = '';
    const ah = document.getElementById('auto-exp-hint'); if (ah) ah.innerText = '';
    toggleTelescopeUI(telescope);
    renderFilterRows();
    _renderAutoPlan();
    // Clear name hint on open
    var hint = document.getElementById('obs-name-hint');
    if (hint) { hint.textContent = ''; hint.className = 'pa-name-hint'; }
    // Clear auto-exp badge
    _setAutoExpBadge(false);
    _resetTargetModalChrome();
}

// Restores the modal's default "add/edit" title & submit label — call before
// entering single-target Trigger mode overrides them, so a later plain
// Add/Edit never inherits stale "Confirm & Trigger Target" wording.
function _resetTargetModalChrome() {
    pendingSingleTrigger = false;
    var title = document.getElementById('target-modal-title');
    var label = document.getElementById('target-modal-submit-label');
    if (title) title.textContent = 'New target';
    if (label) label.textContent = 'Save target';
}

// Real-time name hint as user types
// Hard-block survey IDs (exclude ZTF — it becomes orange warn + confirm)
var SURVEY_PREFIXES_CHECK = ['ATLAS', 'PS', 'PS1', 'PS2', 'MASTER', 'GAIA', 'TNS', 'CSS', 'CRTS', 'ASAS', 'OGLE', 'SDSS', 'DES', 'LSQ', 'MLS', 'SSS', 'PTF', 'IPTF', 'MUSSES'];
function checkTargetNameHint(value) {
    var hint = document.getElementById('obs-name-hint');
    if (!hint) return;
    var v = value.trim();
    if (!v) { hint.textContent = ''; hint.className = 'pa-name-hint'; return; }
    var upper = v.toUpperCase();
    if (upper.startsWith('ZTF')) {
        hint.textContent = 'ZTF ID: use the TNS / IAU or EP name if there is one (asks on save)';
        hint.className = 'pa-name-hint warn';
    } else {
        var badPrefix = SURVEY_PREFIXES_CHECK.find(function(p) { return upper.startsWith(p); });
        if (badPrefix) {
            hint.textContent = 'Survey ID (' + badPrefix + '): use the TNS / IAU or EP name';
            hint.className = 'pa-name-hint error';
        } else if (/^(AT|SN|EPt?)\s/i.test(v) || /^(AT|SN|EPt?)\d/i.test(v)) {
            hint.textContent = 'TNS / IAU or EP name';
            hint.className = 'pa-name-hint ok';
        } else if (/^LSST-\d{6,}$/i.test(v)) {
            hint.textContent = 'LSST object: renamed once TNS has it';
            hint.className = 'pa-name-hint ok';
        } else {
            hint.textContent = 'Not AT / SN / EP: asks on save';
            hint.className = 'pa-name-hint warn';
        }
    }
}

function closeTargetModal() {
    document.getElementById('targetModal').style.display = 'none';
    const dd = document.getElementById('search-results-dropdown');
    if (dd) dd.style.display = 'none';
    editingTargetId = null;
    _resetTargetModalChrome();
}

function toggleTelescopeUI(telescope) {
    const lotContainer = document.getElementById('lot-programs-container');
    const sltAutoExpContainer = document.getElementById('slt-auto-exp-container');

    if (lotContainer) {
        lotContainer.style.display = (telescope === 'LOT') ? 'block' : 'none';
    }
    // Auto Exposure on both telescopes (CASTOR); the camera list follows the telescope
    if (sltAutoExpContainer) sltAutoExpContainer.style.display = 'flex';
    _fillAutoCameras(telescope);

    renderFilterRows();
}

// ===================== Auto Exposure (CASTOR) =====================
// Auto Exposure asks which filters (u g r i z, All), then /api/auto_exposure (app/services/planning/auto_exposure.py)
// gives every filter's frames for the target S/N; the pick can change without asking again. A pick over max_total_s
// is flagged with what g + r or r alone would take. Editing the filter rows by hand leaves auto exposure.
const AUTO_ALL = ['up', 'gp', 'rp', 'ip', 'zp'];
let autoResult = null, autoSel = AUTO_ALL.slice(), autoPanelOpen = false;
// Every Auto Exposure answer empties the filter rows until a plan is picked below it (Keep current, Only …, Switch to
// LOT): the target cannot be saved with a plan nobody looked at
let autoChosen = false;

function _setAutoExpBadge(on) {
    isAutoExposure = on;
    _renderXpTotal();
}

// After any change to the ticked filters or their frames: still the auto plan only while every ticked row is a
// u g r i z filter with CASTOR's own frames; the ticked filters are the auto plan's filters (auto_plan)
function _syncAutoState() {
    if (!autoResult || !autoResult.filters) { isAutoExposure = false; return; }
    const picked = AUTO_ALL.filter(f => obsFilters.some(r => r.filter === f));
    if (picked.length) { autoSel = picked; autoChosen = true; }
    isAutoExposure = obsFilters.length > 0 && obsFilters.every(r => {
        const a = autoResult.filters[r.filter];
        return a && a.exp && a.exp === r.exp && a.count === r.count;
    });
}
// kept for older callers: a manual change re-checks the auto state
function _clearAutoExposureState() { _syncAutoState(); }

// blank = automatic (S/N 10 for a brightest magnitude of 19 or brighter, else 20; chosen by the server)
function _autoSnr() {
    const v = parseFloat((document.getElementById('obs-auto-snr') || {}).value);
    return isFinite(v) && v > 0 ? v : '';
}
function _fmtSec(s) { return s < 90 ? s + ' s' : Math.round(s / 60) + ' min'; }
function _autoParse(v) {
    const named = { all: AUTO_ALL, auto: AUTO_ALL, gr: ['gp', 'rp'], r: ['rp'] };
    if (named[v]) return named[v].slice();
    const picked = String(v || '').split(',').map(x => x.trim());
    const out = AUTO_ALL.filter(f => picked.includes(f));
    return out.length ? out : AUTO_ALL.slice();
}
function _autoTotal(sel) {
    return sel.reduce((a, f) => a + ((autoResult.filters[f] || {}).elapsed || 0), 0);
}

function _applyAutoSel() {
    if (!autoResult) return;
    obsFilters = autoSel.filter(f => autoResult.filters[f] && autoResult.filters[f].exp)
        .map(f => ({ filter: f, exp: autoResult.filters[f].exp, count: autoResult.filters[f].count }));
    _setAutoExpBadge(true);
    renderFilterRows();
    _renderAutoPlan();
}
// The camera CASTOR plans with: Auto (the one the telescope last used) or one picked here. SLT has had several.
const AUTO_CAMERAS = { SLT: [['SLT_DU934P', 'Andor934'], ['SLT_DZ936', 'Andor936']], LOT: [['Sophia', 'Sophia']] };
let autoCamera = '';
function _fillAutoCameras(telescope) {
    const sel = document.getElementById('obs-auto-camera');
    if (!sel) return;
    const cams = AUTO_CAMERAS[telescope] || AUTO_CAMERAS.SLT;
    const lastLbl = autoResult && autoResult.telescope === telescope && autoResult.camera_auto ? ' (' + autoResult.camera_name + ')' : ' (last used)';
    sel.innerHTML = '<option value="">Auto' + escapeHtml(lastLbl) + '</option>' +
        cams.map(([k, n]) => '<option value="' + k + '">' + escapeHtml(n) + '</option>').join('');
    sel.value = cams.some(([k]) => k === autoCamera) ? autoCamera : '';
}
// The MAG column: blank = the automatic magnitude (shown grey), a number = that filter's magnitude
let autoMags = {};
let photStack = {};              // auto photometry: frames per point per filter (obs.targets.phot_stack); missing = automatic
let autoNoMoon = false;          // plan for a moonless sky (obs.targets.auto_no_moon)
let autoCond = {};               // seeing / transparency typed (obs.targets.auto_conditions); missing = the typical night
function _syncCond(res) {
    const f = document.getElementById('obs-auto-fwhm'), t = document.getElementById('obs-auto-transp');
    const d = (res && res.conditions && res.conditions.default) || null;
    if (f) { f.value = autoCond.fwhm != null ? autoCond.fwhm : ''; f.placeholder = d ? String(d.fwhm) : 'Auto'; }
    if (t) { t.value = autoCond.transparency != null ? autoCond.transparency : ''; t.placeholder = d ? String(d.transparency) : 'Auto'; }
}
function onAutoCondChange() {
    autoCond = {};
    const f = parseFloat((document.getElementById('obs-auto-fwhm') || {}).value);
    const t = parseFloat((document.getElementById('obs-auto-transp') || {}).value);
    if (isFinite(f)) autoCond.fwhm = f;
    if (isFinite(t)) autoCond.transparency = t;
    if (autoResult) applyAutoExposure();
}
function _syncNoMoon() { const c = document.getElementById('obs-auto-nomoon'); if (c) c.checked = autoNoMoon; }
function onAutoMoonChange() {
    autoNoMoon = !!document.getElementById('obs-auto-nomoon').checked;
    if (autoResult) applyAutoExposure();
}
function _autoMagChange(inp) {
    const v = parseFloat(inp.value);
    if (isFinite(v)) autoMags[inp.dataset.f] = v; else delete autoMags[inp.dataset.f];
    applyAutoExposure();
}
function onAutoCameraChange() {
    autoCamera = document.getElementById('obs-auto-camera').value;
    if (autoResult) applyAutoExposure();
}
// Too long: the same target on the other telescope (asked first), planned again there; LOT needs a program
function _autoSwitchTel(tel) {
    const name = document.getElementById('obs-name').value.trim() || 'this target';
    if (!confirm('Move ' + name + ' to ' + tel + '? The filters are planned again for ' + tel + (tel === 'LOT' ? ' (fill in the LOT program).' : '.'))) return;
    document.getElementById('obs-telescope').value = tel;
    autoCamera = '';
    toggleTelescopeUI(tel);
    applyAutoExposure().then(() => {
        // the switch is only in this form until it is saved: say so, on the hint and on the Save button
        const hint = document.getElementById('auto-exp-hint');
        if (hint) { hint.style.color = '#ffcf70'; hint.innerText = 'Not moved yet: pick a plan, then Save to move it to ' + tel + '.'; }
        const label = document.getElementById('target-modal-submit-label');
        if (label && !pendingSingleTrigger) label.textContent = 'Save · move to ' + tel;
        const p = document.getElementById('obs-program'); if (tel === 'LOT' && p && !p.value) p.focus();
    });
}
// The plan was computed from the latest detection on Kinder: it is the target's Newest Mag
function _fillLatestMag(res) {
    const l = res && res.latest, el = document.getElementById('obs-mag');
    if (!l || !el) return;
    el.value = Number(l.mag).toFixed(2);
    el.title = 'Latest detection on Kinder: ' + l.filter + ' ' + Number(l.mag).toFixed(2) + ', ' +
        new Date((l.mjd - 40587) * 864e5).toISOString().slice(0, 10) + (l.source ? ' (' + l.source + ')' : '');
}
function _autoUse(list) { autoSel = list.slice(); autoChosen = true; _applyAutoSel(); }

// The Moon at the plan's time, by CASTOR: how much it brightens the sky under the target (r), and the time that costs
function _moonLine(res) {
    const m = res.moon;
    if (!m || m.dmag == null) return '';
    const lvl = { none: 'none', low: 'low', moderate: 'moderate', high: 'high' }[m.level] || m.level;
    const where = m.moon_alt != null && m.moon_alt < 0 ? 'below the horizon' :
        (m.illum != null ? Math.round(m.illum * 100) + '% lit' : '') + (m.sep != null ? ', ' + Math.round(m.sep) + '° away' : '');
    const tip = where + (m.dmag >= 0.1 ? '; sky +' + m.dmag.toFixed(1) + ' mag/″² in r (' + m.sky.toFixed(1) + ' vs ' + m.dark.toFixed(1) + ' dark)' : '');
    return '<div class="pa-auto-moon is-' + escapeHtml(m.level || '') + '" title="' + escapeHtml(tip) + '"><b>Moon ' + escapeHtml(lvl) + '</b>' +
        (m.dmag >= 0.1 ? '<span>×' + m.factor.toFixed(1) + ' time if sky-limited</span>' : '') +
        (res.moon_ignored ? '<span class="pa-auto-moon-off">ignored in this plan</span>' : '') + '</div>';
}

// Where each filter's magnitude came from (CASTOR's answer), in words
function _autoFrom(f) {
    const day = mjd => new Date((mjd - 40587) * 864e5).toISOString().slice(0, 10);
    const src = () => day(f.mjd) + ' · ' + (f.source || '');
    if (f.from !== 'set' && f.mjd == null) return 'typed';
    return ({
        set: () => 'typed' + (f.auto_mag != null ? ' (auto ' + Number(f.auto_mag).toFixed(2) + ')' : ''),
        own: () => src(),
        bright: () => 'brightest in 3 days, ' + f.filter + ' ' + src(),
        own_old: () => src() + ', nothing in 3 days',
        other: () => f.filter + ' ' + src() + ', nothing in 3 days in this filter',
    }[f.from] || (() => 'typed'))();
}

// Under the exposures table: the rig, where the magnitudes came from, the Moon; then the plan buttons
function _renderAutoPlan() {
    const box = document.getElementById('auto-exp-plan');
    const slot = document.getElementById('auto-exp-choose');
    if (!box) return;
    renderFilterRows();
    if (!autoPanelOpen && !autoResult) { box.hidden = true; box.innerHTML = ''; if (slot) slot.replaceChildren(); return; }
    const res = autoResult && autoResult.filters ? autoResult : null;
    let html = '';
    if (!res) {
        html = '<div class="pa-auto-plan-head">Asking CASTOR…</div>';
        if (slot) slot.replaceChildren();
    } else {
        const lot = res.telescope === 'LOT';
        html += _moonLine(res);
        const total = _autoTotal(autoSel);
        if (total > res.max_total_s && autoChosen) html += '<p class="pa-auto-warn">' + escapeHtml(autoSel.join(' + ') + ' takes ' + _fmtSec(total) + ', over ' + _fmtSec(res.max_total_s) + '.') + '</p>';
        if ((res.notes || []).length) html += '<p class="pa-auto-warn">' + escapeHtml(res.notes.join(' ')) + '</p>';
        // the plans: the ticked filters, then the usual sets; or the other telescope
        const opts = [autoSel, ['gp', 'rp', 'ip'], ['gp', 'rp'], ['rp']].filter((l, i, all) => all.findIndex(x => x.join() === l.join()) === i);
        const isOn = l => autoChosen && isAutoExposure && l.join() === autoSel.join();
        const pick = document.createElement('div');
        pick.className = 'pa-auto-choose' + (autoChosen ? '' : ' is-needed');
        pick.setAttribute('role', 'group');
        pick.setAttribute('aria-label', 'Plans');
        pick.innerHTML = '<span class="pa-auto-choose-l">Plans</span>' +
            opts.map(l => '<button type="button" class="pa-auto-pick' + (isOn(l) ? ' is-on' : '') + (_autoTotal(l) > res.max_total_s ? ' is-long' : '') +
                '" aria-pressed="' + isOn(l) + '" onclick="_autoUse([' + l.map(x => "'" + x + "'").join(',') + '])">' + escapeHtml(l.join(' + ')) +
                ' <span class="pa-auto-t">' + _fmtSec(_autoTotal(l)) + '</span></button>').join('') +
            '<button type="button" class="pa-auto-pick is-lot" onclick="_autoSwitchTel(\'' + (lot ? 'SLT' : 'LOT') + '\')">Switch to ' + (lot ? 'SLT' : 'LOT') + '</button>';
        if (slot) slot.replaceChildren(pick);
    }
    box.innerHTML = html;
    box.hidden = false;
}

function onAutoSnrChange() {
    if (autoResult) applyAutoExposure();
}

async function applyAutoExposure() {
    const hintEl = document.getElementById('auto-exp-hint');
    const say = (t, keep) => { if (hintEl) { hintEl.style.color = ''; hintEl.innerText = t; hintEl.title = t; } if (!keep) setTimeout(() => { if (hintEl && hintEl.innerText === t) hintEl.innerText = ''; }, 5000); };
    const body = {
        name: document.getElementById('obs-name').value.trim(),
        ra: document.getElementById('obs-ra').value.trim(),
        dec: document.getElementById('obs-dec').value.trim(),
        auto_snr: _autoSnr(),
        auto_plan: autoSel.join(','),
        auto_camera: autoCamera,
        auto_mags: autoMags,
        auto_no_moon: autoNoMoon,
        auto_conditions: autoCond,
        telescope: document.getElementById('obs-telescope').value
    };
    if (!body.name || !body.ra || !body.dec) { say('Enter the name and coordinates first'); return; }
    autoPanelOpen = true;
    autoResult = null;
    _renderAutoPlan();
    say('', true);
    try {
        const resp = await _apiFetch('/api/auto_exposure', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: _apiStringify(body) });
        const data = await resp.json();
        if (!data.success) {
            autoPanelOpen = false; _renderAutoPlan();
            say(data.error || 'Auto exposure failed', true);

            return;
        }
        autoResult = data.result;
        _syncCond(autoResult);                  // the defaults it used show in the blank fields
        _fillAutoCameras(autoResult.telescope);
        xpDraft = {}; xpSnr = {};
        lastAutoKey = _autoKey();
        autoChosen = true;                      // a new answer fills the table at once; untick or edit from there
        _applyAutoSel();
    } catch (e) {
        console.error('Auto exposure error:', e);
        say('Network error');
    }
}

// ===================== Exposures table =====================
// One row per filter: u g r i z always, plus any other filter added by hand. A ticked row is observed (obsFilters);
// an unticked row keeps the frames it would get (CASTOR's, or typed: xpDraft) so ticking it uses them.
let xpDraft = {};
const XP_STD = ['up', 'gp', 'rp', 'ip', 'zp'];
// S/N of frames typed by hand, from CASTOR at the plan's time and camera (/api/auto_exposure/snr): {f: {exp, count, mag, snr}}
let xpSnr = {}, xpSnrTimer = null;
const xpSnrWant = new Set();
function _xpMag(f) {
    const a = autoResult && autoResult.filters && autoResult.filters[f];
    return autoMags[f] != null ? autoMags[f] : (a && a.mag != null ? a.mag : null);
}
const xpSnrBusy = new Set();
function _xpQueueSnr(f) {
    if (!autoResult || !autoResult.filters || _xpMag(f) == null || xpSnrBusy.has(f)) return;
    xpSnrWant.add(f);
    clearTimeout(xpSnrTimer);
    xpSnrTimer = setTimeout(_xpFetchSnr, 250);
}
async function _xpFetchSnr() {
    const res = autoResult;
    const rows = [...xpSnrWant].map(f => { const v = _xpShown(f); return { filter: f, mag: _xpMag(f), exp: v.exp, count: v.count }; });
    xpSnrWant.clear();
    if (!res || !rows.length) return;
    rows.forEach(x => xpSnrBusy.add(x.filter));
    // no answer (an error, the network): '—' for those frames, not '…' forever
    const done = snr => { rows.forEach(x => { xpSnrBusy.delete(x.filter); xpSnr[x.filter] = { exp: x.exp, count: x.count, mag: x.mag, snr: snr ? snr[x.filter] : null }; }); };
    try {
        const r = await _apiFetch('/api/auto_exposure/snr', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: _apiStringify({
            ra: document.getElementById('obs-ra').value.trim(), dec: document.getElementById('obs-dec').value.trim(),
            telescope: res.telescope, camera: res.camera_auto ? '' : res.camera, when: res.when, no_moon: autoNoMoon,
            auto_conditions: autoCond, rows }) });
        const d = await r.json().catch(() => ({}));
        if (autoResult !== res) { rows.forEach(x => xpSnrBusy.delete(x.filter)); return; }
        done(d.success ? d.snr : null);
    } catch (e) { console.error('S/N:', e); done(null); }
    renderFilterRows();
}
function _xpSnrText(f, v, a) {
    if (a && a.exp && a.exp === v.exp && a.count === v.count && (autoMags[f] == null || a.from === 'set')) return a.snr != null ? a.snr.toFixed(0) : '—';
    const k = xpSnr[f];
    if (k && k.exp === v.exp && k.count === v.count && k.mag === _xpMag(f)) return k.snr != null ? k.snr.toFixed(0) : '—';
    return autoResult && _xpMag(f) != null ? '…' : '—';
}
// Auto exposure runs by itself once the target has a name and coordinates (and again when they change), unless the
// filters are the user's own
let lastAutoKey = '';
function _autoKey() {
    const v = id => (document.getElementById(id) || {}).value || '';
    return [v('obs-name').trim(), v('obs-ra').trim(), v('obs-dec').trim(), v('obs-telescope')].join('|');
}
function _autoMaybe() {
    const dlg = document.getElementById('targetModal');
    if (!dlg || dlg.style.display === 'none') return;
    const key = _autoKey(), [name, ra, dec] = key.split('|');
    if (!name || !ra || !dec || key === lastAutoKey) return;
    if (obsFilters.length && !isAutoExposure) return;          // the user's own filters stay
    if (autoPanelOpen && !autoResult) return;                   // already asking
    lastAutoKey = key;
    applyAutoExposure();
}

function _xpShown(f) {
    const r = obsFilters.find(x => x.filter === f);
    if (r) return r;
    if (xpDraft[f]) return xpDraft[f];
    const a = autoResult && autoResult.filters && autoResult.filters[f];
    return a && a.exp ? { exp: a.exp, count: a.count } : { exp: 300, count: 1 };
}
function _xpToggle(f, on) {
    const i = obsFilters.findIndex(x => x.filter === f);
    if (on && i < 0) { const v = _xpShown(f); obsFilters.push({ filter: f, exp: v.exp, count: v.count }); _xpQueueSnr(f); }
    if (!on && i >= 0) { xpDraft[f] = { exp: obsFilters[i].exp, count: obsFilters[i].count }; obsFilters.splice(i, 1); }
    _syncAutoState();
    _renderAutoPlan();
}
// typing frames in a row ticks it
function _xpSet(f, field, value) {
    const n = Math.max(field === 'count' ? 1 : 0, parseInt(value, 10) || 0);
    let r = obsFilters.find(x => x.filter === f);
    if (!r) { const v = _xpShown(f); r = { filter: f, exp: v.exp, count: v.count }; obsFilters.push(r); }
    r[field] = n;
    _syncAutoState();
    _renderAutoPlan();
    _xpQueueSnr(f);
}

function addFilterRow(filterName) {
    obsFilters.push({ filter: filterName || '', exp: 300, count: 1 });
    _syncAutoState();
    _renderAutoPlan();
    const rows = document.querySelectorAll('#filter-rows-container .pa-xp-name');
    if (!filterName && rows.length) rows[rows.length - 1].focus();
}

function addAllFilters(filters) {
    filters.forEach(f => { if (!obsFilters.some(x => x.filter === f)) obsFilters.push({ filter: f, exp: 300, count: 1 }); });
    _syncAutoState();
    _renderAutoPlan();
}

function removeFilterRow(index) {
    obsFilters.splice(index, 1);
    _syncAutoState();
    _renderAutoPlan();
}

function updateFilterRow(index, field, value) {
    obsFilters[index][field] = value;
    _syncAutoState();
    _renderAutoPlan();
}

function _renderXpTotal() {
    const totalText = document.getElementById('total-exposure-text');
    if (!totalText) return;
    const sec = obsFilters.reduce((a, r) => a + (r.exp || 0) * (r.count || 0), 0);
    const tag = isAutoExposure ? 'auto' : (autoResult && !autoChosen ? 'pick filters' : (obsFilters.length ? 'set by hand' : ''));
    totalText.innerHTML = obsFilters.length
        ? 'total <b>' + escapeHtml(_fmtSec(sec)) + '</b>' + (tag ? ' · ' + escapeHtml(tag) : '')
        : escapeHtml(tag || 'no filters yet');
}

// Auto photometry stack of one filter: blank = what the plan gives (Repeat > 0: each repeat's frames; else the night)
function _stackInput(f, v) {
    const rep = parseInt((document.getElementById('obs-count') || {}).value, 10) || 0;
    const ph = rep > 0 ? String(v.count || 1) : 'all';
    const b = f.charAt(0).toLowerCase();
    return '<input type="number" class="pa-xp-n pa-xp-stack" min="0" max="200" step="1" inputmode="numeric" placeholder="' + ph + '" value="' +
        (photStack[b] != null ? photStack[b] : '') + '" aria-label="' + f + ': frames per photometry point (blank: automatic, 0: the whole night)" ' +
        'onchange="_stackSet(\'' + b + '\', this.value)">';
}
function _stackSet(b, val) {
    const n = parseInt(val, 10);
    if (val === '' || !isFinite(n) || n < 0) delete photStack[b]; else photStack[b] = Math.min(200, n);
}

function renderFilterRows() {
    const container = document.getElementById('filter-rows-container');
    if (!container) return;
    sortFiltersInPlace(obsFilters);
    const res = autoResult && autoResult.filters ? autoResult : null;
    const num = (v, f, field, label) => '<input type="number" class="pa-xp-n" min="' + (field === 'count' ? 1 : 0) + '" value="' + escapeHtml(v) + '" aria-label="' + escapeHtml(f + ' ' + label) +
        '" onchange="_xpSet(\'' + escapeHtml(f) + '\', \'' + field + '\', this.value)">';
    const mins = s => s >= 60 ? Math.round(s / 60) + ' min' : s + ' s';
    let rows = '';
    XP_STD.forEach(f => {
        const on = obsFilters.some(x => x.filter === f);
        const v = _xpShown(f);
        const a = res && res.filters[f];
        const magPh = a ? (a.from === 'set' ? (a.auto_mag != null ? Number(a.auto_mag).toFixed(2) : '') : (a.mag != null ? a.mag.toFixed(2) : '')) : '';
        rows += '<tr class="' + (on ? 'is-on' : '') + '">' +
            '<td class="pa-xp-c"><input type="checkbox"' + (on ? ' checked' : '') + ' aria-label="Observe in ' + f + '" onchange="_xpToggle(\'' + f + '\', this.checked)"></td>' +
            '<th scope="row" class="pa-xp-f">' + f + '</th>' +
            '<td class="is-num"><input class="pa-auto-mag" type="number" step="0.01" min="5" max="30" inputmode="decimal" data-f="' + f + '" aria-label="' + f + ' magnitude (blank: automatic)"' +
                (a ? ' title="' + escapeHtml(_autoFrom(a)) + '"' : '') + ' placeholder="' + escapeHtml(magPh) + '" value="' + (autoMags[f] != null ? autoMags[f] : '') + '" onchange="_autoMagChange(this)"></td>' +
            '<td class="pa-xp-fr">' + num(v.exp, f, 'exp', 'seconds per frame') + '<span>s ×</span>' + num(v.count, f, 'count', 'frames') + '</td>' +
            '<td class="is-num">' + _stackInput(f, v) + '</td>' +
            '<td class="is-num">' + (a && !a.exp && a.status && !obsFilters.some(x => x.filter === f) ? '<span class="pa-xp-st" title="' + escapeHtml(a.status) + '">—</span>' : _xpSnrText(f, v, a)) + '</td>' +
            '<td class="is-num">' + mins(v.exp * v.count) + '</td></tr>';
    });
    // filters typed by hand (not u g r i z): always ticked; untick to remove
    obsFilters.forEach((r, idx) => {
        if (XP_STD.includes(r.filter)) return;
        rows += '<tr class="is-on is-custom">' +
            '<td class="pa-xp-c"><input type="checkbox" checked aria-label="Remove this filter" onchange="if (!this.checked) removeFilterRow(' + idx + ')"></td>' +
            '<th scope="row" class="pa-xp-f"><input type="text" class="pa-xp-name" value="' + escapeHtml(r.filter) + '" placeholder="Filter" aria-label="Filter name" onchange="updateFilterRow(' + idx + ', \'filter\', this.value.trim())"></th>' +
            '<td class="is-num">—</td>' +
            '<td class="pa-xp-fr"><input type="number" class="pa-xp-n" min="0" value="' + escapeHtml(r.exp) + '" aria-label="Seconds per frame" onchange="updateFilterRow(' + idx + ', \'exp\', parseInt(this.value, 10) || 0)"><span>s ×</span>' +
                '<input type="number" class="pa-xp-n" min="1" value="' + escapeHtml(r.count) + '" aria-label="Frames" onchange="updateFilterRow(' + idx + ', \'count\', parseInt(this.value, 10) || 1)"></td>' +
            '<td class="is-num">—</td><td class="is-num">—</td><td class="is-num">' + mins((r.exp || 0) * (r.count || 0)) + '</td></tr>';
    });
    XP_STD.forEach(f => { if (_xpSnrText(f, _xpShown(f), res && res.filters[f]) === '…') _xpQueueSnr(f); });
    container.innerHTML = '<table class="pa-xp"><thead><tr><th scope="col" aria-label="Observe"></th><th scope="col">Filter</th>' +
        '<th scope="col" class="is-num">Mag</th><th scope="col">Frames</th><th scope="col" class="is-num" title="Auto photometry: frames stacked into one point. Blank follows Repeat (each repeat its own point; no repeat: all of the night). 0: all of the night">Stack</th><th scope="col" class="is-num">S/N</th><th scope="col" class="is-num">Time</th></tr></thead><tbody>' + rows + '</tbody></table>';
    _renderXpTotal();
}

// ===================== Save Target =====================
async function addObservationTarget(event) {
    event.preventDefault();

    const telescope = document.getElementById('obs-telescope').value;
    const name = document.getElementById('obs-name').value.trim();

    // Validate target name prefix
    const nameTrimmed = name.trim();
    const upperName = nameTrimmed.toUpperCase();
// Hard-block (ATLAS, PS1, etc.) but ZTF only needs confirm
    const SURVEY_BLOCK = ['ATLAS', 'PS', 'PS1', 'PS2', 'MASTER', 'GAIA', 'TNS', 'CSS', 'CRTS', 'ASAS', 'OGLE', 'SDSS', 'DES', 'LSQ', 'MLS', 'SSS', 'PTF', 'IPTF', 'MUSSES'];
    const hasBlockPrefix = SURVEY_BLOCK.some(function(p) { return upperName.startsWith(p); });
    // LSST-<oid>: an LSST object not in TNS yet (DETECT › LSST); renamed to its TNS name automatically
    const hasGoodPrefix = /^(AT|SN|EP)\s/i.test(nameTrimmed) || /^(AT|SN|EP)\d/i.test(nameTrimmed)
        || /^LSST-\d{6,}$/i.test(nameTrimmed);
    const isZTF = upperName.startsWith('ZTF');

    if (hasBlockPrefix) {
        alert('Please use the TNS/IAU name (AT/SN prefix) or EP name instead of a survey ID (' + SURVEY_BLOCK.find(function(p){ return upperName.startsWith(p); }) + ').');
        return;
    }
    if (isZTF || !hasGoodPrefix) {
        const msg = isZTF
            ? 'The name "' + nameTrimmed + '" looks like a ZTF ID.\n\nPlease use the TNS/IAU (AT/SN) or EP name whenever possible.\n\nContinue with ZTF name?'
            : 'The target name "' + nameTrimmed + '" does not start with AT, SN, or EP.\n\nPlease use the TNS/IAU name (AT/SN) or EP name whenever possible.\n\nAre you sure you want to continue with this name?';
        const confirmed = window.confirm(msg);
        if (!confirmed) return;
    }

    const mag = document.getElementById('obs-mag') ? document.getElementById('obs-mag').value : '';
    const ra = document.getElementById('obs-ra').value;
    const dec = document.getElementById('obs-dec').value;
    const priority = document.getElementById('obs-priority').value;
    const repeatCount = document.getElementById('obs-count') ? parseInt(document.getElementById('obs-count').value) : 0;

    let plan = document.getElementById('obs-plan').value || '';
    let note_gl = document.getElementById('obs-note-gl') ? document.getElementById('obs-note-gl').value || '' : '';
    if (priority === 'Urgent' && !plan.trim()) {
        alert('Urgent priority requires a note');
        return;
    }

    const lotProgram = document.getElementById('obs-program') ? document.getElementById('obs-program').value.trim() : '';
    if (telescope === 'LOT' && !lotProgram) {
        alert('LOT needs a program, e.g. R01');
        return;
    }

    if (obsFilters.length === 0) {
        alert(autoResult && !autoChosen ? 'Tick the filters to observe, or pick one of the plans under the table.'
                                        : 'Tick at least one filter under Exposures.');
        return;
    }

    const targetData = {
        telescope: telescope,
        name: name,
        mag: mag,
        ra: ra,
        dec: dec,
        priority: priority,
        repeat_count: repeatCount,
        auto_exposure: isAutoExposure,
        auto_snr: _autoSnr(),
        auto_plan: autoSel.join(','),
        auto_camera: autoCamera,
        auto_mags: autoMags,
        auto_no_moon: autoNoMoon,
        auto_conditions: autoCond,
        phot_stack: photStack,
        filters: obsFilters,
        plan: plan,
        note_gl: note_gl,
        program: lotProgram
    };

    try {
        let url = '/api/targets';
        let method = 'POST';
        if (editingTargetId) {
            url = '/api/targets/' + editingTargetId;
            method = 'PUT';
        }
        const response = await _apiFetch(url, {
            method: method,
            headers: { 'Content-Type': 'application/json' },
            body: _apiStringify(targetData)
        });
        const resData = await response.json();
        if (resData.success) {
            const wasSingleTrigger = pendingSingleTrigger;
            const savedId = resData.id || editingTargetId;
            loadTargets();
            closeTargetModal(); // also resets pendingSingleTrigger — wasSingleTrigger already captured above
            if (wasSingleTrigger) {
                startSingleTargetTriggerFlow(targetData, savedId);
            }
        } else {
            alert('Failed to save target: ' + resData.error);
        }
    } catch (e) {
        console.error(e);
        alert('Error saving target');
    }
}

// ===================== Load & Render =====================
let sortDirections = {};
let currentSortState = {
    'SLT': { column: 'priority', dir: 'desc' },
    'LOT': { column: 'priority', dir: 'desc' }
};

function applySort(targets, column, dir) {
    const priorityValues = { 'Urgent': 4, 'High': 3, 'Normal': 2, 'Low': 1 };
    return targets.sort((a, b) => {
        // Always put inactive targets at the bottom
        const aActive = a.is_active !== false ? 0 : 1;
        const bActive = b.is_active !== false ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;

        let valA, valB;
        if (column === 'priority') {
            valA = priorityValues[a.priority] || 0;
            valB = priorityValues[b.priority] || 0;
        } else if (column === 'last_observed') {
            // never observed sorts as the oldest
            valA = a.last_observed || '';
            valB = b.last_observed || '';
        } else if (column === 'total_exp') {
            valA = targetTotalExp(a);
            valB = targetTotalExp(b);
        }
        
        if (valA < valB) return dir === 'asc' ? -1 : 1;
        if (valA > valB) return dir === 'asc' ? 1 : -1;
        return 0;
    });
}

function sortTargets(telescope, column) {
    let key = telescope + '_' + column;
    if (!sortDirections[key]) {
        sortDirections[key] = 'asc';
    } else {
        sortDirections[key] = sortDirections[key] === 'asc' ? 'desc' : 'asc';
    }
    let dir = sortDirections[key];
    
    currentSortState[telescope] = { column: column, dir: dir };
    
    let targets = allTargetsCache.filter(function(t) { return t.telescope === telescope; });
    targets = applySort(targets, column, dir);
    
    renderTable(telescope, targets);
    
    // Update sort icon
    const tableId = telescope.toLowerCase() + '-head';
    document.querySelectorAll('#' + tableId + ' [data-sort]').forEach(function (b) {
        const on = b.dataset.sort === column;
        b.querySelector('span').textContent = on ? (dir === 'asc' ? '↑' : '↓') : '↕';
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
}

async function updateTargetMags() {
    const btn = document.getElementById('updateMagBtn');
    const origText = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline></svg> Updating...`;
    try {
        const res = await _apiFetch('/api/targets/update-mags', { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#4ade80" stroke-width="2"><polyline points="20 6 9 17 4 12"></polyline></svg> Updated`;
            setTimeout(() => { loadTargets(); }, 2500);
        } else {
            btn.innerHTML = origText;
            alert(data.error || 'Update failed');
        }
    } catch(e) {
        btn.innerHTML = origText;
        console.error(e);
    } finally {
        setTimeout(() => { btn.disabled = false; btn.innerHTML = origText; }, 4000);
    }
}

async function loadTargets() {
    try {
        const response = await _apiFetch('/api/targets');
        const data = await response.json();
        if (data.success) {
            allTargetsCache = data.targets;
            const liveIds = new Set(allTargetsCache.map(function (t) { return t.id; }));
            Array.from(selectedTargetIds).forEach(function (i) { if (!liveIds.has(i)) selectedTargetIds.delete(i); });
            _rebuildSentChips();

            // Ensure first programmatic sort triggers 'desc' order
            sortDirections['SLT_priority'] = 'asc';
            sortDirections['LOT_priority'] = 'asc';
            
            sortTargets('SLT', 'priority');
            sortTargets('LOT', 'priority');

            // Populate astro info (moon sep, transit, mini plot) in background
            setTimeout(loadAstroInfoForTargets, 400);
        }
    } catch (e) {
        console.error('Error loading targets:', e);
    }
}

// ===================== Astro Info (moon sep / transit / mini plot) =====================

async function loadAstroInfoForTargets() {
    const targets = allTargetsCache.filter(function(t) { return t.ra && t.dec; });
    if (!targets.length) return;

    // Build name → [ids] map to handle same target in both SLT + LOT
    var nameToIds = {};
    targets.forEach(function(t) {
        if (!nameToIds[t.name]) nameToIds[t.name] = [];
        nameToIds[t.name].push(t.id);
    });

    // Deduplicate by name before sending to API
    var seen = {};
    var uniqueTargets = targets.filter(function(t) {
        if (seen[t.name]) return false;
        seen[t.name] = true;
        return true;
    });

    const now = new Date();
    if (now.getHours() < 12) now.setDate(now.getDate() - 1);
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const dateStr = yyyy + '-' + mm + '-' + dd;

    try {
        const resp = await _apiFetch('/api/visibility_data', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: _apiStringify({
                date: dateStr,
                location: '120:52:21 23:28:10 2862',
                timezone: '8',
                telescope: 'ALL',
                targets: uniqueTargets.map(function(t) { return { name: t.name, ra: t.ra, dec: t.dec }; }),
                n_steps: 80
            })
        });
        const data = await resp.json();
        if (!data.success) return;
        dtNightInfo = { twilight: data.twilight_local || null };     // dark-time shading on the visibility plots

        // Fill ALL targets that share the same name (handles SLT + LOT duplicates)
        data.targets.forEach(function(td) {
            var ids = nameToIds[td.name] || [];
            ids.forEach(function(id) {
                if (data.moon_alts) dtMoonTrack = { times: data.times_local, alts: data.moon_alts, phase: data.moon_info ? data.moon_info.phase : null };
                fillAstroInfo(id, td, data.times_local);
            });
        });
    } catch (e) {
        console.error('Astro info fetch error:', e);
    }
}

const astroInfoCache = {};      // id -> [td, timesLocal]: a re-render (sort, edit) fills the rows again at once
function fillAstroInfo(targetId, td, timesLocal) {
    astroInfoCache[targetId] = [td, timesLocal];
    var astroRow = document.getElementById('astro-row-' + targetId);
    var miniPlot = document.getElementById('mini-vp-' + targetId);
    if (!astroRow && !miniPlot) return;

    var moonSep = td.moon_separation != null ? td.moon_separation + '°' : '—';
    var transitLocal = td.transit_time_local ? td.transit_time_local.slice(11, 16) : '—';
    var peakAlt = td.altitudes && td.altitudes.length ? Math.round(Math.max.apply(null, td.altitudes)) : null;
    var peakAltStr = peakAlt != null ? peakAlt + '°' : '—';

    if (astroRow) {
        var spans = astroRow.querySelectorAll('span > span');
        if (spans[0]) spans[0].textContent = moonSep;
        if (spans[1]) spans[1].textContent = transitLocal;
        if (spans[2]) spans[2].textContent = peakAltStr;
        // Color moon sep
        var moonEl = astroRow.querySelector('.pa-astro-moon');
        if (moonEl) moonEl.style.color = moonSepColor(td.moon_separation);
        // Color peak alt
        var peakEl = astroRow.querySelector('.pa-astro-peak');
        if (peakEl) peakEl.style.color = peakAlt != null && peakAlt >= 30 ? 'rgba(100,220,130,0.85)' : 'rgba(255,120,100,0.85)';
    }

    if (miniPlot && td.altitudes && td.altitudes.length) {
        // a switched-off row gets the short version (no axes, one line)
        miniPlot.innerHTML = drawMiniVisibilitySVG(td.altitudes, timesLocal, !!miniPlot.closest('tr.pa-row-off'));
    }
}

function moonSepColor(sep) {
    if (sep == null) return 'rgba(255,255,255,0.35)';
    if (sep < 30) return '#ff7675';
    if (sep < 60) return '#ffa94d';
    return '#69db7c';
}

// Tonight's altitude for one target, readable at a glance:
//   the dark part of the night (astronomical twilight to twilight) is the lighter band, dusk / dawn a fainter one;
//   the time above 30° is filled; 30° and 60° are labelled; ticks every 3 h; "now" as a thin line;
//   under it, in words, when the target is above 30° in the dark.
let dtNightInfo = null;
// the Moon's altitude for the same night (/api/visibility_data moon_alts), kept for the table's mini plots
var dtMoonTrack = null;
// px {w, h}: draw at that size in CSS pixels (the target window), so the labels keep their size instead of scaling
function drawMiniVisibilitySVG(altitudes, timesLocal, small, moonAlts, moonPhase, px) {
    var N = altitudes ? altitudes.length : 0;
    if (!N || !timesLocal || timesLocal.length !== N) return '';
    var W = small ? 96 : 200, L = small ? 0 : 24, R = small ? 0 : 4, T = small ? 2 : 6, PH = small ? 22 : 56, AX = small ? 2 : 15, H = T + PH + AX;
    if (px && !small && px.w > 120 && px.h > 80) { W = Math.round(px.w); L = 34; R = 8; T = 10; AX = 20; H = Math.round(px.h); PH = H - T - AX; }
    var PW = W - L - R;
    var t0 = Date.parse(timesLocal[0]), t1 = Date.parse(timesLocal[N - 1]);
    if (!(t1 > t0)) return '';
    function xT(ms) { return L + (ms - t0) / (t1 - t0) * PW; }
    function xI(i) { return L + i / (N - 1) * PW; }
    function yA(a) { return T + PH - Math.max(0, Math.min(a, 90)) / 90 * PH; }
    function clampX(x) { return Math.max(L, Math.min(L + PW, x)); }
    function f(n) { return n.toFixed(1); }
    var out = [];

    // night bands
    var tw = dtNightInfo && dtNightInfo.twilight;
    var dark = null;
    if (tw && tw.sunset && tw.astronomical) {
        var ss = clampX(xT(Date.parse(tw.sunset[0]))), sr = clampX(xT(Date.parse(tw.sunset[1])));
        var a0 = Date.parse(tw.astronomical[0]), a1 = Date.parse(tw.astronomical[1]);
        var ad0 = clampX(xT(a0)), ad1 = clampX(xT(a1));
        out.push('<rect x="' + f(ss) + '" y="' + T + '" width="' + f(Math.max(0, sr - ss)) + '" height="' + PH + '" fill="rgba(140,160,255,0.05)"/>');
        out.push('<rect x="' + f(ad0) + '" y="' + T + '" width="' + f(Math.max(0, ad1 - ad0)) + '" height="' + PH + '" fill="rgba(140,160,255,0.09)"/>');
        dark = [a0, a1];
    }
    // altitude grid
    (small ? [30] : [30, 60]).forEach(function (a) {
        var y = yA(a);
        out.push('<line x1="' + L + '" y1="' + f(y) + '" x2="' + (L + PW) + '" y2="' + f(y) + '" stroke="' + (a === 30 ? 'rgba(255,140,120,0.55)' : 'rgba(255,255,255,0.10)') + '" stroke-width="0.8"' + (a === 30 ? ' stroke-dasharray="3 2"' : '') + '/>');
        if (!small) out.push('<text x="' + (L - 3) + '" y="' + f(y + 3.5) + '" text-anchor="end" font-size="10" fill="' + (a === 30 ? 'rgba(255,160,140,0.9)' : 'rgba(255,255,255,0.45)') + '">' + a + '°</text>');
    });
    out.push('<line x1="' + L + '" y1="' + (T + PH) + '" x2="' + (L + PW) + '" y2="' + (T + PH) + '" stroke="rgba(255,255,255,0.18)" stroke-width="0.8"/>');

    // the time above 30°: filled; the track: blue above 30°, faint red below
    var y30 = yA(30), fillD = '', aboveD = '', belowD = '', prev = null;
    for (var i = 0; i < N; i++) {
        var x = xI(i), y = yA(altitudes[i]), up = altitudes[i] >= 30, pt = f(x) + ',' + f(y) + ' ';
        if (up !== prev && prev !== null) {                     // meet exactly at 30°
            var a0v = altitudes[i - 1], k = (30 - a0v) / (altitudes[i] - a0v), xc = f(xI(i - 1) + k * (x - xI(i - 1))) + ',' + f(y30) + ' ';
            if (up) { belowD += 'L' + xc; aboveD += 'M' + xc; fillD += 'M' + xc; }
            else { aboveD += 'L' + xc; fillD += 'L' + xc + 'Z '; belowD += 'M' + xc; }
        } else if (prev === null) {
            if (up) { aboveD += 'M' + pt; fillD += 'M' + f(x) + ',' + f(y30) + ' '; } else belowD += 'M' + pt;
        }
        if (up) { aboveD += 'L' + pt; fillD += 'L' + pt; } else belowD += 'L' + pt;
        prev = up;
    }
    if (prev) fillD += 'L' + f(xI(N - 1)) + ',' + f(y30) + ' Z';
    // the Moon: a dashed pale line (above the horizon only)
    var sameNight = dtMoonTrack && dtMoonTrack.times && dtMoonTrack.times[0] === timesLocal[0];
    var moon = moonAlts || (sameNight ? dtMoonTrack.alts : null);
    var phase = moonPhase != null ? moonPhase : (sameNight ? dtMoonTrack.phase : null);
    if (moon && moon.length === N) {
        var moonD = '', pen = false;
        for (var m = 0; m < N; m++) {
            if (moon[m] < 0) { pen = false; continue; }
            moonD += (pen ? 'L' : 'M') + f(xI(m)) + ',' + f(yA(moon[m])) + ' ';
            pen = true;
        }
        if (moonD) out.push('<path class="pa-vis-moon" d="' + moonD + '" fill="none" stroke="rgba(235,230,200,0.7)" stroke-width="' + (small ? 1 : 1.2) + '" stroke-dasharray="' + (small ? '2 1.5' : '3 2') + '" stroke-linejoin="round"><title>Moon</title></path>');
        // the phase (illuminated %), at the Moon's highest point
        if (moonD && !small && phase != null && isFinite(phase)) {
            var mi = 0; for (var q = 1; q < N; q++) if (moon[q] > moon[mi]) mi = q;
            var mx = Math.max(L + 22, Math.min(L + PW - 22, xI(mi))), my = Math.max(T + 8, yA(moon[mi]) - 5);
            out.push('<text class="pa-vis-moon-phase" x="' + f(mx) + '" y="' + f(my) + '" text-anchor="middle" font-size="9" fill="rgba(235,230,200,0.9)" stroke="#2a2d38" stroke-width="3" paint-order="stroke">\u263E ' + Math.round(phase) + '%</text>');
        }
    }
    if (fillD) out.push('<path d="' + fillD + '" fill="rgba(77,184,255,0.22)"/>');
    if (belowD) out.push('<path d="' + belowD + '" fill="none" stroke="rgba(255,120,110,0.55)" stroke-width="1.4" stroke-linejoin="round"/>');
    if (aboveD) out.push('<path d="' + aboveD + '" fill="none" stroke="#4db8ff" stroke-width="1.8" stroke-linejoin="round"/>');

    // time ticks every 3 hours (local), and now
    var d = new Date(t0); d.setMinutes(0, 0, 0);
    while (d.getTime() < t0 || d.getHours() % 3) d.setHours(d.getHours() + 1);
    for (; !small && d.getTime() <= t1; d.setHours(d.getHours() + 3)) {
        var xt = xT(d.getTime());
        if (xt < L + 6 || xt > L + PW - 6) continue;
        out.push('<line x1="' + f(xt) + '" y1="' + (T + PH) + '" x2="' + f(xt) + '" y2="' + (T + PH + 3) + '" stroke="rgba(255,255,255,0.3)" stroke-width="0.8"/>');
        out.push('<text x="' + f(xt) + '" y="' + (H - 1) + '" text-anchor="middle" font-size="10" fill="rgba(255,255,255,0.55)">' + String(d.getHours()).padStart(2, '0') + '</text>');
    }
    var now = Date.now() + (new Date().getTimezoneOffset() + 480) * 60000;   // Lulin local time (UTC+8), like timesLocal
    if (now > t0 && now < t1) {
        var xn = xT(now);
        out.push('<line x1="' + f(xn) + '" y1="' + T + '" x2="' + f(xn) + '" y2="' + (T + PH) + '" stroke="#ffd166" stroke-width="1"/>');
    }

    // in words: above 30° while it is dark
    var from = null, to = null;
    for (var j = 0; j < N; j++) {
        var tj = Date.parse(timesLocal[j]);
        var ok = altitudes[j] >= 30 && (!dark || (tj >= dark[0] && tj <= dark[1]));
        if (ok) { if (from === null) from = tj; to = tj; }
    }
    function hm(ms) { var q = new Date(ms); return String(q.getHours()).padStart(2, '0') + ':' + String(q.getMinutes()).padStart(2, '0'); }
    if (small) return '<svg class="pa-vis-svg is-small" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="Altitude tonight from Lulin">' + out.join('') + '</svg>' +
        (from === null ? '<span class="pa-vis-cap is-no">not above 30°</span>' : '<span class="pa-vis-cap"><b>' + hm(from) + '–' + hm(to) + '</b></span>');
    var cap = from === null ? '<span class="pa-vis-cap is-no">Not above 30° in the dark</span>'
        : '<span class="pa-vis-cap"><b>' + hm(from) + '–' + hm(to) + '</b> above 30° · ' + (Math.round((to - from) / 360000) / 10) + ' h</span>';

    return '<svg class="pa-vis-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Altitude tonight from Lulin">' + out.join('') + '</svg>' + cap;
}

function getObjectRouteName(name) {
    if (!name || typeof name !== 'string') return null;

    const trimmedName = name.trim();
    const routeName = trimmedName.replace(/^(AT|SN)\s*/i, '').trim();
    if (!routeName) return null;

    const upperName = routeName.toUpperCase();
    if (upperName === 'AUTOFLAT' || upperName === 'BIAS' || upperName === 'DARK') {
        return null;
    }

    return routeName;
}

function renderObjectNameLink(name, label) {
    const displayLabel = label || name || '-';
    // LSST-<oid>: an LSST object without a TNS name yet -> DETECT › LSST (redirects to the
    // object page once TNS has it)
    const lsst = /^LSST-(?:AP-DO-)?(\d{6,})$/i.exec((name || '').trim());
    if (lsst) {
        return '<a href="/detect/lsst/' + lsst[1] + '" target="_blank" rel="noopener noreferrer" style="vertical-align:middle; color: inherit; text-decoration: none;">' + escapeHtml(displayLabel) + '</a>';
    }
    const routeName = getObjectRouteName(name);

    if (!routeName) {
        return '<span style="vertical-align:middle;">' + escapeHtml(displayLabel) + '</span>';
    }

    return '<a href="/object/' + encodeURIComponent(routeName) + '" target="_blank" rel="noopener noreferrer" style="vertical-align:middle; color: inherit; text-decoration: none;">' + escapeHtml(displayLabel) + '</a>';
}

// ===================== Selection / bulk delete / last observed =====================
const selectedTargetIds = new Set();

// ACP's #REPEAT n runs the whole filter sequence n times: the total is the sequence × n (n = 0: once)
function targetTotalExp(t) {
    let one = 0;
    (t.filters || []).forEach(function (f) { if (f && f.exp && f.count) one += parseInt(f.exp) * parseInt(f.count); });
    return one * Math.max(1, parseInt(t.repeat_count) || 0);
}

function toggleNoteOpen(td) { td.classList.toggle('pa-note-open'); }

// One Note column: the note for Lulin (in the script) over the note for the lab (GREATLab, web only)
function notesCellHtml(t) {
    function item(label, text) {
        return '<div class="pa-note-item"><span class="pa-note-lab">' + label + '</span>' +
               '<span class="pa-note-text">' + escapeHtml(text) + '</span></div>';
    }
    var body = (t.plan ? item('for Lulin', t.plan) : '') + (t.note_gl ? item('for Lab', t.note_gl) : '');
    var title = [t.plan ? 'for Lulin: ' + t.plan : '', t.note_gl ? 'for Lab: ' + t.note_gl : ''].filter(Boolean).join('\n');
    return '<td class="pa-td-note" title="' + escapeHtml(title) + '" onclick="toggleNoteOpen(this)">' +
           (body || '<span class="pa-note-text">-</span>') + '</td>';
}

function formatLastObserved(dateStr) {
    if (!dateStr) return '<span class="pa-never">Never</span>';
    const d = new Date(dateStr + 'T00:00:00');
    if (isNaN(d)) return escapeHtml(dateStr);
    const days = Math.round((new Date().setHours(0, 0, 0, 0) - d.getTime()) / 86400000);
    const ago = days <= 0 ? 'today' : days === 1 ? 'yesterday' : days + ' d ago';
    return '<span class="pa-last-obs-val">' + escapeHtml(dateStr) + '<small>' + ago + '</small></span>';
}

function updateBulkDeleteUi() {
    const btn = document.getElementById('bulkDeleteBtn');
    if (!btn) return;
    const n = selectedTargetIds.size;
    btn.style.display = n ? '' : 'none';
    const label = document.getElementById('bulkDeleteLabel');
    if (label) label.textContent = 'Delete selected (' + n + ')';
    ['SLT', 'LOT'].forEach(function (tel) {
        const ids = allTargetsCache.filter(function (t) { return t.telescope === tel; }).map(function (t) { return t.id; });
        const box = document.querySelector('#' + tel.toLowerCase() + '-head .pa-sel-box');
        if (box) {
            const k = ids.filter(function (i) { return selectedTargetIds.has(i); }).length;
            box.checked = ids.length > 0 && k === ids.length;
            box.indeterminate = k > 0 && k < ids.length;
        }
    });
}

function toggleTargetSelected(id, on) {
    if (on) selectedTargetIds.add(id); else selectedTargetIds.delete(id);
    updateBulkDeleteUi();
}

function toggleSelectAllTargets(telescope, on) {
    allTargetsCache.filter(function (t) { return t.telescope === telescope; }).forEach(function (t) {
        if (on) selectedTargetIds.add(t.id); else selectedTargetIds.delete(t.id);
    });
    document.querySelectorAll('#' + telescope.toLowerCase() + '-list .pa-sel-box').forEach(function (b) { b.checked = on; });
    updateBulkDeleteUi();
}

async function bulkDeleteTargets() {
    const ids = Array.from(selectedTargetIds);
    if (!ids.length) return;
    const names = allTargetsCache.filter(function (t) { return selectedTargetIds.has(t.id); })
        .map(function (t) { return t.name + ' (' + t.telescope + ')'; });
    const preview = names.slice(0, 15).join(', ') + (names.length > 15 ? ', … +' + (names.length - 15) + ' more' : '');
    if (!confirm('Delete ' + ids.length + ' target(s)? This cannot be undone.\n\n' + preview)) return;
    try {
        const response = await _apiFetch('/api/targets/bulk_delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: _apiStringify({ ids: ids })
        });
        const data = await response.json();
        if (data.success) {
            selectedTargetIds.clear();
            loadTargets();
        } else {
            alert('Failed to delete targets: ' + (data.error || 'unknown error'));
        }
    } catch (e) {
        console.error(e);
        alert('Error deleting targets');
    }
}

function renderTable(telescope, targets) {
    const tableBody = document.getElementById(telescope.toLowerCase() + '-list');
    if (!tableBody) return;

    tableBody.innerHTML = '';

    if (targets.length === 0) {
        const emptyRow = document.createElement('tr');
        emptyRow.innerHTML = '<td colspan="6" class="pa-empty-row">No ' + telescope + ' targets added yet.</td>';
        tableBody.appendChild(emptyRow);
        return;
    }

    // Targets switched off sit below the active ones (keeping the chosen sort within each part)
    // and render as one compact line (.pa-row-off, styled in daily_trigger.html)
    targets = targets.filter(function (t) { return t.is_active !== false; })
        .concat(targets.filter(function (t) { return t.is_active === false; }));

    targets.forEach(function(t) {
        let priorityColor = '#fff';
        if (t.priority === 'Urgent') priorityColor = '#ff4d4d';
        else if (t.priority === 'High') priorityColor = '#ffa64d';

        let filterExpHTML = '';
        let totalExp = 0;

        if (!t.filters || t.filters.length === 0) {
            filterExpHTML = '-';
        } else {
            filterExpHTML = '<div class="pa-filter-stack" style="display: flex; flex-direction: column; gap: 4px;">';
            t.filters.forEach(function(f) {
                if (!f || !f.filter) return;
                
                if (f.exp && f.count) {
                    totalExp += (parseInt(f.exp) * parseInt(f.count));
                }

                let bgStyle = 'linear-gradient(to bottom, rgba(255,255,255,0.2), rgba(255,255,255,0.05))';
                let fStr = f.filter.toLowerCase();
                
                if (fStr === 'up' || fStr === 'u') {
                    bgStyle = 'linear-gradient(to bottom, #8e44ad, #b368d9)';
                } else if (fStr === 'gp' || fStr === 'g') {
                    bgStyle = 'linear-gradient(to bottom, #1785ec, #00a71f)';
                } else if (fStr === 'rp' || fStr === 'r') {
                    bgStyle = 'linear-gradient(to bottom, #ffb74d, #f53500)';
                } else if (fStr === 'ip' || fStr === 'i') {
                    bgStyle = 'linear-gradient(to bottom, #ef5350, #a52a2a)';
                } else if (fStr === 'zp' || fStr === 'z') {
                    bgStyle = 'linear-gradient(to bottom, #a52a2a, #580101)';
                }
                
                let badge = '<span style="background: ' + bgStyle + '; padding: 2px 6px; border-radius: 4px; font-size: 0.75rem; color: #fff; min-width: 25px; text-align: center; display: inline-block; font-family: monospace; border: 1px solid rgba(0,0,0,0.1); text-shadow: 0 1px 1px rgba(0,0,0,0.3);">' + escapeHtml(f.filter) + '</span>';
                
                filterExpHTML += '<div title="' + escapeHtml(f.filter + ': ' + f.exp + ' s × ' + f.count) + '" style="display: flex; align-items: center; white-space: nowrap; font-size: 0.85rem;"><span style="display: inline-block; width: 35px; text-align: center;">' + badge + '</span> <span style="margin-left: 8px; color: #aaa; font-family: monospace;">' + escapeHtml(f.exp) + 's &times; ' + escapeHtml(f.count) + '</span></div>';
            });
            // shown only on switched-off rows, which list just the first filter
            if (t.filters.length > 1) filterExpHTML += '<div class="pa-filter-more">+' + (t.filters.length - 1) + ' more</div>';
            filterExpHTML += '</div>';
        }

        // auto exposure: its S/N and plan, or why tonight's plan could not be made
        if (t.auto_exposure) {
            const ar = t.auto_result || {};
            const planName = (ar.selected || []).join(' ');
            const mins = ar.total_s != null ? Math.round(ar.total_s / 60) : null;
            const tip = ar.error || ('CASTOR plan for the night of ' + (ar.night || 'tonight') + ': S/N ' + (ar.snr || '') +
                (t.auto_snr ? '' : ' (automatic)') + (ar.too_long ? ', over ' + Math.round((ar.max_total_s || 1800) / 60) + ' min' : ''));
            // one short line; amber (and the tooltip) says it runs long or has no plan
            filterExpHTML += '<div class="pa-auto-badge' + (ar.error || ar.too_long ? ' is-warn' : '') + '" title="' + escapeHtml(ar.snr || ar.error ? tip : 'Planned at the next daily update (12:00)') + '">AUTO' +
                (ar.error ? ' · no plan' : !ar.snr ? ' · not planned yet'
                 : ' · S/N ' + escapeHtml(ar.snr) + (planName ? ' · ' + escapeHtml(planName) : '') + (mins != null ? ' · ' + mins + ' min' : '')) + '</div>';
        }

        let programBadge = '';
        if (t.telescope === 'LOT' && t.program) {
            programBadge = '<span class="pa-program-badge">' + escapeHtml(t.program) + '</span>';
        }
        let magDisplay = '';
        if (t.mag) {
            magDisplay = '<span class="pa-mag-display">[Mag: ' + escapeHtml(t.mag) + ']</span>';
        }

        // repeat sits next to the time: one pass of the sequence, then (repeat: n, total: n × pass)
        const rep = parseInt(t.repeat_count) || 0;
        const repeatInfo = '';
        totalExp = targetTotalExp(t);
        let expHead = totalExp + 's';
        if (rep > 0 && filterExpHTML !== '-') {
            expHead = (totalExp / rep) + 's <span class="pa-exp-rep" title="#REPEAT ' + rep + ': the whole sequence runs ' + rep +
                ' times">(repeat: ' + rep + ', total: ' + totalExp + 's)</span>';
        }

        let activeToggle = '<label class="pa-action-switch" title="Toggle API visibility">' +
            '<input type="checkbox" onchange="toggleTargetActive(' + t.id + ', this.checked)" ' + (t.is_active !== false ? 'checked' : '') + '>' +
            '<span class="pa-action-slider"></span>' +
            '</label>';

        const tr = document.createElement('tr');
        const isOff = t.is_active === false;
        if (isOff) tr.className = 'pa-row-off';

        const targetNameHtml = renderObjectNameLink(t.name, t.name);
        const trashBtn = '<button onclick="deleteTarget(' + t.id + ')" class="pa-btn-icon-remove" title="Remove target">' +
            '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>' +
            '</button>';
        const coordDisplay = formatTargetCoordValue(t.ra, t.dec);

        // per target:  name · mag · priority · last observed | tonight | RA Dec over the cutout |
        //              total · filters | notes | switch · buttons
        tr.innerHTML = '<td class="pa-td-name">' +
            '<div class="pa-td-name-content">' +
                '<div class="pa-name-line">' +
                    '<input type="checkbox" class="pa-sel-box" data-tid="' + t.id + '" title="Select for bulk delete" onchange="toggleTargetSelected(' + t.id + ', this.checked)"' + (selectedTargetIds.has(t.id) ? ' checked' : '') + '>' + targetNameHtml + ' ' + programBadge +
                    (isOff ? '<span class="pa-off-chip" title="Switched off: not in the API target list">Off</span>' : '') + '</div>' +
                '<div class="pa-name-mag">' + (magDisplay || '<span class="pa-mag-display">[Mag: —]</span>') + '</div>' +
                '<div class="pa-td-priority" style="color:' + priorityColor + ';">' + escapeHtml(t.priority) + repeatInfo + '</div>' +
                '<div class="pa-td-last-obs"><span class="pa-lo-lab">Last observed</span>' + formatLastObserved(t.last_observed) + '</div>' +
                (isOff ? autoDeleteHtml(t) : '') +
            '</div>' +
            '</td>' +
            '<td class="pa-td-pos">' +
                '<div class="pa-astro-row" id="astro-row-' + t.id + '">' +
                    '<span class="pa-astro-item pa-astro-moon" title="Moon separation">☽ <span>—</span></span>' +
                    '<span class="pa-astro-item pa-astro-transit" title="Transit time (local)">⟳ <span>—</span></span>' +
                    '<span class="pa-astro-item pa-astro-peak" title="Peak altitude">↑ <span>—</span></span>' +
                '</div>' +
                '<div class="pa-mini-plot" id="mini-vp-' + t.id + '"></div>' +
            '</td>' +
            '<td class="pa-td-sky">' +
                '<div class="pa-td-coord" onclick="toggleTargetCoordDisplayMode()" title="Click to switch coordinate format"><span>' + escapeHtml(coordDisplay.ra) + '</span> <span>' + escapeHtml(coordDisplay.dec) + '</span></div>' +
            '</td>' +
            '<td class="pa-td-exp"><div class="pa-td-total-exp">' + expHead + '</div><div class="pa-td-filter-exp">' + filterExpHTML + '</div></td>' +
            notesCellHtml(t) +
            '<td class="pa-td-actions">' +
                '<div class="pa-action-cell">' +
                    '<div class="pa-action-row-top">' +
                        // off: the two switches, labelled (On · Keep); the trash goes down with the other icons
                        (isOff ? '<span class="pa-keep-wrap pa-on-wrap">' + activeToggle + '<span class="pa-keep-lab">On</span></span>' + keepToggleHtml(t) : activeToggle + trashBtn) +
                    '</div>' +
                    '<div class="pa-action-row-btns">' +
                        '<button onclick="editTarget(' + t.id + ')" class="pa-btn-action" title="Edit target">' +
                            '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>' +
                            ' Edit' +
                        '</button>' +
                        '<div class="pa-copy-wrap">' +
                            '<button onclick="toggleCopyMenu(event, ' + t.id + ')" class="pa-btn-action" title="Copy to another telescope">' +
                                '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>' +
                                ' Copy' +
                            '</button>' +
                            '<div class="pa-copy-menu" id="copy-menu-' + t.id + '"></div>' +
                        '</div>' +
                        '<button onclick="openSingleTriggerModal(' + t.id + ')" class="pa-btn-action pa-btn-action--trigger" title="Trigger this target">' +
                            '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>' +
                            ' Trigger' +
                        '</button>' +
                        (isOff ? trashBtn : '') +
                    '</div>' +
                '</div>' +
            '</td>';
        tableBody.appendChild(tr);
    });
    targets.forEach(function (t) { const c = astroInfoCache[t.id]; if (c) fillAstroInfo(t.id, c[0], c[1]); });
    updateBulkDeleteUi();
}

// ===================== Edit Target =====================
let editingTargetId = null;
let pendingSingleTrigger = false;

// Opens the existing Edit modal, but in "confirm & trigger" mode: after Save,
// instead of just closing, it moves straight into generating + sending a
// script for just this one target.
function openSingleTriggerModal(id) {
    editTarget(id).then(function() {
        pendingSingleTrigger = true;
        var title = document.getElementById('target-modal-title');
        var label = document.getElementById('target-modal-submit-label');
        if (title) title.textContent = 'Confirm and trigger';
        if (label) label.textContent = 'Next: generate script';
    });
}
let allTargetsCache = [];

async function editTarget(id) {
    _resetTargetModalChrome();
    // Find target from cache or re-fetch
    if (allTargetsCache.length === 0) {
        try {
            const resp = await _apiFetch('/api/targets');
            const data = await resp.json();
            if (data.success) { allTargetsCache = data.targets; _rebuildSentChips(); }
        } catch (e) { console.error(e); return; }
    }

    const t = allTargetsCache.find(function(x) { return x.id === id; });
    if (!t) { alert('Target not found'); return; }

    editingTargetId = id;

    // Open modal and fill fields
    document.getElementById('targetModal').style.display = 'flex';
    document.getElementById('obs-telescope').value = t.telescope;
    document.getElementById('obs-name').value = t.name || '';
    document.getElementById('obs-mag').value = t.mag || '';
    document.getElementById('obs-ra').value = t.ra || '';
    document.getElementById('obs-dec').value = t.dec || '';
    document.getElementById('obs-priority').value = t.priority || 'Normal';
    document.getElementById('obs-count').value = t.repeat_count || 0;
    document.getElementById('obs-plan').value = t.plan || '';
    if (document.getElementById('obs-note-gl')) {
        document.getElementById('obs-note-gl').value = t.note_gl || '';
    }

    var programEl = document.getElementById('obs-program');
    if (programEl) programEl.value = t.program || '';

    // Restore filters
    obsFilters = (t.filters && Array.isArray(t.filters)) ? t.filters.map(function(f) {
        return { filter: f.filter || '', exp: f.exp || 300, count: f.count || 1 };
    }) : [];

    // Restore auto exposure: its S/N, plan and last CASTOR result
    const wasAuto = !!t.auto_exposure;
    autoCamera = t.auto_camera || '';
    autoMags = Object.assign({}, t.auto_mags || {});
    autoNoMoon = !!t.auto_no_moon; _syncNoMoon();
    autoCond = Object.assign({}, t.auto_conditions || {}); _syncCond(t.auto_result);
    photStack = Object.assign({}, t.phot_stack || {});
    { const c = document.getElementById('obs-phot-rescue'); if (c) c.checked = photStack.rescue !== false; }
    const snrEl = document.getElementById('obs-auto-snr');
    if (snrEl) snrEl.value = t.auto_snr || '';
    autoSel = _autoParse(t.auto_plan);
    autoResult = t.auto_result && t.auto_result.filters ? t.auto_result : null;
    autoPanelOpen = !!autoResult;
    autoChosen = !!autoResult;                  // a saved target already has its plan in its filters
    xpDraft = {}; xpSnr = {};
    const ah = document.getElementById('auto-exp-hint'); if (ah) ah.innerText = '';
    _setAutoExpBadge(wasAuto);
    _renderAutoPlan();

    toggleTelescopeUI(t.telescope);
    renderFilterRows();
    lastAutoKey = _autoKey();                   // opening a saved target does not plan it again (until its coordinates change)
}

const ALL_TELESCOPES = ['SLT', 'LOT'];

function closeAllCopyMenus() {
    document.querySelectorAll('.pa-copy-menu.open').forEach(function(m) { m.classList.remove('open'); });
}
// Close the dropdown when clicking anywhere else on the page.
document.addEventListener('click', closeAllCopyMenus);

function toggleCopyMenu(event, id) {
    event.stopPropagation();
    const menu = document.getElementById('copy-menu-' + id);
    if (!menu) return;
    const wasOpen = menu.classList.contains('open');
    closeAllCopyMenus();
    if (wasOpen) return;

    const t = allTargetsCache.find(function(x) { return x.id === id; });
    if (!t) return;

    const destinations = ALL_TELESCOPES.filter(function(tel) { return tel !== t.telescope; });
    menu.innerHTML = destinations.map(function(tel) {
        return '<div class="pa-copy-menu-item" onclick="copyTargetToTelescope(event, ' + id + ', \'' + tel + '\')">Copy to ' + tel + '</div>';
    }).join('');
    menu.classList.add('open');
}

function copyTargetToTelescope(event, id, destTelescope) {
    if (event) event.stopPropagation();
    closeAllCopyMenus();

    const t = allTargetsCache.find(function(x) { return x.id === id; });
    if (!t) { alert('Target not found'); return; }

    // Opens the same Add/Edit modal used for a brand-new target, just pre-filled
    // with name + RA/Dec from the source — everything else (priority, filters,
    // notes, program) is left for the user to fill in for the destination telescope.
    openTargetModal(destTelescope);
    editingTargetId = null;
    document.getElementById('obs-name').value = t.name || '';
    document.getElementById('obs-ra').value = t.ra || '';
    document.getElementById('obs-dec').value = t.dec || '';
    checkTargetNameHint(t.name || '');
}

async function deleteTarget(id) {
    if (!confirm('Are you sure you want to delete this target?')) return;
    try {
        const response = await _apiFetch('/api/targets/' + id, { method: 'DELETE' });
        const data = await response.json();
        if (data.success) {
            loadTargets();
        } else {
            alert('Failed to delete target: ' + data.error);
        }
    } catch (e) {
        console.error(e);
        alert('Error deleting target');
    }
}

// A switched-off target is deleted 3 days after it was switched off, unless kept (the Keep switch beside On / Off)
function autoDeleteHtml(t) {
    if (t.keep) return '<div class="pa-autodel is-kept">Kept</div>';
    if (!t.delete_at) return '';
    var ms = Date.parse(t.delete_at) - Date.now(), h = Math.max(0, Math.round(ms / 3600000));
    var when = h >= 24 ? Math.floor(h / 24) + ' d ' + (h % 24) + ' h' : (h > 0 ? h + ' h' : 'within the hour');
    return '<div class="pa-autodel">Deleted in ' + when + '</div>';
}
function keepToggleHtml(t) {
    return '<label class="pa-keep-wrap" title="Keep: never delete this target automatically (otherwise it goes 3 days after it was switched off)">' +
           '<span class="pa-action-switch pa-keep-switch"><input type="checkbox" onchange="toggleTargetKeep(' + t.id + ', this.checked)"' + (t.keep ? ' checked' : '') + '>' +
           '<span class="pa-action-slider"></span></span><span class="pa-keep-lab">Keep</span></label>';
}

async function toggleTargetKeep(id, keep) {
    try {
        const response = await _apiFetch('/api/targets/' + id + '/keep', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: _apiStringify({ keep: keep })
        });
        const data = await response.json();
        if (!data.success) alert('Could not update: ' + (data.error || 'unknown error'));
    } catch (e) {
        console.error(e);
        alert('Could not update');
    }
    loadTargets();
}

async function toggleTargetActive(id, isActive) {
    try {
        const response = await _apiFetch('/api/targets/' + id + '/toggle', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: _apiStringify({ is_active: isActive })
        });
        const data = await response.json();
        if (data.success) {
            loadTargets();
        } else {
            alert('Failed to update status: ' + data.error);
            loadTargets();
        }
    } catch (e) {
        console.error(e);
        alert('Error updating status');
        loadTargets();
    }
}

// ===================== Observation Log =====================

function initObservationLog() {
    const yearSelect = document.getElementById('log-year');
    const monthSelect = document.getElementById('log-month');
    
    if (!yearSelect || !monthSelect) return;

    const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

    const populateMonthsForYear = (year, preferredMonth = null) => {
        const y = parseInt(year);
        const months = availableLogMonths
            .filter(x => parseInt(x.year) === y)
            .map(x => parseInt(x.month))
            .sort((a, b) => b - a);

        monthSelect.innerHTML = '';
        months.forEach(m => {
            const opt = document.createElement('option');
            opt.value = m;
            opt.textContent = monthNames[m - 1];
            monthSelect.appendChild(opt);
        });

        if (months.length === 0) return false;
        const useMonth = preferredMonth && months.includes(parseInt(preferredMonth))
            ? parseInt(preferredMonth)
            : months[0];
        monthSelect.value = String(useMonth);
        return true;
    };

    _apiFetch('/api/observation_log_months')
        .then(res => res.json())
        .then(data => {
            availableLogMonths = (data && data.success && Array.isArray(data.months)) ? data.months : [];

            // Always include current month so the grid renders on day 1 of a new month
            // even before any log entries exist for that month.
            const _now = new Date();
            const _curY = _now.getFullYear();
            const _curM = _now.getMonth() + 1;
            if (!availableLogMonths.some(x => parseInt(x.year) === _curY && parseInt(x.month) === _curM)) {
                availableLogMonths.unshift({ year: _curY, month: _curM });
            }

            yearSelect.innerHTML = '';
            monthSelect.innerHTML = '';

            if (availableLogMonths.length === 0) {
                yearSelect.innerHTML = '<option value="">No Data</option>';
                monthSelect.innerHTML = '<option value="">No Data</option>';
                return;
            }

            const years = Array.from(new Set(availableLogMonths.map(x => parseInt(x.year)))).sort((a, b) => b - a);
            years.forEach(y => {
                const opt = document.createElement('option');
                opt.value = y;
                opt.textContent = y;
                yearSelect.appendChild(opt);
            });

            const latest = availableLogMonths
                .map(x => ({ year: parseInt(x.year), month: parseInt(x.month) }))
                .sort((a, b) => (b.year - a.year) || (b.month - a.month))[0];

            yearSelect.value = String(latest.year);
            populateMonthsForYear(latest.year, latest.month);

            yearSelect.onchange = () => {
                const ok = populateMonthsForYear(yearSelect.value);
                if (ok) renderLogGrid(false);
            };
            monthSelect.onchange = () => renderLogGrid(false);

            // Ensure members are loaded before the initial log render so avatars appear
            try {
                fetchMembers().then(() => {
                    renderLogGrid(true);
                }).catch(() => {
                    renderLogGrid(true);
                });
            } catch (e) {
                renderLogGrid(true);
            }
        })
        .catch(() => {
            yearSelect.innerHTML = '<option value="">No Data</option>';
            monthSelect.innerHTML = '<option value="">No Data</option>';
        });
}

function splitLogCsv(rawValue) {
    if (rawValue === null || rawValue === undefined) return [];
    const s = String(rawValue).trim();
    if (!s) return [];
    return s.split(',').map(x => x.trim()).filter(Boolean);
}

function parseLogFilterRows(filterVal, expVal, countVal) {
    if (!filterVal) return [];

    try {
        const parsed = JSON.parse(filterVal);
        if (Array.isArray(parsed)) {
            return parsed
                .filter(x => x && x.filter)
                .map(x => ({
                    filter: x.filter,
                    exp: x.exp != null && x.exp !== '' ? Number(x.exp) : 0,
                    count: x.count != null && x.count !== '' ? Number(x.count) : 1
                }));
        }
    } catch (e) {
        // Keep legacy non-JSON paths below.
    }

    const filters = splitLogCsv(filterVal);
    const expList = splitLogCsv(expVal);
    const countList = splitLogCsv(countVal);

    return filters.map((f, idx) => {
        const expRaw = expList[idx] !== undefined ? expList[idx] : (expList.length === 1 ? expList[0] : '0');
        const cntRaw = countList[idx] !== undefined ? countList[idx] : (countList.length === 1 ? countList[0] : '1');
        return {
            filter: f,
            exp: Number(expRaw) || 0,
            count: Number(cntRaw) || 1
        };
    });
}

function packLogFilterColumns(filters) {
    if (!Array.isArray(filters) || filters.length === 0) {
        return { filter: null, exp: null, count: null };
    }

    const clean = filters
        .filter(x => x && x.filter && String(x.filter).trim())
        .map(x => ({
            filter: String(x.filter).trim(),
            exp: Number(x.exp) || 0,
            count: Number(x.count) || 1
        }));

    if (clean.length === 0) {
        return { filter: null, exp: null, count: null };
    }

    return {
        filter: clean.map(x => x.filter).join(','),
        exp: clean.map(x => String(x.exp)).join(','),
        count: clean.map(x => String(x.count)).join(',')
    };
}

function setLogLoading(isLoading, message = 'Loading logs...') {
    const overlay = document.getElementById('log-loading-overlay');
    const text = document.getElementById('log-loading-text');
    const container = document.getElementById('log-grid-container');
    if (!overlay) return;

    if (text) {
        text.textContent = message;
    }

    overlay.classList.toggle('show', !!isLoading);
    overlay.setAttribute('aria-busy', isLoading ? 'true' : 'false');
    if (container) {
        container.classList.toggle('is-loading', !!isLoading);
    }
}

async function renderLogGrid(initialLoad = false, skipFetch = false, forceFetch = false) {
    const requestId = ++latestLogRenderRequestId;
    const yearSelect = document.getElementById('log-year');
    const monthSelect = document.getElementById('log-month');
    const thead = document.getElementById('log-grid-head');
    const tbody = document.getElementById('log-grid-body');

    if (!yearSelect || !monthSelect || !thead || !tbody) return;

    const year = parseInt(yearSelect.value);
    const month = parseInt(monthSelect.value);

    const shouldShowLoading = !skipFetch || forceFetch;
    if (shouldShowLoading) {
        setLogLoading(true, forceFetch ? 'Refreshing logs...' : 'Loading logs...');
        await new Promise(resolve => requestAnimationFrame(resolve));
    }

    try {
    if (!year || !month) {
        thead.innerHTML = '';
        tbody.innerHTML = '';
        return;
    }

    // Calculate days in month
    const daysInMonth = new Date(year, month, 0).getDate();

    // Generate dates array
    const dates = [];
    for (let d = 1; d <= daysInMonth; d++) {
        // Pad with zero
        const ds = d < 10 ? '0'+d : d;
        const ms = month < 10 ? '0'+month : month;
        dates.push({
            dateStr: `${year}-${ms}-${ds}`,
            day: d
        });
    }

    // Fetch targets and corresponding logs
    let logTargets = [];
    let logData = [];
    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    const hasTargetsCache = allTargetsCache.length > 0;
    const hasLogsCache = Array.isArray(logDataCacheByMonth[monthKey]);
    const isFastCachePath = skipFetch && hasTargetsCache && hasLogsCache;

    if (isFastCachePath) {
        logTargets = allTargetsCache;
        logData = logDataCacheByMonth[monthKey];
    } else {
        try {
            const targetsPromise = (!hasTargetsCache || forceFetch)
                ? _apiFetch('/api/targets').then(resp => resp.json())
                : Promise.resolve({ success: true, targets: allTargetsCache });

            const logsPromise = (!hasLogsCache || forceFetch)
                ? _apiFetch(`/api/observation_logs?year=${year}&month=${month}`).then(resp => resp.json())
                : Promise.resolve({ success: true, logs: logDataCacheByMonth[monthKey] });

            const [dataTargets, dataLogs] = await Promise.all([targetsPromise, logsPromise]);

            if (requestId !== latestLogRenderRequestId) {
                return;
            }

            if (dataTargets && dataTargets.success && Array.isArray(dataTargets.targets)) {
                allTargetsCache = dataTargets.targets;
                _rebuildSentChips();
                logTargets = dataTargets.targets;
            } else {
                logTargets = allTargetsCache;
            }

            if (dataLogs && dataLogs.success && Array.isArray(dataLogs.logs)) {
                logData = dataLogs.logs;
                logDataCacheByMonth[monthKey] = dataLogs.logs;
                cachedLogData = dataLogs.logs;
                cachedLogYear = year;
                cachedLogMonth = month;
            } else {
                logData = logDataCacheByMonth[monthKey] || [];
            }
        } catch (e) {
            console.error("Log Grid Fetch error", e);
            logTargets = allTargetsCache;
            logData = logDataCacheByMonth[monthKey] || [];
        }
    }

    if (requestId !== latestLogRenderRequestId) {
        return;
    }
    
    // Quick lookup dict for logs by target_name + date
    logDict = {};
    const activeTargetNames = new Set();
    
    // Check missing suffixes and optionally add them for consistency here before UI loads it.
    logData.forEach(log => {
        let tName = (log.target_name || '').trim();
        if (!tName) return;

        // Ensure we assign telescope to log for proper sorting and UI display later without suffix
        log._inferred_telescope = log.telescope_use || 'SLT';
        
        // Strip suffix from name if it exists, so we don't display it
        tName = tName.replace(/-LOT$/, '').replace(/-SLT$/, '');
        log.target_name = tName; // mutate the log for view
        
        let teleKey = log._inferred_telescope || 'UNKNOWN';
        let uniqueTargetKey = `${tName}___${teleKey}`;
        logDict[`${uniqueTargetKey}_${log.obs_date}`] = log;

        // Include target if there's an actual trigger or observed log for it in this month
        if (log.is_triggered || log.is_observed) {
            activeTargetNames.add(uniqueTargetKey);
        }
    });

    // If there are no active target logs in this month at all, clear grid
    if (activeTargetNames.size === 0) {
        thead.innerHTML = '';
        tbody.innerHTML = '<tr><td style="padding:20px;text-align:center;color:#aaa;" colspan="100%">No observation records for this month.</td></tr>';
        return;
    }

    const targetByUnique = new Map();
    logTargets.forEach(t => {
        const baseName = (t.name || '').trim().replace(/-LOT$/, '').replace(/-SLT$/, '');
        let tele = (t.telescope || 'UNKNOWN').toUpperCase();
        
        if (tele !== 'LOT' && tele !== 'SLT') {
            tele = 'SLT'; // Fallback
        }
        
        const key = `${baseName}___${tele}`;
        if (!targetByUnique.has(key)) targetByUnique.set(key, t);
    });

    const monthlyTargets = [];
    activeTargetNames.forEach(uniqueKey => {
        let parts = uniqueKey.split('___');
        let bName = parts[0];
        let tScope = parts[1];
        
        if (targetByUnique.has(uniqueKey)) {
            let dbTarget = targetByUnique.get(uniqueKey);
            let t = Object.assign({}, dbTarget, { name: bName, telescope: tScope, _unique_key: uniqueKey });
            monthlyTargets.push(t);
        } else {
            // Check if there is ANY target with this baseName to copy some generic info if we want,
            // but it's fundamentally discontinued for this specific telescope.
            monthlyTargets.push({
                id: null,
                name: bName,
                telescope: tScope,
                is_active: false,
                is_discontinued: true,
                _unique_key: uniqueKey
            });
        }
    });

    // Filter SLT and LOT: only show targets that have at least one log in this month
    const calibrationNames = ['AUTOFLAT', 'BIAS', 'DARK'];

    // Separate active vs inactive DB targets (SLT/LOT), and discontinued (not in DB)
    let activeLotTargets = monthlyTargets.filter(t => t.telescope === 'LOT' && t.is_active !== false && !calibrationNames.includes((t.name || '').trim().toUpperCase()));
    let activeSltTargets = monthlyTargets.filter(t => t.telescope === 'SLT' && t.is_active !== false && !calibrationNames.includes((t.name || '').trim().toUpperCase()));
    // inactiveDbTargets: in obs.targets but set inactive (is_discontinued=false)
    let inactiveDbTargets = monthlyTargets.filter(t =>
        (t.telescope === 'LOT' || t.telescope === 'SLT') &&
        t.is_active === false &&
        !t.is_discontinued &&
        !calibrationNames.includes((t.name || '').trim().toUpperCase())
    );
    // orphanTargets: have logs but NOT in obs.targets at all (is_discontinued=true)
    let orphanTargets = monthlyTargets.filter(t =>
        t.is_discontinued === true &&
        !calibrationNames.includes((t.name || '').trim().toUpperCase())
    );
    let discontinuedTargets = monthlyTargets.filter(t =>
        t.telescope !== 'SLT' && t.telescope !== 'LOT' &&
        !t.is_discontinued &&
        !calibrationNames.includes((t.name || '').trim().toUpperCase())
    );
    let calibrationTargets = monthlyTargets.filter(t => calibrationNames.includes((t.name || '').trim().toUpperCase()));

    // Keep legacy aliases for backward compat (used in urgent extraction below)
    let sltTargets = activeSltTargets;
    let lotTargets = activeLotTargets;

    const getPriorityRank = (priority) => {
        const p = (priority || '').toString().trim().toLowerCase();
        if (p.includes('urgent')) return 0;
        if (p.includes('high')) return 1;
        if (p.includes('normal')) return 2;
        return 9;
    };

    const sortByPriority = (targets) => {
        return targets.sort((a, b) => {
            const rankDiff = getPriorityRank(a.priority) - getPriorityRank(b.priority);
            if (rankDiff !== 0) return rankDiff;
            return (a.name || '').localeCompare((b.name || ''));
        });
    };

    sortByPriority(sltTargets);
    sortByPriority(lotTargets);
    sortByPriority(inactiveDbTargets);
    sortByPriority(discontinuedTargets);
    sortByPriority(calibrationTargets);

    // Sort orphan targets by most recent trigger date (desc)
    orphanTargets.sort((a, b) => {
        const getLatestTrigger = (t) => {
            let latest = '';
            for (const key in logDict) {
                if (!key.startsWith(t._unique_key + '_')) continue;
                const log = logDict[key];
                if (log && log.is_triggered && log.obs_date > latest) latest = log.obs_date;
            }
            return latest;
        };
        return getLatestTrigger(b).localeCompare(getLatestTrigger(a));
    });

    // Extract urgent targets: active only (is_active !== false, not discontinued)
    const urgentTargets = monthlyTargets.filter(t => {
        const p = ((t.priority || '') + '').toString().trim().toLowerCase();
        return p.includes('urgent') && !t.is_discontinued && t.is_active !== false;
    });

    // Sort Urgent targets by LOT then SLT
    urgentTargets.sort((a, b) => {
        const tA = (a.telescope || '').toUpperCase();
        const tB = (b.telescope || '').toUpperCase();
        if (tA === 'LOT' && tB !== 'LOT') return -1;
        if (tA !== 'LOT' && tB === 'LOT') return 1;
        return 0; // if both are same, preserve existing order
    });

    // We must uniquely identify records when extracting them from overall target lists.
    // Use `_unique_key` if available.
    const urgentKeys = new Set(urgentTargets.map(t => t._unique_key));
    sltTargets = sltTargets.filter(t => !urgentKeys.has(t._unique_key));
    lotTargets = lotTargets.filter(t => !urgentKeys.has(t._unique_key));
    inactiveDbTargets = inactiveDbTargets.filter(t => !urgentKeys.has(t._unique_key));
    orphanTargets = orphanTargets.filter(t => !urgentKeys.has(t._unique_key));
    discontinuedTargets = discontinuedTargets.filter(t => !urgentKeys.has(t._unique_key));
    calibrationTargets = calibrationTargets.filter(t => !urgentKeys.has(t._unique_key));

    // Apply target name filter if provided
    const targetSearchEl = document.getElementById('log-target-search');
    const targetSearchVal = targetSearchEl ? targetSearchEl.value.trim().toLowerCase() : '';
    const nameMatchFn = t => !targetSearchVal || (t.name || '').toLowerCase().includes(targetSearchVal);
    const filteredUrgent = urgentTargets.filter(nameMatchFn);
    const filteredLOT = lotTargets.filter(nameMatchFn);
    const filteredSLT = sltTargets.filter(nameMatchFn);
    const filteredInactive = inactiveDbTargets.filter(nameMatchFn);
    const filteredOrphan = orphanTargets.filter(nameMatchFn);
    const filteredDisc = discontinuedTargets.filter(nameMatchFn);
    const filteredCal = calibrationTargets.filter(nameMatchFn);

    // Build the grid
    let headHtml = '<tr><th>Target \\ Date</th>';
    dates.forEach(d => {
        headHtml += `<th data-col-date="${d.dateStr}">${d.day}</th>`;
    });
    headHtml += '</tr>';
    thead.innerHTML = headHtml;

    const today = new Date();
    const todayStr = `${today.getFullYear()}-${(today.getMonth()+1).toString().padStart(2,'0')}-${today.getDate().toString().padStart(2,'0')}`;

    tbody.innerHTML = '';
    
    const checkSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#4caf50" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
    const crossSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#f44336" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`;

    const filterBadgeHTML = (filterName) => {
        if (!filterName) return '';
        const fStr = filterName.toLowerCase();
        let bg = 'linear-gradient(to bottom, rgba(255,255,255,0.2), rgba(255,255,255,0.05))';
        if      (fStr === 'up' || fStr === 'u') bg = 'linear-gradient(to bottom, #8e44ad, #b368d9)';
        else if (fStr === 'b')                  bg = 'linear-gradient(to bottom, #2196f3, #64b5f6)';
        else if (fStr === 'v')                  bg = 'linear-gradient(to bottom, #4caf50, #81c784)';
        else if (fStr === 'gp' || fStr === 'g') bg = 'linear-gradient(to bottom, #1785ec, #00a71f)';
        else if (fStr === 'rp' || fStr === 'r') bg = 'linear-gradient(to bottom, #ffb74d, #f53500)';
        else if (fStr === 'ip' || fStr === 'i') bg = 'linear-gradient(to bottom, #ef5350, #a52a2a)';
        else if (fStr === 'zp' || fStr === 'z') bg = 'linear-gradient(to bottom, #a52a2a, #580101)';
        return `<span style="background:${bg};padding:1px 5px;border-radius:3px;font-size:11px;color:#fff;font-family:monospace;border:1px solid rgba(0,0,0,0.15);text-shadow:0 1px 1px rgba(0,0,0,0.3);">${escapeHtml(filterName)}</span>`;
    };

    // Function to render rows
    const renderRows = (targets, prefix) => {
        targets.forEach(t => {
            const calibNoFilterNames = new Set(['DARK', 'BIAS']);
            const tr = document.createElement('tr');
            
            let displayName = t.name;
            const nameHtml = renderObjectNameLink(t.name, displayName);
            let displayTarget = nameHtml;

            let targetClass = 'pa-log-target-missing';
            let cornerColorStyle = '';
            
            if (t.is_discontinued) {
                targetClass = 'pa-log-target-missing';
                if (t.telescope === 'LOT') cornerColorStyle = '--corner-color: #2bd9ff;';
                else if (t.telescope === 'SLT') cornerColorStyle = '--corner-color: #ff9f43;';
            } else if (t.is_active === false) {
                targetClass = 'pa-log-target-off';
                if (t.telescope === 'LOT') cornerColorStyle = '--corner-color: #2bd9ff;';
                else if (t.telescope === 'SLT') cornerColorStyle = '--corner-color: #ff9f43;';
            } else if (t.telescope === 'LOT') {
                targetClass = 'pa-log-target-active';
            } else if (t.telescope === 'SLT') {
                targetClass = 'pa-log-target-slt';
            }

            // Target column
            tr.innerHTML = `<td class="${targetClass}" style="vertical-align: middle; ${cornerColorStyle}">${displayTarget}</td>`;

            // Dates cells
            let dateCells = '';
            dates.forEach(d => {
                const logKey = `${t._unique_key}_${d.dateStr}`;
                const log = logDict[logKey];
                
                if (log) {
                    const trigIcon = log.is_triggered ? checkSvg : crossSvg;
                    const obsIcon = log.is_observed ? checkSvg : crossSvg;
                    const user = log.user_name || '-';
                    const normalizedUser = normalizeLogUserName(user);

                    const renderFilterList = (filters) => {
                        const tNameUpper = ((t.name||'')+ '').toString().trim().toUpperCase();
                        if (!filters || filters.length === 0) return '';
                        const isCalib = calibNoFilterNames.has(tNameUpper);
                        const rows = filters.map(f => {
                            let badge = '';
                            if (isCalib) {
                                // Show a small grey single-letter badge: B for BIAS, D for DARK
                                const letter = (tNameUpper === 'BIAS') ? 'B' : (tNameUpper === 'DARK' ? 'D' : ((String(f.filter||'')||'').charAt(0) || '?').toUpperCase());
                                badge = `<span style="background:#9e9e9e;padding:1px 6px;border-radius:3px;font-size:11px;color:#fff;font-family:monospace;border:1px solid rgba(0,0,0,0.15);text-shadow:0 1px 1px rgba(0,0,0,0.3);">${escapeHtml(letter)}</span>`;
                            } else {
                                badge = filterBadgeHTML(f.filter || '?');
                            }
                            const expCount = [f.exp ? `${f.exp}s` : '', f.count ? `×${f.count}` : ''].filter(Boolean).join(' ');
                            return `<div style="display:flex;align-items:center;flex-wrap:wrap;justify-content:center;row-gap:2px;max-width:100%;font-size:0.82rem;">` +
                                   `<span style="display:inline-block;width:32px;text-align:center;">${badge}</span>` +
                                   `<span style="margin-left:6px;color:#aaa;font-family:monospace;white-space:nowrap;">${escapeHtml(expCount)}</span>` +
                                   `</div>`;
                        }).join('');
                        return `<div style="display:flex;flex-direction:column;gap:3px;margin-top:3px;">${rows}</div>`;
                    };

                    const trigFilters = parseLogFilterRows(log.trigger_filter, log.trigger_exp, log.trigger_count);
                    const obsFiltersLog = parseLogFilterRows(log.observed_filter, log.observed_exp, log.observed_count);
                    // Determine if this target is a calibration (DARK/BIAS)
                    const tNameUpperLocal = ((t.name||'')+ '').toString().trim().toUpperCase();
                    const isCalibLocal = calibNoFilterNames.has(tNameUpperLocal);
                    // Sort filters for log display: calibration by exposure asc; otherwise by filter order then exp asc
                    sortLogFilters(trigFilters, isCalibLocal);
                    sortLogFilters(obsFiltersLog, isCalibLocal);
                    
                    const isFilterVisible = document.getElementById('log-show-filter-checkbox') ? document.getElementById('log-show-filter-checkbox').checked : true;
                    const isTriggerAutoExposure = !!log.is_triggered
                        && trigFilters.length === 0
                        && (log.trigger_exp === null || log.trigger_exp === undefined || String(log.trigger_exp).trim() === '');
                    const trigDetail = isFilterVisible
                        ? (isTriggerAutoExposure
                            ? '<div style="font-size:11px;color:#7cc7ff;font-weight:600;margin-top:3px;">Auto Exposure</div>'
                            : renderFilterList(trigFilters))
                        : '';
                    const obsDetail  = isFilterVisible ? renderFilterList(obsFiltersLog) : '';

                    const priorityBadge = (() => {
                        const p = (log.priority || '').trim();
                        if (!p) return '<span style="color:#555;">—</span>';
                        const prog = (log.program || '').trim();
                        const display = prog ? `${p} - ${prog}` : p;

                        let color = '#aaa';
                        if (p.toLowerCase() === 'urgent') color = '#ef5350';
                        else if (p.toLowerCase() === 'high') color = '#ff9f43';
                        return `<span style="color:${color};font-weight:600;font-size:12px;">${escapeHtml(display)}</span>`;
                    })();
                    const repeatBadge = (log.repeat_count > 0)
                        ? `<span style="display:inline-flex;align-items:center;gap:4px;background:var(--kw-accent-dim);border:1px solid var(--kw-accent-border);border-radius:var(--kw-radius-sm);padding:3px 8px;color:var(--kw-accent);font-weight:600;margin-left:4px;"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg><span style="font-size:14px;">x ${escapeHtml(log.repeat_count)}</span></span>`
                        : '';
                    
                    const userDisplay = (() => {
                        let mb = membersMap[normalizedUser] || membersMap[user] || null;
                        if (!mb && typeof user === 'string') {
                            let match = user.match(/\(([^)]+)\)/);
                            if (match) mb = membersMap[match[1]];
                        }

                        let displayName = (normalizedUser || user || '').split(' ')[0]; // Default to first part

                        if (mb) {
                            let fullName = mb.name || mb.email.split('@')[0];
                            displayName = fullName.split(' ')[0]; // Extract just the first word

                            if (mb.picture) {
                                return `<img src="${escapeHtml(safeUrl(mb.picture))}" style="width:26px;height:26px;border-radius:50%;object-fit:cover;flex-shrink:0;" title="${escapeHtml(fullName)}"><span style="font-size:13px;font-weight:600;color:#e8e8e8;">${escapeHtml(displayName)}</span>`;
                            } else {
                                // Fallback to an initial-based avatar or simple text if picture is null
                                const intl = (displayName || '?').charAt(0).toUpperCase();
                                return `<span style="display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:50%;background:var(--kw-accent);color:var(--color-accent-text);font-size:12px;font-weight:bold;flex-shrink:0;" title="${escapeHtml(fullName)}">${escapeHtml(intl)}</span><span style="font-size:13px;font-weight:600;color:#e8e8e8;">${escapeHtml(displayName)}</span>`;
                            }
                        }
                        return escapeHtml(displayName);
                    })();
                    const editBtn = `<button onclick="openLogModalEdit(decodeURIComponent('${encodeURIComponent(t._unique_key || t.name || '').replace(/'/g, '%27')}'),'${d.dateStr}')" title="Edit" style="background:none;border:none;cursor:pointer;padding:0;margin-left:6px;color:#888;display:flex;align-items:center;" onmouseover="this.style.color='var(--kw-accent)'" onmouseout="this.style.color='#888'"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg></button>`;

                    dateCells += `
                        <td data-cell-date="${d.dateStr}" data-target-name="${escapeHtml(t.name || '')}" style="${d.dateStr === todayStr ? 'background-color: rgba(46, 125, 50, 0.15);' : ''}">
                            <div class="pa-log-cell" style="width:100%;display:flex;flex-direction:column;gap:5px;">

                                <!-- Row 1: Avatar + Name + Edit -->
                                <div style="display:flex;align-items:center;justify-content:center;width:100%;gap:6px;position:relative;">
                                    <div style="display:flex;align-items:center;gap:6px;justify-content:center;">${userDisplay}</div>
                                    <div style="position:absolute;right:0;">${editBtn}</div>
                                </div>

                                <!-- Row 2: Priority + Repeat -->
                                <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                                    ${priorityBadge}${repeatBadge}
                                </div>

                                <!-- Row 3: Trigger | Observed -->
                                <div style="display:flex;gap:6px;width:100%;">
                                    <div style="flex:1 1 0;min-width:0;display:flex;flex-direction:column;align-items:center;gap:3px;">
                                        <div style="display:flex;align-items:center;gap:4px;"><span style="font-size:12px;color:#aaa;">Trigger</span>${trigIcon}</div>
                                        ${trigDetail || (isFilterVisible ? '<div style="font-size:11px;color:#555;">--</div>' : '')}
                                    </div>
                                    <div style="flex:1 1 0;min-width:0;display:flex;flex-direction:column;align-items:center;gap:3px;">
                                        <div style="display:flex;align-items:center;gap:4px;"><span style="font-size:12px;color:#aaa;">Observed</span>${obsIcon}</div>
                                        ${obsDetail || (isFilterVisible ? '<div style="font-size:11px;color:#555;">--</div>' : '')}
                                    </div>
                                </div>

                            </div>
                        </td>
                    `;
                } else {
                    const editBtnEmpty = `<button onclick="openLogModalEdit(decodeURIComponent('${encodeURIComponent(t._unique_key || t.name || '').replace(/'/g, '%27')}'),'${d.dateStr}')" title="Add log" style="background:none;border:none;cursor:pointer;padding:0;margin-left:6px;color:#555;display:flex;align-items:center;" onmouseover="this.style.color='var(--kw-accent)'" onmouseout="this.style.color='#555'"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg></button>`;
                    dateCells += `
                        <td data-cell-date="${d.dateStr}" data-target-name="${escapeHtml(t.name || '')}" style="${d.dateStr === todayStr ? 'background-color: rgba(46, 125, 50, 0.15);' : ''}">
                            <div class="pa-log-cell" style="width:100%;display:flex;flex-direction:column;gap:5px;">

                                <!-- Row 1: — + Edit -->
                                <div style="display:flex;align-items:center;justify-content:space-between;width:100%;gap:4px;">
                                    <span style="font-size:12px;color:#555;">—</span>
                                    ${editBtnEmpty}
                                </div>

                                <!-- Row 2: spacer to align with filled cell -->
                                <div style="height:20px;"></div>

                                <!-- Row 3: Trigger | Observed -->
                                <div style="display:flex;gap:6px;width:100%;">
                                    <div style="flex:1;display:flex;align-items:center;justify-content:center;gap:4px;">
                                        <span style="font-size:12px;color:#444;">Trigger</span>
                                        <span style="font-size:12px;color:#444;">—</span>
                                    </div>
                                    <div style="flex:1;display:flex;align-items:center;justify-content:center;gap:4px;">
                                        <span style="font-size:12px;color:#444;">Observed</span>
                                        <span style="font-size:12px;color:#444;">—</span>
                                    </div>
                                </div>

                            </div>
                        </td>
                    `;
                }
            });
            tr.innerHTML += dateCells;
            tbody.appendChild(tr);
        });
    };

    // Render order: Urgent -> LOT -> SLT -> Inactive DB targets -> Orphan logs (by latest trigger) -> Discontinued -> Calibration
    if (filteredUrgent && filteredUrgent.length) {
        renderRows(filteredUrgent, 'URGENT');
    }

    renderRows(filteredLOT, 'LOT');
    renderRows(filteredSLT, 'SLT');
    renderRows(filteredInactive, 'INACTIVE');
    renderRows(filteredOrphan, 'ORPHAN');
    renderRows(filteredDisc, 'DISCONTINUED');
    renderRows(filteredCal, 'CALIBRATION');

    if (initialLoad) {
        setTimeout(scrollToToday, 500); // Give DOM time to render
    }
    } finally {
        if (shouldShowLoading && requestId === latestLogRenderRequestId) {
            setLogLoading(false);
        }
    }
}

function scrollToToday() {
    const today = new Date();
    const y = today.getFullYear();
    const m = (today.getMonth() + 1).toString().padStart(2, '0');
    const d = today.getDate().toString().padStart(2, '0');
    const todayStr = `${y}-${m}-${d}`;

    const container = document.getElementById('log-grid-container');
    const todayTh = document.querySelector(`th[data-col-date="${todayStr}"]`);

    if (todayTh && container) {
        // Scroll so today's cell is in view (center it roughly)
        const containerCenter = container.clientWidth / 2;
        const offset = todayTh.offsetLeft - containerCenter + (todayTh.clientWidth / 2);
        container.scrollTo({
            left: offset,
            behavior: 'smooth'
        });
    } else {
        // If today is not in the current selected month/year, switch to today's month/year
        const yearSelect = document.getElementById('log-year');
        const monthSelect = document.getElementById('log-month');
        if (yearSelect && monthSelect) {
            yearSelect.value = today.getFullYear();
            monthSelect.value = today.getMonth() + 1;
            renderLogGrid(true);
        }
    }
}

// ==========================================
// Log Modal (Add/Edit)
// ==========================================

function toggleLogFilterDisplay() {
    renderLogGrid(false, true);
}

let membersCache = [];
let membersMap = {};

// Legacy log user names mapping to current member names.
// Add more pairs here when old records use outdated names.
const LOG_USER_NAME_MAP = {
    'Amar': 'Amar Aryan',
    'M H Lee': '李孟翰',
    'Aiswarya': 'Aiswarya Sankar Kachiprath',
    'Janet': 'Ting-Wan Chen',
    'Cheng-Han': '賴政翰',
    'Ze Ning': '王泽宁',
    "Auto Pipeline": "AutoPipeline",

};

function normalizeLogUserName(rawName) {
    const key = (rawName || '').toString().trim();
    if (!key) return '';
    return LOG_USER_NAME_MAP[key] || key;
}

function fetchMembers() {
    return _apiFetch('/api/members')
        .then(res => res.json())
        .then(data => {
            if (data.success || data.status === 'success') {
                membersCache = data.members || data.data || [];
                const selectUser = document.getElementById('log-edit-user');
                if (selectUser) selectUser.innerHTML = '<option value="">-- Select Member --</option>';
                membersCache.forEach(m => {
                    const email = m.email || m.id;
                    const name = m.name || email;
                    membersMap[name] = m;
                    membersMap[email] = m;
                    if (selectUser) selectUser.innerHTML += `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`;
                });
            }
            return data;
        })
        .catch(err => {
            console.error('Failed to fetch members', err);
            throw err;
        });
}

function addLogFilterRow(type, filterName) {
    const arr = type === 'trigger' ? logTriggerFilters : logObservedFilters;
    arr.push({ filter: filterName || '', exp: 300, count: 1 });
    renderLogFilterRows(type);
}

function removeLogFilterRow(type, index) {
    const arr = type === 'trigger' ? logTriggerFilters : logObservedFilters;
    arr.splice(index, 1);
    renderLogFilterRows(type);
}

function updateLogFilterRow(type, index, field, value) {
    const arr = type === 'trigger' ? logTriggerFilters : logObservedFilters;
    arr[index][field] = value;
}

function renderLogFilterRows(type) {
    const arr = type === 'trigger' ? logTriggerFilters : logObservedFilters;
    const container = document.getElementById(`log-${type}-filter-rows`);
    if (!container) return;
    // If editing a calibration target (DARK/BIAS), don't render filters
    const editTarget = (document.getElementById('log-edit-target-name') || {}).value || '';
    const editTargetUpper = (editTarget || '').toString().trim().toUpperCase();
    if (editTargetUpper === 'DARK' || editTargetUpper === 'BIAS') {
        container.innerHTML = '';
        return;
    }
    // Sort the log filter array into preferred order before rendering
    sortFiltersInPlace(arr);
    container.innerHTML = '';
    const predefinedFilters = ['up', 'gp', 'rp', 'ip', 'zp'];

    arr.forEach((row, idx) => {
        const rowDiv = document.createElement('div');
        rowDiv.className = 'pa-filter-row';
        const isPredefined = predefinedFilters.includes(row.filter);
        const dropdownValue = isPredefined ? row.filter : (row.filter ? 'custom' : '');
        const customDisplay = (!isPredefined && row.filter) ? 'inline-block' : 'none';

        rowDiv.innerHTML =
            `<div class="pa-field filter-name" style="position: relative;">` +
                `<span class="pa-field-label">Filter</span>` +
                `<select onchange="if(this.value === 'custom') { this.nextElementSibling.style.display='inline-block'; this.nextElementSibling.focus(); } else { this.nextElementSibling.style.display='none'; updateLogFilterRow('${type}', ${idx}, 'filter', this.value); }">` +
                    `<option value="" ${!row.filter ? 'selected' : ''} disabled>Select...</option>` +
                    `<option value="up" ${row.filter === 'up' ? 'selected' : ''}>up</option>` +
                    `<option value="gp" ${row.filter === 'gp' ? 'selected' : ''}>gp</option>` +
                    `<option value="rp" ${row.filter === 'rp' ? 'selected' : ''}>rp</option>` +
                    `<option value="ip" ${row.filter === 'ip' ? 'selected' : ''}>ip</option>` +
                    `<option value="zp" ${row.filter === 'zp' ? 'selected' : ''}>zp</option>` +
                    `<option value="custom" ${dropdownValue === 'custom' ? 'selected' : ''}>Custom...</option>` +
                `</select>` +
                `<input type="text" value="${escapeHtml(!isPredefined ? row.filter : '')}" placeholder="Custom Filter" style="display:${customDisplay}; margin-top: 5px; width: 100%;" onchange="updateLogFilterRow('${type}', ${idx}, 'filter', this.value)">` +
            `</div>` +
            `<div class="pa-field filter-exp">` +
                `<span class="pa-field-label">Exp (sec)</span>` +
                `<input type="number" value="${escapeHtml(row.exp)}" min="0" onchange="updateLogFilterRow('${type}', ${idx}, 'exp', parseInt(this.value)||0)">` +
            `</div>` +
            `<div class="pa-field filter-count">` +
                `<span class="pa-field-label">Count</span>` +
                `<input type="number" value="${escapeHtml(row.count)}" min="1" onchange="updateLogFilterRow('${type}', ${idx}, 'count', parseInt(this.value)||1)">` +
            `</div>` +
            `<div class="pa-filter-subtotal">= ${escapeHtml(row.exp * row.count)}s</div>` +
            `<button type="button" onclick="removeLogFilterRow('${type}', ${idx})" class="pa-btn-remove-filter">` +
                `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="8" y1="12" x2="16" y2="12"></line></svg>` +
            `</button>`;
        container.appendChild(rowDiv);
    });
}

function openLogModal() {
    const modal = document.getElementById('logModal');
    if (!modal) return;
    modal.style.display = 'flex';

    // Reset hidden date/target (filled in openLogModalEdit)
    document.getElementById('log-edit-date').value = '';
    document.getElementById('log-edit-target-name').value = '';
    const targetDisplay = document.getElementById('log-edit-target-display');
    if (targetDisplay) targetDisplay.textContent = '-';
    const rcInput = document.getElementById('log-edit-repeat-count');
    if (rcInput) rcInput.value = 0;

    // Reset all fields
    document.getElementById('log-edit-user').value = '';
    document.getElementById('log-edit-priority').value = 'Normal';
    document.getElementById('log-edit-program').value = '';
    document.getElementById('log-edit-trigger-status').checked = false;
    document.getElementById('log-edit-obs-status').checked = false;
    logTriggerFilters = [];
    logObservedFilters = [];
    renderLogFilterRows('trigger');
    renderLogFilterRows('observed');
    toggleLogFields();
}

function closeLogModal() {
    const modal = document.getElementById('logModal');
    if (modal) {
        modal.style.display = 'none';
    }
}

function openLogModalEdit(uniqueTargetId, dateStr) {
    openLogModal();

    let parts = (uniqueTargetId || '').split('___');
    let rawTargetId = parts[0];
    let telescope = parts[1] || '';

    let isLot = telescope === 'LOT';
    let isSlt = telescope === 'SLT';

    document.getElementById('log-edit-target-name').value = rawTargetId;
    document.getElementById('log-edit-date').value = dateStr || '';
    document.getElementById('log-edit-telescope').value = telescope || '';
    
    const targetDisplay = document.getElementById('log-edit-target-display');
    if (targetDisplay) targetDisplay.textContent = rawTargetId || '-';

    // Pre-fill from existing log if exists
    const log = logDict[`${uniqueTargetId}_${dateStr}`];

    // Priority/Program - pre-fill from log or default to target's current values
    const prioritySelect = document.getElementById('log-edit-priority');
    const programInput = document.getElementById('log-edit-program');
    if (prioritySelect) {
        const baseTargetName = rawTargetId;
        const targetInfo = (allTargetsCache || []).find(t => {
            const tName = (t.name || '').trim();
            const tTele = (t.telescope || '').toUpperCase();
            // Try to match both name and telescope if possible
            return tName === baseTargetName && tTele === telescope;
        }) || (allTargetsCache || []).find(t => {
            const tName = (t.name || '').trim();
            return tName === baseTargetName;
        });

        const rawPriority = ((log && log.priority) ? log.priority : ((targetInfo && targetInfo.priority) || 'Normal')).toString().trim();

        let basePriority = rawPriority;
        let programText = (log && log.program) ? log.program.trim() : '';
        if (!programText && rawPriority.includes('-')) {
            // fallback: legacy combined string in priority field
            const partsPri = rawPriority.split('-');
            basePriority = (partsPri.shift() || 'Normal').trim();
            programText = partsPri.join('-').trim();
        } else if (!programText && targetInfo && targetInfo.program) {
            programText = targetInfo.program;
        }

        // If user creates a new log on a LOT row and no program exists yet, keep it, but they might need to set it.
        if (isLot && targetInfo?.program) {
             programText = targetInfo.program;
        }

        const pLower = basePriority.toLowerCase();
        if (pLower === 'urgent') prioritySelect.value = 'Urgent';
        else if (pLower === 'high') prioritySelect.value = 'High';
        else prioritySelect.value = 'Normal';

        if (programInput) programInput.value = programText;
    }

    // Pre-fill repeat_count from target info (for new log) or from existing log
    const repeatInput = document.getElementById('log-edit-repeat-count');
    if (repeatInput) {
        const baseTargetNameForRepeat = rawTargetId;
        const targetInfoForRepeat = (allTargetsCache || []).find(t => {
            return (t.name || '').trim() === baseTargetNameForRepeat && (t.telescope || '').toUpperCase() === telescope;
        }) || (allTargetsCache || []).find(t => (t.name || '').trim() === baseTargetNameForRepeat);
        repeatInput.value = (log && log.repeat_count != null) ? log.repeat_count
            : ((targetInfoForRepeat && targetInfoForRepeat.repeat_count) || 0);
    }

    if (!log) return;

    // User
    const selectUser = document.getElementById('log-edit-user');
    const mappedUser = normalizeLogUserName(log.user_name || '');
    selectUser.value = mappedUser || log.user_name || '';

    // Checkboxes
    document.getElementById('log-edit-trigger-status').checked = !!log.is_triggered;
    document.getElementById('log-edit-obs-status').checked    = !!log.is_observed;

    logTriggerFilters  = parseLogFilterRows(log.trigger_filter,  log.trigger_exp,  log.trigger_count);
    logObservedFilters = parseLogFilterRows(log.observed_filter, log.observed_exp, log.observed_count);
    renderLogFilterRows('trigger');
    renderLogFilterRows('observed');
    toggleLogFields();
}

function clearLogEditFields() {
    document.getElementById('log-edit-user').value = '';
    document.getElementById('log-edit-priority').value = 'Normal';
    document.getElementById('log-edit-program').value = '';
    const rcInput = document.getElementById('log-edit-repeat-count');
    if (rcInput) rcInput.value = 0;
    document.getElementById('log-edit-trigger-status').checked = false;
    document.getElementById('log-edit-obs-status').checked = false;
    logTriggerFilters = [];
    logObservedFilters = [];
    renderLogFilterRows('trigger');
    renderLogFilterRows('observed');
    toggleLogFields();
}

function deleteObservationLog() {
    const target_name = document.getElementById('log-edit-target-name').value;
    const obs_date = document.getElementById('log-edit-date').value;
    const telescope_use = document.getElementById('log-edit-telescope').value || null;

    if (!target_name || !obs_date) {
        alert('Missing target or date for delete.');
        return;
    }

    if (!confirm('Delete this observation log?')) return;

    _apiFetch('/api/observation_logs', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: _apiStringify({
            action: 'delete',
            target_name: target_name,
            obs_date: obs_date,
            telescope_use: telescope_use
        })
    })
    .then(response => response.json())
    .then(data => {
        if (data.success) {
            closeLogModal();
            renderLogGrid(false, false, true);
        } else {
            alert('Failed to delete log: ' + (data.error || 'Unknown error'));
        }
    })
    .catch(error => {
        console.error('Error deleting observation log:', error);
        alert('Server error deleting observation log.');
    });
}

function toggleLogFields() {
    const trig = document.getElementById('log-edit-trigger-status').checked;
    const obs  = document.getElementById('log-edit-obs-status').checked;
    const tFields = document.getElementById('trigger-fields');
    const oFields = document.getElementById('observed-fields');
    if (tFields) tFields.style.display = trig ? 'block' : 'none';
    if (oFields) oFields.style.display = obs  ? 'block' : 'none';
}

function saveObservationLog(event) {
    if (event) event.preventDefault();

    let target_name = document.getElementById('log-edit-target-name').value;
    const obs_date = document.getElementById('log-edit-date').value;
    const telescope_use = document.getElementById('log-edit-telescope').value || null;
    const user_id = document.getElementById('log-edit-user').value;
    const trigger_status = document.getElementById('log-edit-trigger-status').checked;
    const obs_status = document.getElementById('log-edit-obs-status').checked;

    if (!target_name || !obs_date || !user_id) {
        alert("Missing required fields: Date, Target, or User.");
        return;
    }

    const basePriority = (document.getElementById('log-edit-priority') || {}).value || '';
    const program = ((document.getElementById('log-edit-program') || {}).value || '').trim();
    const priority = basePriority || null;   // obs.logs.priority must be one of Urgent/High/Normal/Filler

    const triggerPacked = packLogFilterColumns(logTriggerFilters);
    const observedPacked = packLogFilterColumns(logObservedFilters);

    const payload = {
        target_name:     target_name,
        obs_date:        obs_date,
        user_name:       user_id,
        is_triggered:    trigger_status,
        is_observed:     obs_status,
        trigger_filter:  triggerPacked.filter,
        trigger_exp:     triggerPacked.exp,
        trigger_count:   triggerPacked.count,
        observed_filter: observedPacked.filter,
        observed_exp:    observedPacked.exp,
        observed_count:  observedPacked.count,
        priority:        priority,
        program:         program || null,
        telescope_use:   telescope_use,
        repeat_count:    parseInt((document.getElementById('log-edit-repeat-count') || {}).value) || 0
    };

    _apiFetch('/api/observation_logs', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: _apiStringify(payload)
    })
    .then(response => response.json())
    .then(data => {
        if (data.success) {
            closeLogModal();
            renderLogGrid(false, false, true);
        } else {
            alert('Failed to save log: ' + (data.error || 'Unknown error'));
        }
    })
    .catch(error => {
        console.error('Error saving observation log:', error);
        alert('Server error saving observation log.');
    });
}

// ==========================================
// Visibility Plot Modal
// ==========================================
let vpCurrentData = null;
const TARGET_COLORS = ['#fbbf24', '#ff7675', '#a78bfa', '#34d399', '#38bdf8', '#fb7185', '#818cf8', '#f87171', '#4ade80'];

function closeVisibilityPlot() {
    document.getElementById('visibilityPlotModal').style.display = 'none';
    Plotly.purge('vp-plot-area'); // Clear Plotly internal state completely to ensure re-render works next time
}

let vpRequest = 0;          // the latest Visibility window opening: an older answer is dropped
async function openVisibilityPlot(forcedTelescope) {
    const myRequest = ++vpRequest;
    const activeTelescope = forcedTelescope || (document.getElementById('tab-SLT').classList.contains('active') ? 'SLT' : 'LOT');
    document.getElementById('vp-tab-name').textContent = activeTelescope;
    document.getElementById('visibilityPlotModal').style.display = 'flex';
    
    // Clear previous plot but keep loading text
    try { Plotly.purge('vp-plot-area'); } catch (e) { /* not drawn yet */ }
    document.getElementById('vp-plot-area').innerHTML = '';
    document.getElementById('vp-target-list').innerHTML = '';
    const loadingEl = document.getElementById('vp-loading');
    if (loadingEl) loadingEl.style.display = 'block';

    // Wait for the targets to be fully loaded if not already
    let targetsForPlot = allTargetsCache.filter(t => t.telescope === activeTelescope);
    if (!allTargetsCache || allTargetsCache.length === 0) {
        await loadTargets();
        targetsForPlot = allTargetsCache.filter(t => t.telescope === activeTelescope);
    }
    if (!targetsForPlot || targetsForPlot.length === 0) {
        if (loadingEl) loadingEl.style.display = 'none';
        document.getElementById('vp-plot-area').innerHTML = '<div style="color:#aaa; text-align:center; padding-top: 50px;">No targets available to plot.</div>';
        return;
    }

    // Format targets for API
    const targets = targetsForPlot.filter(t => t.ra && t.dec).map(t => ({
        name: t.name,
        ra: t.ra,
        dec: t.dec
    }));

    if (targets.length === 0) {
        if (loadingEl) loadingEl.style.display = 'none';
        document.getElementById('vp-plot-area').innerHTML = '<div style="color:#aaa; text-align:center; padding-top: 50px;">No targets with valid RA/Dec.</div>';
        return;
    }

    // Determine Date (if hour < 12, use yesterday)
    const now = new Date();
    if (now.getHours() < 12) {
        now.setDate(now.getDate() - 1);
    }
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const dateStr = `${yyyy}-${mm}-${dd}`;

    try {
        const resp = await _apiFetch('/api/visibility_data', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: _apiStringify({
                date: dateStr,
                location: "120:52:21 23:28:10 2862",
                timezone: "8",
                telescope: activeTelescope,
                targets: targets
            })
        });
        const data = await resp.json();
        if (myRequest !== vpRequest || document.getElementById('visibilityPlotModal').style.display === 'none') return;
        if (data.success) {
            vpCurrentData = data;
            renderVisibilityPlot();
            renderVisibilityToggleList();
            if (loadingEl) loadingEl.style.display = 'none';
        } else {
            console.error('API Error:', data.error);
            if (loadingEl) loadingEl.style.display = 'none';
            document.getElementById('vp-plot-area').innerHTML = `<div style="color:#f44336; text-align:center; padding-top: 50px;">Error: ${escapeHtml(data.error)}</div>`;
        }
    } catch (e) {
        console.error('Network error:', e);
        if (loadingEl) loadingEl.style.display = 'none';
        document.getElementById('vp-plot-area').innerHTML = '<div style="color:#f44336; text-align:center; padding-top: 50px;">Network error.</div>';
    }
}

function renderVisibilityToggleList() {
    if (!vpCurrentData || !vpCurrentData.targets) return;
    
    // We also need the original target data to know if it's active
    const activeTelescope = document.getElementById('tab-SLT').classList.contains('active') ? 'SLT' : 'LOT';
    const targetsForPlot = allTargetsCache.filter(t => t.telescope === activeTelescope && t.ra && t.dec);

    const listEl = document.getElementById('vp-target-list');
    let html = '';
    
    vpCurrentData.targets.forEach((t, i) => {
        const color = TARGET_COLORS[i % TARGET_COLORS.length];
        
        // Find matching target in cache to get its ID and current active status
        const cacheTarget = targetsForPlot.find(ct => ct.name === t.name);
        const isActive = cacheTarget && cacheTarget.is_active !== false;
        
        html += `
            <label style="display: flex; align-items: center; justify-content: space-between; cursor: pointer; padding: 6px; background: rgba(255,255,255,0.03); border-radius: 4px;">
                <div style="display: flex; align-items: center; gap: 8px;">
                    <div style="width: 12px; height: 12px; border-radius: 50%; background-color: ${color}; opacity: ${isActive ? '1' : '0.3'};" id="vp-color-${i}"></div>
                    <span style="color: ${isActive ? '#eee' : '#666'}; font-size: 13px;" id="vp-label-${i}">${escapeHtml(t.name)}</span>
                </div>
                <input type="checkbox" ${isActive ? 'checked' : ''} 
                       onchange="toggleVPTraceAndDB(${i}, this.checked, ${cacheTarget ? cacheTarget.id : 'null'})" 
                       style="accent-color: var(--kw-accent);">
            </label>
        `;
    });
    listEl.innerHTML = html;
}

async function toggleVPTraceAndDB(targetIndex, isChecked, targetId) {
    if (!vpCurrentData) return;
    // Trace order: Sun + Moon + Targets
    const baseTraces = 2; 
    const traceIdx = baseTraces + targetIndex;
    
    Plotly.restyle('vp-plot-area', {
        visible: isChecked ? true : 'legendonly'
    }, [traceIdx]);
    
    // Update visual style in the list
    const labelEl = document.getElementById(`vp-label-${targetIndex}`);
    const colorEl = document.getElementById(`vp-color-${targetIndex}`);
    if (labelEl) labelEl.style.color = isChecked ? '#eee' : '#666';
    if (colorEl) colorEl.style.opacity = isChecked ? '1' : '0.3';

    // Update DB with the new toggle state (wait for it to sync so normal list triggers updates)
    if (targetId) {
        try {
            await _apiFetch('/api/targets/' + targetId + '/toggle', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: _apiStringify({ is_active: isChecked })
            });
            // Also need to refresh the normal target list in the background
            loadTargets();
        } catch (e) {
            console.error('Failed to toggle target in DB:', e);
        }
    }
}

function renderVisibilityPlot() {
    const data = vpCurrentData;
    const times = data.times_utc;
    const tw = data.twilight_utc;

    const traces = [];
    const shapes = [];
    const annotations = [];

    // Twilight fills
    if (tw) {
        shapes.push({ type: 'rect', xref: 'x', yref: 'paper', x0: tw.sunset[0], x1: tw.civil[0], y0: 0, y1: 1, fillcolor: 'rgba(100,140,200,0.18)', line: { width: 0 }, layer: 'below' });
        shapes.push({ type: 'rect', xref: 'x', yref: 'paper', x0: tw.civil[0], x1: tw.nautical[0], y0: 0, y1: 1, fillcolor: 'rgba(40,60,120,0.28)', line: { width: 0 }, layer: 'below' });
        shapes.push({ type: 'rect', xref: 'x', yref: 'paper', x0: tw.nautical[0], x1: tw.astronomical[0], y0: 0, y1: 1, fillcolor: 'rgba(15,15,60,0.40)', line: { width: 0 }, layer: 'below' });
        shapes.push({ type: 'rect', xref: 'x', yref: 'paper', x0: tw.astronomical[0], x1: tw.astronomical[1], y0: 0, y1: 1, fillcolor: 'rgba(0,0,20,0.55)', line: { width: 0 }, layer: 'below' });
        shapes.push({ type: 'rect', xref: 'x', yref: 'paper', x0: tw.astronomical[1], x1: tw.nautical[1], y0: 0, y1: 1, fillcolor: 'rgba(15,15,60,0.40)', line: { width: 0 }, layer: 'below' });
        shapes.push({ type: 'rect', xref: 'x', yref: 'paper', x0: tw.nautical[1], x1: tw.civil[1], y0: 0, y1: 1, fillcolor: 'rgba(40,60,120,0.28)', line: { width: 0 }, layer: 'below' });
        shapes.push({ type: 'rect', xref: 'x', yref: 'paper', x0: tw.civil[1], x1: tw.sunset[1], y0: 0, y1: 1, fillcolor: 'rgba(100,140,200,0.18)', line: { width: 0 }, layer: 'below' });

        annotations.push(
            { x: tw.sunset[0], y: 87, text: 'Sunset', showarrow: false, font: { size: 9, color: 'rgba(255,255,255,0.5)' }, textangle: -90, yref: 'y' },
            { x: tw.astronomical[0], y: 87, text: 'Ast.Twi.', showarrow: false, font: { size: 9, color: 'rgba(255,255,255,0.45)' }, textangle: -90, yref: 'y' },
            { x: tw.astronomical[1], y: 87, text: 'Ast.Twi.', showarrow: false, font: { size: 9, color: 'rgba(255,255,255,0.45)' }, textangle: -90, yref: 'y' },
            { x: tw.sunset[1], y: 87, text: 'Sunrise', showarrow: false, font: { size: 9, color: 'rgba(255,255,255,0.5)' }, textangle: -90, yref: 'y' }
        );
    }

    // 0: Sun
    traces.push({
        x: times, y: data.sun_alts,
        mode: 'lines', name: 'Sun',
        line: { color: '#FFD700', width: 1.5, dash: 'dash' },
        hovertemplate: 'Alt: %{y:.1f}°<extra></extra>',
        showlegend: false
    });

    // 1: Moon
    traces.push({
        x: times, y: data.moon_alts,
        mode: 'lines', name: `Moon (${data.moon_info.phase}%)`,
        line: { color: 'rgba(200,200,200,0.6)', width: 1.5, dash: 'dot' },
        hovertemplate: 'Alt: %{y:.1f}°<extra></extra>',
        showlegend: false
    });

    // Targets (starts from index 2)
    const activeTelescope = document.getElementById('tab-SLT').classList.contains('active') ? 'SLT' : 'LOT';
    const targetsForPlot = allTargetsCache.filter(t => t.telescope === activeTelescope && t.ra && t.dec);

    data.targets.forEach((t, i) => {
        const color = TARGET_COLORS[i % TARGET_COLORS.length];
        const cacheTarget = targetsForPlot.find(ct => ct.name === t.name);
        const isActive = cacheTarget && cacheTarget.is_active !== false;

        const hoverTexts = t.altitudes.map((alt) => {
            const am = alt > 0 ? (1 / Math.sin(alt * Math.PI / 180)).toFixed(2) : '--';
            return `Alt: ${alt.toFixed(1)}° | AM: ${am}`;
        });
        
        traces.push({
            x: times, y: t.altitudes,
            mode: 'lines', name: t.name,
            line: { color: color, width: 2.5 },
            text: hoverTexts,
            hovertemplate: '%{text}<extra></extra>',
            showlegend: false,
            visible: isActive ? true : 'legendonly'
        });
    });

    // Dummy trace — forces xaxis2 (top local) to render
    traces.push({
        x: [times[0]], y: [0],
        xaxis: 'x2',
        mode: 'markers',
        marker: { opacity: 0, size: 0 },
        showlegend: false,
        hoverinfo: 'skip'
    });

    // 30° guideline
    shapes.push({
        type: 'line', xref: 'x', yref: 'y',
        x0: times[0], x1: times[times.length - 1], y0: 30, y1: 30,
        line: { color: 'rgba(255,255,255,0.12)', width: 1, dash: 'dot' }
    });

    // Top X-Axis Local Time Setup
    const toUtcMs = s => new Date((s.includes('Z') || s.match(/[+-]\d{2}:\d{2}$/)) ? s : s.replace(' ', 'T') + 'Z').getTime();
    const firstMs = toUtcMs(times[0]);
    const lastMs  = toUtcMs(times[times.length - 1]);
    const offsetMs = data.timezone_offset * 3600000;
    const topTickVals  = [];
    const topTickTexts = [];
    const tickStep = (document.getElementById('vp-plot-area')?.clientWidth || 800) < 560 ? 3 : 1;   // hours between ticks (a phone: 3)
    let tickMs = (Math.floor(firstMs / 3600000) + 1) * 3600000;
    while (tickMs <= lastMs) {
        topTickVals.push(new Date(tickMs).toISOString().slice(0, 19));
        const lt = new Date(tickMs + offsetMs);
        topTickTexts.push(lt.getUTCHours().toString().padStart(2, '0') + ':' + lt.getUTCMinutes().toString().padStart(2, '0'));
        tickMs += 3600000 * tickStep;
    }

    const layout = {
        paper_bgcolor: 'rgba(0,0,0,0)',
        plot_bgcolor: 'rgba(12,12,30,0)',
        font: { family: 'Inter, sans-serif', color: 'rgba(255,255,255,0.85)' },
        margin: { t: 40, r: 40, b: 40, l: 40 },
        xaxis: {
            title: '',
            gridcolor: 'rgba(255,255,255,0.06)',
            tickfont: { size: 10 },
            showgrid: true,
            tickformat: '%H:%M',
            dtick: 3600000 * tickStep
        },
        xaxis2: {
            overlaying: 'x', side: 'top', matches: 'x',
            title: '',
            tickvals: topTickVals, ticktext: topTickTexts,
            tickfont: { size: 10, color: 'rgba(255,255,255,0.6)' },
            showgrid: false, zeroline: false
        },
        yaxis: {
            title: { text: 'Alt [°]', font: { size: 11 } },
            range: [0, 90],
            gridcolor: 'rgba(255,255,255,0.06)',
            tickfont: { size: 10 },
            dtick: 10, zeroline: true, zerolinecolor: 'rgba(255,100,100,0.3)'
        },
        shapes: shapes,
        annotations: annotations,
        hovermode: 'x unified',
        dragmode: 'zoom'
    };

    const config = { responsive: true, displayModeBar: false };
    Plotly.react('vp-plot-area', traces, layout, config);
}

// =========================================================================
// TRIGGER CHECKLIST & SCRIPT MESSAGE
// Appearance/interaction only for now — script generation and message
// sending are wired to the backend in a later pass.
// =========================================================================

function initTriggerChecklist() {
    const checkboxes = document.querySelectorAll('#trigger-checklist .pa-checklist-checkbox');
    if (!checkboxes.length) return;
    checkboxes.forEach(cb => {
        cb.addEventListener('change', () => {
            cb.closest('.pa-checklist-item').classList.toggle('done', cb.checked);
            updateTriggerChecklistProgress();
        });
    });
    updateTriggerChecklistProgress();
}

// Item C.c — verify every active Urgent-priority target has a Note filled in
// (the Note is where staff are expected to record when observation should start).
function checkUrgentTargetNotes(event) {
    if (event) {
        event.preventDefault();
        event.stopPropagation();
    }

    const checkbox = document.getElementById('cb-note-staff');
    const statusEl = document.getElementById('urgent-note-check-status');
    if (!checkbox || !statusEl) return;

    const urgentTargets = (allTargetsCache || []).filter(t => {
        const priority = ((t.priority || '') + '').trim().toLowerCase();
        return priority === 'urgent' && t.is_active !== false && !t.is_discontinued;
    });

    const missing = urgentTargets.filter(t => !(t.plan && t.plan.trim()));
    const allOk = missing.length === 0;

    checkbox.checked = allOk;
    checkbox.closest('.pa-checklist-item').classList.toggle('done', allOk);

    if (urgentTargets.length === 0) {
        statusEl.textContent = 'No active Urgent targets right now — nothing to check.';
        statusEl.className = 'pa-checklist-check-status ok';
    } else if (allOk) {
        statusEl.textContent = `All ${urgentTargets.length} Urgent target(s) have a Note.`;
        statusEl.className = 'pa-checklist-check-status ok';
    } else {
        statusEl.textContent = `Missing Note on Urgent target(s): ${missing.map(t => t.name).join(', ')}`;
        statusEl.className = 'pa-checklist-check-status error';
    }

    updateTriggerChecklistProgress();
}

function updateTriggerChecklistProgress() {
    const checkboxes = document.querySelectorAll('#trigger-checklist .pa-checklist-checkbox');
    const total = checkboxes.length;
    const done = document.querySelectorAll('#trigger-checklist .pa-checklist-checkbox:checked').length;
    const allDone = total > 0 && done === total;

    const progressEl = document.getElementById('trigger-checklist-progress');
    if (progressEl) progressEl.textContent = `${done} / ${total}`;

    const hintEl = document.getElementById('trigger-checklist-hint');
    if (hintEl) {
        hintEl.classList.toggle('complete', allDone);
        hintEl.textContent = allDone
            ? 'Checklist complete — you can now generate the script.'
            : 'Complete all items above to unlock script generation.';
    }

    const generateBtn = document.getElementById('btn-generate-script');
    if (generateBtn) {
        generateBtn.disabled = !allDone;
        generateBtn.title = allDone ? '' : 'Complete the checklist first';
    }

    const gridEl = document.getElementById('trigger-grid');
    if (gridEl) gridEl.classList.toggle('is-complete', allDone);

    const scriptColEl = document.getElementById('trigger-script-col');
    if (scriptColEl) scriptColEl.classList.toggle('locked', !allDone);

    // Done → the checklist folds away (Show / Hide in its head). In the stacked phone/tablet
    // layout the script column — Generate, Copy, Send — is then scrolled into view.
    const toggleBtn = document.getElementById('trigger-checklist-toggle');
    if (toggleBtn) toggleBtn.hidden = !allDone;
    if (!allDone) {
        setTriggerChecklistCollapsed(false);
    } else if (_triggerChecklistWasDone === false && window.matchMedia('(max-width: 900px)').matches) {
        setTriggerChecklistCollapsed(true);
        if (scriptColEl) {
            const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            setTimeout(() => scriptColEl.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' }), 80);
        }
    }
    _triggerChecklistWasDone = allDone;
}

// null until the first update (page load), so only a completion made by the user folds the list
let _triggerChecklistWasDone = null;

function setTriggerChecklistCollapsed(collapsed) {
    const col = document.querySelector('.pa-trigger-checklist-col');
    const btn = document.getElementById('trigger-checklist-toggle');
    if (!col) return;
    col.classList.toggle('is-collapsed', collapsed);
    if (btn) {
        btn.textContent = collapsed ? 'Show' : 'Hide';
        btn.setAttribute('aria-expanded', String(!collapsed));
    }
}

function toggleTriggerChecklist() {
    const col = document.querySelector('.pa-trigger-checklist-col');
    if (col) setTriggerChecklistCollapsed(!col.classList.contains('is-collapsed'));
}

let scriptTelescope = 'SLT';
let scriptProgram = '';
let lastGeneratedGreeting = '';
let lastGeneratedScriptBody = '';
let lastGeneratedTargets = [];

function switchScriptTelescope(telescope) {
    scriptTelescope = telescope;
    const sltTab = document.getElementById('script-tab-SLT');
    const lotTab = document.getElementById('script-tab-LOT');
    if (sltTab) sltTab.classList.toggle('active', telescope === 'SLT');
    if (lotTab) lotTab.classList.toggle('active', telescope === 'LOT');

    const programSelect = document.getElementById('script-program-select');
    if (programSelect) {
        if (telescope === 'LOT') {
            _populateScriptProgramSelect();
            programSelect.style.display = '';
        } else {
            programSelect.style.display = 'none';
            scriptProgram = '';
        }
    }

    const textarea = document.getElementById('trigger-script-preview');
    if (textarea) textarea.value = '';
    lastGeneratedGreeting = '';
    lastGeneratedScriptBody = '';
    lastGeneratedTargets = [];
    setTriggerSendStatus(scriptTelescope === 'LOT' ? _LOT_CLOSED_MSG : '', scriptTelescope === 'LOT' && _LOT_CLOSED ? 'error' : '');
    resetScriptVisibilityPreview();
}

function _populateScriptProgramSelect() {
    const select = document.getElementById('script-program-select');
    if (!select) return;
    const programs = _getLotPrograms();
    const prev = select.value;
    select.innerHTML = '';
    programs.forEach(p => {
        const opt = document.createElement('option');
        opt.value = p;
        opt.textContent = p;
        select.appendChild(opt);
    });
    if (programs.includes(prev)) {
        select.value = prev;
        scriptProgram = prev;
    } else {
        select.value = programs[0] || '';
        scriptProgram = programs[0] || '';
    }
}

function _getLotPrograms() {
    return [...new Set(
        (allTargetsCache || [])
            .filter(t => t.telescope === 'LOT' && t.is_active !== false && !t.is_discontinued && t.program)
            .map(t => t.program)
    )].sort();
}

function onScriptProgramChange() {
    const select = document.getElementById('script-program-select');
    scriptProgram = select ? select.value : '';
    const textarea = document.getElementById('trigger-script-preview');
    if (textarea) textarea.value = '';
    lastGeneratedGreeting = '';
    lastGeneratedScriptBody = '';
    lastGeneratedTargets = [];
    setTriggerSendStatus(scriptTelescope === 'LOT' ? _LOT_CLOSED_MSG : '', scriptTelescope === 'LOT' && _LOT_CLOSED ? 'error' : '');
    resetScriptVisibilityPreview();
}

function _scriptTargetPriorityRank(priority) {
    const p = (priority || '').toString().trim().toLowerCase();
    if (p.includes('urgent')) return 0;
    if (p.includes('high')) return 1;
    if (p.includes('normal')) return 2;
    return 9;
}

// Maps a target (allTargetsCache entry, or the raw form data just saved from
// the target modal — both use the same field names) into the payload shape
// expected by /astronomy_tools/generate_trigger_script. Shared by the full
// nightly script flow and the single-target "Trigger" quick-action.
function _buildScriptPayloadTarget(t) {
    // An auto target observes its CASTOR plan, stored as its filters; the old magnitude table only without one
    const useAutoExp = !!t.auto_exposure && !(Array.isArray(t.filters) && t.filters.length);
    const item = {
        name: t.name,
        ra: t.ra,
        dec: t.dec,
        mag: t.mag || '',
        priority: t.priority || 'Normal',
        priority_message: t.plan || '',
        repeat: t.repeat_count || 0,
        auto_exp: useAutoExp,
        program: t.program || ''
    };
    if (!useAutoExp && Array.isArray(t.filters) && t.filters.length) {
        item.filter_input = t.filters.map(f => f.filter).join(',');
        item.exp_time = t.filters.map(f => f.exp).join(',');
        item.count = t.filters.map(f => f.count).join(',');
    }
    return item;
}

// The message before the script: the greeting, then each target's note ("無" without one)
function _triggerGreeting(telescope, program, targets) {
    const head = program
        ? `您好，若天氣允許使用 ${telescope}，以下是 "${program}" 今日的觀測目標:`
        : `您好，若天氣允許使用 ${telescope}，以下是今日的觀測目標:`;
    const notes = (targets || []).map(t => `${t.name}: ${String(t.priority_message || '').replace(/\s+/g, ' ').trim() || '無'}`);
    return [head, '目標註記', ...notes].join('\n') + '\n\n';
}

async function generateTriggerScriptMessage() {
    const checkboxes = document.querySelectorAll('#trigger-checklist .pa-checklist-checkbox');
    const done = document.querySelectorAll('#trigger-checklist .pa-checklist-checkbox:checked').length;
    if (done < checkboxes.length) {
        setTriggerSendStatus('Complete the checklist first before generating the script.', 'error');
        return;
    }

    const textarea = document.getElementById('trigger-script-preview');
    if (!textarea) return;

    const targets = (allTargetsCache || [])
        .filter(t => {
            if (t.telescope !== scriptTelescope || t.is_active === false || t.is_discontinued) return false;
            if (scriptTelescope === 'LOT' && scriptProgram) return t.program === scriptProgram;
            return true;
        })
        .sort((a, b) => {
            const rankDiff = _scriptTargetPriorityRank(a.priority) - _scriptTargetPriorityRank(b.priority);
            if (rankDiff !== 0) return rankDiff;
            return (a.name || '').localeCompare(b.name || '');
        });

    const scopeLabel = scriptProgram ? `${scriptTelescope} ${scriptProgram}` : scriptTelescope;
    if (targets.length === 0) {
        textarea.value = '';
        setTriggerSendStatus(`No active ${scopeLabel} targets to generate a script for.`, 'error');
        return;
    }

    const generateBtn = document.getElementById('btn-generate-script');
    if (generateBtn) generateBtn.disabled = true;
    setTriggerSendStatus('Generating script...', 'pending');

    // Payload matches app/modules/trigger_script.py's generate_script() params.
    // priority_message is sourced from the plain "Note" (staff-facing) field.
    // "Note for GREATLab" must never appear in the script — it's web-page-only,
    // shown to people browsing the target list, not to whoever reads the trigger.
    const payloadTargets = targets.map(_buildScriptPayloadTarget);

    try {
        const resp = await _apiFetch('/astronomy_tools/generate_trigger_script', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: _apiStringify({
                telescope: scriptTelescope,
                targets: payloadTargets
            })
        });
        const data = await resp.json();
        if (!data.success) {
            setTriggerSendStatus(data.error || 'Failed to generate script.', 'error');
            return;
        }

        const greeting = _triggerGreeting(scriptTelescope, scriptProgram, payloadTargets);
        textarea.value = greeting + data.script;

        // Kept separately (rather than re-parsed from the textarea) so the Slack
        // message can wrap just the ACP script in a code block while the copy/paste
        // preview stays plain — pasting into ACP shouldn't include markdown fences.
        lastGeneratedGreeting = greeting;
        lastGeneratedScriptBody = data.script;
        lastGeneratedTargets = payloadTargets;

        const targetNames = targets.map(t => t.name).join(', ');
        setTriggerSendStatus(`Script generated for ${targets.length} ${scopeLabel} target(s): ${targetNames}.`, 'ok');
        renderScriptVisibilityImage(targets);
    } catch (e) {
        setTriggerSendStatus('Network error while generating script.', 'error');
    } finally {
        if (generateBtn) generateBtn.disabled = false;
    }
}

let scriptVisPlotUrl = null;

function resetScriptVisibilityPreview() {
    scriptVisPlotUrl = null;
    const container = document.getElementById('script-vis-plot');
    if (container) container.innerHTML = '<div class="pa-script-vis-empty">Generate a script to preview visibility.</div>';
}

// Renders the same static JPG (via /generate_plot, i.e. obsplan.plot_night_observing_tracks)
// that would be sent out alongside the trigger message — not a separate interactive chart.
async function renderScriptVisibilityImage(targets) {
    const container = document.getElementById('script-vis-plot');
    if (!container) return;

    const plotTargets = (targets || []).filter(t => t.ra && t.dec);
    if (plotTargets.length === 0) {
        scriptVisPlotUrl = null;
        container.innerHTML = '<div class="pa-script-vis-empty">No targets with valid RA/Dec to plot.</div>';
        return;
    }

    container.innerHTML = '<div class="pa-script-vis-empty">Rendering visibility plot…</div>';

    const now = new Date();
    if (now.getHours() < 12) now.setDate(now.getDate() - 1);
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const dateStr = `${yyyy}-${mm}-${dd}`;

    try {
        const resp = await _apiFetch('/generate_plot', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: _apiStringify({
                date: dateStr,
                telescope: scriptTelescope,
                location: '120:52:21 23:28:10 2862',
                timezone: '8',
                targets: plotTargets.map(t => ({ object_name: t.name, ra: t.ra, dec: t.dec }))
            })
        });
        const data = await resp.json();
        if (!data.success) {
            scriptVisPlotUrl = null;
            container.innerHTML = `<div class="pa-script-vis-empty">${escapeHtml(data.error || 'Could not render plot.')}</div>`;
            return;
        }

        scriptVisPlotUrl = data.plot_url;
        container.innerHTML = `<img src="${escapeHtml(safeUrl(scriptVisPlotUrl))}" alt="Visibility plot" class="pa-script-vis-img">`;
    } catch (e) {
        scriptVisPlotUrl = null;
        container.innerHTML = '<div class="pa-script-vis-empty">Network error.</div>';
    }
}

function openScriptVisImageModal() {
    if (!scriptVisPlotUrl) return;
    document.getElementById('script-vis-img-large').src = scriptVisPlotUrl;
    document.getElementById('scriptVisImageModal').style.display = 'flex';
}

function closeScriptVisImageModal() {
    document.getElementById('scriptVisImageModal').style.display = 'none';
}

function copyTriggerScriptMessage() {
    const textarea = document.getElementById('trigger-script-preview');
    if (!textarea || !textarea.value.trim()) {
        setTriggerSendStatus('Nothing to copy yet — generate a script first.', 'error');
        return;
    }
    navigator.clipboard.writeText(textarea.value)
        .then(() => setTriggerSendStatus('Copied to clipboard.', 'ok'))
        .catch(() => setTriggerSendStatus('Copy failed — select and copy manually.', 'error'));
}

function setTriggerSendStatus(message, kind) {
    const statusEl = document.getElementById('trigger-send-status');
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.className = 'pa-trigger-send-status' + (kind ? ' ' + kind : '');
}

// =========================================================================
// SEND FLOW — three sequential confirmations before anything posts to Slack:
//   1) confirm the logged-in account is the one triggering
//   2) review telescope / target list / plot
//   3) final "are you sure" before the irreversible Slack post
// =========================================================================

const _USER_DISPLAY_NAME = (document.querySelector('meta[name="x-user-display-name"]') || {}).content || '';
const _USER_EMAIL = (document.querySelector('meta[name="x-user-email"]') || {}).content || '';
const _APP_DEBUG = (document.querySelector('meta[name="x-app-debug"]') || {}).content === 'true';
const _SLACK_CHANNEL_LABEL = _APP_DEBUG ? 'Test' : 'Control Room';
// Tonight's Lulin schedule closes LOT to triggers (UVEX / LISA / TRIPOL2 / an E program
// that is not a LATTE run; lab_calendar.closes_lot).
// LOT can still be sent, but only after three confirmations: the server refuses a LOT send
// without lot_closed_confirmed >= 3 (daily_trigger.lot_closed_response).
const _LOT_CLOSED = (document.querySelector('meta[name="x-lot-closed"]') || {}).content || '';
const _LOT_CLOSED_MSG = _LOT_CLOSED ? `No LOT trigger tonight (Lulin schedule: ${_LOT_CLOSED}). Send the SLT script only; sending LOT asks you to confirm three times.` : '';

function _confirmLotClosedSend(what) {
    const steps = [
        `LOT is closed tonight (Lulin schedule: ${_LOT_CLOSED}), so LOT cannot observe our targets.\n\nSend ${what} to LOT anyway? (1 of 3)`,
        `Are you sure? This posts a LOT trigger to the ${_SLACK_CHANNEL_LABEL} Slack channel on a night LOT is closed. (2 of 3)`,
        'Last check: send the LOT trigger tonight anyway? (3 of 3)',
    ];
    return steps.every(text => window.confirm(text)) ? steps.length : 0;
}
// Not on Trigger duty this week (and not an admin): the whole trigger is the duty's; single targets stay open.
const _DUTY_LOCK = (document.querySelector('meta[name="x-duty-lock"]') || {}).content || '';
const _DUTY_LOCK_MSG = _DUTY_LOCK ? `Only tonight's Trigger duty (${_DUTY_LOCK}) or an admin can send the trigger. You can still trigger a single target (Trigger this target, on its row).` : '';
if (_DUTY_LOCK) {
    const sendBtn = document.getElementById('btn-send-script');
    if (sendBtn) { sendBtn.classList.add('is-duty-locked'); sendBtn.title = _DUTY_LOCK_MSG; }
}

let _sendFlowState = null;

function startSendTriggerFlow() {
    if (_DUTY_LOCK) {
        setTriggerSendStatus(_DUTY_LOCK_MSG, 'error');
        return;
    }
    if (!lastGeneratedScriptBody.trim()) {
        setTriggerSendStatus('Generate a script first before sending.', 'error');
        return;
    }
    // renderScriptVisibilityImage() runs async right after generation and can
    // still be mid-render (it's a real matplotlib plot, not instant) — sending
    // before it finishes would silently post the message with no plot attached.
    if (!scriptVisPlotUrl) {
        setTriggerSendStatus('Visibility plot is still rendering — wait a moment and try again.', 'error');
        return;
    }

    const sendScopeLabel = scriptProgram ? `${scriptTelescope} (${scriptProgram})` : scriptTelescope;
    let lotClosedConfirmed = 0;
    if (scriptTelescope === 'LOT' && _LOT_CLOSED) {
        const n = lastGeneratedTargets.length;
        lotClosedConfirmed = _confirmLotClosedSend(`the ${sendScopeLabel} trigger (${n} target${n === 1 ? '' : 's'})`);
        if (!lotClosedConfirmed) {
            setTriggerSendStatus('Not sent. ' + _LOT_CLOSED_MSG, 'error');
            return;
        }
    }
    _sendFlowState = {
        lotClosedConfirmed: lotClosedConfirmed,
        telescope: scriptTelescope,
        program: scriptProgram,
        greeting: lastGeneratedGreeting,
        scriptBody: lastGeneratedScriptBody,
        plotUrl: scriptVisPlotUrl,
        targets: lastGeneratedTargets,
        targetNames: lastGeneratedTargets.map(t => t.name)
    };

    document.getElementById('send-confirm-name').textContent = _USER_DISPLAY_NAME || '(unknown)';
    document.getElementById('send-confirm-email').textContent = _USER_EMAIL || '';
    document.getElementById('send-confirm-telescope').textContent = sendScopeLabel;

    document.getElementById('sendStep1Modal').style.display = 'flex';
}

function advanceSendTriggerFlow(fromStep) {
    if (!_sendFlowState) return;

    if (fromStep === 1) {
        document.getElementById('sendStep1Modal').style.display = 'none';

        const reviewScope = _sendFlowState.program
            ? `${_sendFlowState.telescope} (${_sendFlowState.program})`
            : _sendFlowState.telescope;
        document.getElementById('send-review-telescope').textContent = reviewScope;
        document.getElementById('send-review-targets').textContent =
            _sendFlowState.targetNames.length ? _sendFlowState.targetNames.join(', ') : '(none)';
        const reviewImg = document.getElementById('send-review-img');
        const reviewImgWrap = reviewImg.closest('.pa-send-review-img-wrap');
        if (_sendFlowState.plotUrl) {
            reviewImg.src = _sendFlowState.plotUrl;
            reviewImgWrap.style.display = '';
        } else {
            reviewImgWrap.style.display = 'none';
        }

        document.getElementById('sendStep2Modal').style.display = 'flex';
        return;
    }

    if (fromStep === 2) {
        document.getElementById('sendStep2Modal').style.display = 'none';
        const step3Scope = _sendFlowState.program
            ? `${_sendFlowState.telescope} (${_sendFlowState.program})`
            : _sendFlowState.telescope;
        document.getElementById('send-confirm-channel').textContent =
            `${_SLACK_CHANNEL_LABEL} Slack channel` + (step3Scope ? ` (${step3Scope})` : '');
        document.getElementById('sendStep3Modal').style.display = 'flex';
        return;
    }

    if (fromStep === 3) {
        _finalizeSendTrigger();
    }
}

function cancelSendTriggerFlow() {
    ['sendStep1Modal', 'sendStep2Modal', 'sendStep3Modal'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
    });
    _sendFlowState = null;
}

async function _finalizeSendTrigger() {
    const state = _sendFlowState;
    const confirmBtn = document.getElementById('send-final-confirm-btn');
    if (confirmBtn) confirmBtn.disabled = true;
    setTriggerSendStatus('Sending to Slack...', 'pending');

    try {
        const resp = await _apiFetch('/daily_trigger/send_message', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: _apiStringify({
                telescope: state.telescope,
                program: state.program || '',
                greeting: state.greeting,
                script: state.scriptBody,
                targets: state.targets,
                lot_closed_confirmed: state.lotClosedConfirmed || 0
            })
        });
        const data = await resp.json();
        if (!data.success) {
            setTriggerSendStatus(data.error || 'Failed to send.', 'error');
            return;
        }
        const sentLabel = state.program ? `${state.telescope} (${state.program})` : state.telescope;
        let msg = `Sent to Slack for ${sentLabel}.`;
        if (data.log_warnings && data.log_warnings.length) {
            msg += ` (Observation Log warnings: ${data.log_warnings.join('; ')})`;
        }
        setTriggerSendStatus(msg, 'ok');
        renderSentStatus(data.status);
    } catch (e) {
        setTriggerSendStatus('Network error while sending.', 'error');
    } finally {
        if (confirmBtn) confirmBtn.disabled = false;
        document.getElementById('sendStep3Modal').style.display = 'none';
        _sendFlowState = null;
    }
}

let _lastSentStatus = null;

function _rebuildSentChips() {
    const container = document.getElementById('trigger-sent-status');
    if (!container) return;
    container.querySelectorAll('.pa-sent-chip[data-telescope="LOT"]').forEach(el => el.remove());

    const programs = _getLotPrograms();
    const sltChip = container.querySelector('.pa-sent-chip[data-telescope="SLT"]');
    programs.forEach(p => {
        const chip = document.createElement('span');
        chip.className = 'pa-sent-chip';
        chip.dataset.telescope = 'LOT';
        chip.dataset.program = p;
        chip.title = _LOT_CLOSED_MSG || 'Not sent yet today';
        chip.textContent = _LOT_CLOSED ? `LOT ${p}: closed tonight` : `LOT ${p}: not sent`;
        container.appendChild(chip);
    });
    if (_lastSentStatus) renderSentStatus(_lastSentStatus);
}

function renderSentStatus(status) {
    if (!status) return;
    _lastSentStatus = status;

    const sltChip = document.querySelector('.pa-sent-chip[data-telescope="SLT"]');
    if (sltChip) {
        const info = status['SLT'];
        if (info) {
            sltChip.classList.add('sent');
            sltChip.textContent = `SLT: sent by ${info.sent_by} at ${(info.sent_at || '').slice(11, 16)}`;
            sltChip.title = `${info.sent_by} — ${info.sent_at} (Asia/Taipei)`;
        } else {
            sltChip.classList.remove('sent');
            sltChip.textContent = 'SLT: not sent';
            sltChip.title = 'Not sent yet today';
        }
    }

    document.querySelectorAll('.pa-sent-chip[data-telescope="LOT"]').forEach(chip => {
        const program = chip.dataset.program || '';
        const key = program ? `LOT:${program}` : 'LOT';
        const info = status[key];
        const label = program ? `LOT ${program}` : 'LOT';
        if (info) {
            chip.classList.add('sent');
            chip.textContent = `${label}: sent by ${info.sent_by} at ${(info.sent_at || '').slice(11, 16)}`;
            chip.title = `${info.sent_by} — ${info.sent_at} (Asia/Taipei)`;
        } else {
            chip.classList.remove('sent');
            chip.textContent = _LOT_CLOSED ? `${label}: closed tonight` : `${label}: not sent`;
            chip.title = _LOT_CLOSED_MSG || 'Not sent yet today';
        }
    });
}

async function loadSentStatus() {
    try {
        const resp = await _apiFetch('/daily_trigger/send_status');
        const data = await resp.json();
        if (data.success) renderSentStatus(data.status);
    } catch (e) {
        console.error('Could not load trigger send status:', e);
    }
}

// =========================================================================
// SINGLE-TARGET TRIGGER — "Trigger" button on a Target list row.
// Bypasses the nightly checklist (that's for the full-list send) and skips
// straight to: confirm/edit fields (the modal that just closed) → generate
// the script for this one target → one confirmation → send. Does NOT flip
// the SLT/LOT "sent tonight" chip — that's reserved for the full nightly send.
// =========================================================================

let _singleTriggerState = null;

async function startSingleTargetTriggerFlow(targetData, targetId) {
    const statusEl = document.getElementById('single-trigger-status');
    const modal = document.getElementById('singleTriggerConfirmModal');
    document.getElementById('single-trigger-target-name').textContent = targetData.name || 'Target';
    document.getElementById('single-trigger-telescope').textContent = targetData.telescope;
    document.getElementById('single-trigger-script-preview').value = 'Generating script...';
    document.getElementById('single-trigger-img-wrap').style.display = 'none';
    if (statusEl) { statusEl.textContent = ''; statusEl.className = 'pa-trigger-send-status'; }
    modal.style.display = 'flex';

    const payloadTarget = _buildScriptPayloadTarget(targetData);

    try {
        const resp = await _apiFetch('/astronomy_tools/generate_trigger_script', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: _apiStringify({ telescope: targetData.telescope, targets: [payloadTarget] })
        });
        const data = await resp.json();
        if (!data.success) {
            document.getElementById('single-trigger-script-preview').value = '';
            if (statusEl) { statusEl.textContent = data.error || 'Failed to generate script.'; statusEl.className = 'pa-trigger-send-status error'; }
            return;
        }

        const greeting = _triggerGreeting(targetData.telescope, '', [payloadTarget]);
        document.getElementById('single-trigger-script-preview').value = greeting + data.script;

        _singleTriggerState = {
            telescope: targetData.telescope,
            greeting: greeting,
            scriptBody: data.script,
            targets: [payloadTarget]
        };

        renderSingleTriggerVisibilityImage(payloadTarget, targetData.telescope);
    } catch (e) {
        document.getElementById('single-trigger-script-preview').value = '';
        if (statusEl) { statusEl.textContent = 'Network error while generating script.'; statusEl.className = 'pa-trigger-send-status error'; }
    }
}

async function renderSingleTriggerVisibilityImage(payloadTarget, telescope) {
    const wrap = document.getElementById('single-trigger-img-wrap');
    const img = document.getElementById('single-trigger-img');
    if (!payloadTarget.ra || !payloadTarget.dec) return;

    const now = new Date();
    if (now.getHours() < 12) now.setDate(now.getDate() - 1);
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const dateStr = `${yyyy}-${mm}-${dd}`;

    try {
        const resp = await _apiFetch('/generate_plot', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: _apiStringify({
                date: dateStr,
                telescope: telescope,
                location: '120:52:21 23:28:10 2862',
                timezone: '8',
                targets: [{ object_name: payloadTarget.name, ra: payloadTarget.ra, dec: payloadTarget.dec }]
            })
        });
        const data = await resp.json();
        if (data.success) {
            img.src = data.plot_url;
            wrap.style.display = '';
        }
    } catch (e) {
        // Non-fatal — the script text is still there to review/send without a plot preview.
        console.error('Single-trigger visibility plot failed:', e);
    }
}

function cancelSingleTriggerFlow() {
    document.getElementById('singleTriggerConfirmModal').style.display = 'none';
    _singleTriggerState = null;
}

async function confirmSingleTriggerSend() {
    if (!_singleTriggerState) return;
    const state = _singleTriggerState;
    const statusEl = document.getElementById('single-trigger-status');
    const sendBtn = document.getElementById('single-trigger-send-btn');
    let lotClosedConfirmed = 0;
    if (state.telescope === 'LOT' && _LOT_CLOSED) {
        lotClosedConfirmed = _confirmLotClosedSend(`${(state.targets[0] || {}).name || 'this target'}`);
        if (!lotClosedConfirmed) {
            if (statusEl) { statusEl.textContent = 'Not sent. ' + _LOT_CLOSED_MSG; statusEl.className = 'pa-trigger-send-status error'; }
            return;
        }
    }
    if (sendBtn) sendBtn.disabled = true;
    if (statusEl) { statusEl.textContent = 'Sending to Slack...'; statusEl.className = 'pa-trigger-send-status pending'; }

    try {
        const resp = await _apiFetch('/daily_trigger/send_message', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: _apiStringify({
                telescope: state.telescope,
                greeting: state.greeting,
                script: state.scriptBody,
                targets: state.targets,
                mark_sent: false,
                lot_closed_confirmed: lotClosedConfirmed
            })
        });
        const data = await resp.json();
        if (!data.success) {
            if (statusEl) { statusEl.textContent = data.error || 'Failed to send.'; statusEl.className = 'pa-trigger-send-status error'; }
            return;
        }
        if (statusEl) { statusEl.textContent = 'Sent to Slack.'; statusEl.className = 'pa-trigger-send-status ok'; }
        setTimeout(cancelSingleTriggerFlow, 1200);
    } catch (e) {
        if (statusEl) { statusEl.textContent = 'Network error while sending.'; statusEl.className = 'pa-trigger-send-status error'; }
    } finally {
        if (sendBtn) sendBtn.disabled = false;
    }
}


// Repeat changes what a blank Stack means: show it without redrawing the table
document.addEventListener('input', e => {
    if (e.target && e.target.id === 'obs-count') {
        const rep = parseInt(e.target.value, 10) || 0;
        document.querySelectorAll('#filter-rows-container tr').forEach(tr => {
            const st = tr.querySelector('.pa-xp-stack'), fr = tr.querySelectorAll('.pa-xp-fr .pa-xp-n');
            if (st) st.placeholder = rep > 0 ? String((fr[1] && fr[1].value) || 1) : 'all';
        });
    }
});

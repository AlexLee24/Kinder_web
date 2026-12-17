/* Moved out of templates/interactive_planner.html (was inline). */
// =========================================================================
// STATE
// =========================================================================
let debounceTimer = null;
let currentData = null;
const DEBOUNCE_MS = 600;

const TARGET_COLORS = [
    '#00D4FF', '#FF6B6B', '#51CF66', '#FFD43B', '#CC5DE8',
    '#FF922B', '#20C997', '#F06595', '#74C0FC', '#A9E34B',
    '#845EF7', '#FCC419', '#22B8CF', '#E64980', '#94D82D',
    '#5C7CFA', '#FF8787', '#63E6BE', '#FAB005', '#DA77F2'
];

// =========================================================================
// INIT
// =========================================================================
document.addEventListener('DOMContentLoaded', function() {
    // Set default date to today
    const today = new Date().toISOString().split('T')[0];
    document.getElementById('date').value = today;

    // Trigger telescope change to fill default location
    handleTelescopeChange();

    // Add first empty target row
    addTargetRow();

    // Check URL params for auto-fill
    const urlParams = new URLSearchParams(window.location.search);
    const objName = urlParams.get('object_name');
    const ra = urlParams.get('ra');
    const dec = urlParams.get('dec');
    if (objName && ra && dec) {
        const firstRow = document.querySelector('.target-row');
        if (firstRow) {
            firstRow.querySelector('.target-name').value = objName;
            firstRow.querySelector('.target-ra').value = ra;
            firstRow.querySelector('.target-dec').value = dec;
        }
        scheduleUpdate();
    }

    // Event listeners
    document.getElementById('date').addEventListener('change', scheduleUpdate);
    document.getElementById('telescope').addEventListener('change', function() {
        handleTelescopeChange();
        scheduleUpdate();
    });
    document.getElementById('location').addEventListener('change', scheduleUpdate);
    document.getElementById('timezone').addEventListener('change', scheduleUpdate);
    document.getElementById('add-target-btn').addEventListener('click', function() { addTargetRow(); });
    document.getElementById('show-sun').addEventListener('change', renderPlot);
    document.getElementById('show-moon').addEventListener('change', renderPlot);
    document.getElementById('show-twilight').addEventListener('change', renderPlot);
    document.getElementById('generate-static-btn').addEventListener('click', generateStaticPlot);
});

// =========================================================================
// TELESCOPE PRESETS
// =========================================================================
function handleTelescopeChange() {
    const t = document.getElementById('telescope').value;
    const loc = document.getElementById('location');
    const tz = document.getElementById('timezone');
    const presets = {
        'Lulin':        { loc: '120:52:21.5 23:28:10.0 2800', tz: 8 },
        'KTO':          { loc: '120:41:53.54 22:03:0.64 40',  tz: 8 },
        'Palomar':      { loc: '-116:51:50.0 33:21:21.0 1706', tz: -8 },
        'LasCampanas':  { loc: '-70:41:33.0 -29:00:51.12 2282', tz: -3 }
    };
    if (presets[t]) {
        loc.value = presets[t].loc;
        tz.value = presets[t].tz;
    } else {
        loc.value = '';
        tz.value = '';
    }
}

// =========================================================================
// TARGET ROW MANAGEMENT
// =========================================================================
function escapeHtml(value) { return KW.esc(value); }

function addTargetRow(data = {}) {
    const container = document.getElementById('target-list-container');
    const idx = container.children.length;
    const color = TARGET_COLORS[idx % TARGET_COLORS.length];

    const row = document.createElement('div');
    row.className = 'target-row';
    row.dataset.color = color;
    row.innerHTML = `
        <div class="target-color" style="background:${color}"></div>
        <input type="text" class="target-name" placeholder="Name" value="${escapeHtml(data.name)}" />
        <input type="text" class="target-ra" placeholder="RA" title="RA: hh:mm:ss or degrees" value="${escapeHtml(data.ra)}" />
        <input type="text" class="target-dec" placeholder="Dec" title="Dec: ±dd:mm:ss or degrees" value="${escapeHtml(data.dec)}" />
        <button class="btn-remove" title="Remove target" aria-label="Remove target">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
    `;

    // Event bindings
    row.querySelector('.target-name').addEventListener('input', scheduleUpdate);
    row.querySelector('.target-ra').addEventListener('change', scheduleUpdate);
    row.querySelector('.target-dec').addEventListener('change', scheduleUpdate);
    row.querySelector('.target-ra').addEventListener('keydown', function(e) { if(e.key==='Enter') scheduleUpdate(); });
    row.querySelector('.target-dec').addEventListener('keydown', function(e) { if(e.key==='Enter') scheduleUpdate(); });
    row.querySelector('.btn-remove').addEventListener('click', function() {
        row.remove();
        recolorTargets();
        scheduleUpdate();
    });

    container.appendChild(row);
}

function recolorTargets() {
    document.querySelectorAll('.target-row').forEach((row, i) => {
        const c = TARGET_COLORS[i % TARGET_COLORS.length];
        row.dataset.color = c;
        row.querySelector('.target-color').style.background = c;
    });
}

// =========================================================================
// COORDINATE PARSING (client-side preprocessing)
// =========================================================================
function parseAndFormatRA(raw) {
    raw = raw.trim();
    // Pure decimal degrees → convert to H:M:S
    if (/^[\d.]+$/.test(raw)) {
        const deg = parseFloat(raw);
        const h = deg / 15;
        const hh = Math.floor(h);
        const mm = Math.floor((h - hh) * 60);
        const ss = ((h - hh) * 60 - mm) * 60;
        return `${hh}:${mm}:${ss.toFixed(2)}`;
    }
    // HMS formats: 5h35m17s, 5h 35m 17s
    let m = raw.match(/^(\d{1,2})[hH]\s*(\d{1,2})[mM]\s*([\d.]+)[sS]?$/);
    if (m) return `${m[1]}:${m[2]}:${parseFloat(m[3]).toFixed(2)}`;
    // Colon format
    m = raw.match(/^(\d{1,2}):([\d]{1,2}):([\d.]+)$/);
    if (m) return `${m[1]}:${m[2]}:${parseFloat(m[3]).toFixed(2)}`;
    // Space separated
    m = raw.match(/^(\d{1,2})\s+(\d{1,2})\s+([\d.]+)$/);
    if (m) return `${m[1]}:${m[2]}:${parseFloat(m[3]).toFixed(2)}`;
    return raw; // let backend handle it
}

function parseAndFormatDec(raw) {
    raw = raw.trim();
    // Pure decimal degrees
    if (/^[+-]?[\d.]+$/.test(raw)) {
        const deg = parseFloat(raw);
        const sign = deg < 0 ? -1 : 1;
        const abs = Math.abs(deg);
        const dd = Math.floor(abs);
        const mm = Math.floor((abs - dd) * 60);
        const ss = ((abs - dd) * 60 - mm) * 60;
        return `${sign < 0 ? '-' : ''}${dd}:${mm}:${ss.toFixed(2)}`;
    }
    // DMS with symbols: -5°23'24" or similar
    let m = raw.match(/^([+-]?\d{1,3})[°dD:]\s*(\d{1,2})[′':]\s*([\d.]+)[″"sS]?$/);
    if (m) return `${m[1]}:${m[2]}:${parseFloat(m[3]).toFixed(2)}`;
    // Colon format
    m = raw.match(/^([+-]?\d{1,3}):([\d]{1,2}):([\d.]+)$/);
    if (m) return `${m[1]}:${m[2]}:${parseFloat(m[3]).toFixed(2)}`;
    // Space separated
    m = raw.match(/^([+-]?\d{1,3})\s+(\d{1,2})\s+([\d.]+)$/);
    if (m) return `${m[1]}:${m[2]}:${parseFloat(m[3]).toFixed(2)}`;
    return raw;
}

// =========================================================================
// DATA FETCHING
// =========================================================================
function scheduleUpdate() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(fetchVisibilityData, DEBOUNCE_MS);
}

function collectTargets() {
    const rows = document.querySelectorAll('.target-row');
    const targets = [];
    rows.forEach((row, idx) => {
        const name = row.querySelector('.target-name').value.trim() || `Target_${idx + 1}`;
        const raRaw = row.querySelector('.target-ra').value.trim();
        const decRaw = row.querySelector('.target-dec').value.trim();
        if (raRaw && decRaw) {
            targets.push({
                name: name,
                ra: parseAndFormatRA(raRaw),
                dec: parseAndFormatDec(decRaw)
            });
        }
    });
    return targets;
}

async function fetchVisibilityData() {
    const isMobile = window.innerWidth <= 1375;

    const date = document.getElementById('date').value;
    const location = document.getElementById('location').value.trim();
    const timezone = document.getElementById('timezone').value;
    const telescope = document.getElementById('telescope').value;
    const targets = collectTargets();

    if (!date || !location || timezone === '') {
        return;
    }

    // Always update Target Details panel (Moon Info & Target Alts)
    try {
        const resp = await fetch('/api/visibility_data', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ date, location, timezone, telescope, targets })
        });
        const data = await resp.json();
        if (data.success) {
            currentData = data;
            updateInfoPanels(data);

            // Set status or render plot ONLY if not on mobile
            if (!isMobile) {
                renderPlot();
                setStatus('', '');
            }
        } else {
            if(!isMobile) setStatus(data.error || 'Error computing data', 'error');
        }
    } catch (e) {
        if(!isMobile) setStatus('Network error: ' + e.message, 'error');
    }
}

// =========================================================================
// PLOTLY RENDERING
// =========================================================================
function renderPlot() {
    if (!currentData) return;
    const data = currentData;

    const showSun = document.getElementById('show-sun').checked;
    const showMoon = document.getElementById('show-moon').checked;
    const showTwilight = document.getElementById('show-twilight').checked;

    const times = data.times_utc;
    const tw = data.twilight_utc;
    const offsetSign = data.timezone_offset >= 0 ? '+' : '';
    const localLabel = `Local Time (${data.timezone_name}, UTC${offsetSign}${data.timezone_offset})`;

    // Hide placeholder
    const ph = document.getElementById('plot-placeholder');
    if (ph) ph.style.display = 'none';

    const traces = [];
    const shapes = [];
    const annotations = [];

    // Twilight fills — use matching timezone
    if (showTwilight && tw) {
        // Daytime before sunset
        shapes.push({
            type: 'rect', xref: 'x', yref: 'paper',
            x0: times[0], x1: tw.sunset[0], y0: 0, y1: 1,
            fillcolor: 'rgba(135,180,250,0.12)', line: { width: 0 }, layer: 'below'
        });
        // Civil twilight (evening)
        shapes.push({
            type: 'rect', xref: 'x', yref: 'paper',
            x0: tw.sunset[0], x1: tw.civil[0], y0: 0, y1: 1,
            fillcolor: 'rgba(100,140,200,0.18)', line: { width: 0 }, layer: 'below'
        });
        // Nautical twilight (evening)
        shapes.push({
            type: 'rect', xref: 'x', yref: 'paper',
            x0: tw.civil[0], x1: tw.nautical[0], y0: 0, y1: 1,
            fillcolor: 'rgba(40,60,120,0.28)', line: { width: 0 }, layer: 'below'
        });
        // Astronomical twilight (evening)
        shapes.push({
            type: 'rect', xref: 'x', yref: 'paper',
            x0: tw.nautical[0], x1: tw.astronomical[0], y0: 0, y1: 1,
            fillcolor: 'rgba(15,15,60,0.40)', line: { width: 0 }, layer: 'below'
        });
        // Full night
        shapes.push({
            type: 'rect', xref: 'x', yref: 'paper',
            x0: tw.astronomical[0], x1: tw.astronomical[1], y0: 0, y1: 1,
            fillcolor: 'rgba(0,0,20,0.55)', line: { width: 0 }, layer: 'below'
        });
        // Astronomical twilight (morning)
        shapes.push({
            type: 'rect', xref: 'x', yref: 'paper',
            x0: tw.astronomical[1], x1: tw.nautical[1], y0: 0, y1: 1,
            fillcolor: 'rgba(15,15,60,0.40)', line: { width: 0 }, layer: 'below'
        });
        // Nautical twilight (morning)
        shapes.push({
            type: 'rect', xref: 'x', yref: 'paper',
            x0: tw.nautical[1], x1: tw.civil[1], y0: 0, y1: 1,
            fillcolor: 'rgba(40,60,120,0.28)', line: { width: 0 }, layer: 'below'
        });
        // Civil twilight (morning)
        shapes.push({
            type: 'rect', xref: 'x', yref: 'paper',
            x0: tw.civil[1], x1: tw.sunset[1], y0: 0, y1: 1,
            fillcolor: 'rgba(100,140,200,0.18)', line: { width: 0 }, layer: 'below'
        });
        // Daytime after sunrise
        shapes.push({
            type: 'rect', xref: 'x', yref: 'paper',
            x0: tw.sunset[1], x1: times[times.length - 1], y0: 0, y1: 1,
            fillcolor: 'rgba(135,180,250,0.12)', line: { width: 0 }, layer: 'below'
        });

        // Annotations
        annotations.push(
            { x: tw.sunset[0], y: 87, text: 'Sunset', showarrow: false, font: { size: 9, color: 'rgba(255,255,255,0.5)' }, textangle: -90, yref: 'y' },
            { x: tw.astronomical[0], y: 87, text: 'Ast.Twi.', showarrow: false, font: { size: 9, color: 'rgba(255,255,255,0.45)' }, textangle: -90, yref: 'y' },
            { x: tw.astronomical[1], y: 87, text: 'Ast.Twi.', showarrow: false, font: { size: 9, color: 'rgba(255,255,255,0.45)' }, textangle: -90, yref: 'y' },
            { x: tw.sunset[1], y: 87, text: 'Sunrise', showarrow: false, font: { size: 9, color: 'rgba(255,255,255,0.5)' }, textangle: -90, yref: 'y' }
        );
    }

    // Sun track
    if (showSun) {
        traces.push({
            x: times, y: data.sun_alts,
            mode: 'lines', name: 'Sun',
            line: { color: '#FFD700', width: 1.5, dash: 'dash' },
            hovertemplate: 'Alt: %{y:.1f}°<extra></extra>'
        });
    }

    // Moon track
    if (showMoon) {
        traces.push({
            x: times, y: data.moon_alts,
            mode: 'lines', name: `Moon (${data.moon_info.phase}%)`,
            line: { color: 'rgba(200,200,200,0.6)', width: 1.5, dash: 'dot' },
            hovertemplate: 'Alt: %{y:.1f}°<extra></extra>'
        });
    }

    // Target tracks — data.targets is already ordered by RA (ascending) and
    // numbered by the backend; color/number are assigned by that same order
    // so the legend, the plotted curve, and the details panel stay in sync.
    data.targets.forEach((t, i) => {
        const color = TARGET_COLORS[i % TARGET_COLORS.length];
        const moonSepStr = t.moon_separation != null ? t.moon_separation.toFixed(1) + '°' : '--';
        const hoverTexts = t.altitudes.map((alt, j) => {
            const am = alt > 0 ? (1 / Math.sin(alt * Math.PI / 180)).toFixed(2) : '--';
            return `Alt: ${alt.toFixed(1)}° | Az: ${t.azimuths[j].toFixed(1)}° | AM: ${am} | Moon Sep: ${moonSepStr}`;
        });
        traces.push({
            x: times, y: t.altitudes,
            mode: 'lines', name: `${t.number}. ${t.name}`,
            line: { color: color, width: 2.5 },
            text: hoverTexts,
            hovertemplate: '%{text}<extra></extra>'
        });

        // Mark the target's number on the curve, at its highest (transit) point.
        const peakIdx = t.altitudes.reduce((best, alt, j) => alt > t.altitudes[best] ? j : best, 0);
        if (t.altitudes[peakIdx] > 0) {
            annotations.push({
                x: times[peakIdx], y: t.altitudes[peakIdx],
                text: `<b>${t.number}</b>`, showarrow: false,
                yshift: 12, font: { size: 11, color: color },
                bgcolor: 'rgba(0,0,0,0.35)'
            });
        }
    });

    // 30° airmass=2 guideline
    shapes.push({
        type: 'line', xref: 'x', yref: 'y',
        x0: times[0], x1: times[times.length - 1], y0: 30, y1: 30,
        line: { color: 'rgba(255,255,255,0.12)', width: 1, dash: 'dot' }
    });

    // Dummy trace — forces xaxis2 (top local) and yaxis2 (right airmass) to render
    traces.push({
        x: [times[0]], y: [0],
        xaxis: 'x2', yaxis: 'y2',
        mode: 'markers',
        marker: { opacity: 0, size: 0 },
        showlegend: false,
        hoverinfo: 'skip'
    });

    // Airmass right-axis (always shown)
    const altTicks = [10, 20, 30, 50, 70, 90];
    const airmassLabels = altTicks.map(a => (1 / Math.sin(a * Math.PI / 180)).toFixed(2));

    // Compute local time tick labels for top x-axis
    // Force UTC parsing: append 'Z' if missing so browsers don't treat as local time
    const toUtcMs = s => new Date(
        (s.includes('Z') || s.match(/[+-]\d{2}:\d{2}$/)) ? s : s.replace(' ', 'T') + 'Z'
    ).getTime();
    const firstMs = toUtcMs(times[0]);
    const lastMs  = toUtcMs(times[times.length - 1]);
    const offsetMs = data.timezone_offset * 3600000;
    const topTickVals  = [];
    const topTickTexts = [];
    // Start at the first whole UTC hour after the data begins
    let tickMs = (Math.floor(firstMs / 3600000) + 1) * 3600000;
    while (tickMs <= lastMs) {
        // Format without 'Z' to match backend string format (Plotly treats both consistently)
        topTickVals.push(new Date(tickMs).toISOString().slice(0, 19));
        const lt = new Date(tickMs + offsetMs);
        topTickTexts.push(lt.getUTCHours().toString().padStart(2, '0') + ':' + lt.getUTCMinutes().toString().padStart(2, '0'));
        tickMs += 3600000;
    }

    const isMobile = window.innerWidth <= 1375;

    const layout = {
        paper_bgcolor: 'rgba(0,0,0,0)',
        plot_bgcolor: 'rgba(12,12,30,0.88)',
        font: { family: 'Inter, sans-serif', color: 'rgba(255,255,255,0.85)' },
        margin: isMobile ? { t: 60, r: 35, b: 60, l: 40 } : { t: 100, r: 90, b: 80, l: 55 },
        title: {
            text: `Visibility Plot — ${data.obs_date}`,
            font: { size: isMobile ? 13 : 15, color: 'rgba(255,255,255,0.85)' },
            y: 0.99
        },
        xaxis: {
            title: { text: 'UTC Time', font: { size: isMobile ? 10 : 11 }, standoff: isMobile ? 5 : undefined },
            gridcolor: 'rgba(255,255,255,0.06)',
            tickfont: { size: isMobile ? 9 : 10 },
            showgrid: true,
            tickformat: '%H:%M',
            dtick: 3600000,
            domain: [0, 1]
        },
        xaxis2: {
            overlaying: 'x',
            side: 'top',
            matches: 'x',
            domain: [0, 1],
            title: { text: localLabel, font: { size: isMobile ? 9 : 10, color: 'rgba(255,255,255,0.55)' }, standoff: isMobile ? 0 : 2 },
            tickvals: topTickVals,
            ticktext: topTickTexts,
            tickfont: { size: isMobile ? 9 : 10, color: 'rgba(255,255,255,0.6)' },
            showgrid: false,
            zeroline: false
        },
        yaxis: {
            title: { text: isMobile ? 'Alt [°]' : 'Altitude [deg]', font: { size: isMobile ? 10 : 11 }, standoff: isMobile ? 5 : undefined },
            range: [0, 90],
            gridcolor: 'rgba(255,255,255,0.06)',
            tickfont: { size: isMobile ? 9 : 10 },
            dtick: 10,
            zeroline: true,
            zerolinecolor: 'rgba(255,100,100,0.3)'
        },
        yaxis2: {
            title: { text: isMobile ? 'AM' : 'Airmass [sec(z)]', font: { color: 'rgba(255,255,255,0.6)', size: isMobile ? 10 : 11 }, standoff: isMobile ? 2 : 10 },
            overlaying: 'y', side: 'right',
            range: [0, 90],
            tickvals: altTicks,
            ticktext: airmassLabels,
            showgrid: false,
            tickfont: { color: 'rgba(255,255,255,0.45)', size: isMobile ? 9 : 10 },
            zeroline: false
        },
        legend: {
            orientation: 'h',
            x: 0.5,
            y: -0.18,
            xanchor: 'center',
            yanchor: 'top',
            bgcolor: 'rgba(0,0,0,0.35)',
            bordercolor: 'rgba(255,255,255,0.08)',
            borderwidth: 1,
            font: { size: 10 }
        },
        shapes: shapes,
        annotations: annotations,
        hovermode: 'x unified',
        dragmode: 'zoom'
    };

    const config = {
        responsive: true,
        displayModeBar: true,
        modeBarButtonsToRemove: ['lasso2d', 'select2d'],
        displaylogo: false,
        toImageButtonOptions: {
            format: 'png', filename: `visibility_${data.obs_date}`,
            height: 1000, width: 1600, scale: 2
        }
    };

    Plotly.react('visibility-plot', traces, layout, config);
}

// =========================================================================
// INFO PANELS
// =========================================================================
function updateInfoPanels(data) {
    const detailsSection = document.getElementById('details-section');

    // Show the container if there is data
    detailsSection.style.display = 'flex';

    // Moon info
    document.getElementById('info-moon-phase').textContent = data.moon_info.phase + '%';
    document.getElementById('info-moonrise-utc').textContent = data.moon_info.rise_utc;
    document.getElementById('info-moonrise-local').textContent = data.moon_info.rise_local;
    document.getElementById('info-moonset-utc').textContent = data.moon_info.set_utc;
    document.getElementById('info-moonset-local').textContent = data.moon_info.set_local;

    // Target details
    const detailList = document.getElementById('target-details-list');
    if (data.targets.length > 0) {
        detailList.innerHTML = data.targets.map((t, i) => {
            const color = TARGET_COLORS[i % TARGET_COLORS.length];
            const maxAlt = Math.max(...t.altitudes);
            return `
                <div class="target-detail-row">
                    <span class="target-detail-color" style="background:${color}"></span>
                    <div class="target-detail-info">
                        <strong>${escapeHtml(t.number)}. ${escapeHtml(t.name)}</strong>
                        <span>Transit: ${escapeHtml(t.transit_time_utc || 'N/A')} (UTC) | ${escapeHtml(t.transit_time_local || 'N/A')} (Local)</span>
                        <span>Max Alt: ${maxAlt.toFixed(1)}° | Moon Sep: ${t.moon_separation != null ? t.moon_separation + '°' : 'N/A'}</span>
                    </div>
                </div>`;
        }).join('');
    } else {
        detailList.innerHTML = '<div style="color:var(--text-muted); font-size: 0.9rem; padding: 10px 0;">No targets added.</div>';
    }
}

// =========================================================================
// STATUS
// =========================================================================
function setStatus(msg, type) {
    const el = document.getElementById('plot-status');
    el.textContent = msg;
    el.className = 'plot-status' + (type ? ' status-' + type : '');
}

// =========================================================================
// GENERATE STATIC PLOT
// =========================================================================
async function generateStaticPlot() {
    const date = document.getElementById('date').value;
    const location = document.getElementById('location').value.trim();
    const timezone = document.getElementById('timezone').value;
    const telescope = document.getElementById('telescope').value;
    const targets = collectTargets();

    if (!date || !location || timezone === '' || targets.length === 0) {
        alert('Please fill out all required fields and add at least one target.');
        return;
    }

    const btn = document.getElementById('generate-static-btn');
    const originalText = btn.innerHTML;
    btn.innerHTML = 'Generating...';
    btn.disabled = true;
    setStatus('Generating static plot...', 'loading');

    try {
        // Need to transform collected targets to match /generate_plot API expectations
        const apiTargets = targets.map(t => ({
            object_name: t.name,
            ra: t.ra,
            dec: t.dec
        }));

        const resp = await fetch('/generate_plot', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                date: date,
                location: location,
                timezone: timezone,
                telescope: telescope,
                targets: apiTargets
            })
        });

        const data = await resp.json();
        if (data.success) {
            const staticContainer = document.getElementById('static-plot-container');
            const img = document.getElementById('static-plot-img');
            const downloadLink = document.getElementById('static-plot-download');

            // Add timestamp to bypass caching
            const timestamp = new Date().getTime();
            img.src = `${data.plot_url}?t=${timestamp}`;
            downloadLink.href = data.plot_url;

            staticContainer.style.display = 'block';
            setStatus('Static plot generated successfully.', '');
            // Scroll to the generated plot
            staticContainer.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
            setStatus(data.error || 'Failed to generate static plot', 'error');
            alert('Error: ' + (data.error || 'Unknown error'));
        }
    } catch (e) {
        setStatus('Network error: ' + e.message, 'error');
    } finally {
        btn.innerHTML = originalText;
        btn.disabled = false;
    }
}

// =========================================================================
// DB SEARCH AUTOCOMPLETE
// =========================================================================
(function() {
    const input    = document.getElementById('db-search-input');
    const wrap     = document.getElementById('db-search-wrap');
    const clearBtn = document.getElementById('db-search-clear');
    let searchTimer = null;
    let activeIdx   = -1;
    let lastResults = [];

    // Create dropdown portal element dynamically so it always exists
    const dropdown = document.createElement('div');
    dropdown.id = 'db-dropdown';
    dropdown.className = 'db-dropdown';
    document.body.appendChild(dropdown);

    // Position dropdown under the search box using fixed coords (portal pattern)
    function positionDropdown() {
        const rect = wrap.getBoundingClientRect();
        dropdown.style.top    = (rect.bottom + 4) + 'px';
        dropdown.style.left   = rect.left + 'px';
        dropdown.style.width  = rect.width + 'px';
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
        const items = dropdown.querySelectorAll('.db-dd-item');
        items.forEach((el, i) => el.classList.toggle('active', i === idx));
        activeIdx = idx;
    }
    function pickResult(r) {
        // Fill first empty row (no RA & no Dec) to preserve colors
        let replaced = false;
        for (const row of document.querySelectorAll('.target-row')) {
            const ra  = row.querySelector('.target-ra').value.trim();
            const dec = row.querySelector('.target-dec').value.trim();
            if (!ra && !dec) {
                row.querySelector('.target-name').value = r.name;
                row.querySelector('.target-ra').value   = r.ra;
                row.querySelector('.target-dec').value  = r.dec;
                replaced = true;
                break;
            }
        }
        if (!replaced) addTargetRow({ name: r.name, ra: r.ra, dec: r.dec });
        scheduleUpdate();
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
                if (!lastResults.length) {
                    openDropdown('<div class="db-dropdown-msg">No results found</div>');
                    return;
                }
                const html = lastResults.map((r, i) => {
                    const meta = [r.type, r.mag ? `mag ${r.mag}` : ''].filter(Boolean).join(' \u00b7 ');
                    const internal = r.internal_names ? `<span class="db-dd-internal">${escapeHtml(r.internal_names)}</span>` : '';
                    return `<div class="db-dd-item" data-idx="${i}">
                        <span class="db-dd-name">${escapeHtml(r.name)}</span>
                        ${meta ? `<span class="db-dd-meta">${escapeHtml(meta)}</span>` : ''}
                        <span class="db-dd-add">+ Add</span>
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
            } catch (e) {
                openDropdown('<div class="db-dropdown-msg">Error fetching results</div>');
            }
        }, 300);
    });

    input.addEventListener('keydown', function(e) {
        const items = dropdown.querySelectorAll('.db-dd-item');
        if (!items.length) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); highlight(Math.min(activeIdx + 1, items.length - 1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(Math.max(activeIdx - 1, 0)); }
        else if (e.key === 'Enter' && activeIdx >= 0) { e.preventDefault(); pickResult(lastResults[activeIdx]); }
        else if (e.key === 'Escape') { closeDropdown(); input.blur(); }
    });

    clearBtn.addEventListener('click', function() {
        input.value = '';
        this.style.display = 'none';
        closeDropdown();
        input.focus();
    });

    document.addEventListener('click', function(e) {
        if (!wrap.contains(e.target) && e.target !== dropdown && !dropdown.contains(e.target))
            closeDropdown();
    });
    // Re-position on scroll / resize
    window.addEventListener('scroll', function() { if (dropdown.classList.contains('open')) positionDropdown(); }, true);
    window.addEventListener('resize', function() { if (dropdown.classList.contains('open')) positionDropdown(); });
})();

// =========================================================================
// SCROLL EFFECT
// (db-dropdown portal is appended to body below)
// =========================================================================
window.addEventListener('scroll', function() {
    const header = document.querySelector('header');
    if (header) {
        header.classList.toggle('scrolled', window.scrollY > 20);
    }
});


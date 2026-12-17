/* Moved out of templates/database_status.html (was inline). */
let currentStatus = null;
let refreshTimer = null;
let recommendedRows = [];

function esc(text) { return KW.esc(text); }

function setBanner(message, kind) {
    const el = document.getElementById('statusBanner');
    el.className = kind ? `banner ${kind}` : 'banner';
    el.innerHTML = message;
}

function setActionBanner(message, kind = 'warn') {
    const el = document.getElementById('actionBanner');
    if (!message) {
        el.style.display = 'none';
        el.textContent = '';
        return;
    }
    el.style.display = 'block';
    el.className = `banner ${kind}`;
    el.textContent = message;
}

function setConnectionPill(available, error) {
    const pill = document.getElementById('connectionPill');
    const label = pill.querySelector('span:last-child');
    pill.className = available ? 'status-pill ok' : 'status-pill bad';
    label.textContent = available ? 'Connected' : 'Unavailable';
    setBanner(
        available
            ? `<strong>Database is reachable.</strong>${error ? ` ${esc(error)}` : ' You can inspect sessions and run connection actions.'}`
            : `<strong>Database is currently unavailable.</strong> ${esc(error || 'Connection failed')}`,
        available ? 'ok' : 'bad'
    );
}

function classifyPressure(score) {
    if (score >= 75) return { label: 'Critical', cls: 'critical' };
    if (score >= 50) return { label: 'High', cls: 'high' };
    if (score >= 25) return { label: 'Moderate', cls: 'moderate' };
    return { label: 'Low', cls: 'low' };
}

function isBlockingWaitType(waitType) {
    return ['Lock', 'LWLock', 'LWLockNamed', 'BufferPin', 'IO', 'IPC'].includes(waitType || '');
}

function analyzePressure(payload, sessions) {
    if (!payload?.available) {
        return {
            score: 100,
            reasons: [
                'Database is unreachable, so application features that require DB reads/writes are blocked.',
                'Wait for DB recovery first, then refresh to evaluate live sessions.'
            ],
            recommendations: []
        };
    }

    const summary = payload.summary || {};
    const total = Number(summary.total || 0);
    const active = Number(summary.active || 0);
    const idleTx = Number(summary.idle_in_transaction || 0);
    const blockingWaiting = sessions.filter(r => isBlockingWaitType(r.wait_event_type)).length;
    const clientWaiting = sessions.filter(r => (r.wait_event_type || '') === 'Client').length;
    const longActive = sessions.filter(r => r.state === 'active' && Number(r.state_age_seconds || 0) >= 900).length;

    let score = 0;
    score += Math.min(20, total);
    score += Math.min(20, active * 2);
    score += Math.min(30, blockingWaiting * 10);
    score += Math.min(25, idleTx * 12);
    score += Math.min(20, longActive * 8);
    score = Math.min(100, score);

    const reasons = [];
    if (blockingWaiting > 0) reasons.push(`${blockingWaiting} session(s) are waiting on blocking resources (locks/IO/LWLock/IPC).`);
    if (idleTx > 0) reasons.push(`${idleTx} session(s) are idle in transaction and may hold locks.`);
    if (longActive > 0) reasons.push(`${longActive} active query(ies) have been running for over 15 minutes.`);
    if (total > 40) reasons.push(`Total session count is elevated (${total}).`);
    if (clientWaiting > 0) reasons.push(`${clientWaiting} session(s) show Client/ClientRead waits, which usually means the DB is waiting for app input (not a lock stall).`);
    if (!reasons.length) reasons.push('No obvious pressure signals were detected from current sessions.');

    const recommendations = [];
    sessions.forEach(row => {
        const age = Number(row.state_age_seconds || 0);
        const waitType = row.wait_event_type || '';
        if (row.is_self) return;

        if (row.state === 'idle in transaction' && age >= 300) {
            recommendations.push({
                pid: row.pid,
                state: row.state,
                age,
                suggested: 'terminate',
                reason: 'Idle in transaction for >= 5 minutes. Often safe to disconnect after verification.'
            });
            return;
        }

        if (row.state === 'active' && isBlockingWaitType(waitType) && age >= 60) {
            recommendations.push({
                pid: row.pid,
                state: row.state,
                age,
                suggested: 'cancel',
                reason: `Active but waiting (${waitType}) for >= 60s. Cancel is safer as first step.`
            });
            return;
        }

        if (row.state === 'active' && age >= 1800) {
            recommendations.push({
                pid: row.pid,
                state: row.state,
                age,
                suggested: 'cancel',
                reason: 'Long-running active query (>= 30 minutes). Consider canceling if unexpected.'
            });
        }
    });

    recommendations.sort((a, b) => b.age - a.age);
    return { score, reasons, recommendations };
}

function renderPressure(analysis) {
    const pressure = classifyPressure(analysis.score || 0);
    const scoreEl = document.getElementById('pressureScore');
    const levelEl = document.getElementById('pressureLevel');
    const reasonsEl = document.getElementById('pressureReasons');

    scoreEl.textContent = String(analysis.score || 0);
    levelEl.className = `pressure-badge ${pressure.cls}`;
    levelEl.textContent = pressure.label;

    reasonsEl.innerHTML = (analysis.reasons || [])
        .map(item => `<li>${esc(item)}</li>`)
        .join('');
}

function renderRecommendations(items, available) {
    const body = document.getElementById('recommendBody');
    recommendedRows = available ? (items || []) : [];

    if (!recommendedRows.length) {
        body.innerHTML = '<tr><td colspan="6" class="muted">No urgent session to interrupt right now.</td></tr>';
    } else {
        body.innerHTML = recommendedRows.map(row => {
            const label = row.suggested === 'terminate' ? 'Terminate' : 'Cancel';
            const btnClass = row.suggested === 'terminate' ? 'kw-btn-danger' : '';
            return `
                <tr>
                    <td class="mono">${esc(row.pid)}</td>
                    <td>${esc(row.state)}</td>
                    <td class="mono">${esc(formatAge(row.age))}</td>
                    <td>${esc(label)}</td>
                    <td class="recommend-reason">${esc(row.reason)}</td>
                    <td><button class="kw-btn kw-btn-sm ${btnClass}" onclick="singleAction('${esc(row.suggested)}', ${Number(row.pid)})">${esc(label)}</button></td>
                </tr>
            `;
        }).join('');
    }

    document.getElementById('cancelRecommendedBtn').disabled = !available || !recommendedRows.length;
    document.getElementById('terminateRecommendedBtn').disabled = !available || !recommendedRows.length;
}

async function runRecommended(operation) {
    const pids = recommendedRows
        .filter(row => row.suggested === operation)
        .map(row => Number(row.pid))
        .filter(Boolean);

    if (!pids.length) {
        setActionBanner(`No recommended ${operation} target right now.`, 'warn');
        return;
    }
    await submitAction({ operation, pids });
}

function formatAge(seconds) {
    const total = Math.max(0, Number(seconds || 0));
    const mins = Math.floor(total / 60);
    const hrs = Math.floor(mins / 60);
    const days = Math.floor(hrs / 24);
    if (days > 0) return `${days}d ${hrs % 24}h`;
    if (hrs > 0) return `${hrs}h ${mins % 60}m`;
    if (mins > 0) return `${mins}m ${total % 60}s`;
    return `${total}s`;
}

function updateSelectionInfo() {
    const selected = document.querySelectorAll('input[data-pid]:checked').length;
    document.getElementById('selectionInfo').textContent = `${selected} selected`;
}

function selectAll(on) {
    document.querySelectorAll('input[data-pid]').forEach(el => {
        if (!el.disabled) el.checked = on;
    });
    updateSelectionInfo();
}

function renderSessions(sessions) {
    const body = document.getElementById('sessionsBody');
    if (!sessions || !sessions.length) {
        body.innerHTML = '<tr><td colspan="10" class="muted">No sessions found.</td></tr>';
        return;
    }

    body.innerHTML = sessions.map(row => {
        const pid = row.pid;
        const state = row.state || 'unknown';
        const wait = row.wait_event_type && row.wait_event ? `${row.wait_event_type} / ${row.wait_event}` : '—';
        const query = (row.query || '').trim();
        const isSelf = Boolean(row.is_self);
        const selfTag = isSelf ? '<span class="self-tag">self</span>' : '';
        const checkboxDisabled = isSelf ? 'disabled data-self="1"' : '';
        const queryHtml = query ? `<div class="query mono">${esc(query)}</div>` : '<div class="query empty">(empty)</div>';
        const age = formatAge(row.state_age_seconds);
        const actionHtml = isSelf
            ? '<span class="muted">Protected (self)</span>'
            : `<div class="row-actions"><button class="kw-btn kw-btn-sm" onclick="singleAction(\'cancel\', ${pid})">Cancel</button><button class="kw-btn kw-btn-sm kw-btn-danger" onclick="singleAction(\'terminate\', ${pid})">Terminate</button></div>`;
        return `
            <tr data-pid="${pid}">
                <td class="checkbox-cell">
                    <input type="checkbox" data-pid="${pid}" ${checkboxDisabled} onchange="updateSelectionInfo()">
                </td>
                <td class="mono">${esc(pid)}${selfTag}</td>
                <td>${esc(row.usename || '')}</td>
                <td>${esc(row.application_name || '')}</td>
                <td class="mono">${esc(row.client_addr || 'local')}${row.client_port ? ':' + esc(row.client_port) : ''}</td>
                <td>${esc(state)}</td>
                <td class="mono">${esc(age)}</td>
                <td>${esc(wait)}</td>
                <td>${queryHtml}</td>
                <td>${actionHtml}</td>
            </tr>
        `;
    }).join('');
    updateSelectionInfo();
}

function updateCards(data) {
    document.getElementById('statTotal').textContent = data.summary?.total ?? 0;
    document.getElementById('statActive').textContent = data.summary?.active ?? 0;
    document.getElementById('statIdle').textContent = data.summary?.idle ?? 0;
    document.getElementById('statIdleTx').textContent = data.summary?.idle_in_transaction ?? 0;
    document.getElementById('statWaiting').textContent = data.summary?.waiting ?? 0;
    document.getElementById('statCheckedAt').textContent = data.checked_at ? `Checked: ${new Date(data.checked_at).toLocaleString()}` : '—';
    document.getElementById('statVersion').textContent = data.server_version || '—';
    document.getElementById('serverLabel').textContent = data.server?.server_addr
        ? `${data.server.host}:${data.server.port} → ${data.server.server_addr}:${data.server.server_port}`
        : `${data.server?.host || '—'}:${data.server?.port || '—'}`;
}

function refreshButtonsState(available) {
    document.getElementById('cancelSelectedBtn').disabled = !available;
    document.getElementById('terminateSelectedBtn').disabled = !available;
    document.getElementById('terminateIdleBtn').disabled = !available;
    document.querySelectorAll('input[data-pid]').forEach(el => {
        const isSelf = el.dataset.self === '1';
        el.disabled = !available || isSelf;
    });
}

async function fetchJson(url, options = {}) {
    const res = await fetch(url, options);
    const payload = await res.json().catch(() => ({}));
    if (!res.ok && !payload.error) {
        payload.error = `HTTP ${res.status}`;
    }
    return { ok: res.ok, status: res.status, payload };
}

async function refreshStatus(silent = false) {
    if (!silent) {
        document.getElementById('refreshBtn').disabled = true;
    }
    try {
        const { payload } = await fetchJson('/api/admin/database/status');
        currentStatus = payload;
        const sessions = payload.sessions || [];
        const analysis = analyzePressure(payload, sessions);
        setConnectionPill(Boolean(payload.available), payload.error);
        updateCards(payload);
        renderSessions(sessions);
        renderPressure(analysis);
        renderRecommendations(analysis.recommendations, Boolean(payload.available));
        refreshButtonsState(Boolean(payload.available));
        setActionBanner('', 'warn');
    } catch (err) {
        setConnectionPill(false, err.message || 'status request failed');
        updateCards({ summary: {} });
        renderSessions([]);
        renderPressure({ score: 100, reasons: ['Status request failed. Retry after database/network recovery.'] });
        renderRecommendations([], false);
        refreshButtonsState(false);
        setActionBanner(err.message || 'status request failed', 'bad');
    } finally {
        document.getElementById('refreshBtn').disabled = false;
    }
}

function selectedPids() {
    return Array.from(document.querySelectorAll('input[data-pid]:checked')).map(el => Number(el.dataset.pid)).filter(Boolean);
}

async function singleAction(operation, pid) {
    const selfPid = Number(currentStatus?.current_pid || 0);
    if (selfPid && Number(pid) === selfPid) {
        setActionBanner('The current status connection (self) is protected and cannot be interrupted.', 'warn');
        return;
    }
    const label = operation === 'cancel' ? 'cancel' : 'terminate';
    if (!confirm(`Are you sure you want to ${label} connection ${pid}?`)) return;
    await submitAction({ operation, pids: [pid] });
}

async function bulkAction(operation) {
    const pids = selectedPids();
    if (!pids.length) {
        setActionBanner('Please select at least one connection first.', 'warn');
        return;
    }
    const label = operation === 'cancel' ? 'cancel' : 'terminate';
    if (!confirm(`Are you sure you want to ${label} ${pids.length} selected connection(s)?`)) return;
    await submitAction({ operation, pids });
}

async function terminateIdle() {
    const idleMinutes = Number(document.getElementById('idleMinutes').value || 15);
    if (!confirm(`Terminate all idle connections older than ${idleMinutes} minute(s)?`)) return;
    await submitAction({ operation: 'terminate_idle', idle_minutes: idleMinutes });
}

async function submitAction(payload) {
    const selfPid = Number(currentStatus?.current_pid || 0);
    if (Array.isArray(payload?.pids) && selfPid) {
        payload.pids = payload.pids
            .map(v => Number(v))
            .filter(v => v > 0 && v !== selfPid);
        if (!payload.pids.length && payload.operation !== 'terminate_idle') {
            setActionBanner('No valid target remains after excluding protected self connection.', 'warn');
            return;
        }
    }
    setActionBanner('Submitting request…', 'warn');
    try {
        const { payload: data } = await fetchJson('/api/admin/database/action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });

        if (data.error) {
            setActionBanner(data.error, 'bad');
        } else {
            const msg = `Attempted ${data.attempted || 0}, succeeded ${data.succeeded || 0}, failed ${data.failed || 0}, skipped ${data.skipped || 0}.`;
            setActionBanner(msg, 'warn');
        }
        await refreshStatus(true);
    } catch (err) {
        setActionBanner(err.message || 'Action failed', 'bad');
    }
}

document.getElementById('idleMinutes').addEventListener('change', () => {
    const value = Math.min(1440, Math.max(1, Number(document.getElementById('idleMinutes').value || 15)));
    document.getElementById('idleMinutes').value = value;
});

refreshStatus();
refreshTimer = setInterval(() => refreshStatus(true), 5000);


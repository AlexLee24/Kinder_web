/* Moved out of templates/detect_lsst.html (was inline). */
(function () {
    // ---- watch runs: state + live log (polled while a run is in progress) ----
    const run = document.getElementById('lsstRunBtn');
    const stateEl = document.getElementById('lsstState');
    const logEl = document.getElementById('lsstLog');
    let pollTimer = null, sawRunning = false;

    function fmtTime(t) {
        if (!t) return '';
        const d = new Date(t * 1000);
        return d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    }

    function renderStatus(st) {
        stateEl.textContent = '';
        if (!st || !st.state) {
            stateEl.textContent = 'No run recorded yet.';
            return;
        }
        const b = document.createElement('b');
        b.className = st.running ? 'running' : st.state;
        b.textContent = st.running ? 'Running' : ({ done: 'Last run finished', error: 'Last run failed',
            interrupted: 'Last run was interrupted (server restarted)' }[st.state] || st.state);
        stateEl.appendChild(b);
        let tail = ' · ' + (st.trigger || '') + ' · started ' + fmtTime(st.started_at);
        if (st.running && st.phase) tail += ' · ' + st.phase;
        if (!st.running && st.finished_at) tail += ' · ended ' + fmtTime(st.finished_at);
        if (!st.running && st.result) tail += ' · ' + (st.result.fetched || 0) + ' objects read, ' + (st.result.stored || 0) + ' matched';
        stateEl.appendChild(document.createTextNode(tail));
        const lines = st.log || [];
        logEl.hidden = !lines.length;
        const atBottom = logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 4;
        logEl.textContent = lines.join('\n');
        if (atBottom || st.running) logEl.scrollTop = logEl.scrollHeight;
        if (run) run.disabled = !!st.running;
    }

    function poll() {
        fetch('/api/detect/lsst/status').then(r => r.json()).then(st => {
            renderStatus(st);
            if (st.running) {
                sawRunning = true;
                pollTimer = setTimeout(poll, 3000);
            } else if (sawRunning) {
                sawRunning = false;
                const a = document.createElement('a');
                a.href = location.href;
                a.textContent = ' · Reload to see the new cards';
                stateEl.appendChild(a);
            }
        }).catch(() => { stateEl.textContent = 'Could not load the run status.'; });
    }
    poll();

    if (run) run.addEventListener('click', () => {
        const days = document.getElementById('lsstRunDays').value;
        const reset = document.getElementById('lsstReset').checked;
        if (reset && !days) { stateEl.textContent = 'Choose how many days to re-read after clearing.'; return; }
        if (reset && !confirm('Delete every stored LSST alert with its DETECT verdict, host decisions, review status and image, then re-read the last ' + days + ' day(s) from ALeRCE?')) return;
        run.disabled = true;
        fetch('/api/detect/lsst/run', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({ days: days || null, reset: reset }) })
            .then(r => r.json())
            .then(d => {
                if (!d.success) { stateEl.textContent = d.message || d.error || 'Could not start'; }
                clearTimeout(pollTimer);
                setTimeout(poll, 800);
            })
            .catch(() => { stateEl.textContent = 'Could not start the run.'; run.disabled = false; });
    });

    // ---- cross-match one LSST oid ----
    const oidForm = document.getElementById('lsstOidForm');
    const oidMsg = document.getElementById('lsstOidMsg');
    oidForm.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const oid = document.getElementById('lsstOid').value.trim();
        if (!oid) return;
        oidMsg.className = 'lsst-msg';
        oidMsg.textContent = 'Asking ALeRCE and cross-matching…';
        fetch('/api/detect/lsst/crossmatch_oid', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                                   body: JSON.stringify({ oid: oid }) })
            .then(r => r.json())
            .then(d => {
                if (!d.success) { oidMsg.className = 'lsst-msg err'; oidMsg.textContent = d.message || 'Failed'; return; }
                oidMsg.textContent = d.message || 'Matched — opening it…';
                setTimeout(() => { location.href = d.url; }, d.stored ? 200 : 900);
            })
            .catch(() => { oidMsg.className = 'lsst-msg err'; oidMsg.textContent = 'Request failed'; });
    });
})();

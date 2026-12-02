// Admin › Pipelines (/admin/pipelines): slots, runs, queue and host load from /admin/pipelines/status every 10 s.
(function () {
    'use strict';
    const $ = (id) => document.getElementById(id);
    function el(tag, attrs, ...kids) {
        const n = document.createElement(tag);
        for (const [k, v] of Object.entries(attrs || {})) {
            if (v == null) continue;
            if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else n.setAttribute(k, v);
        }
        for (const c of kids.flat()) if (c != null && c !== '') n.append(c);
        return n;
    }
    const gb = (b) => b == null ? '—' : (b / 1073741824).toFixed(b >= 10 * 1073741824 ? 0 : 1) + ' GB';
    const ago = (t) => {
        if (!t) return '—';
        const s = Math.max(0, Date.now() / 1000 - t);
        return s < 3600 ? Math.round(s / 60) + ' min' : Math.floor(s / 3600) + ' h ' + Math.round(s % 3600 / 60) + ' min';
    };
    const lvl = (p, w, b) => p >= b ? 'is-bad' : p >= w ? 'is-warn' : '';
    function kpi(label, value, unit, sub, cls) {
        return el('div', { class: 'kw-kpi sys-kpi ' + (cls || '') }, el('span', { class: 'kw-kpi-label', text: label }),
            el('b', {}, String(value), unit ? el('i', { text: unit }) : null), sub ? el('small', { text: sub }) : null);
    }
    function table(node, head, rows, empty) {
        node.replaceChildren(el('thead', {}, el('tr', {}, head.map(h => el('th', { class: h[1] || null, text: h[0] })))),
            el('tbody', {}, rows.length ? rows : el('tr', {}, el('td', { class: 'sys-muted', colspan: String(head.length), text: empty }))));
    }
    const num = 'pp-num';
    function bar(done, total) {
        if (!total) return el('span', { class: 'sys-muted', text: 'starting' });
        const p = Math.round(done / total * 100);
        return el('div', { class: 'pp-prog' }, el('span', { class: 'sys-bar sys-bar-sm' }, el('i', { style: 'width:' + p + '%' })),
            el('small', { text: done + ' / ' + total }));
    }
    function render(d) {
        const h = d.host, a = d.autophot;
        const memPct = h.mem_total ? (h.mem_used / h.mem_total * 100) : 0;
        const free = (s) => Math.max(0, s.max - s.used);
        $('ppKpis').replaceChildren(
            kpi('Your runs (people)', a.people.used, '/ ' + a.people.max, free(a.people) + ' slot' + (free(a.people) === 1 ? '' : 's') + ' free', a.people.used >= a.people.max ? 'is-warn' : ''),
            kpi('Auto photometry', a.auto.used, '/ ' + a.auto.max, free(a.auto) + ' slot' + (free(a.auto) === 1 ? '' : 's') + ' free', a.auto.used >= a.auto.max ? 'is-warn' : ''),
            kpi('Reduction', d.reduction.runs.length, 'running', 'No slot limit'),
            kpi('CPU', Math.round(h.cpu_pct), '%', h.cpus + ' cores · load ' + h.load.join(' '), lvl(h.cpu_pct, 75, 90)),
            kpi('Memory', Math.round(memPct), '%', gb(h.mem_used) + ' of ' + gb(h.mem_total), lvl(memPct, 80, 92)),
            kpi('Runs disk free', gb(h.disk_free), '', h.disk_total ? 'of ' + gb(h.disk_total) : '', h.disk_total && h.disk_free / h.disk_total < 0.1 ? 'is-bad' : ''));

        const runRow = (r) => el('tr', {},
            el('td', { class: 'sys-mono', text: r.workspace }),
            el('td', { text: r.auto ? 'Auto' : 'Person' }),
            el('td', { text: r.by || '—' }),
            el('td', {}, r.progress ? bar(r.progress.done, r.progress.total) : bar(0, 0)),
            el('td', { class: num, text: r.ncpu != null ? String(r.ncpu) : '—' }),
            el('td', { class: num, text: r.cpu_pct != null ? r.cpu_pct + '%' : '—' }),
            el('td', { class: num, text: gb(r.mem) }),
            el('td', { class: num, text: ago(r.start) }));
        table($('ppAp'), [['Workspace'], ['Kind'], ['By'], ['Images'], ['nCPU', num], ['CPU', num], ['Memory', num], ['Running', num]],
            a.runs.map(runRow), 'Nothing running');
        $('ppApMeta').textContent = a.runs.length + ' running · ' + (free(a.people) + free(a.auto)) + ' free';

        const rd = d.reduction.runs;
        table($('ppRd'), [['Batch'], ['By'], ['Step'], ['Frames', num], ['CPU', num], ['Memory', num], ['Running', num]],
            rd.map(r => el('tr', {},
                el('td', {}, el('a', { href: '/pipeline/reduction/' + encodeURIComponent(r.id), text: r.name })),
                el('td', { text: r.by || '—' }), el('td', { text: r.step || '—' }),
                el('td', { class: num, text: String(r.frames ?? '—') }),
                el('td', { class: num, text: r.cpu_pct != null ? r.cpu_pct + '%' : '—' }),
                el('td', { class: num, text: gb(r.mem) }), el('td', { class: num, text: ago(r.start) }))), 'Nothing running');
        $('ppRdMeta').textContent = rd.length + ' running';

        const q = Array.isArray(d.queue) ? d.queue : [];
        table($('ppQ'), [['Night'], ['Target'], ['Telescope'], ['Status'], ['Run'], ['Frames', num]],
            q.map(r => el('tr', {}, el('td', { text: r.night }), el('td', { text: r.target }), el('td', { text: r.telescope }),
                el('td', { text: r.status === 'queued' ? 'Waiting' : 'Running' }), el('td', { class: 'sys-mono', text: r.workspace || '—' }),
                el('td', { class: num, text: (r.n_done || 0) + ' / ' + (r.n_frames || 0) }))),
            Array.isArray(d.queue) ? 'Empty' : 'Could not read the queue: ' + d.queue.error);
        $('ppQMeta').textContent = q.filter(r => r.status === 'queued').length + ' waiting';

        const busy = a.runs.length + rd.length;
        $('ppState').className = 'sys-pill ' + (h.cpu_pct >= 90 ? 'is-warn' : 'is-ok');
        $('ppState').querySelector('b').textContent = busy ? busy + ' running' : 'Idle';
    }
    let timer = null;
    function load() {
        clearTimeout(timer);
        fetch('/admin/pipelines/status', { credentials: 'same-origin' }).then(r => r.json()).then(d => {
            if (!d.success) throw new Error(d.error || 'Failed');
            render(d);
        }).catch(e => {
            $('ppState').className = 'sys-pill is-bad';
            $('ppState').querySelector('b').textContent = e.message;
        }).finally(() => { if (!document.hidden) timer = setTimeout(load, 10000); });
    }
    $('ppRefresh').addEventListener('click', load);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
    load();
})();

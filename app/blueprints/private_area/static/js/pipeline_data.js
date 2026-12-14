/* Pipeline › DATA › Find a target: search the calibrated-frame index (/pipeline/data/targets) and show one
   target's places and nights (/pipeline/data/target). The address keeps ?q= and ?target= so a search can be shared. */
(function () {
    'use strict';
    var panel = document.querySelector('.pd-find');
    if (!panel) return;
    var form = document.getElementById('pdFindForm');
    var q = document.getElementById('pdQ');
    var tbody = document.getElementById('pdResults');
    var count = document.getElementById('pdFindCount');
    var detail = document.getElementById('pdDetail');
    var searchUrl = panel.dataset.searchUrl, targetUrl = panel.dataset.targetUrl;
    var more = document.getElementById('pdMore');
    var seq = 0, timer = null, current = '', shown = 0, total = 0;

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }
    function fmt(n) { return Number(n).toLocaleString('en-US'); }
    function hours(h) { return h >= 10 ? Math.round(h) + ' h' : (h >= 0.05 ? h.toFixed(1) + ' h' : '< 0.1 h'); }
    function secs(s) { return s >= 3600 ? hours(s / 3600) : (s >= 60 ? Math.round(s / 60) + ' min' : Math.round(s) + ' s'); }
    function placeChips(list) {
        return list.map(function (w) { return '<span class="kw-chip pd-place-' + w + '">' + (w === 'nas' ? 'NAS' : 'Studio') + '</span>'; }).join(' ');
    }
    function params() {
        var p = new URLSearchParams();
        new FormData(form).forEach(function (v, k) { if (v) p.set(k, v); });
        return p;
    }
    function syncAddress() {
        var u = new URL(location.href);
        ['q', 'tel', 'filter', 'year', 'target'].forEach(function (k) { u.searchParams.delete(k); });
        params().forEach(function (v, k) { if (k !== 'where') u.searchParams.set(k, v); });
        if (current) u.searchParams.set('target', current);
        history.replaceState(null, '', u.pathname + (u.search ? u.search : '') + u.hash);
    }

    function search(append) {
        var my = ++seq;
        var p = params();
        if (append) p.set('offset', shown); else shown = 0;
        more.disabled = true;
        fetch(searchUrl + '?' + p.toString(), {credentials: 'same-origin'})
            .then(function (r) { return r.json(); })
            .then(function (d) {
                if (my !== seq) return;
                if (!d.success) { tbody.innerHTML = '<tr><td colspan="5" class="kw-muted">' + esc(d.error || 'Search failed.') + '</td></tr>'; return; }
                p.delete('offset');
                var any = p.toString() !== '';
                total = d.total;
                if (!d.results.length && !append) {
                    count.textContent = '';
                    more.hidden = true;
                    tbody.innerHTML = '<tr><td colspan="5" class="kw-muted">' + (d.generated ? 'No target matches.' : 'Not counted yet.') + '</td></tr>';
                    return;
                }
                var rows = d.results.map(function (r) {
                    return '<tr class="pd-hit' + (r.name === current ? ' is-on' : '') + '" data-name="' + esc(r.name) + '">' +
                        '<th scope="row"><button type="button" class="pd-hit-btn">' + esc(r.name) + '</button>' +
                        '<span class="pd-sub">' + esc(r.instruments.join(', ')) + '</span></th>' +
                        '<td>' + r.filters.map(function (f) { return '<span class="pd-filt">' + esc(f) + '</span>'; }).join('') + '</td>' +
                        '<td class="pd-nowrap">' + fmt(r.nights) + '<span class="pd-sub">' + esc(r.first) + (r.last !== r.first ? ' – ' + esc(r.last) : '') + '</span></td>' +
                        '<td class="pd-c">' + fmt(r.frames) + '<span class="pd-sub">' + hours(r.exp_h) + '</span></td>' +
                        '<td>' + placeChips(r.where) + '</td></tr>';
                }).join('');
                if (append) tbody.insertAdjacentHTML('beforeend', rows); else tbody.innerHTML = rows;
                shown += d.results.length;
                count.textContent = (any ? '' : 'Newest first · ') + fmt(shown) + ' of ' + fmt(total) + (total === 1 ? ' target' : ' targets');
                more.hidden = shown >= total;
                more.disabled = false;
            })
            .catch(function () { if (my === seq) { more.disabled = false; if (!append) tbody.innerHTML = '<tr><td colspan="5" class="kw-muted">Search failed.</td></tr>'; } });
        if (!append) syncAddress();
    }

    function show(name, scroll) {
        current = name;
        tbody.querySelectorAll('tr.pd-hit').forEach(function (tr) { tr.classList.toggle('is-on', tr.dataset.name === name); });
        syncAddress();
        detail.hidden = false;
        detail.innerHTML = '<p class="kw-muted">Loading ' + esc(name) + '…</p>';
        fetch(targetUrl + '?name=' + encodeURIComponent(name), {credentials: 'same-origin'})
            .then(function (r) { return r.json(); })
            .then(function (d) {
                if (current !== name) return;
                if (!d.success) { detail.innerHTML = '<p class="kw-muted">' + esc(d.error || 'Not found.') + '</p>'; return; }
                var t = d.target;
                var html = '<div class="pd-detail-head"><h3>' + esc(t.name) + '</h3>' +
                    '<span class="kw-panel-meta">' + fmt(t.frames) + ' frames · ' + hours(t.exp_h) + ' · ' + fmt(t.nights) + ' nights · ' +
                    esc(t.first) + (t.last !== t.first ? ' – ' + esc(t.last) : '') + '</span>' +
                    '<button type="button" class="kw-btn kw-btn-sm pd-close" aria-label="Close ' + esc(t.name) + '">Close</button></div>';
                html += '<ul class="pd-paths">' + t.places.map(function (p) {
                    return '<li>' + placeChips([p.where]) + '<code>' + esc(p.path) + '</code><span class="pd-sub-inline">' + fmt(p.frames) + ' frames</span>' +
                        '<button type="button" class="kw-btn kw-btn-sm pd-copy" data-copy="' + esc(p.path) + '">Copy path</button></li>';
                }).join('') + '</ul>';
                html += '<div class="kw-table-wrap pd-wrap"><table class="kw-table pd-table pd-byfilter"><thead><tr>' +
                    '<th scope="col">Camera</th><th scope="col">Filter</th><th scope="col" class="pd-c">Frames</th><th scope="col" class="pd-c">Exposure</th><th scope="col" class="pd-c">Nights</th></tr></thead><tbody>' +
                    t.by_filter.map(function (f) {
                        return '<tr><th scope="row">' + esc(f.tel + ' · ' + f.cam) + '</th><td><span class="pd-filt">' + esc(f.filter) + '</span></td>' +
                            '<td class="pd-c">' + fmt(f.frames) + '</td><td class="pd-c">' + hours(f.exp_h) + '</td><td class="pd-c">' + fmt(f.nights) + '</td></tr>';
                    }).join('') + '</tbody></table></div>';
                html += '<h4 class="pd-nights-title">Nights</h4><div class="kw-table-wrap pd-wrap"><table class="kw-table pd-table pd-nights"><thead><tr>' +
                    '<th scope="col">Night (UTC)</th><th scope="col">Place</th><th scope="col">Camera</th><th scope="col">Frames</th></tr></thead><tbody>' +
                    t.nights_list.map(function (n) {
                        var cams = {};
                        n.rows.forEach(function (r) { (cams[r.tel + ' · ' + r.cam] = cams[r.tel + ' · ' + r.cam] || []).push(r); });
                        return Object.keys(cams).map(function (c, i) {
                            return '<tr>' + (i === 0 ? '<th scope="row" rowspan="' + Object.keys(cams).length + '">' + esc(n.night) + '</th><td rowspan="' + Object.keys(cams).length + '">' + placeChips([n.where]) + '</td>' : '') +
                                '<td class="pd-nowrap">' + esc(c) + '</td><td>' + cams[c].map(function (r) {
                                    return '<span class="pd-filt pd-filt-n" title="' + esc(secs(r.exp_s)) + '">' + esc(r.filter) + ' × ' + r.frames + '</span>';
                                }).join('') + '</td></tr>';
                        }).join('');
                    }).join('') + '</tbody></table></div>';
                detail.innerHTML = html;
                if (scroll) detail.scrollIntoView({block: 'start', behavior: 'smooth'});
            })
            .catch(function () { if (current === name) detail.innerHTML = '<p class="kw-muted">Could not load ' + esc(name) + '.</p>'; });
    }

    tbody.addEventListener('click', function (e) {
        var tr = e.target.closest('tr.pd-hit');
        if (tr) show(tr.dataset.name, true);
    });
    detail.addEventListener('click', function (e) {
        var copy = e.target.closest('.pd-copy');
        if (copy && navigator.clipboard) {
            navigator.clipboard.writeText(copy.dataset.copy).then(function () {
                copy.textContent = 'Copied';
                setTimeout(function () { copy.textContent = 'Copy path'; }, 1500);
            });
        }
        if (e.target.closest('.pd-close')) {
            current = '';
            detail.hidden = true;
            detail.innerHTML = '';
            tbody.querySelectorAll('tr.pd-hit').forEach(function (tr) { tr.classList.remove('is-on'); });
            syncAddress();
        }
    });
    q.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(function () { search(false); }, 250); });
    form.addEventListener('change', function (e) { if (e.target !== q) search(false); });
    more.addEventListener('click', function () { search(true); });
    // The ranking's names open the same target view (the address still works without JS).
    document.addEventListener('click', function (e) {
        var a = e.target.closest('[data-pd-target]');
        if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
        e.preventDefault();
        show(a.dataset.pdTarget, true);
    });

    // Start from the address: ?q=…&tel=…&filter=…&year=…&target=…
    var u = new URLSearchParams(location.search);
    ['q', 'tel', 'filter', 'year'].forEach(function (k) {
        if (u.get(k) && form.elements[k]) form.elements[k].value = u.get(k);
    });
    search(false);
    if (u.get('target')) show(u.get('target'), true);
})();

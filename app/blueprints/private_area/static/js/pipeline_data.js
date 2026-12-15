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
    var filesUrl = panel.dataset.filesUrl, downloadUrl = panel.dataset.downloadUrl;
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
                html += '<h4 class="pd-nights-title">Files</h4><div class="pd-files" id="pdFiles"><p class="kw-muted">Listing files…</p></div>';
                detail.innerHTML = html;
                loadFiles(name);
                if (scroll) detail.scrollIntoView({block: 'start', behavior: 'smooth'});
            })
            .catch(function () { if (current === name) detail.innerHTML = '<p class="kw-muted">Could not load ' + esc(name) + '.</p>'; });
    }


    // ── Files: list them live (Studio and NAS), tick, download as one zip ────
    var fileList = [];
    function size(b) {
        return b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' kB');
    }
    function loadFiles(name) {
        fetch(filesUrl + '?name=' + encodeURIComponent(name), {credentials: 'same-origin'})
            .then(function (r) { return r.json(); })
            .then(function (d) {
                var box = document.getElementById('pdFiles');
                if (!box || current !== name) return;
                if (!d.success) { box.innerHTML = '<p class="kw-muted">' + esc(d.error || 'Could not list the files.') + '</p>'; return; }
                fileList = d.files;
                var notes = d.places.filter(function (p) { return !p.ok; }).map(function (p) {
                    return '<p class="pd-files-note">' + placeChips([p.where]) + ' not reachable: ' + esc(p.error) + '</p>';
                }).join('');
                if (!fileList.length) { box.innerHTML = notes + '<p class="kw-muted">No files found.</p>'; return; }
                var nights = [], byNight = {};
                fileList.forEach(function (f, i) {
                    var k = f.night + '|' + f.where;
                    if (!byNight[k]) { byNight[k] = []; nights.push(k); }
                    byNight[k].push(i);
                });
                var filters = [];
                fileList.forEach(function (f) { if (f.filter && filters.indexOf(f.filter) < 0) filters.push(f.filter); });
                var h = notes + '<div class="pd-files-tools"><label class="pd-check"><input type="checkbox" data-all> All ' + fmt(fileList.length) + ' files</label>' +
                    '<span class="pd-files-by">Tick by filter</span>' + filters.map(function (f) {
                        return '<button type="button" class="kw-btn kw-btn-sm pd-pick" data-pick="' + esc(f) + '">' + esc(f) + '</button>';
                    }).join('') + (d.truncated ? '<span class="kw-muted">Only the first ' + fmt(fileList.length) + ' are listed.</span>' : '') + '</div>';
                h += '<div class="pd-files-nights">' + nights.map(function (k) {
                    var idx = byNight[k], f0 = fileList[idx[0]];
                    var bytes = idx.reduce(function (a, i) { return a + fileList[i].size; }, 0);
                    return '<details class="pd-night"><summary><label class="pd-check" onclick="event.stopPropagation()"><input type="checkbox" data-night="' + esc(k) + '"></label>' +
                        '<b>' + esc(f0.night || 'Unknown night') + '</b>' + placeChips([f0.where]) +
                        '<span class="pd-sub-inline">' + fmt(idx.length) + ' files · ' + size(bytes) + '</span></summary>' +
                        '<div class="kw-table-wrap pd-wrap"><table class="kw-table pd-table pd-files-table"><thead><tr><th scope="col"><span class="sr-only">Pick</span></th>' +
                        '<th scope="col">Time (UTC)</th><th scope="col">Filter</th><th scope="col">Camera</th><th scope="col" class="pd-c">Exposure</th><th scope="col" class="pd-c">Size</th></tr></thead><tbody>' +
                        idx.map(function (i) {
                            var f = fileList[i];
                            return '<tr title="' + esc(f.rel) + '"><td><input type="checkbox" class="pd-f" data-i="' + i + '" aria-label="' + esc(f.name) + '"></td>' +
                                '<td class="pd-nowrap">' + esc(f.time) + '</td><td><span class="pd-filt">' + esc(f.filter || '?') + '</span></td>' +
                                '<td class="pd-nowrap">' + esc((f.tel ? f.tel + ' · ' : '') + f.cam) + '</td><td class="pd-c">' + (f.exp_s ? Math.round(f.exp_s) + ' s' : '') + '</td>' +
                                '<td class="pd-c pd-nowrap">' + size(f.size) + '</td></tr>';
                        }).join('') + '</tbody></table></div></details>';
                }).join('') + '</div>';
                h += '<div class="pd-files-bar"><span id="pdSel">Nothing ticked</span>' +
                    '<button type="button" class="kw-btn kw-btn-primary kw-btn-sm" id="pdDownload" disabled>Download zip</button></div>';
                box.innerHTML = h;
            })
            .catch(function () {
                var box = document.getElementById('pdFiles');
                if (box && current === name) box.innerHTML = '<p class="kw-muted">Could not list the files.</p>';
            });
    }
    function syncSel(box) {
        var ticks = box.querySelectorAll('input.pd-f');
        var n = 0, bytes = 0;
        ticks.forEach(function (c) { if (c.checked) { n++; bytes += fileList[+c.dataset.i].size; } });
        box.querySelectorAll('input[data-night]').forEach(function (nc) {
            var rows = nc.closest('details').querySelectorAll('input.pd-f');
            var on = Array.prototype.filter.call(rows, function (c) { return c.checked; }).length;
            nc.checked = on > 0 && on === rows.length;
            nc.indeterminate = on > 0 && on < rows.length;
        });
        var all = box.querySelector('input[data-all]');
        if (all) { all.checked = n > 0 && n === ticks.length; all.indeterminate = n > 0 && n < ticks.length; }
        document.getElementById('pdSel').textContent = n ? fmt(n) + (n === 1 ? ' file · ' : ' files · ') + size(bytes) : 'Nothing ticked';
        document.getElementById('pdDownload').disabled = !n;
    }
    detail.addEventListener('change', function (e) {
        var box = document.getElementById('pdFiles');
        if (!box || !box.contains(e.target)) return;
        var t = e.target;
        if (t.dataset.all !== undefined) box.querySelectorAll('input.pd-f').forEach(function (c) { c.checked = t.checked; });
        if (t.dataset.night) t.closest('details').querySelectorAll('input.pd-f').forEach(function (c) { c.checked = t.checked; });
        syncSel(box);
    });
    detail.addEventListener('click', function (e) {
        var box = document.getElementById('pdFiles');
        if (!box) return;
        var pick = e.target.closest('.pd-pick');
        if (pick) {
            var mine = box.querySelectorAll('input.pd-f');
            var want = Array.prototype.filter.call(mine, function (c) { return fileList[+c.dataset.i].filter === pick.dataset.pick; });
            var allOn = want.every(function (c) { return c.checked; });
            want.forEach(function (c) { c.checked = !allOn; });
            syncSel(box);
        }
        if (e.target.closest('#pdDownload')) {
            var form = document.createElement('form');
            form.method = 'POST';
            form.action = downloadUrl;
            form.hidden = true;
            var add = function (k, v) { var i = document.createElement('input'); i.type = 'hidden'; i.name = k; i.value = v; form.appendChild(i); };
            add('name', current);
            box.querySelectorAll('input.pd-f:checked').forEach(function (c) { var f = fileList[+c.dataset.i]; add('f', f.where + ':' + f.rel); });
            document.body.appendChild(form);
            form.submit();
            form.remove();
        }
    });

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

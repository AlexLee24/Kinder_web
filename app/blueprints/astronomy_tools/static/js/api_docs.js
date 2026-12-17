/* Moved out of templates/api_docs.html (was inline). */
function toggleCard(header) {
    header.parentElement.classList.toggle('open');
}
function copyCode(btn) {
    const block = btn.closest('.api-code');
    const text = block.childNodes[0].textContent.trim();
    navigator.clipboard.writeText(text).then(() => {
        btn.textContent = 'Copied';
        setTimeout(() => btn.textContent = 'copy', 1800);
    });
}

// Object query guide: build /api/query/objects URLs and preview the first rows.
(function () {
    const form = document.getElementById('qbForm');
    if (!form) return;
    const $ = id => document.getElementById(id);
    const fields = { type: 'qbType', name: 'qbName', discovered_after: 'qbAfter',
        discovered_before: 'qbBefore', z_min: 'qbZmin', z_max: 'qbZmax', ra: 'qbRa',
        dec: 'qbDec', radius: 'qbRadius', sort: 'qbSort', limit: 'qbLimit' };
    const status = $('qbStatus');

    function params(extra) {
        const p = new URLSearchParams();
        Object.entries(fields).forEach(([key, id]) => {
            const v = ($(id).value || '').trim();
            if (v) p.set(key, v);
        });
        Object.entries(extra || {}).forEach(([k, v]) => p.set(k, v));
        return p;
    }
    function url(extra) {
        const q = params(extra).toString();
        return '/api/query/objects' + (q ? '?' + q : '');
    }
    function refresh() {
        $('qbUrl').textContent = location.origin + url();
        $('qbCsv').href = url();
        $('qbJson').href = url({ format: 'json' });
    }
    form.addEventListener('input', refresh);
    form.addEventListener('change', refresh);

    fetch('/api/query', { headers: { Accept: 'application/json' } })
        .then(r => r.json())
        .then(d => {
            const sel = $('qbType');
            [['AT', 'AT (unclassified)'], ['Classified', 'Classified (all)']].forEach(([v, label]) => sel.add(new Option(label, v)));
            (d.types || []).forEach(t => sel.add(new Option(`${t.type} (${t.count})`, t.type)));
            if (d.visible_to_you) status.textContent = `${d.visible_to_you.objects.toLocaleString()} objects visible to you.`;
        })
        .catch(() => { status.textContent = 'Could not load the type list.'; });

    const cols = ['name', 'type', 'ra_hms', 'dec_dms', 'redshift', 'discovery_date', 'peak_abs_mag', 'separation_arcsec'];
    form.addEventListener('submit', async e => {
        e.preventDefault();
        status.className = 'qb-status';
        status.textContent = 'Searching…';
        try {
            const r = await fetch(url({ format: 'json', limit: Math.min(+($('qbLimit').value || 50), 50) }));
            const d = await r.json();
            if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
            status.textContent = `${d.total.toLocaleString()} match; showing ${d.returned}. Download the CSV for all of them.`;
            const show = cols.filter(c => d.objects.some(o => o[c] !== undefined));
            const table = $('qbTable');
            table.replaceChildren();
            const head = table.createTHead().insertRow();
            show.forEach(c => { const th = document.createElement('th'); th.textContent = c; head.appendChild(th); });
            const body = table.createTBody();
            d.objects.forEach(o => {
                const tr = body.insertRow();
                show.forEach(c => {
                    const td = tr.insertCell();
                    if (c === 'name') {
                        const a = document.createElement('a');
                        a.href = o.url; a.textContent = o.name; td.appendChild(a);
                    } else {
                        td.textContent = o[c] ?? '';
                    }
                });
            });
            $('qbTableWrap').hidden = d.objects.length === 0;
        } catch (err) {
            status.className = 'qb-status err';
            status.textContent = err.message;
            $('qbTableWrap').hidden = true;
        }
    });
    refresh();
})();


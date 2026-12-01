/* Admin › Site: temporary API keys for the auto photometry API (admin/site.py /admin/site/temp_keys). */
(function () {
    'use strict';
    const $ = id => document.getElementById(id);
    const form = $('stKeyForm');
    if (!form) return;
    const csrf = () => (document.querySelector('meta[name="csrf-token"]') || {}).content || '';
    const when = s => s ? new Date(s).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
    function td(text, cls) { const c = document.createElement('td'); c.textContent = text; if (cls) c.className = cls; return c; }
    async function post(url, body) {
        const res = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrf() }, body: JSON.stringify(body || {}) });
        const d = await res.json().catch(() => ({}));
        if (!res.ok || !d.ok) throw new Error(d.error || 'Failed');
        return d;
    }
    async function load() {
        const tb = $('stKeyTable').tBodies[0];
        try {
            const d = await (await fetch('/admin/site/temp_keys', { credentials: 'same-origin' })).json();
            const now = Date.now();
            tb.replaceChildren(...(d.keys || []).map(k => {
                const dead = k.revoked_at || new Date(k.expires_at).getTime() <= now;
                const tr = document.createElement('tr');
                if (dead) tr.className = 'is-dead';
                const act = document.createElement('td');
                if (!dead) {
                    const b = document.createElement('button');
                    b.type = 'button'; b.className = 'kw-btn kw-btn-sm'; b.textContent = 'Revoke';
                    b.onclick = async () => { b.disabled = true; try { await post(`/admin/site/temp_keys/${k.id}/revoke`); load(); } catch (e) { b.disabled = false; alert(e.message); } };
                    act.append(b);
                } else act.textContent = k.revoked_at ? 'Revoked' : 'Expired';
                tr.append(td('…' + k.hint, 'mono'), td(k.label || '—'), td(k.rerun ? 'Yes' : 'No'), td(when(k.expires_at)),
                          td(k.last_used ? `${when(k.last_used)} · ${k.uses}×` : '—'), act);
                return tr;
            }));
            if (!tb.rows.length) tb.replaceChildren(Object.assign(document.createElement('tr'), { innerHTML: '<td colspan="6" class="kw-muted">No keys in the last 7 days</td>' }));
        } catch (e) { tb.replaceChildren(Object.assign(document.createElement('tr'), { innerHTML: '<td colspan="6" class="kw-muted">Could not load the keys</td>' })); }
    }
    form.addEventListener('submit', async e => {
        e.preventDefault();
        const btn = form.querySelector('button[type=submit]');
        btn.disabled = true;
        try {
            const d = await post('/admin/site/temp_keys', { label: form.label.value, hours: +form.hours.value, rerun: form.rerun.checked });
            $('stNewKeyVal').textContent = d.key;
            $('stNewKey').hidden = false;
            form.label.value = '';
            load();
        } catch (err) { alert(err.message); }
        btn.disabled = false;
    });
    $('stNewKeyCopy').addEventListener('click', async () => {
        try { await navigator.clipboard.writeText($('stNewKeyVal').textContent); $('stNewKeyCopy').textContent = 'Copied'; } catch (e) { /* select-all on the code still works */ }
    });
    load();
})();

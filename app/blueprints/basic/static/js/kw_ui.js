/* window.KW: the small helpers every Kinder page shares. Loaded in <head> (synchronously) before any page
   script, so a page file can use KW.* at the top level. Only things two or more features use in exactly the same
   way belong here; a page keeps its own local name (e.g. `const esc = KW.esc;`) so its code reads as before.

   KW.esc(s)                 HTML-escape (null/undefined → '')
   KW.byId(id) KW.qs(sel, root) KW.qsa(sel, root)
   KW.el(tag, attrs, ...kids)
                             build an element: attrs text/html/class/style/on<event>; null/false skipped; true → ''
   KW.api(url, opts)         fetch JSON from this site. opts: method, body (object → JSON), headers, timeout (ms),
                             strict (success must be truthy), raw (never throw: {ok, status, data}).
                             Throws Error(data.error || …) when the answer is not ok or says success: false.
   KW.get(url, opts) KW.post(url, body, opts)
   KW.toast(msg, type, {replace, ms})   the .notification toast (info / success / error / warning)
   KW.armable(button, label, action, {ms})
                             two-step button: first press arms (shows label, string or function), a second press
                             within ms (5 s) runs action; the button is disabled while it runs
   KW.filterColors()  KW.filterColor(band, fallback)   the site's one filter colour map (filter_colors.json)
   KW.copy(text)  KW.download(blobOrText, filename, type)  KW.sleep(ms)  KW.clamp(v, lo, hi)
*/
(function () {
    'use strict';
    if (window.KW && window.KW.esc) return;
    var KW = window.KW = window.KW || {};
    var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

    KW.esc = function (s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC[c]; });
    };
    KW.byId = function (id) { return document.getElementById(id); };
    KW.qs = function (sel, root) { return (root || document).querySelector(sel); };
    KW.qsa = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

    KW.el = function (tag, attrs) {
        var n = document.createElement(tag);
        Object.keys(attrs || {}).forEach(function (k) {
            var v = attrs[k];
            if (v == null || v === false) return;
            if (k === 'text') n.textContent = v;
            else if (k === 'html') n.innerHTML = v;
            else if (k === 'class') n.className = v;
            else if (k === 'style') n.setAttribute('style', v);
            else if (k.slice(0, 2) === 'on' && typeof v === 'function') n.addEventListener(k.slice(2), v);
            else n.setAttribute(k, v === true ? '' : v);
        });
        var kids = Array.prototype.slice.call(arguments, 2);
        (function add(list) {
            list.forEach(function (c) {
                if (Array.isArray(c)) add(c);
                else if (c != null && c !== '' && c !== false) n.append(c instanceof Node ? c : String(c));
            });
        })(kids);
        return n;
    };

    KW.api = function (url, opts) {
        opts = opts || {};
        var init = { method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'), credentials: 'same-origin',
                     headers: Object.assign({ Accept: 'application/json' }, opts.headers || {}) };
        if (opts.body !== undefined) {
            if (typeof opts.body === 'string' || opts.body instanceof FormData || opts.body instanceof Blob ||
                opts.body instanceof URLSearchParams) {
                init.body = opts.body;
            } else {
                init.body = JSON.stringify(opts.body);
                if (!init.headers['Content-Type']) init.headers['Content-Type'] = 'application/json';
            }
        }
        var ctl = null, timer = null;
        if (opts.timeout && window.AbortController) {
            ctl = new AbortController();
            init.signal = ctl.signal;
            timer = setTimeout(function () { ctl.abort(); }, opts.timeout);
        }
        var status = 0;
        return fetch(url, init).then(function (res) {
            status = res.status;
            return res.text().then(function (txt) {
                var data = null;
                try { data = txt ? JSON.parse(txt) : {}; } catch (e) { data = null; }
                var ok = res.ok && data !== null && data.success !== false && (!opts.strict || !!(data && data.success));
                if (opts.raw) return { ok: ok, status: status, data: data || {} };
                if (data === null) throw new Error('Unexpected answer from the server (' + status + ').');
                if (!ok) throw new Error(data.error || data.message || ('Request failed (' + status + ').'));
                return data;
            });
        }, function (err) {
            var msg = err && err.name === 'AbortError' ? 'The server took too long to answer.' : 'Network error.';
            if (opts.raw) return { ok: false, status: 0, data: { error: msg } };
            throw new Error(msg);
        }).finally(function () { if (timer) clearTimeout(timer); });
    };
    KW.get = function (url, opts) { return KW.api(url, Object.assign({}, opts, { method: 'GET' })); };
    KW.post = function (url, body, opts) {
        return KW.api(url, Object.assign({}, opts, { method: 'POST', body: body === undefined ? {} : body }));
    };

    KW.toast = function (msg, type, o) {
        o = o || {};
        if (o.replace) KW.qsa('.notification').forEach(function (x) { x.remove(); });
        var n = document.createElement('div');
        n.className = 'notification notification-' + (type || 'info');
        n.textContent = msg;
        document.body.appendChild(n);
        setTimeout(function () {
            n.style.animation = 'notificationSlideOut 0.25s forwards';
            setTimeout(function () { n.remove(); }, 260);
        }, o.ms || 3400);
        return n;
    };

    KW.armable = function (button, label, action, o) {
        var ms = (o && o.ms) || 5000, timer = null, idle = null;
        function disarm() {
            button.classList.remove('is-armed');
            if (idle !== null) button.innerHTML = idle;
        }
        button.addEventListener('click', function () {
            if (!button.classList.contains('is-armed')) {
                idle = button.innerHTML;
                button.classList.add('is-armed');
                button.textContent = typeof label === 'function' ? label() : label;
                timer = setTimeout(disarm, ms);
                return;
            }
            clearTimeout(timer);
            disarm();
            button.disabled = true;
            Promise.resolve().then(action).finally(function () { button.disabled = false; });
        });
    };

    var FC = null;
    KW.filterColors = function () {
        if (FC) return FC;
        try { FC = JSON.parse(document.getElementById('filterColorsData').textContent) || {}; } catch (e) { FC = {}; }
        return FC;
    };
    KW.filterColor = function (band, fallback) {
        var m = KW.filterColors(), s = String(band == null ? '' : band).trim();
        return m[s] || m[s.toLowerCase()] || fallback || '#808080';
    };

    KW.copy = function (text) {
        if (navigator.clipboard && window.isSecureContext !== false) return navigator.clipboard.writeText(text);
        var t = document.createElement('textarea');
        t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
        document.body.appendChild(t); t.select();
        try { document.execCommand('copy'); } finally { t.remove(); }
        return Promise.resolve();
    };
    KW.download = function (data, filename, type) {
        var blob = data instanceof Blob ? data : new Blob([data], { type: type || 'text/plain' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = filename || 'download';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    };
    KW.sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    KW.clamp = function (v, lo, hi) { return Math.max(lo, Math.min(hi, v)); };
})();

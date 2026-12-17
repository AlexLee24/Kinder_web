/* Every Plotly chart in Kinder gets matplotlib-style zoom history: Back (←) and Forward (→) in the modebar step
   through earlier zooms and pans; a double-click reset is one more step. Loaded in <head> before Plotly: it
   catches window.Plotly being set, then wraps newPlot / react to add the buttons and record each axis change. */
(function () {
    'use strict';
    var AXIS = /^([xy]axis\d*)(?:\.|$)/;
    var MAX = 50;
    var ICON_BACK = { width: 1000, height: 1000, path: 'M420 180 L100 500 L420 820 L480 760 L265 545 L900 545 L900 455 L265 455 L480 240 Z' };
    var ICON_FWD = { width: 1000, height: 1000, path: 'M580 180 L900 500 L580 820 L520 760 L735 545 L100 545 L100 455 L735 455 L520 240 Z' };

    function axes(gd) {
        var l = gd.layout || {}, out = {};
        Object.keys(l).forEach(function (k) {
            if (/^[xy]axis\d*$/.test(k) && l[k]) {
                var r = l[k].range;
                out[k + '.range'] = r ? [r[0], r[1]] : null;
                out[k + '.autorange'] = !!l[k].autorange;
            }
        });
        return out;
    }
    function restore(gd, snap) {
        var upd = {};
        Object.keys(snap).forEach(function (k) {
            if (/\.autorange$/.test(k)) return;
            var ax = k.replace(/\.range$/, '');
            if (snap[ax + '.autorange'] || !snap[k]) upd[ax + '.autorange'] = true;
            else { upd[k] = snap[k].slice(); upd[ax + '.autorange'] = false; }
        });
        gd.__kwZoom.busy = true;
        return window.Plotly.relayout(gd, upd).then(function () {
            gd.__kwZoom.cur = axes(gd);
        }).finally(function () { gd.__kwZoom.busy = false; });
    }
    function step(gd, dir) {
        var h = gd && gd.__kwZoom;
        if (!h || h.busy) return;
        var from = dir < 0 ? h.back : h.fwd, to = dir < 0 ? h.fwd : h.back;
        if (!from.length) return;
        to.push(h.cur);
        restore(gd, from.pop());
    }
    function hook(gd) {
        if (!gd || !gd.on) return;
        if (gd.__kwZoom) { gd.__kwZoom.cur = axes(gd); return; }   // react() on a chart we already follow
        gd.__kwZoom = { back: [], fwd: [], cur: axes(gd), busy: false };
        gd.on('plotly_relayout', function (ev) {
            var h = gd.__kwZoom;
            if (h.busy || !ev || !Object.keys(ev).some(function (k) { return AXIS.test(k); })) return;
            var now = axes(gd);
            if (JSON.stringify(now) === JSON.stringify(h.cur)) return;
            h.back.push(h.cur);
            if (h.back.length > MAX) h.back.shift();
            h.fwd = [];
            h.cur = now;
        });
    }
    var BUTTONS = [
        { name: 'kwZoomBack', title: 'Back to the previous zoom', icon: ICON_BACK, click: function (gd) { step(gd, -1); } },
        { name: 'kwZoomFwd', title: 'Forward to the next zoom', icon: ICON_FWD, click: function (gd) { step(gd, 1); } },
    ];
    function withButtons(config) {
        config = Object.assign({}, config || {});
        if (config.displayModeBar === false || config.staticPlot) return config;
        var add = (config.modeBarButtonsToAdd || []).slice();
        if (!add.some(function (b) { return b && b.name === 'kwZoomBack'; })) add = add.concat(BUTTONS);
        config.modeBarButtonsToAdd = add;
        return config;
    }
    function patch(P) {
        if (!P || P.__kwZoomPatched || typeof P.newPlot !== 'function') return;
        P.__kwZoomPatched = true;
        ['newPlot', 'react'].forEach(function (fn) {
            var orig = P[fn];
            P[fn] = function (gd, data, layout, config) {
                var args = Array.prototype.slice.call(arguments);
                if (data && !Array.isArray(data) && typeof data === 'object' && (data.data || data.layout)) {
                    args[1] = Object.assign({}, data, { config: withButtons(data.config) });    // newPlot(gd, {data, layout, config})
                } else {
                    args[3] = withButtons(config);
                }
                var el = typeof gd === 'string' ? document.getElementById(gd) : gd;
                return Promise.resolve(orig.apply(this, args)).then(function (res) { hook(el); return res; });
            };
        });
    }

    var current = window.Plotly;
    try {
        Object.defineProperty(window, 'Plotly', {
            configurable: true,
            get: function () { return current; },
            set: function (v) { current = v; patch(v); },
        });
    } catch (e) { /* window.Plotly not configurable: patch below if it is there */ }
    patch(current);
})();

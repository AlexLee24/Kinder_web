// Obsidian-style folding for rendered Markdown (.doc-md): every heading gets a chevron; clicking it hides
// everything below it up to the next heading of the same or a higher level. Used by the reader and the editor preview.
(function () {
    'use strict';
    const LEVEL = { H1: 1, H2: 2, H3: 3, H4: 4, H5: 5, H6: 6 };
    const CHEV = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

    function apply(root) {
        let hideBelow = Infinity;           // while set, hide everything until a heading of this level or higher
        for (const el of root.children) {
            const lv = LEVEL[el.tagName];
            if (lv && lv <= hideBelow) hideBelow = Infinity;
            el.hidden = hideBelow !== Infinity;
            if (lv && !el.hidden && el.classList.contains('is-folded')) hideBelow = lv;
        }
    }

    function init(root) {
        if (!root) return;
        for (const h of root.children) {
            if (!LEVEL[h.tagName] || h.querySelector('.doc-fold')) continue;
            // Nothing to fold under the last heading of a run.
            const b = document.createElement('button');
            b.type = 'button'; b.className = 'doc-fold';
            b.setAttribute('aria-expanded', 'true');
            b.setAttribute('aria-label', 'Fold section');
            b.innerHTML = CHEV;
            b.addEventListener('click', (e) => {
                e.preventDefault();
                const folded = h.classList.toggle('is-folded');
                b.setAttribute('aria-expanded', String(!folded));
                b.setAttribute('aria-label', folded ? 'Unfold section' : 'Fold section');
                apply(root);
            });
            h.classList.add('has-fold');
            h.prepend(b);
        }
        apply(root);
    }

    // Make sure an element is visible (e.g. after a contents-link jump): unfold the headings that hide it.
    function reveal(root, target) {
        let guard = 20;
        while (target && target.hidden && guard--) {
            let p = target.previousElementSibling;
            while (p && !(LEVEL[p.tagName] && p.classList.contains('is-folded') && !p.hidden)) p = p.previousElementSibling;
            if (!p) break;
            p.classList.remove('is-folded');
            p.querySelector('.doc-fold')?.setAttribute('aria-expanded', 'true');
            apply(root);
        }
    }

    window.DocFold = { init, reveal };
})();

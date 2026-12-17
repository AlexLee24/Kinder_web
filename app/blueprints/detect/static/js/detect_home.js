/* Moved out of templates/detect_home.html (was inline). */
// "Highest priority right now": To check / Checked tabs; a tick moves the row across
// (POST /api/detect/check, app/blueprints/detect/checks.py). Lens rows always show; of the
// others, the first VISIBLE are shown and a hidden spare fills each gap.
(function () {
    const box = document.getElementById('ovTop');
    if (!box) return;
    const KIND = box.dataset.checkKind, VISIBLE = 8;
    const todo = document.getElementById('ovTodo'), done = document.getElementById('ovDone');

    function reflow() {
        let others = 0;
        todo.querySelectorAll('tr').forEach(tr => {
            const show = tr.dataset.lens === '1' || others++ < VISIBLE;
            tr.hidden = !show;
        });
        done.querySelectorAll('tr').forEach(tr => { tr.hidden = false; });
        const nTodo = [...todo.querySelectorAll('tr')].filter(tr => !tr.hidden).length;
        document.getElementById('ovTodoN').textContent = nTodo;
        document.getElementById('ovDoneN').textContent = done.querySelectorAll('tr').length;
        box.querySelector('[data-ov-empty="todo"]').hidden = !!nTodo || box.querySelector('[data-ov-panel="todo"]').hidden;
        box.querySelector('[data-ov-empty="done"]').hidden = !!done.children.length || box.querySelector('[data-ov-panel="done"]').hidden;
    }

    function show(tab) {
        document.querySelectorAll('[data-ov-tab]').forEach(b => {
            const on = b.dataset.ovTab === tab;
            b.classList.toggle('is-on', on);
            b.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        box.querySelectorAll('[data-ov-panel]').forEach(t => { t.hidden = t.dataset.ovPanel !== tab; });
        reflow();
    }
    document.querySelectorAll('[data-ov-tab]').forEach(b => b.addEventListener('click', () => show(b.dataset.ovTab)));

    // back into To check: lens rows first, then by score
    function insertTodo(tr) {
        const score = Number(tr.dataset.score) || 0, lens = tr.dataset.lens === '1';
        const before = [...todo.querySelectorAll('tr')].find(o => {
            const oLens = o.dataset.lens === '1';
            return lens ? !oLens || (Number(o.dataset.score) || 0) < score : !oLens && (Number(o.dataset.score) || 0) < score;
        });
        todo.insertBefore(tr, before || null);
    }

    box.addEventListener('change', ev => {
        const cb = ev.target.closest('.ov-check-box');
        if (!cb) return;
        const tr = cb.closest('tr'), checked = cb.checked;
        cb.disabled = true;
        fetch('/api/detect/check', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                     body: JSON.stringify({ kind: KIND, name: tr.dataset.name, checked }) })
            .then(r => r.json())
            .then(d => {
                if (!d.success) throw new Error(d.message || 'failed');
                tr.classList.remove('ov-spare');
                tr.querySelector('.ov-check').title = checked ? 'Checked just now' : 'Mark as checked';
                if (checked) done.insertBefore(tr, done.firstChild); else insertTodo(tr);
                reflow();
            })
            .catch(() => { cb.checked = !checked; alert('Could not save the check.'); })
            .finally(() => { cb.disabled = false; });
    });
    reflow();
})();

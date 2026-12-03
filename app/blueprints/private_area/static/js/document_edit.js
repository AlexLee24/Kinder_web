// Document editor (document_edit.html), laid out like EAU's article editor: formatting toolbar, "Add at the end"
// inserts, Edit / Preview switch, cover upload, paste/drop images into the body, save. Body stays Markdown.
(function () {
    'use strict';
    const $ = (id) => document.getElementById(id);
    const wrap = $('docEdit');
    if (!wrap) return;
    const title = $('docTitle'), summary = $('docSummary'), body = $('docBodyInput');
    const status = $('docEditStatus');
    let filename = wrap.dataset.filename || '';
    let dirty = false;
    $('docEditForm').addEventListener('submit', (e) => e.preventDefault());

    const setStatus = (text, isError) => {
        status.textContent = text || '';
        status.classList.toggle('is-error', !!isError);
    };
    const touch = () => { dirty = true; };

    // ── Auto-growing title, summary and body ──
    const FIT = window.CSS && CSS.supports('field-sizing', 'content');
    function grow(ta) { if (FIT) return; ta.style.height = 'auto'; ta.style.height = (ta.scrollHeight + 2) + 'px'; }
    function minutes() {
        const words = (body.value.match(/[一-鿿]|[A-Za-z0-9]+/g) || []).length;
        $('docMinutes').textContent = `About ${Math.max(1, Math.round(words / 220))} min read · ${words} words`;
    }
    [title, summary, body].forEach((ta) => { grow(ta); ta.addEventListener('input', () => { grow(ta); touch(); minutes(); }); });
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); summary.focus(); } });
    summary.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); body.focus(); } });
    minutes();

    // ── Formatting toolbar ──
    const fire = () => { body.focus(); body.dispatchEvent(new Event('input')); };
    function wrapSel(before, after, placeholder) {
        const s = body.selectionStart, e = body.selectionEnd, sel = body.value.slice(s, e) || placeholder || '';
        body.setRangeText(before + sel + after, s, e, 'end');
        if (s === e) body.setSelectionRange(s + before.length, s + before.length + sel.length);
        fire();
    }
    function prefix(fn) {
        const v = body.value, s = body.selectionStart, e = body.selectionEnd;
        const ls = v.lastIndexOf('\n', s - 1) + 1;
        let le = v.indexOf('\n', e); if (le === -1) le = v.length;
        body.setRangeText(v.slice(ls, le).split('\n').map((line, i) => fn(i, line)).join('\n'), ls, le, 'select');
        fire();
    }
    const heading = (n) => prefix((i, l) => '#'.repeat(n) + ' ' + l.replace(/^#{1,6}\s*/, ''));
    function insertBlock(text) {
        // On its own lines at the cursor, with a blank line before it.
        const v = body.value, s = body.selectionStart;
        const pre = s === 0 ? '' : (v[s - 1] !== '\n' ? '\n\n' : (s > 1 && v[s - 2] !== '\n' ? '\n' : ''));
        body.setRangeText(pre + text + '\n', s, body.selectionEnd, 'end');
        fire();
    }
    function atEnd(text) {
        body.setSelectionRange(body.value.length, body.value.length);
        insertBlock(text);
        body.scrollIntoView({ block: 'end', behavior: 'smooth' });
    }
    function link() {
        const url = prompt('Link address (https://…)');
        if (url) wrapSel('[', `](${url.trim()})`, 'link text');
    }

    const S = (d) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
    const IC = {
        bold: S('<path d="M6 4h8a4 4 0 010 8H6zM6 12h9a4 4 0 010 8H6z"/>'),
        italic: S('<path d="M19 4h-9M14 20H5M15 4L9 20"/>'),
        strike: S('<path d="M16 4H9a3 3 0 00-2.83 4M14 12a4 4 0 010 8H6M4 12h16"/>'),
        link: S('<path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"/>'),
        ul: S('<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>'),
        ol: S('<path d="M10 6h11M10 12h11M10 18h11M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/>'),
        code: S('<path d="M16 18l6-6-6-6M8 6l-6 6 6 6"/>'),
        quote: S('<path d="M7 17h3l2-4V7H6v6h3zM15 17h3l2-4V7h-6v6h3z"/>'),
        table: S('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M10 4v16"/>'),
        hr: S('<path d="M4 12h16"/>'),
        text: S('<path d="M4 6h16M4 12h16M4 18h10"/>'),
        heading: S('<path d="M6 4v16M18 4v16M6 12h12"/>'),
        image: S('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>'),
        callout: S('<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>'),
        refs: S('<path d="M4 6h1M4 12h1M4 18h1M9 6h11M9 12h11M9 18h11"/>'),
        codeblock: S('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M10 10l-2 2 2 2M14 10l2 2-2 2"/>'),
    };
    const tools = $('docTools');
    function tool(label, html, fn, cls) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'doc-ed-tb' + (cls ? ' ' + cls : '');
        b.title = label; b.setAttribute('aria-label', label); b.innerHTML = html;
        b.addEventListener('mousedown', (e) => e.preventDefault());
        b.addEventListener('click', fn);
        tools.appendChild(b);
    }
    const sep = () => { const s = document.createElement('span'); s.className = 'doc-ed-sep'; tools.appendChild(s); };
    tool('Bold (⌘B)', IC.bold, () => wrapSel('**', '**', 'bold'));
    tool('Italic (⌘I)', IC.italic, () => wrapSel('*', '*', 'italic'));
    tool('Strikethrough', IC.strike, () => wrapSel('~~', '~~', 'text'));
    tool('Link (⌘K)', IC.link, link);
    sep();
    tool('Heading 2', 'H2', () => heading(2), 'is-txt');
    tool('Heading 3', 'H3', () => heading(3), 'is-txt');
    sep();
    tool('Bulleted list', IC.ul, () => prefix((i, l) => '- ' + l.replace(/^[-*]\s+/, '')));
    tool('Numbered list', IC.ol, () => prefix((i, l) => `${i + 1}. ` + l.replace(/^\d+\.\s+/, '')));
    tool('Quote', IC.quote, () => prefix((i, l) => '> ' + l.replace(/^>\s?/, '')));
    tool('Inline code', IC.code, () => wrapSel('`', '`', 'code'));
    sep();
    tool('Table', IC.table, () => insertBlock('| Column | Column |\n| --- | --- |\n|  |  |'));
    tool('Divider', IC.hr, () => insertBlock('---'));

    body.addEventListener('keydown', (e) => {
        if (!(e.metaKey || e.ctrlKey)) return;
        const k = e.key.toLowerCase();
        if (k === 'b') { e.preventDefault(); wrapSel('**', '**', 'bold'); }
        else if (k === 'i') { e.preventDefault(); wrapSel('*', '*', 'italic'); }
        else if (k === 'k') { e.preventDefault(); link(); }
    });

    // ── "Add at the end" ──
    const add = $('docAdd');
    [
        ['Text', IC.text, () => atEnd('New paragraph')],
        ['Heading', IC.heading, () => atEnd('## New section')],
        ['Image', IC.image, () => $('docImageFile').click()],
        ['Quote', IC.quote, () => atEnd('> Quote')],
        ['Callout', IC.callout, () => atEnd('> **Note:** something to remember')],
        ['Code', IC.codeblock, () => atEnd('```\ncode\n```')],
        ['Table', IC.table, () => atEnd('| Column | Column |\n| --- | --- |\n|  |  |')],
        ['Divider', IC.hr, () => atEnd('---')],
        ['References', IC.refs, () => atEnd('## References\n\n1. [Title](https://)')],
    ].forEach(([label, icon, fn]) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'doc-ed-chip';
        b.innerHTML = icon + `<span>${label}</span>`;
        b.addEventListener('click', fn);
        add.appendChild(b);
    });

    // ── Edit / Preview ──
    function preview() {
        $('pvTitle').textContent = title.value.trim() || 'Untitled';
        $('pvSummary').textContent = summary.value.trim();
        $('pvSummary').hidden = !summary.value.trim();
        const c = $('docCover').value;
        $('pvCover').hidden = !c;
        if (c) $('pvCover').querySelector('img').src = c;
        const md = body.value || '';
        if (window.marked && window.DOMPurify) $('pvBody').innerHTML = DOMPurify.sanitize(marked.parse(md));
        else $('pvBody').textContent = md;
        // Same as the reader: a first heading that repeats the title is not shown twice.
        const first = $('pvBody').firstElementChild;
        if (first && first.tagName === 'H1' && first.textContent.trim() === title.value.trim()) first.remove();
        window.DocFold?.init($('pvBody'));
    }
    function mode(isPreview) {
        $('docWrite').hidden = isPreview;
        $('docPreview').hidden = !isPreview;
        $('docModeEdit').classList.toggle('is-on', !isPreview);
        $('docModePreview').classList.toggle('is-on', isPreview);
        $('docModeEdit').setAttribute('aria-pressed', String(!isPreview));
        $('docModePreview').setAttribute('aria-pressed', String(isPreview));
        if (isPreview) preview();
    }
    $('docModeEdit').addEventListener('click', () => mode(false));
    $('docModePreview').addEventListener('click', () => mode(true));

    // ── Images ──
    async function upload(file) {
        const fd = new FormData();
        fd.append('image', file, file.name || 'pasted.png');
        const resp = await fetch('/api/documents/upload-image', { method: 'POST', body: fd });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.success) throw new Error(data.error || 'Upload failed');
        return data;
    }
    async function addImages(files, end) {
        for (const f of files) {
            if (!f.type.startsWith('image/')) continue;
            setStatus('Uploading image…');
            try {
                const d = await upload(f);
                (end ? atEnd : insertBlock)(d.markdown);
                setStatus('Image added');
            } catch (err) { setStatus(err.message, true); }
        }
    }
    $('docImageFile').addEventListener('change', (e) => { addImages([...e.target.files], true); e.target.value = ''; });
    body.addEventListener('paste', (e) => {
        const files = [...(e.clipboardData?.files || [])];
        if (files.some((f) => f.type.startsWith('image/'))) { e.preventDefault(); addImages(files); }
    });
    body.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
    body.addEventListener('drop', (e) => {
        const files = [...(e.dataTransfer?.files || [])];
        if (files.length) { e.preventDefault(); addImages(files); }
    });

    const cover = $('docCover'), thumb = $('docCoverThumb'), coverRemove = $('docCoverRemove');
    function showCover(url) {
        cover.value = url || '';
        thumb.innerHTML = '';
        if (url) { const img = document.createElement('img'); img.src = url; img.alt = ''; thumb.appendChild(img); }
        thumb.hidden = !url;
        coverRemove.hidden = !url;
        $('docCoverPick').textContent = url ? 'Replace' : 'Choose image';
        touch();
    }
    $('docCoverFile').addEventListener('change', async (e) => {
        const f = e.target.files[0];
        if (!f) return;
        setStatus('Uploading cover…');
        try { showCover((await upload(f)).image_url); setStatus('Cover added'); } catch (err) { setStatus(err.message, true); }
        e.target.value = '';
    });
    coverRemove.addEventListener('click', () => showCover(''));
    $('docCategory').addEventListener('change', touch);
    $('docPinned').addEventListener('change', touch);

    // ── Save ──
    async function save(draft) {
        if (!title.value.trim()) { setStatus('Give the document a title', true); mode(false); title.focus(); return; }
        setStatus('Saving…');
        $('docSaveDraft').disabled = $('docPublish').disabled = true;
        try {
            const resp = await fetch('/api/documents/save', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    filename, draft,
                    title: title.value.trim(), summary: summary.value.trim(), content: body.value,
                    category: $('docCategory').value, cover: cover.value, pinned: $('docPinned').checked,
                }),
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || !data.success) throw new Error(data.error || `Save failed (${resp.status})`);
            dirty = false;
            filename = data.filename;
            if (draft) {
                setStatus('Draft saved ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
                if (!wrap.dataset.filename) history.replaceState(null, '', `/documents/${encodeURIComponent(filename)}/edit`);
                wrap.dataset.filename = filename;
            } else {
                location.href = data.url;
            }
        } catch (err) {
            setStatus(err.message, true);
        } finally {
            $('docSaveDraft').disabled = $('docPublish').disabled = false;
        }
    }
    $('docSaveDraft').addEventListener('click', () => save(true));
    $('docSaveMini').addEventListener('click', () => save(true));
    $('docPublish').addEventListener('click', () => save(false));
    document.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); save(true); }
    });
    window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
})();

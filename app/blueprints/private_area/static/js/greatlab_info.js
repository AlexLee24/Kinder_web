/* Moved out of templates/greatlab_info.html (was inline). */
let isEditing = false;
let originalData = [];
let linkData = [];

function escapeHtml(value) { return KW.esc(value); }

// Only allow http(s) and same-site relative/anchor URLs; anything else becomes '#'.
function safeUrl(value) {
    const url = String(value == null ? '' : value).trim();
    if (/^https?:\/\//i.test(url)) return url;
    if (url.startsWith('#') || (url.startsWith('/') && !url.startsWith('//'))) return url;
    return '#';
}

// Fetch data on load
async function fetchLinks() {
    try {
        const res = await fetch('/api/greatlab_links');
        const result = await res.json();
        if (result.success && result.data) {
            linkData = JSON.parse(JSON.stringify(result.data));
            originalData = JSON.parse(JSON.stringify(result.data));
            renderLayout();
        } else {
            console.error('Failed to load layout data.');
        }
    } catch (err) {
        console.error(err);
    }
}

function renderLayout() {
    const container = document.getElementById('links-container');
    container.innerHTML = '';

    linkData.forEach((section, sIndex) => {
        const secDiv = document.createElement('div');
        secDiv.className = 'info-section';

        // Section Title
        let titleHtml = '';
        if (isEditing) {
            titleHtml = `
                <div class="info-section-title" style="display:flex;">
                    <input class="edit-input" type="text" value="${escapeHtml(section.title)}" onchange="updateSection(${sIndex}, this.value)" style="flex:1;">
                    <button class="delete-btn delete-section-btn" onclick="deleteSection(${sIndex})" title="Delete Section">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6L18 20a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                    </button>
                </div>
            `;
        } else {
            titleHtml = `
                <div class="info-section-title">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/><path d="M11 8v6M8 11h6"/></svg>
                    ${escapeHtml(section.title)}
                </div>
            `;
        }
        secDiv.innerHTML = titleHtml;

        // Grid
        const gridDiv = document.createElement('div');
        gridDiv.className = 'info-card-grid kw-list';

        (section.cards || []).forEach((card, cIndex) => {
            const cardDiv = document.createElement('div');
            cardDiv.className = 'info-card';

            if (isEditing) {
                cardDiv.innerHTML = `
                    <div class="info-card-header" style="display:flex;">
                        <input class="edit-input" type="text" value="${escapeHtml(card.title)}" onchange="updateCard(${sIndex}, ${cIndex}, this.value)" style="flex:1;">
                        <button class="delete-btn" onclick="deleteCard(${sIndex}, ${cIndex})" title="Delete Card">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                        </button>
                    </div>
                `;
            } else {
                cardDiv.innerHTML = `<div class="info-card-header">${escapeHtml(card.title)}</div>`;
            }

            const ul = document.createElement('ul');
            ul.className = 'info-link-list';

            (card.links || []).forEach((link, lIndex) => {
                const li = document.createElement('li');

                if (isEditing) {
                    li.innerHTML = `
                        <div style="display:flex; flex-direction:column; gap:4px; padding-bottom:8px;">
                            <div style="display:flex; gap:4px;">
                                <input class="edit-input" type="text" placeholder="Title" value="${escapeHtml(link.title)}" onchange="updateLink(${sIndex}, ${cIndex}, ${lIndex}, 'title', this.value)" style="flex:1;">
                                <button class="delete-btn" onclick="deleteLink(${sIndex}, ${cIndex}, ${lIndex})" style="color:#ff5555; background:none; border:none; cursor:pointer;" title="Delete Link">X</button>
                            </div>
                            <input class="edit-input" type="text" placeholder="URL" value="${escapeHtml(link.url)}" onchange="updateLink(${sIndex}, ${cIndex}, ${lIndex}, 'url', this.value)">
                            <input class="edit-input" type="text" placeholder="Description (Optional)" value="${escapeHtml(link.desc)}" onchange="updateLink(${sIndex}, ${cIndex}, ${lIndex}, 'desc', this.value)">
                        </div>
                    `;
                } else {
                    li.innerHTML = `
                        <a href="${escapeHtml(safeUrl(link.url))}" target="_blank" rel="noopener noreferrer">
                            <svg class="link-arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
                            <div>
                                ${escapeHtml(link.title)}
                                ${link.desc ? `<div class="info-link-desc">${escapeHtml(link.desc)}</div>` : ''}
                            </div>
                        </a>
                    `;
                }
                ul.appendChild(li);
            });

            // Add Link button
            if (isEditing) {
                const addBtn = document.createElement('button');
                addBtn.className = 'add-action-btn';
                addBtn.innerHTML = `+ Add Link`;
                addBtn.onclick = () => addLink(sIndex, cIndex);
                ul.appendChild(addBtn);
            }

            cardDiv.appendChild(ul);
            gridDiv.appendChild(cardDiv);
        });

        // Add Card button
        if (isEditing) {
            const addCardDiv = document.createElement('div');
            addCardDiv.className = 'info-card';
            addCardDiv.style.background = 'transparent';
            addCardDiv.style.border = '1px dashed rgba(255,255,255,0.2)';
            addCardDiv.style.display = 'flex';
            addCardDiv.style.alignItems = 'center';
            addCardDiv.style.justifyContent = 'center';

            const addCardBtn = document.createElement('button');
            addCardBtn.className = 'add-action-btn add-card-btn';
            addCardBtn.innerHTML = `+ Add Card Block`;
            addCardBtn.style.marginTop = '0';
            addCardBtn.onclick = () => addCard(sIndex);

            addCardDiv.appendChild(addCardBtn);
            gridDiv.appendChild(addCardDiv);
        }

        secDiv.appendChild(gridDiv);
        container.appendChild(secDiv);
    });
}

// --- Edit Mode Core ---
function toggleEditMode() {
    isEditing = true;
    document.body.classList.add('is-editing');
    renderLayout();
}

function cancelEditMode() {
    isEditing = false;
    document.body.classList.remove('is-editing');
    linkData = JSON.parse(JSON.stringify(originalData));
    renderLayout();
}

async function saveLayout() {
    const btn = document.querySelector('.save-btn');
    const originalText = btn.innerHTML;
    btn.innerHTML = 'Saving...';

    try {
        const res = await fetch('/api/greatlab_links', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ data: linkData })
        });
        const result = await res.json();

        if (result.success) {
            isEditing = false;
            document.body.classList.remove('is-editing');
            originalData = JSON.parse(JSON.stringify(linkData));
            renderLayout();
        } else {
            alert('Error saving data: ' + (result.error || 'Unknown error'));
        }
    } catch (err) {
        console.error(err);
        alert('Error saving layout.');
    } finally {
        btn.innerHTML = originalText;
    }
}

// --- Data Mutations ---
function addSection() {
    linkData.push({ title: "New Section", cards: [] });
    renderLayout();
}
function updateSection(sIndex, val) {
    linkData[sIndex].title = val;
}
function deleteSection(sIndex) {
    if(confirm("Delete this entire section?")) {
        linkData.splice(sIndex, 1);
        renderLayout();
    }
}

function addCard(sIndex) {
    linkData[sIndex].cards.push({ title: "New Card Block", links: [] });
    renderLayout();
}
function updateCard(sIndex, cIndex, val) {
    linkData[sIndex].cards[cIndex].title = val;
}
function deleteCard(sIndex, cIndex) {
    if(confirm("Delete this card block?")) {
        linkData[sIndex].cards.splice(cIndex, 1);
        renderLayout();
    }
}

function addLink(sIndex, cIndex) {
    linkData[sIndex].cards[cIndex].links.push({ title: "New Link", url: "#", desc: "" });
    renderLayout();
}
function updateLink(sIndex, cIndex, lIndex, field, val) {
    linkData[sIndex].cards[cIndex].links[lIndex][field] = val;
}
function deleteLink(sIndex, cIndex, lIndex) {
    linkData[sIndex].cards[cIndex].links.splice(lIndex, 1);
    renderLayout();
}

// Init
document.addEventListener('DOMContentLoaded', fetchLinks);


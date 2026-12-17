/* Moved out of templates/mount_torque.html (was inline). */
// Language Dictionary
const ICONS = {
    warning: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>',
    info: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>',
    success: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>',
    x: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>'
};

const translations = {
    en: {
        title: "Harmonic physics",
        'preset.custom': "Custom",
        'section.mount': "Mount geometry",
        'section.ota': "Optical tubes (OTA)",
        'section.cw': "Counterweights",
        'label.l1': "L1 (axis to saddle)",
        'label.torque': "Max motor torque",
        'label.shaftLen': "Shaft length",
        'label.shaftWt': "Shaft weight",
        'label.raRotation': "RA rotation:",
        'btn.addTelescope': "+ Add telescope",
        'btn.addCW': "+ Add counterweight",
        'btn.resetView': "Reset view",
        'btn.controls': "Controls",
        'chart.title': "Torque vs RA angle",
        'stats.torque': "Torque dynamics",
        'stats.instant': "Instant load:",
        'stats.peak': "Peak (Horizontal):",
        'stats.peakPct': "Peak load %:",
        'stats.cm': "Center of mass (CM)",
        'stats.cmOffset': "CM Offset (Radius):",
        'stats.inertia': "Inertia total:",
        'stats.weight': "Weight limits",
        'stats.otaPayload': "OTA Payload:",
        'stats.sysTotal': "System total:",
        'item.mass': "Mass (kg)",
        'item.pos': "Pos (cm)",
        'item.diam': "Diam (mm)",
        'item.weight': "Weight (kg)",
        'item.height': "Height (cm)",
        'item.telescope': "Telescope",
        'status.normal': "Normal",
        'status.optimal': "Optimal",
        'status.overload': "Overload",
        'status.tooHeavy': "Too heavy",
        'status.tooLight': "Too light",
        'status.heavyLoad': "Heavy load",
        'btn.showControls': "Show controls",
        'btn.hideControls': "Hide controls",
        'advice.otaOverload': ICONS.warning + " OTA Payload ({ota}kg) exceeds limit ({limit}kg)! Remove {diff}kg from telescope setup.",
        'advice.sysOverload': ICONS.warning + " System total ({total}kg) exceeds structural limit ({limit}kg)! Reduce overall weight by {diff}kg.",
        'advice.danger': ICONS.warning + " DANGER: Torque exceeds motor limit. Reduce payload or re-balance immediately.",
        'advice.cmOffset': ICONS.warning + " CM is {cm}cm off-axis. This causes variable torque (0 to {torque} Nm) during tracking. \nSuggest: Adjust CW to center CM.",
        'advice.tooHeavy': ICONS.warning + " Load at {pct}% is too heavy! Consider removing {diff}kg of counterweight.",
        'advice.otaHigh': ICONS.warning + " OTA Payload at {pct}% of limit. Consider lighter equipment.",
        'advice.sysHigh': ICONS.warning + " System total at {pct}% of structural limit. Mind the weight.",
        'advice.tooLight': ICONS.info + " Load at {pct}% is very light. Consider adding {diff}kg more counterweight for stability.",
        'advice.tooBalanced': ICONS.warning + " Too balanced! Harmonic drives need some load imbalance to function optimally. Consider reducing counterweight.",
        'advice.cmOk': ICONS.info + " CM is off-axis, but load is acceptable for harmonic tracking.",
        'advice.optimal': ICONS.success + " System optimized for harmonic drive operation. Load distribution suitable for precision tracking."
    },
    'zh-TW': {
        title: "諧波分析儀",
        'preset.custom': "自訂",
        'section.mount': "赤道儀幾何",
        'section.ota': "光學鏡筒 (OTA)",
        'section.cw': "配重",
        'label.l1': "L1 (軸心到鳩尾槽)",
        'label.torque': "最大馬達扭矩",
        'label.shaftLen': "重錘桿長度",
        'label.shaftWt': "重錘桿重量",
        'label.raRotation': "RA 旋轉角度:",
        'btn.addTelescope': "+ 新增望遠鏡",
        'btn.addCW': "+ 新增配重",
        'btn.resetView': "⟲ 重設視角",
        'btn.controls': "控制面板",
        'chart.title': "扭矩 vs RA 角度",
        'stats.torque': "扭矩動態",
        'stats.instant': "瞬時負載:",
        'stats.peak': "峰值 (水平):",
        'stats.peakPct': "峰值負載 %:",
        'stats.cm': "質心 (CM)",
        'stats.cmOffset': "質心偏移 (半徑):",
        'stats.inertia': "總慣性矩:",
        'stats.weight': "重量限制",
        'stats.otaPayload': "OTA 負載:",
        'stats.sysTotal': "系統總重:",
        'item.mass': "質量 (kg)",
        'item.pos': "位置 (cm)",
        'item.diam': "口徑 (mm)",
        'item.weight': "重量 (kg)",
        'item.height': "高度 (cm)",
        'item.telescope': "望遠鏡",
        'status.normal': "正常",
        'status.optimal': "最佳",
        'status.overload': "超載",
        'status.tooHeavy': "過重",
        'status.tooLight': "過輕",
        'status.heavyLoad': "重負載",
        'btn.showControls': "顯示控制",
        'btn.hideControls': "隱藏控制",
        'advice.otaOverload': ICONS.warning + " OTA 負載 ({ota}kg) 超過限制 ({limit}kg)！請減少 {diff}kg 的望遠鏡設備。",
        'advice.sysOverload': ICONS.warning + " 系統總重 ({total}kg) 超過結構限制 ({limit}kg)！請減少 {diff}kg 的總重量。",
        'advice.danger': ICONS.warning + " 危險：扭矩超過馬達限制。請立即減少負載或重新平衡。",
        'advice.cmOffset': ICONS.warning + " 質心偏移 {cm}cm。這會導致追蹤時扭矩變化 (0 到 {torque} Nm)。\n建議：調整配重使質心居中。",
        'advice.tooHeavy': ICONS.warning + " 負載達 {pct}%，過重！建議減少 {diff}kg 配重。",
        'advice.otaHigh': ICONS.warning + " OTA 負載達限制的 {pct}%。建議使用較輕的設備。",
        'advice.sysHigh': ICONS.warning + " 系統總重達結構限制的 {pct}%。請注意重量。",
        'advice.tooLight': ICONS.info + " 負載僅 {pct}%，非常輕。建議增加 {diff}kg 配重以提高穩定性。",
        'advice.tooBalanced': ICONS.warning + " 太平衡了！諧波赤道儀需要一些負載不平衡才能最佳運作。建議減少配重。",
        'advice.cmOk': ICONS.info + " 質心偏移，但負載在諧波追蹤可接受範圍內。",
        'advice.optimal': ICONS.success + " 系統已針對諧波赤道儀優化。負載分配適合精密追蹤。"
    }
};

// Current language
let currentLang = 'en';

// Language functions
function detectSystemLanguage() {
    const browserLang = navigator.language || navigator.languages?.[0] || 'en';
    return browserLang.startsWith('zh') ? 'zh-TW' : 'en';
}

function updateLanguage(lang) {
    currentLang = lang;
    document.getElementById('langSelect').value = lang;

    // Update all elements with data-lang attributes
    document.querySelectorAll('[data-lang]').forEach(el => {
        const key = el.getAttribute('data-lang');
        if (translations[lang] && translations[lang][key]) {
            const text = translations[lang][key];

            if (el.tagName === 'OPTION') {
                el.textContent = text;
            } else if (el.tagName === 'LABEL') {
                // For labels with .val-disp, only update the text node before it
                const valSpan = el.querySelector('.val-disp');
                if (valSpan) {
                    // Find and update only the text node, preserve the span element
                    const nodes = el.childNodes;
                    for (let i = 0; i < nodes.length; i++) {
                        if (nodes[i].nodeType === Node.TEXT_NODE) {
                            nodes[i].textContent = text + ' ';
                            break;
                        }
                    }
                } else {
                    el.textContent = text;
                }
            } else if (el.tagName === 'SPAN' || el.tagName === 'BUTTON' || el.tagName === 'DIV') {
                // For span, button, div - check if it has child elements
                if (el.children.length === 0) {
                    el.textContent = text;
                } else {
                    // Has children, only update text node
                    const firstChild = el.firstChild;
                    if (firstChild && firstChild.nodeType === Node.TEXT_NODE) {
                        firstChild.textContent = text;
                    }
                }
            } else if (el.tagName === 'H3' || el.tagName === 'H2') {
                // For headings, preserve version span if exists
                const versionSpan = el.querySelector('span');
                if (versionSpan && versionSpan.style.fontSize) {
                    el.innerHTML = text + ' ' + versionSpan.outerHTML;
                } else {
                    el.textContent = text;
                }
            }
        }
    });

    // Update dynamic content
    renderCW();
    renderOTA();
    localStorage.setItem('harmonicAnalyzerLang', lang);
}

const canvas = document.getElementById('simCanvas');
const ctx = canvas.getContext('2d');

let view = { scale: 1.3, x: 0, y: 40, isDragging: false, lx: 0, ly: 0 };

// Defaults
let cwList = [{ id: 1, weight: 5, height: 4, pos: 15 }];
let otaList = [{ id: 1, label: 'A', aperture: 10, weight: 8, offset: 2 }];
let cwId = 2, otaId = 2;
let physics = {};

// Elements
const els = {
    mountH: document.getElementById('mountH'),
    maxTorque: document.getElementById('maxTorque'),
    shaftLen: document.getElementById('shaftLen'),
    shaftW: document.getElementById('shaftW'),
    raRot: document.getElementById('raRotation'),
    useShaft: document.getElementById('useShaft'),
    cwSection: document.getElementById('cwSection'),
    cwList: document.getElementById('cwList'),
    otaList: document.getElementById('otaList'),
    preset: document.getElementById('presetSelect')
};

const ui = {
    l1: document.getElementById('v_l1'),
    tmax: document.getElementById('v_tmax'),
    sl: document.getElementById('v_sl'),
    sw: document.getElementById('v_sw'),
    t_inst: document.getElementById('t_inst'),
    t_net: document.getElementById('t_net'),
    load_pct: document.getElementById('load_pct'),
    cm_rad: document.getElementById('cm_rad'),
    i_total: document.getElementById('i_total'),
    st_t: document.getElementById('statusT'),
    st_ota: document.getElementById('statusOTA'),
    st_sys: document.getElementById('statusSys'),
    ota_weight: document.getElementById('ota_weight'),
    ota_limit: document.getElementById('ota_limit'),
    sys_weight: document.getElementById('sys_weight'),
    sys_limit: document.getElementById('sys_limit'),
    advice: document.getElementById('advice'),
    rot_val: document.getElementById('rot_val')
};

const presets = {
    // payloadKg = OTA負載上限, totalKg = payloadKg × 1.4 (諧波赤道儀不需全平衡)
    am5: { h: 9.5, t: 26, sl: 23, sw: 0.6, payloadKg: 20, totalKg: 28 }, 
    wd17: { h: 8.4, t: 38, sl: 25, sw: 0.8, payloadKg: 20, totalKg: 28 },
    wd20: { h: 9.0, t: 60, sl: 28, sw: 1.0, payloadKg: 30, totalKg: 42 },
    rst300: { h: 9.0, t: 85, sl: 30, sw: 1.2, payloadKg: 50, totalKg: 70 },
    nyx101: { h: 10.0, t: 60, sl: 28, sw: 1.0, payloadKg: 30, totalKg: 42 }
};

// --- Logic ---
function updateDisplayValues() {
    ui.l1.innerHTML = `${els.mountH.value} <span class="unit">cm</span>`;
    ui.tmax.innerHTML = `${els.maxTorque.value} <span class="unit">Nm</span>`;
    ui.sl.innerHTML = `${els.shaftLen.value} <span class="unit">cm</span>`;
    ui.sw.innerHTML = `${els.shaftW.value} <span class="unit">kg</span>`;
    ui.rot_val.innerText = `${els.raRot.value}°`;
}

els.preset.addEventListener('change', (e) => {
    const p = presets[e.target.value];
    if(p) {
        els.mountH.value = p.h; els.maxTorque.value = p.t;
        els.shaftLen.value = p.sl; els.shaftW.value = p.sw;
        // 保留現有OTA設定，不重置
        els.useShaft.checked = true; update();
    }
});

[els.mountH, els.maxTorque, els.shaftLen, els.shaftW, els.raRot].forEach(el => {
    el.addEventListener('input', update);
    // 阻止滑桿觸控事件冒泡，修復觸控裝置滑動問題
    el.addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
    el.addEventListener('touchmove', e => e.stopPropagation(), { passive: true });
});
els.useShaft.addEventListener('change', update);

// 監聽動態新增的滑桿
function bindSliderTouch(container) {
    container.addEventListener('touchstart', e => {
        if(e.target.type === 'range') e.stopPropagation();
    }, { passive: true });
    container.addEventListener('touchmove', e => {
        if(e.target.type === 'range') e.stopPropagation();
    }, { passive: true });
}
bindSliderTouch(els.cwList);
bindSliderTouch(els.otaList);

// List Managers
function renderCW() {
    const noCWText = currentLang === 'zh-TW' ? '無配重' : 'No CWs';
    els.cwList.innerHTML = cwList.length ? '' : `<div style="text-align:center; color:#555; font-size:0.7rem;">${noCWText}</div>`;
    const maxLen = parseFloat(els.shaftLen.value);
    cwList.forEach(c => {
        const massLabel = translations[currentLang]['item.mass'];
        const posLabel = translations[currentLang]['item.pos'];
        const div = document.createElement('div'); div.className = 'item-box cw-box';
        div.innerHTML = `
            <button class="item-remove" onclick="delCW(${c.id})">${ICONS.x}</button>
            <div class="item-row">
                <div class="item-col"><span class="item-label">${massLabel}</span><input type="range" min="0.5" max="20" step="0.5" value="${c.weight}" oninput="updCW(${c.id}, 'weight', this.value, this)"></div>
                <div class="item-col" style="text-align:right;"><span style="font-family:monospace; color:#fff;">${c.weight} <span class="unit">kg</span></span></div>
            </div>
            <div class="item-row">
                <div class="item-col"><span class="item-label">${posLabel}</span><input type="range" min="2" max="${maxLen}" step="0.5" value="${c.pos}" oninput="updCW(${c.id}, 'pos', this.value, this)"></div>
                <div class="item-col" style="text-align:right;"><span style="font-family:monospace; color:#fff;">${c.pos} <span class="unit">cm</span></span></div>
            </div>`;
        els.cwList.appendChild(div);
    });
}
function renderOTA() {
    const noOTAText = currentLang === 'zh-TW' ? '無望遠鏡' : 'No Telescopes';
    els.otaList.innerHTML = otaList.length ? '' : `<div style="text-align:center; color:#555; font-size:0.7rem;">${noOTAText}</div>`;
    otaList.forEach(o => {
        const clamped = Math.min(Math.max(o.offset, 0), 30);
        const postPx = Math.round((clamped / 30) * 20);
        const dotBottomPx = postPx + 8;
        const telescopeLabel = translations[currentLang]['item.telescope'];
        const diamLabel = translations[currentLang]['item.diam'];
        const weightLabel = translations[currentLang]['item.weight'];
        const heightLabel = translations[currentLang]['item.height'];
        const div = document.createElement('div'); div.className = 'item-box ota-box';
        div.innerHTML = `
            <button class="item-remove" onclick="delOTA(${o.id})">${ICONS.x}</button>
            <div style="color:var(--ota-color); font-weight:600; font-size:0.8rem; margin-bottom:4px;">${telescopeLabel} ${o.label}</div>
            <div class="item-row">
                <div class="item-col"><span class="item-label">${diamLabel}</span><input type="range" min="50" max="400" step="5" value="${o.aperture * 10}" oninput="updOTA(${o.id}, 'aperture', this.value/10, this)"></div>
                <div class="item-col" style="text-align:right; font-family:monospace;">${(o.aperture*10).toFixed(0)} <span class="unit">mm</span></div>
            </div>
            <div class="item-row">
                <div class="item-col"><span class="item-label">${weightLabel}</span><input type="range" min="0.5" max="50" step="0.5" value="${o.weight}" oninput="updOTA(${o.id}, 'weight', this.value, this)"></div>
                <div class="item-col" style="text-align:right; font-family:monospace;">${o.weight} <span class="unit">kg</span></div>
            </div>
            <div class="item-row">
                <div class="item-col"><span class="item-label">${heightLabel}</span><input type="range" min="0" max="30" step="0.5" value="${o.offset}" oninput="updOTA(${o.id}, 'offset', this.value, this)"></div>
                <div class="item-col ota-height-right">
                    <span class="ota-height-val">${o.offset} <span class="unit">cm</span></span>
                    <div class="ota-height-mini" aria-hidden="true">
                        <div class="ota-height-base"></div>
                        <div class="ota-height-post" style="height:${postPx}px"></div>
                        <div class="ota-height-dot" style="bottom:${dotBottomPx}px"></div>
                    </div>
                </div>
            </div>`;
        els.otaList.appendChild(div);
    });
}

window.addCW = () => { cwList.push({id:cwId++, weight:2.5, height:3, pos:10}); renderCW(); update(); };
window.delCW = (id) => { cwList=cwList.filter(c=>c.id!==id); renderCW(); update(); };
window.updCW = (id,k,v,el) => { 
    const c=cwList.find(x=>x.id===id); 
    if(c){ 
        c[k]=parseFloat(v); 
        // 只更新顯示值，不重新渲染列表
        const box = el.closest('.item-box');
        if(box) {
            const displays = box.querySelectorAll('.item-row');
            if(k==='weight' && displays[0]) displays[0].querySelector('[style*="text-align:right"]').innerHTML = `<span style="font-family:monospace; color:#fff;">${c.weight} <span class="unit">kg</span></span>`;
            if(k==='pos' && displays[1]) displays[1].querySelector('[style*="text-align:right"]').innerHTML = `<span style="font-family:monospace; color:#fff;">${c.pos} <span class="unit">cm</span></span>`;
        }
        update(); 
    }
};

window.addOTA = () => { otaList.push({id:otaId++, label:String.fromCharCode(65+otaList.length), aperture:8, weight:3, offset:2}); renderOTA(); update(); };
window.delOTA = (id) => { otaList=otaList.filter(o=>o.id!==id); otaList.forEach((o,i)=>o.label=String.fromCharCode(65+i)); renderOTA(); update(); };
window.updOTA = (id,k,v,el) => { 
    const o=otaList.find(x=>x.id===id); 
    if(o){ 
        o[k]=parseFloat(v); 
        // 只更新顯示值，不重新渲染列表
        const box = el.closest('.item-box');
        if(box) {
            const displays = box.querySelectorAll('.item-row');
            if(k==='aperture' && displays[0]) displays[0].querySelector('[style*="text-align:right"]').innerHTML = `${(o.aperture*10).toFixed(0)} <span class="unit">mm</span>`;
            if(k==='weight' && displays[1]) displays[1].querySelector('[style*="text-align:right"]').innerHTML = `${o.weight} <span class="unit">kg</span>`;
            if(k==='offset' && displays[2]) {
                const right = displays[2].querySelector('.ota-height-right');
                if(right) {
                    const valEl = right.querySelector('.ota-height-val');
                    if(valEl) valEl.innerHTML = `${o.offset} <span class="unit">cm</span>`;
                    const postEl = right.querySelector('.ota-height-post');
                    const dotEl = right.querySelector('.ota-height-dot');
                    const clamped = Math.min(Math.max(o.offset, 0), 30);
                    const postPx = Math.round((clamped / 30) * 20);
                    const dotBottomPx = postPx + 8;
                    if(postEl) postEl.style.height = `${postPx}px`;
                    if(dotEl) dotEl.style.bottom = `${dotBottomPx}px`;
                }
            }
        }
        update(); 
    }
};

document.getElementById('addCwBtn').onclick = window.addCW;
document.getElementById('addOtaBtn').onclick = window.addOTA;

// --- Physics ---
function update() {
    updateDisplayValues();
    const g = 9.81;
    const hasShaft = els.useShaft.checked;
    els.cwSection.style.display = hasShaft ? 'block' : 'none';
    const rotDeg = parseFloat(els.raRot.value);
    const rotRad = rotDeg * Math.PI / 180;

    const l1 = parseFloat(els.mountH.value) / 100;

    // 1. OTAs (Negative Y)
    let m_ota = 0, moment_ota = 0, inertia_ota = 0;
    let visualOTAs = otaList.map(o => {
        const r = l1 + (o.offset + o.aperture/2)/100;
        m_ota += o.weight;
        moment_ota += o.weight * (-r); // Up
        inertia_ota += o.weight * (r*r);
        return {...o, r};
    });

    // 2. CWs (Positive Y)
    let m_cw = 0, moment_cw = 0, inertia_cw = 0;
    if (hasShaft) {
        const sw = parseFloat(els.shaftW.value);
        const sl = parseFloat(els.shaftLen.value) / 100;
        m_cw += sw;
        moment_cw += sw * (sl/2);
        inertia_cw += (1/3)*sw*(sl*sl); // Shaft inertia
        cwList.forEach(c => {
            const r = c.pos / 100;
            m_cw += c.weight;
            moment_cw += c.weight * r;
            inertia_cw += c.weight * (r*r);
        });
    }

    // 3. Totals
    const mass_total = m_ota + m_cw;
    const moment_net = moment_ota + moment_cw; // Standard static moment at horizontal
    const cm_y = mass_total > 0 ? moment_net / mass_total : 0; // CM offset from axis
    const inertia_total = inertia_ota + inertia_cw;

    // Torque calc
    // Peak Torque (Static Horizontal) = Net Moment * g
    // Note: moment_net is kg*m. Torque = kg*m * m/s^2 = N*m
    // Actually moment_net calculation above is essentially Sum(m*r). 
    // So Peak Torque = moment_net * g.
    // Since moment_ota is negative (up), moment_cw is positive (down).
    // If |OTA| > |CW|, result is negative (Top heavy).
    const torque_peak = Math.abs(moment_net * g);

    // Instantaneous Torque = Peak * sin(theta)
    // At 0 deg (upright), torque load on motor is 0 (balanced by structure).
    // At 90 deg, torque is max.
    const torque_inst = torque_peak * Math.sin(rotRad);

    // Display
    ui.t_net.innerText = torque_peak.toFixed(1);
    ui.t_inst.innerText = Math.abs(torque_inst).toFixed(1);
    ui.i_total.innerText = inertia_total.toFixed(2);

    // CM Radius (Absolute distance from center)
    // In this 1D analysis (along the bar), CM Y is the radius.
    ui.cm_rad.innerText = Math.abs(cm_y * 100).toFixed(1);

    // Logic
    const maxT = parseFloat(els.maxTorque.value);
    const pct = (torque_peak / maxT) * 100;
    ui.load_pct.innerText = pct.toFixed(0) + "%";

    // Get current preset limits
    const currentPreset = presets[els.preset.value] || { payloadKg: 15, totalKg: 30 };
    const payloadLimit = currentPreset.payloadKg || 15;
    const totalLimit = currentPreset.totalKg || 30;

    // Weight checks
    const otaPayloadPct = (m_ota / payloadLimit) * 100;
    const sysTotalPct = (mass_total / totalLimit) * 100;

    ui.ota_weight.innerText = m_ota.toFixed(1);
    ui.ota_limit.innerText = payloadLimit;
    ui.sys_weight.innerText = mass_total.toFixed(1);
    ui.sys_limit.innerText = totalLimit;

    // OTA Payload status
    ui.st_ota.className = "badge";
    if(otaPayloadPct > 100) { ui.st_ota.classList.add('bg-err'); ui.st_ota.innerText="Overload"; }
    else if(otaPayloadPct > 80) { ui.st_ota.classList.add('bg-warn'); ui.st_ota.innerText=`${otaPayloadPct.toFixed(0)}%`; }
    else { ui.st_ota.classList.add('bg-ok'); ui.st_ota.innerText=`${otaPayloadPct.toFixed(0)}%`; }

    // System Total status
    ui.st_sys.className = "badge";
    if(sysTotalPct > 100) { ui.st_sys.classList.add('bg-err'); ui.st_sys.innerText="Overload"; }
    else if(sysTotalPct > 80) { ui.st_sys.classList.add('bg-warn'); ui.st_sys.innerText=`${sysTotalPct.toFixed(0)}%`; }
    else { ui.st_sys.classList.add('bg-ok'); ui.st_sys.innerText=`${sysTotalPct.toFixed(0)}%`; }

    // Advisor
    const cm_offset_cm = Math.abs(cm_y * 100);
    const isHeavy = torque_peak > 5.0; // 5Nm threshold
    const isOffset = cm_offset_cm > 8.0; // 8cm threshold for harmonic drives

    ui.st_t.className = "badge";
    if(pct > 100) { ui.st_t.classList.add('bg-err'); ui.st_t.innerText = translations[currentLang]['status.overload']; }
    else if(pct > 80) { ui.st_t.classList.add('bg-err'); ui.st_t.innerText = translations[currentLang]['status.tooHeavy']; }
    else if(pct < 10 && mass_total > 1) { ui.st_t.classList.add('bg-info'); ui.st_t.innerText = translations[currentLang]['status.tooLight']; }
    else if(pct > 70) { ui.st_t.classList.add('bg-warn'); ui.st_t.innerText = translations[currentLang]['status.heavyLoad']; }
    else { ui.st_t.classList.add('bg-ok'); ui.st_t.innerText = translations[currentLang]['status.optimal']; }

    let advice = "";
    const t = translations[currentLang];
    if(otaPayloadPct > 100) advice = t['advice.otaOverload'].replace('{ota}', m_ota.toFixed(1)).replace('{limit}', payloadLimit).replace('{diff}', (m_ota - payloadLimit).toFixed(1));
    else if(sysTotalPct > 100) advice = t['advice.sysOverload'].replace('{total}', mass_total.toFixed(1)).replace('{limit}', totalLimit).replace('{diff}', (mass_total - totalLimit).toFixed(1));
    else if (pct > 100) advice = t['advice.danger'];
    else if (isOffset && isHeavy) advice = t['advice.cmOffset'].replace('{cm}', cm_offset_cm.toFixed(1)).replace('{torque}', torque_peak.toFixed(1));
    else if (pct > 80) advice = t['advice.tooHeavy'].replace('{pct}', pct.toFixed(0)).replace('{diff}', ((torque_peak - maxT*0.6)/9.81).toFixed(1));
    else if(otaPayloadPct > 80) advice = t['advice.otaHigh'].replace('{pct}', otaPayloadPct.toFixed(0));
    else if(sysTotalPct > 80) advice = t['advice.sysHigh'].replace('{pct}', sysTotalPct.toFixed(0));
    else if (pct < 10 && mass_total > 1) advice = t['advice.tooLight'].replace('{pct}', pct.toFixed(0)).replace('{diff}', ((maxT*0.3 - torque_peak)/9.81).toFixed(1));
    else if (pct < 3 && mass_total > 3) advice = t['advice.tooBalanced'];
    else if (isOffset && !isHeavy) advice = t['advice.cmOk'];
    else advice = t['advice.optimal'];
    ui.advice.innerHTML = advice;

    // Store for chart
    physics = { visualOTAs, l1, cm_y, hasShaft, sl: hasShaft?parseFloat(els.shaftLen.value)/100:0, torque_peak, maxT, pct };
    draw();
    drawTorqueChart();
}

// --- Drawing ---
function draw() {
    ctx.clearRect(0,0,canvas.width,canvas.height);
    ctx.save();
    ctx.translate(canvas.width/2 + view.x, canvas.height/2 + view.y);
    ctx.scale(view.scale, view.scale);

    const rotRad = parseFloat(els.raRot.value) * Math.PI / 180;
    const px = 4; // px per cm scaling

    // CM Path (Circle)
    // Draw this BEFORE rotation so it stays static in background
    const cmR_px = Math.abs(physics.cm_y * 100 * px);
    if(cmR_px > 2) {
        ctx.beginPath(); ctx.arc(0,0, cmR_px, 0, Math.PI*2);
        ctx.strokeStyle = '#333'; ctx.setLineDash([5,5]); ctx.stroke(); ctx.setLineDash([]);
    }

    // Rotate World
    ctx.rotate(rotRad);

    // Mount
    ctx.fillStyle = '#333'; ctx.strokeStyle = '#555';
    ctx.fillRect(-20, -20, 40, 40); ctx.strokeRect(-20,-20,40,40);
    ctx.beginPath(); ctx.arc(0,0,4,0,Math.PI*2); ctx.fillStyle=getComputedStyle(document.documentElement).getPropertyValue('--accent'); ctx.fill();

    // Shaft
    if(physics.hasShaft) {
        const h = physics.sl * 100 * px;
        ctx.fillStyle='#888'; ctx.fillRect(-4, 20, 8, h);
        cwList.forEach(c => {
            const y = c.pos * px;
            const w = (5+c.weight)*px*0.7; const h_cw = c.height*px;
            ctx.fillStyle='#ffa726'; ctx.fillRect(-w/2, y-h_cw/2, w, h_cw);
        });
    }

    // Arm
    const armH = physics.l1 * px;
    ctx.fillStyle='#666'; ctx.fillRect(-6, -20-armH, 12, armH);
    ctx.fillStyle='#444'; ctx.fillRect(-40, -20-armH-8, 80, 8); // Saddle

    // Tangent Packing OTAs
    const groups = {};
    physics.visualOTAs.forEach(o => {
        const k = o.offset.toFixed(1);
        if(!groups[k]) groups[k]=[]; groups[k].push(o);
    });

    Object.values(groups).forEach(g => {
        g.sort((a,b)=>a.id-b.id);
        const totalW = g.reduce((s,o)=>s + o.aperture*px, 0);
        let cx = -totalW/2;
        g.forEach(o => {
            const r = (o.aperture/2)*px;
            const saddleTop = -20 - armH - 8; // 鳩尾槽頂部 Y 座標
            const riserH = o.offset * px; // 墊高高度
            const cy = saddleTop - riserH - r; // 望遠鏡中心 Y
            cx += o.aperture*px/2; // center of this one

            // Riser (墊高塊 - 連接鳩尾槽和望遠鏡)
            if(o.offset > 0) {
                ctx.fillStyle='#555';
                ctx.fillRect(cx - r*0.4, saddleTop - riserH, r*0.8, riserH);
                ctx.strokeStyle='#666';
                ctx.strokeRect(cx - r*0.4, saddleTop - riserH, r*0.8, riserH);
            }

            // Tube
            const grad = ctx.createRadialGradient(cx, cy, r*0.2, cx, cy, r);
            grad.addColorStop(0, '#7b1fa2'); grad.addColorStop(1, '#4a148c');
            ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI*2);
            ctx.fillStyle=grad; ctx.fill();
            ctx.strokeStyle='#ba68c8'; ctx.lineWidth=2; ctx.stroke();

            // Text
            ctx.save(); ctx.translate(cx, cy); ctx.rotate(-rotRad); // Keep text level
            ctx.fillStyle='#fff'; ctx.font='bold 12px Arial'; ctx.textAlign='center';
            ctx.fillText(o.label, 0, 4);
            ctx.fillStyle='#ccc'; ctx.font='10px Arial';
            ctx.fillText(`Φ${o.aperture*10}`, 0, -r-5);
            ctx.restore();

            cx += o.aperture*px/2; // advance
        });
    });

    // CM Marker
    const cmY_px = physics.cm_y * 100 * px;
    ctx.translate(0, cmY_px);

    // Gravity Vector (Always Down relative to Screen)
    // We are currently rotated by rotRad. To draw down, we rotate back -rotRad.
    ctx.save();
    ctx.rotate(-rotRad);

    // Draw CM Cross
    ctx.beginPath(); ctx.strokeStyle='#ffeb3b'; ctx.lineWidth=2;
    ctx.moveTo(-6,0); ctx.lineTo(6,0); ctx.moveTo(0,-6); ctx.lineTo(0,6); ctx.stroke();

    // Draw G Arrow
    ctx.beginPath(); ctx.moveTo(0,0); ctx.lineTo(0, 40); 
    ctx.lineTo(-4, 34); ctx.moveTo(0, 40); ctx.lineTo(4, 34);
    ctx.strokeStyle='rgba(255, 235, 59, 0.7)'; ctx.stroke();
    ctx.fillStyle='#ffeb3b'; ctx.font='bold 14px Arial'; ctx.fillText('g', 8, 35);
    ctx.font='bold 12px Arial'; ctx.fillText('CM', 8, 0);

    ctx.restore();
    ctx.restore();
}

// Pointer Events
function getPt(e) { return e.touches?{x:e.touches[0].clientX,y:e.touches[0].clientY}:{x:e.clientX,y:e.clientY}; }
canvas.onmousedown = e => { view.isDragging=true; view.lx=e.clientX; view.ly=e.clientY; };

// Global drag release to prevent "stuck" state
const stopDrag = () => view.isDragging = false;
window.addEventListener('mouseup', stopDrag);
window.addEventListener('touchend', stopDrag);
window.addEventListener('touchcancel', stopDrag);

canvas.onmousemove = e => { if(view.isDragging){ view.x+=e.clientX-view.lx; view.y+=e.clientY-view.ly; view.lx=e.clientX; view.ly=e.clientY; requestAnimationFrame(draw); }};
canvas.ontouchstart = e => { 
    if(e.target !== canvas) return;
    view.isDragging=true; const p=getPt(e); view.lx=p.x; view.ly=p.y; 
};
canvas.ontouchend = () => view.isDragging=false;
canvas.ontouchmove = e => { 
    if(view.isDragging && e.target === canvas){ 
        const p=getPt(e); view.x+=p.x-view.lx; view.y+=p.y-view.ly; view.lx=p.x; view.ly=p.y; 
        e.preventDefault(); requestAnimationFrame(draw); 
    }
};
canvas.onwheel = e => { e.preventDefault(); view.scale = Math.min(Math.max(view.scale * Math.exp(e.deltaY * -0.001), 0.2), 5); requestAnimationFrame(draw); };
window.resetView = () => { view.scale = window.innerWidth<900?0.9:1.3; view.x=0; view.y=50; els.raRot.value=0; update(); };
window.onresize = () => { canvas.width=canvas.clientWidth; canvas.height=canvas.clientHeight; update(); };

// Vixen Counterweight Quick Add
window.addVixenCW = (weight) => { 
    cwList.push({id:cwId++, weight:weight, height: weight < 2 ? 2 : (weight < 4 ? 3 : 4), pos:12}); 
    renderCW(); 
    update(); 
};

// Torque Chart
const chartCanvas = document.getElementById('torqueChart');
const chartCtx = chartCanvas.getContext('2d');

function drawTorqueChart() {
    const dpr = window.devicePixelRatio || 1;
    const cssW = chartCanvas.offsetWidth;
    const cssH = chartCanvas.offsetHeight;
    chartCanvas.width = Math.max(1, Math.round(cssW * dpr));
    chartCanvas.height = Math.max(1, Math.round(cssH * dpr));
    chartCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cw = cssW, ch = cssH;
    const margin = { left: 35, right: 10, top: 10, bottom: 25 };
    const plotW = cw - margin.left - margin.right;
    const plotH = ch - margin.top - margin.bottom;

    chartCtx.clearRect(0, 0, cw, ch);

    const maxT = physics.maxT || 26;
    const peakT = physics.torque_peak || 0;
    const pct = physics.pct || 0;

    // Background zones
    // Too light zone (< 10%)
    chartCtx.fillStyle = 'rgba(41, 182, 246, 0.1)';
    const lightY = plotH * (1 - 0.1);
    chartCtx.fillRect(margin.left, margin.top + lightY, plotW, plotH - lightY);

    // Too heavy zone (> 80%)
    chartCtx.fillStyle = 'rgba(239, 83, 80, 0.15)';
    const heavyY = plotH * (1 - 0.8);
    chartCtx.fillRect(margin.left, margin.top, plotW, heavyY);

    // Optimal zone (10% - 80%)
    chartCtx.fillStyle = 'rgba(102, 187, 106, 0.08)';
    chartCtx.fillRect(margin.left, margin.top + heavyY, plotW, lightY - heavyY);

    // Grid
    chartCtx.strokeStyle = '#333';
    chartCtx.lineWidth = 0.5;
    for(let i = 0; i <= 4; i++) {
        const y = margin.top + (plotH / 4) * i;
        chartCtx.beginPath();
        chartCtx.moveTo(margin.left, y);
        chartCtx.lineTo(margin.left + plotW, y);
        chartCtx.stroke();
    }

    // Draw sine curve (torque = peak * sin(angle))
    chartCtx.beginPath();
    chartCtx.strokeStyle = '#00bcd4';
    chartCtx.lineWidth = 2;
    for(let deg = 0; deg <= 180; deg++) {
        const x = margin.left + (deg / 180) * plotW;
        const torqueRatio = Math.sin(deg * Math.PI / 180);
        const torquePct = (peakT * torqueRatio / maxT);
        const y = margin.top + plotH * (1 - Math.min(torquePct, 1.2));
        if(deg === 0) chartCtx.moveTo(x, y);
        else chartCtx.lineTo(x, y);
    }
    chartCtx.stroke();

    // Current position marker
    const currentDeg = Math.abs(parseFloat(els.raRot.value));
    const currentX = margin.left + (currentDeg / 180) * plotW;
    const currentTorqueRatio = Math.sin(currentDeg * Math.PI / 180);
    const currentPct = (peakT * currentTorqueRatio / maxT);
    const currentY = margin.top + plotH * (1 - Math.min(currentPct, 1.2));

    chartCtx.beginPath();
    chartCtx.arc(currentX, currentY, 4, 0, Math.PI * 2);
    chartCtx.fillStyle = '#ffeb3b';
    chartCtx.fill();
    chartCtx.strokeStyle = '#fff';
    chartCtx.lineWidth = 1;
    chartCtx.stroke();

    // Threshold lines
    // 80% line
    chartCtx.beginPath();
    chartCtx.strokeStyle = '#ef5350';
    chartCtx.lineWidth = 1;
    chartCtx.setLineDash([4, 4]);
    const y80 = margin.top + plotH * 0.2;
    chartCtx.moveTo(margin.left, y80);
    chartCtx.lineTo(margin.left + plotW, y80);
    chartCtx.stroke();

    // 10% line
    chartCtx.strokeStyle = '#29b6f6';
    const y10 = margin.top + plotH * 0.9;
    chartCtx.moveTo(margin.left, y10);
    chartCtx.lineTo(margin.left + plotW, y10);
    chartCtx.stroke();
    chartCtx.setLineDash([]);

    // Axes labels
    chartCtx.fillStyle = '#888';
    chartCtx.font = '9px Arial';
    chartCtx.textAlign = 'center';
    chartCtx.fillText('0°', margin.left, ch - 8);
    chartCtx.fillText('90°', margin.left + plotW/2, ch - 8);
    chartCtx.fillText('180°', margin.left + plotW, ch - 8);

    chartCtx.textAlign = 'right';
    chartCtx.fillText('0%', margin.left - 3, margin.top + plotH);
    chartCtx.fillText('100%', margin.left - 3, margin.top + 4);
    chartCtx.fillStyle = '#ef5350';
    chartCtx.fillText('80%', margin.left - 3, y80 + 3);
    chartCtx.fillStyle = '#29b6f6';
    chartCtx.fillText('10%', margin.left - 3, y10 + 3);

    // Peak label
    if(pct > 0) {
        chartCtx.fillStyle = '#00bcd4';
        chartCtx.textAlign = 'left';
        chartCtx.font = 'bold 9px Arial';
        chartCtx.fillText(`Peak: ${pct.toFixed(0)}%`, margin.left + plotW/2 + 10, margin.top + plotH * (1 - Math.min(pct/100, 1.2)) - 5);
    }
}

// Mobile controls collapse/expand
window.toggleControls = () => {
    document.body.classList.toggle('controls-collapsed');
    const btn = document.getElementById('toggleControlsLbl');
    const isCollapsed = document.body.classList.contains('controls-collapsed');
    if(btn) btn.textContent = translations[currentLang][isCollapsed ? 'btn.showControls' : 'btn.hideControls'];
    window.onresize();
};

// Initialize language
const savedLang = localStorage.getItem('harmonicAnalyzerLang') || detectSystemLanguage();
updateLanguage(savedLang);

// Language selector event
document.getElementById('langSelect').addEventListener('change', (e) => {
    updateLanguage(e.target.value);
});

renderCW(); renderOTA(); window.onresize();

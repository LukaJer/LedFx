// ---- Scene Designer (Layout-Scoped Multi-Virtual Composer) ----
const SD_COLORS = ['#f0a336', '#3ecf8e', '#38bdf8', '#f472b6', '#a78bfa', '#fb7185'];

let sdLayoutId = '';
let sdSceneId = '';
let sdTargetMode = 'virtuals'; // 'virtuals' | 'roles'
let sdSuppressAutoOpen = false;
let sdLastEditedVid = '';
let sdDraftVirtuals = {};
let sdPreservedVirtuals = {};
let sdLiveAuto = true;
let sdLiveSnapshot = null;
let sdPreviewRaf = 0;
let sdPushToken = 0;
const sdPushedVids = new Set();
let sdCloning = false;

const SD_FAV_KEY = 'ledfx_fav_effects';
const SD_RECENT_KEY = 'ledfx_recent_effects';
const SD_NOTES_KEY = 'ledfx_scene_notes';
const SD_NOTES_OPEN_KEY = 'ledfx_sd_notes_open_v2';
const SD_CAT_ORDER = ['Tube', 'Classic', 'BPM', '2D', 'Matrix', 'Atmospheric', 'Simple', 'Non-Reactive', 'Diagnostic'];

let localSceneNotes = {};
try{
  const savedNotes = JSON.parse(localStorage.getItem(SD_NOTES_KEY) || '{}');
  if(savedNotes && typeof savedNotes === 'object' && !Array.isArray(savedNotes)) localSceneNotes = savedNotes;
}catch(e){}

function getSceneNotes(sid){
  if(!sid) return '';
  const scNotes = scenesCache[sid]?.scene_notes;
  if(typeof scNotes === 'string') return scNotes;
  return typeof localSceneNotes[sid] === 'string' ? localSceneNotes[sid] : '';
}

function setLocalSceneNotes(sid, text){
  if(!sid) return;
  const val = String(text || '');
  if(val) localSceneNotes[sid] = val;
  else delete localSceneNotes[sid];
  try{ localStorage.setItem(SD_NOTES_KEY, JSON.stringify(localSceneNotes)); }catch(e){}
  if(scenesCache[sid] && typeof scenesCache[sid].scene_notes === 'string'){
    scenesCache[sid].scene_notes = val;
  }
}

function updateDesignerNotesPreview(){
  const prev = $('#sdNotesPreview');
  const inp = $('#sdNotesIn');
  if(!prev || !inp) return;
  const flat = inp.value.replace(/\s+/g, ' ').trim();
  prev.textContent = flat ? flat.slice(0, 80) + (flat.length > 80 ? '…' : '') : '';
}

let sdEffPopVid = '';
let sdEffPopAnchor = null;
let sdEffPopCat = 'All';
let sdEffPopQuery = '';
let sdEffPopHl = 0;
let sdEffFlatItems = [];

function loadSdFavs(){
  try{
    const arr = JSON.parse(localStorage.getItem(SD_FAV_KEY) || '[]');
    return new Set(Array.isArray(arr) ? arr : []);
  }catch(e){ return new Set(); }
}

function saveSdFavs(set){
  try{ localStorage.setItem(SD_FAV_KEY, JSON.stringify([...set])); }catch(e){}
}

function loadSdRecents(){
  try{
    const arr = JSON.parse(localStorage.getItem(SD_RECENT_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter(id => effectsSchema[id] || effectTypes.includes(id)) : [];
  }catch(e){ return []; }
}

function recordSdRecent(type){
  if(!type) return;
  const list = [type, ...loadSdRecents().filter(t => t !== type)].slice(0, 8);
  try{ localStorage.setItem(SD_RECENT_KEY, JSON.stringify(list)); }catch(e){}
}

function getEffectMeta(type){
  const entry = effectsSchema[type] || {};
  return {
    id: type,
    name: entry.name || type,
    category: entry.category || (String(type).startsWith('tube_') ? 'Tube' : 'Other'),
  };
}

function sortCategories(cats){
  return [...cats].sort((a, b) => {
    const ia = SD_CAT_ORDER.indexOf(a);
    const ib = SD_CAT_ORDER.indexOf(b);
    if(ia >= 0 && ib >= 0) return ia - ib;
    if(ia >= 0) return -1;
    if(ib >= 0) return 1;
    return a.localeCompare(b);
  });
}

function ensureEffPopover(){
  let pop = $('#sdEffPop');
  if(!pop){
    pop = document.createElement('div');
    pop.id = 'sdEffPop';
    pop.className = 'sd-eff-pop';
    pop.hidden = true;
    pop.innerHTML = `<div class="sd-eff-pop-head">
      <input type="text" class="sd-eff-search" id="sdEffSearchIn" placeholder="Search effects by name, id, or category…" autocomplete="off" />
      <div class="sd-eff-cats" id="sdEffCatsBar"></div>
    </div>
    <div class="sd-eff-list" id="sdEffListBox"></div>`;
    document.body.appendChild(pop);

    const searchIn = $('#sdEffSearchIn');
    searchIn?.addEventListener('input', () => {
      sdEffPopQuery = searchIn.value || '';
      sdEffPopHl = 0;
      renderEffPopoverList();
    });
    searchIn?.addEventListener('keydown', e => {
      if(e.key === 'Escape'){
        e.preventDefault();
        closeDesignerEffectPicker();
      }else if(e.key === 'ArrowDown'){
        e.preventDefault();
        if(sdEffFlatItems.length){
          sdEffPopHl = (sdEffPopHl + 1) % sdEffFlatItems.length;
          syncEffPopoverHighlight();
        }
      }else if(e.key === 'ArrowUp'){
        e.preventDefault();
        if(sdEffFlatItems.length){
          sdEffPopHl = (sdEffPopHl - 1 + sdEffFlatItems.length) % sdEffFlatItems.length;
          syncEffPopoverHighlight();
        }
      }else if(e.key === 'Enter'){
        e.preventDefault();
        const picked = sdEffFlatItems[sdEffPopHl] || sdEffFlatItems[0];
        if(picked && sdEffPopVid){
          const vid = sdEffPopVid;
          closeDesignerEffectPicker();
          applyDesignerEffectType(vid, picked);
        }
      }
    });
  }
  return pop;
}

function positionEffPopover(pop, anchorBtn){
  if(!pop || !anchorBtn) return;
  const r = anchorBtn.getBoundingClientRect();
  const popW = Math.min(360, window.innerWidth - 24);
  const left = Math.max(12, Math.min(r.left, window.innerWidth - popW - 12));
  const spaceBelow = window.innerHeight - r.bottom - 12;
  const spaceAbove = r.top - 12;
  const openAbove = spaceBelow < 240 && spaceAbove > spaceBelow;
  pop.style.left = `${left}px`;
  pop.style.width = `${popW}px`;
  if(openAbove){
    pop.style.top = 'auto';
    pop.style.bottom = `${Math.max(12, window.innerHeight - r.top + 6)}px`;
  }else{
    pop.style.bottom = 'auto';
    pop.style.top = `${Math.max(12, r.bottom + 6)}px`;
  }
}

function syncEffPopoverHighlight(){
  const listBox = $('#sdEffListBox');
  if(!listBox) return;
  const items = listBox.querySelectorAll('.sd-eff-item');
  items.forEach((el, idx) => {
    el.classList.toggle('hl', idx === sdEffPopHl);
    if(idx === sdEffPopHl) el.scrollIntoView({ block: 'nearest' });
  });
}

function renderEffPopoverCats(){
  const bar = $('#sdEffCatsBar');
  if(!bar) return;
  const favs = loadSdFavs();
  const recents = loadSdRecents();
  const catSet = new Set(effectTypes.map(t => getEffectMeta(t).category));
  const pills = ['All'];
  if(favs.size) pills.push('★');
  if(recents.length) pills.push('Recent');
  pills.push(...sortCategories(catSet));
  if(!pills.includes(sdEffPopCat)) sdEffPopCat = 'All';

  bar.innerHTML = pills.map(cat =>
    `<button type="button" class="sd-eff-cat-pill ${cat === sdEffPopCat ? 'on' : ''}" data-eff-cat="${escHtml(cat)}">${escHtml(cat)}</button>`
  ).join('');

  bar.querySelectorAll('[data-eff-cat]').forEach(btn => {
    btn.addEventListener('click', () => {
      sdEffPopCat = btn.dataset.effCat || 'All';
      sdEffPopHl = 0;
      renderEffPopoverCats();
      renderEffPopoverList();
    });
  });
}

function renderEffPopoverList(){
  const listBox = $('#sdEffListBox');
  if(!listBox) return;
  const favs = loadSdFavs();
  const recents = loadSdRecents();
  const curType = sdDraftVirtuals[sdEffPopVid]?.type || '';
  const q = sdEffPopQuery.trim().toLowerCase();

  const sections = [];
  if(q){
    const matched = effectTypes
      .map(getEffectMeta)
      .filter(m =>
        m.name.toLowerCase().includes(q)
        || m.id.toLowerCase().includes(q)
        || m.category.toLowerCase().includes(q)
      )
      .sort((a, b) => {
        const at = a.category === 'Tube' ? 0 : 1;
        const bt = b.category === 'Tube' ? 0 : 1;
        if(at !== bt) return at - bt;
        return a.name.localeCompare(b.name);
      });
    if(matched.length) sections.push({ title: `Matches (${matched.length})`, items: matched });
  }else if(sdEffPopCat === '★'){
    const favItems = effectTypes.filter(t => favs.has(t)).map(getEffectMeta).sort((a, b) => a.name.localeCompare(b.name));
    if(favItems.length) sections.push({ title: '★ Favorites', items: favItems });
  }else if(sdEffPopCat === 'Recent'){
    const recItems = recents.filter(t => effectTypes.includes(t)).map(getEffectMeta);
    if(recItems.length) sections.push({ title: 'Recent', items: recItems });
  }else if(sdEffPopCat === 'All'){
    const favItems = effectTypes.filter(t => favs.has(t)).map(getEffectMeta).sort((a, b) => a.name.localeCompare(b.name));
    if(favItems.length) sections.push({ title: '★ Favorites', items: favItems });
    const recItems = recents.filter(t => effectTypes.includes(t)).map(getEffectMeta);
    if(recItems.length) sections.push({ title: 'Recent', items: recItems });

    const byCat = new Map();
    for(const t of effectTypes){
      const m = getEffectMeta(t);
      if(!byCat.has(m.category)) byCat.set(m.category, []);
      byCat.get(m.category).push(m);
    }
    for(const cat of sortCategories(byCat.keys())){
      const items = byCat.get(cat).sort((a, b) => a.name.localeCompare(b.name));
      sections.push({ title: cat, items });
    }
  }else{
    const catItems = effectTypes
      .map(getEffectMeta)
      .filter(m => m.category === sdEffPopCat)
      .sort((a, b) => a.name.localeCompare(b.name));
    if(catItems.length) sections.push({ title: sdEffPopCat, items: catItems });
  }

  sdEffFlatItems = [];
  if(!sections.length){
    listBox.innerHTML = '<div class="empty">No matching effects.</div>';
    return;
  }

  let flatIdx = 0;
  listBox.innerHTML = sections.map(sec => {
    const rows = sec.items.map(m => {
      const idx = flatIdx++;
      sdEffFlatItems.push(m.id);
      const isCur = m.id === curType;
      const isFav = favs.has(m.id);
      const showId = m.id !== m.name;
      return `<div class="sd-eff-item ${isCur ? 'cur' : ''} ${idx === sdEffPopHl ? 'hl' : ''}" data-eff-pick="${escHtml(m.id)}" data-eff-idx="${idx}" role="button" tabindex="-1">
        <button type="button" class="sd-eff-star ${isFav ? 'on' : ''}" data-eff-fav="${escHtml(m.id)}" title="${isFav ? 'Remove favorite' : 'Favorite effect'}">${isFav ? '&#9733;' : '&#9734;'}</button>
        <div class="sd-eff-main">
          <span class="sd-eff-name">${escHtml(m.name)}</span>
          ${showId ? `<span class="sd-eff-id">${escHtml(m.id)}</span>` : ''}
        </div>
        <span class="sd-eff-cat ${m.category === 'Tube' ? 'is-tube' : ''}">${escHtml(m.category)}</span>
      </div>`;
    }).join('');
    return `<div class="sd-eff-grp">${escHtml(sec.title)}</div>${rows}`;
  }).join('');

  listBox.querySelectorAll('[data-eff-fav]').forEach(star => {
    star.addEventListener('click', e => {
      e.stopPropagation();
      const id = star.dataset.effFav;
      if(!id) return;
      const nextFavs = loadSdFavs();
      if(nextFavs.has(id)) nextFavs.delete(id);
      else nextFavs.add(id);
      saveSdFavs(nextFavs);
      renderEffPopoverCats();
      renderEffPopoverList();
    });
  });

  listBox.querySelectorAll('[data-eff-pick]').forEach(row => {
    row.addEventListener('click', () => {
      const picked = row.dataset.effPick;
      const vid = sdEffPopVid;
      if(!picked || !vid) return;
      closeDesignerEffectPicker();
      applyDesignerEffectType(vid, picked);
    });
  });
}

function openDesignerEffectPicker(vid, anchorBtn){
  closeDesignerPalettePicker();
  const pop = ensureEffPopover();
  if(!pop.hidden && sdEffPopVid === vid){
    closeDesignerEffectPicker();
    return;
  }
  if(sdEffPopAnchor) sdEffPopAnchor.setAttribute('aria-expanded', 'false');
  sdEffPopVid = vid;
  sdEffPopAnchor = anchorBtn;
  sdEffPopQuery = '';
  sdEffPopHl = 0;
  anchorBtn?.setAttribute('aria-expanded', 'true');

  renderEffPopoverCats();
  renderEffPopoverList();
  pop.hidden = false;
  positionEffPopover(pop, anchorBtn);

  const searchIn = $('#sdEffSearchIn');
  if(searchIn){
    searchIn.value = '';
    requestAnimationFrame(() => searchIn.focus());
  }
}

function closeDesignerEffectPicker(){
  const pop = $('#sdEffPop');
  if(pop) pop.hidden = true;
  if(sdEffPopAnchor){
    sdEffPopAnchor.setAttribute('aria-expanded', 'false');
    sdEffPopAnchor = null;
  }
  sdEffPopVid = '';
}

let sdPalPopVid = '';
let sdPalPopAnchor = null;
let sdPalPopQuery = '';
let sdPalMatchIdx = [];

function effectSupportsPalette(effType, effCfg){
  if(typeof buildColorPatch !== 'function') return false;
  return Object.keys(buildColorPatch(effType, effCfg || {}, ['#ff0000', '#00ff00', '#0000ff'], { ignoreSlotOverrides: true })).length > 0;
}

function paletteGradientCss(p){
  if(typeof toGradientString === 'function') return toGradientString(p?.colors || ['#ffffff']);
  return 'linear-gradient(90deg,#fff,#888)';
}

function buildDesignerPaletteBarHtml(vid, draft){
  if(typeof PALETTES === 'undefined' || !PALETTES.length) return '';
  if(!effectSupportsPalette(draft?.type, draft?.config)) return '';
  const previewStyle = (typeof sceneSegmentStyle === 'function' ? sceneSegmentStyle(draft) : '') || 'background:var(--panel2)';
  const label = draft._paletteName || 'Choose palette…';
  const chips = PALETTES.slice(0, 8).map((p, idx) => {
    const isCur = p.name === draft._paletteName;
    return `<button type="button" class="sd-pal-chip ${isCur ? 'cur' : ''}" data-sd-pal-quick="${escHtml(vid)}" data-sd-pal-idx="${idx}" style="background:${escHtml(paletteGradientCss(p))}" title="Apply ${escHtml(p.name)}"></button>`;
  }).join('');
  return `<div class="sd-pal-bar">
    <span class="sd-pal-lbl">Palette</span>
    <button type="button" class="sd-pal-btn" data-sd-pal-btn="${escHtml(vid)}" aria-expanded="false" title="Browse all palettes">
      <span class="sd-pal-preview" style="${escHtml(previewStyle)}"></span>
      <span>${escHtml(label)}</span>
      <span aria-hidden="true">&#9662;</span>
    </button>
    <div class="sd-pal-quick">${chips}</div>
  </div>`;
}

function ensurePalPopover(){
  let pop = $('#sdPalPop');
  if(!pop){
    pop = document.createElement('div');
    pop.id = 'sdPalPop';
    pop.className = 'sd-pal-pop';
    pop.hidden = true;
    pop.innerHTML = `<div class="sd-eff-pop-head">
      <input type="text" class="sd-eff-search" id="sdPalSearchIn" placeholder="Search palettes…" autocomplete="off" />
    </div>
    <div class="sd-pal-grid" id="sdPalGridBox"></div>`;
    document.body.appendChild(pop);

    const searchIn = $('#sdPalSearchIn');
    searchIn?.addEventListener('input', () => {
      sdPalPopQuery = searchIn.value || '';
      renderPalPopoverGrid();
    });
    searchIn?.addEventListener('keydown', e => {
      if(e.key === 'Escape'){
        e.preventDefault();
        closeDesignerPalettePicker();
      }else if(e.key === 'Enter'){
        e.preventDefault();
        if(sdPalMatchIdx.length && sdPalPopVid && typeof PALETTES !== 'undefined'){
          const pal = PALETTES[sdPalMatchIdx[0]];
          const vid = sdPalPopVid;
          closeDesignerPalettePicker();
          if(pal) applyDesignerPalette(vid, pal);
        }
      }
    });
  }
  return pop;
}

function renderPalPopoverGrid(){
  const box = $('#sdPalGridBox');
  if(!box) return;
  const list = typeof PALETTES !== 'undefined' ? PALETTES : [];
  const q = sdPalPopQuery.trim().toLowerCase();
  const curPalName = sdDraftVirtuals[sdPalPopVid]?._paletteName || '';
  const items = [];
  sdPalMatchIdx = [];

  list.forEach((p, idx) => {
    if(q && !String(p.name || '').toLowerCase().includes(q)) return;
    sdPalMatchIdx.push(idx);
    const isCur = p.name === curPalName;
    items.push(`<button type="button" class="sd-pal-opt ${isCur ? 'cur' : ''}" data-sd-pal-pick="${idx}" title="${escHtml(p.name)}">
      <span class="sd-pal-opt-bar" style="background:${escHtml(paletteGradientCss(p))}"></span>
      <span class="sd-pal-opt-name">${escHtml(p.name)}</span>
    </button>`);
  });

  if(!items.length){
    box.innerHTML = '<div class="empty" style="grid-column:1/-1">No matching palettes.</div>';
    return;
  }
  box.innerHTML = items.join('');

  box.querySelectorAll('[data-sd-pal-pick]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.sdPalPick);
      const pal = list[idx];
      const vid = sdPalPopVid;
      closeDesignerPalettePicker();
      if(pal && vid) applyDesignerPalette(vid, pal);
    });
  });
}

function openDesignerPalettePicker(vid, anchorBtn){
  closeDesignerEffectPicker();
  const pop = ensurePalPopover();
  if(!pop.hidden && sdPalPopVid === vid){
    closeDesignerPalettePicker();
    return;
  }
  if(sdPalPopAnchor) sdPalPopAnchor.setAttribute('aria-expanded', 'false');
  sdPalPopVid = vid;
  sdPalPopAnchor = anchorBtn;
  sdPalPopQuery = '';
  anchorBtn?.setAttribute('aria-expanded', 'true');

  renderPalPopoverGrid();
  pop.hidden = false;
  positionEffPopover(pop, anchorBtn);

  const searchIn = $('#sdPalSearchIn');
  if(searchIn){
    searchIn.value = '';
    requestAnimationFrame(() => searchIn.focus());
  }
}

function closeDesignerPalettePicker(){
  const pop = $('#sdPalPop');
  if(pop) pop.hidden = true;
  if(sdPalPopAnchor){
    sdPalPopAnchor.setAttribute('aria-expanded', 'false');
    sdPalPopAnchor = null;
  }
  sdPalPopVid = '';
}

async function applyDesignerPalette(vid, pal){
  const draft = sdDraftVirtuals[vid];
  if(!draft || !pal || typeof buildColorPatch !== 'function') return;
  const patch = buildColorPatch(draft.type, draft.config || {}, pal.colors || [], pal);
  if(!Object.keys(patch).length){
    const msg = effectSupportsPalette(draft.type, draft.config)
      ? 'All colors on this virtual are locked'
      : 'Effect has no palette-compatible color fields';
    toast(msg, true);
    return;
  }
  sdLastEditedVid = vid;
  draft.config = { ...(draft.config || {}), ...patch };
  draft._paletteName = pal.name;
  renderDesignerVirtualCards();
  if(sdLiveAuto && !draft.muted){
    ensureDesignerSnapshot();
    await pushDesignerLive(true);
  }
}

document.addEventListener('click', e => {
  const effPop = $('#sdEffPop');
  if(effPop && !effPop.hidden && !effPop.contains(e.target) && !e.target.closest('[data-sd-eff-btn]')){
    closeDesignerEffectPicker();
  }
  const palPop = $('#sdPalPop');
  if(palPop && !palPop.hidden && !palPop.contains(e.target) && !e.target.closest('[data-sd-pal-btn]')){
    closeDesignerPalettePicker();
  }
});

window.addEventListener('resize', () => {
  const effPop = $('#sdEffPop');
  if(effPop && !effPop.hidden) closeDesignerEffectPicker();
  const palPop = $('#sdPalPop');
  if(palPop && !palPop.hidden) closeDesignerPalettePicker();
});

async function applyDesignerEffectType(vid, newType){
  if(!sdDraftVirtuals[vid] || !newType) return;
  sdLastEditedVid = vid;
  recordSdRecent(newType);
  const wasMuted = !!sdDraftVirtuals[vid].muted;
  const prevVirtualCfg = sdDraftVirtuals[vid].virtual_config;
  sdDraftVirtuals[vid] = {
    action: 'activate',
    type: newType,
    config: JSON.parse(JSON.stringify(defaultEffectConfig(newType))),
    muted: wasMuted,
    ...(prevVirtualCfg ? { virtual_config: prevVirtualCfg } : {}),
  };
  renderDesignerVirtualCards();
  renderDesignerCoverage();
  if(sdLiveAuto && !wasMuted) await pushDesignerLive(true);
}

async function addDesignerVirtualCopy(sourceVid){
  if(sdCloning) return;
  const orig = virtualsCache[sourceVid];
  if(!orig){ toast('Virtual not loaded', true); return; }

  const origName = String(orig.config?.name || sourceVid).trim();
  const baseName = origName.replace(/\s+#\d+$/, '');
  const usedNames = new Set(
    Object.values(virtualsCache || {}).map(v => String(v?.config?.name || '').trim().toLowerCase())
  );
  let n = 2;
  let newName = `${baseName} #${n}`;
  while(usedNames.has(newName.toLowerCase()) || virtualsCache[`${baseName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${n}`]){
    n++;
    newName = `${baseName} #${n}`;
  }

  sdCloning = true;
  try{
    const newCfg = { ...(orig.config || {}), name: newName };
    const created = await api('/virtuals', { method: 'POST', body: JSON.stringify({ config: newCfg }) });
    const newVid = created.virtual?.id;
    if(!newVid) throw new Error('Server did not return new virtual id');

    const segs = getVirtualSegments(sourceVid);
    if(segs.length){
      await api(`/virtuals/${newVid}`, { method: 'POST', body: JSON.stringify({ segments: segs }) });
    }

    if(sdLayoutId && layoutsCache[sdLayoutId]){
      const lp = layoutsCache[sdLayoutId];
      const updatedVirts = {
        ...(lp.virtuals || {}),
        [newVid]: {
          segments: segs,
          rows: Number(orig.config?.rows) || 1,
          grouping: Number(orig.config?.grouping) || 1,
        },
      };
      await api('/layouts', {
        method: 'POST',
        body: JSON.stringify({
          id: sdLayoutId,
          name: lp.name || sdLayoutId,
          scene_tag: lp.scene_tag || '',
          devices: lp.devices || [],
          virtuals: updatedVirts,
          grid_cells: lp.grid_cells,
          enabled: lp.enabled !== false,
        }),
      });
    }

    const srcDraft = sdDraftVirtuals[sourceVid];
    const effType = srcDraft?.type || orig.effect?.type || effectTypes[0] || 'fade';
    const effCfg = srcDraft?.config || { ...defaultEffectConfig(effType), ...(orig.effect?.config || {}) };
    sdDraftVirtuals[newVid] = {
      action: 'activate',
      type: effType,
      config: JSON.parse(JSON.stringify(effCfg)),
      muted: false,
    };

    if(typeof cloningVirtualInEditor !== 'undefined') cloningVirtualInEditor = true;
    try{
      await loadLayouts();
      await loadVirtuals();
    }finally{
      if(typeof cloningVirtualInEditor !== 'undefined') cloningVirtualInEditor = false;
    }

    renderDesignerVirtChips();
    renderDesignerVirtualCards();
    renderDesignerCoverage();
    if(sdLiveAuto) await pushDesignerLive(true);

    const card = $(`#sdVirtualCards .se-vcard[data-sd-vcard="${CSS.escape(newVid)}"]`);
    if(card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    toast(`Added "${newName}" (${newVid}) — pick an effect or adjust its tubes`);
  }catch(e){
    toast('Add virtual copy failed: ' + e.message, true);
  }finally{
    sdCloning = false;
  }
}

function sdColorAt(idx){
  return SD_COLORS[idx % SD_COLORS.length];
}

function getVirtualSegments(vid){
  const vSegs = virtualsCache[vid]?.segments;
  if(Array.isArray(vSegs) && vSegs.length) return vSegs;
  const lSegs = layoutsCache[sdLayoutId]?.virtuals?.[vid]?.segments;
  return Array.isArray(lSegs) ? lSegs : [];
}

function getVirtualTubeIds(vid){
  const out = [];
  const seen = new Set();
  for(const seg of getVirtualSegments(vid)){
    const did = Array.isArray(seg) ? seg[0] : null;
    if(did && !String(did).startsWith('gap-') && !seen.has(did)){
      seen.add(did);
      out.push(did);
    }
  }
  return out;
}

function sdResolveDraftTargetMap(lid = sdLayoutId){
  const out = {};
  if(sdTargetMode !== 'roles'){
    for(const [vid, draft] of Object.entries(sdDraftVirtuals || {})){
      if(!draft) continue;
      out[vid] = {
        draftKey: vid,
        targetVid: vid,
        draft,
        fallbackFrom: null,
        extraVirtualConfig: null,
        shadowed: false,
      };
    }
    return out;
  }
  const activeRoleEntries = {};
  for(const [role, draft] of Object.entries(sdDraftVirtuals || {})){
    if(!draft || draft.muted || !draft.type) continue;
    activeRoleEntries[role] = {
      action: 'activate',
      type: draft.type,
      config: draft.config || {},
      ...(draft.virtual_config ? { virtual_config: draft.virtual_config } : {}),
    };
  }
  const resolvedList = typeof resolveSceneForLayout === 'function' && lid
    ? resolveSceneForLayout({ virtuals: {}, roles: activeRoleEntries }, lid, { allowInferred: false })
    : [];
  const byRole = new Map();
  for(const rt of resolvedList){
    byRole.set(rt.sourceKey, rt);
  }
  const semRoles = typeof effectiveSemanticRoles === 'function' && lid
    ? effectiveSemanticRoles(lid)
    : {};
  for(const [role, draft] of Object.entries(sdDraftVirtuals || {})){
    if(!draft) continue;
    const hit = byRole.get(role);
    if(hit){
      out[role] = {
        draftKey: role,
        targetVid: hit.targetVid,
        draft,
        fallbackFrom: hit.fallbackFrom || null,
        extraVirtualConfig: hit.extraVirtualConfig || null,
        shadowed: false,
      };
    }else{
      // Check whether it would resolve alone (shadowed by collision) or is simply unmapped/muted.
      let soloVid = '';
      let soloFallback = null;
      if(typeof resolveSceneForLayout === 'function' && lid){
        const solo = resolveSceneForLayout(
          { virtuals: {}, roles: { [role]: { action: 'activate', type: draft.type || 'solid', config: {} } } },
          lid,
          { allowInferred: false }
        );
        if(solo[0]){
          soloVid = solo[0].targetVid;
          soloFallback = solo[0].fallbackFrom || null;
        }
      }else if(semRoles[role]){
        soloVid = semRoles[role];
      }
      out[role] = {
        draftKey: role,
        targetVid: draft.muted ? soloVid : '',
        draft,
        fallbackFrom: soloFallback,
        extraVirtualConfig: null,
        shadowed: !draft.muted && !!soloVid,
        shadowedTargetVid: soloVid,
      };
    }
  }
  return out;
}

function sdResolveSingleRolePreview(role, lid = sdLayoutId){
  if(!role || !lid || typeof resolveSceneForLayout !== 'function') return null;
  const res = resolveSceneForLayout(
    { virtuals: {}, roles: { [role]: { action: 'activate', type: 'solid', config: {} } } },
    lid,
    { allowInferred: false }
  );
  return res[0] || null;
}

function syncDesignerTargetModeUI(){
  const seg = $('#sdTargetModeSeg');
  if(seg){
    seg.querySelectorAll('[data-sd-mode]').forEach(btn => {
      const on = btn.dataset.sdMode === sdTargetMode;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }
  const showAllWrap = $('#sdShowAllVirtWrap');
  if(showAllWrap) showAllWrap.hidden = sdTargetMode === 'roles';
  const convBtn = $('#sdConvertPortableBtn');
  if(convBtn){
    const canConvert = sdTargetMode === 'virtuals'
      && Object.keys(sdDraftVirtuals || {}).some(vid => typeof inferRoleForVirtual === 'function' && inferRoleForVirtual(vid));
    convBtn.hidden = !canConvert;
  }
}

function sceneMatchesDesignerLayout(sc, lid, _depth = 0){
  if(!lid) return true;
  const layout = layoutsCache[lid];
  if(!layout) return true;
  if(typeof isPortableScene === 'function' && isPortableScene(sc)){
    const res = typeof resolveSceneForLayout === 'function'
      ? resolveSceneForLayout(sc, lid, { allowInferred: false })
      : [];
    if(res.length > 0) return true;
  }
  const lVirts = new Set(Object.keys(layout.virtuals || {}));
  const sVirts = Object.entries(sc?.virtuals || {})
    .filter(([, eff]) => eff && eff.type)
    .map(([vid]) => vid);
  const matchesVirt = lVirts.size > 0 && sVirts.length > 0 && sVirts.some(vid => lVirts.has(vid));
  const lTag = (layout.scene_tag || '').trim().toLowerCase();
  const sTags = String(sc?.scene_tags || '')
    .toLowerCase()
    .split(',')
    .map(t => t.trim())
    .filter(Boolean);
  const matchesTag = !!(lTag && sTags.includes(lTag));
  if(matchesVirt || matchesTag) return true;
  if(layout.parent_layout_id && layoutsCache[layout.parent_layout_id] && _depth < 2){
    return sceneMatchesDesignerLayout(sc, layout.parent_layout_id, _depth + 1);
  }
  return false;
}

function isDesignerPreviewVisible(){
  const p = $('#pane-designer');
  return !!(p && !p.hidden && $('#sdPreviewCanvas'));
}

let _lastSdPreviewAt = 0;
let _sdPreviewThrottleT = 0;
function scheduleDesignerPreview(){
  if(sdPreviewRaf || document.hidden || !isDesignerPreviewVisible()) return;
  const minInterval = typeof getUiFrameMinIntervalMs === 'function' ? getUiFrameMinIntervalMs() : ((window.innerWidth <= 680) ? 45 : 28);
  if(minInterval > 0){
    const elapsed = performance.now() - _lastSdPreviewAt;
    if(elapsed < minInterval){
      if(!_sdPreviewThrottleT){
        _sdPreviewThrottleT = setTimeout(() => {
          _sdPreviewThrottleT = 0;
          scheduleDesignerPreview();
        }, Math.max(4, minInterval - elapsed));
      }
      return;
    }
  }
  sdPreviewRaf = requestAnimationFrame(() => {
    sdPreviewRaf = 0;
    _lastSdPreviewAt = performance.now();
    drawDesignerPreview();
  });
}

function drawDesignerPreview(){
  const canvas = $('#sdPreviewCanvas');
  if(!canvas || !isDesignerPreviewVisible()) return;
  if(typeof renderTubeCanvas === 'function'){
    const resolvedMap = sdResolveDraftTargetMap(sdLayoutId);
    const activeDraftVids = Object.values(resolvedMap)
      .filter(r => r && r.targetVid && r.draft && !r.draft.muted && r.draft.type)
      .map(r => r.targetVid);
    const lastTarget = resolvedMap[sdLastEditedVid]?.targetVid || sdLastEditedVid;
    if(lastTarget && activeDraftVids.includes(lastTarget)){
      activeDraftVids.splice(activeDraftVids.indexOf(lastTarget), 1);
      activeDraftVids.unshift(lastTarget);
    }
    renderTubeCanvas(canvas, $('#sdPreviewMeta'), layoutsCache[sdLayoutId], sdLayoutId, activeDraftVids);
  }
}

window.addEventListener('resize', () => {
  if(isDesignerPreviewVisible()) scheduleDesignerPreview();
});

function syncDesignerLiveModifiersBadge(){
  const badge = $('#sdModBadge');
  const textEl = $('#sdModText');
  const rawBtn = $('#sdRawBaseBtn');
  if(!badge || !textEl || !rawBtn) return;
  const st = window.serverLiveState;
  const rawOn = !!st?.previewRawBase;
  const parts = Array.isArray(st?.modifierSummary) ? st.modifierSummary : [];
  const hasMods = !!st?.hasActiveModifiers || rawOn;
  badge.hidden = !hasMods;
  badge.classList.toggle('is-raw', rawOn);
  if(rawOn){
    textEl.textContent = 'Previewing Raw Base (modifiers bypassed)';
    rawBtn.textContent = 'Resume Live Modifiers';
    rawBtn.classList.add('on');
  }else{
    textEl.textContent = parts.length ? `Live: ${parts.join(' · ')}` : 'Live modifiers active';
    rawBtn.textContent = 'Preview Raw Base';
    rawBtn.classList.remove('on');
  }
}
window.syncDesignerLiveModifiersBadge = syncDesignerLiveModifiersBadge;

$('#sdRawBaseBtn')?.addEventListener('click', () => {
  const next = !window.serverLiveState?.previewRawBase;
  if(typeof window.runLiveAction === 'function'){
    window.runLiveAction('set_preview_raw_base', { enabled: next }).catch(e => {
      if(typeof toast === 'function') toast('Raw base toggle failed: ' + (e?.message || e), 'err');
    });
  }
});

function syncDesignerLiveUI(){
  const btn = $('#sdLiveAutoBtn');
  if(btn){
    btn.classList.toggle('on', sdLiveAuto);
    btn.textContent = sdLiveAuto ? 'Live on Tubes: ON' : 'Draft Only (No Live)';
  }
  const revBtn = $('#sdRevertBtn');
  if(revBtn){
    revBtn.hidden = !sdLiveSnapshot;
    revBtn.disabled = !sdLiveSnapshot;
  }
  syncDesignerLiveModifiersBadge();
}

function ensureDesignerSnapshot(){
  if(sdLiveSnapshot) return;
  sdLiveSnapshot = JSON.parse(JSON.stringify(virtualsCache || {}));
  syncDesignerLiveUI();
}

async function pushDesignerLive(quiet, extraStopVids){
  const tok = ++sdPushToken;
  ensureDesignerSnapshot();

  const ops = [];
  let firstErr = null;
  const activeVids = new Set();
  const resolvedMap = sdResolveDraftTargetMap(sdLayoutId);

  for(const item of Object.values(resolvedMap)){
    const { targetVid: vid, draft, extraVirtualConfig } = item || {};
    if(!vid || !draft || draft.muted || !draft.type) continue;
    activeVids.add(vid);
    sdPushedVids.add(vid);
    const mergedVc = {
      ...(extraVirtualConfig || {}),
      ...(draft.virtual_config || {}),
    };
    ops.push((async () => {
      try{
        if(Object.keys(mergedVc).length){
          await api('/virtuals', {
            method: 'POST',
            body: JSON.stringify({ id: vid, config: mergedVc, runtime_only: true }),
          });
        }else if(sdLiveSnapshot?.[vid]?.config){
          const baseCfg = sdLiveSnapshot[vid].config;
          await api('/virtuals', {
            method: 'POST',
            body: JSON.stringify({
              id: vid,
              config: {
                mapping: baseCfg.mapping || 'span',
                rows: Number(baseCfg.rows) || 1,
                grouping: Number(baseCfg.grouping) || 1,
                rotate: Number(baseCfg.rotate) || 0,
              },
              runtime_only: true,
            }),
          });
        }
        await api(`/virtuals/${encodeURIComponent(vid)}/effects`, {
          method: 'POST',
          body: JSON.stringify({ type: draft.type, config: draft.config || {} }),
        });
      }catch(e){
        if(!firstErr) firstErr = e;
      }
    })());
  }

  const stopSet = new Set();
  const layoutVids = Object.keys(layoutsCache[sdLayoutId]?.virtuals || {});
  for(const vid of layoutVids){
    if(!activeVids.has(vid) && (virtualsCache[vid]?.active || sdPushedVids.has(vid) || sdDraftVirtuals[vid]?.muted)){
      stopSet.add(vid);
    }
  }
  for(const vid of sdPushedVids){
    if(!activeVids.has(vid)) stopSet.add(vid);
  }
  if(Array.isArray(extraStopVids)){
    for(const vid of extraStopVids){
      if(vid && !activeVids.has(vid)) stopSet.add(vid);
    }
  }

  for(const vid of stopSet){
    sdPushedVids.delete(vid);
    ops.push(
      api(`/virtuals/${encodeURIComponent(vid)}`, {
        method: 'PUT',
        body: JSON.stringify({ active: false }),
      }).catch(e => { if(!firstErr) firstErr = e; })
    );
  }

  if(ops.length) await Promise.all(ops);
  if(tok !== sdPushToken) return;

  if(typeof loadVirtuals === 'function') await loadVirtuals();
  if(tok !== sdPushToken) return;
  scheduleDesignerPreview();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();

  if(firstErr){
    toast('Live push failed: ' + firstErr.message, true);
  }else if(!quiet){
    toast('Pushed draft scene live');
  }
}

async function revertDesignerLive(){
  if(!sdLiveSnapshot) return;
  const snap = sdLiveSnapshot;
  sdPushToken++;
  const ops = [];
  let firstErr = null;

  for(const [vid, v] of Object.entries(snap)){
    if(!v) continue;
    if(v.is_device && !v.active && !virtualsCache[vid]?.active && !(vid in sdDraftVirtuals) && !sdPushedVids.has(vid)){
      continue;
    }
    if(v.active && v.effect && v.effect.type){
      ops.push((async () => {
        try{
          if(v.config){
            await api('/virtuals', {
              method: 'POST',
              body: JSON.stringify({
                id: vid,
                config: {
                  mapping: v.config.mapping || 'span',
                  rows: Number(v.config.rows) || 1,
                  grouping: Number(v.config.grouping) || 1,
                  rotate: Number(v.config.rotate) || 0,
                },
                runtime_only: true,
              }),
            });
          }
          await api(`/virtuals/${encodeURIComponent(vid)}/effects`, {
            method: 'POST',
            body: JSON.stringify({ type: v.effect.type, config: v.effect.config || {} }),
          });
        }catch(e){
          if(!firstErr) firstErr = e;
        }
      })());
    }else{
      ops.push(
        api(`/virtuals/${encodeURIComponent(vid)}`, {
          method: 'PUT',
          body: JSON.stringify({ active: false }),
        }).catch(e => { if(!firstErr) firstErr = e; })
      );
    }
  }

  await Promise.all(ops);
  sdLiveSnapshot = null;
  sdPushedVids.clear();
  syncDesignerLiveUI();

  if(typeof loadVirtuals === 'function') await loadVirtuals();
  scheduleDesignerPreview();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();

  if(firstErr) toast('Revert partially failed: ' + firstErr.message, true);
  else toast('Reverted live output');
}

function renderDesignerSceneList(){
  const box = $('#sdSceneList');
  if(!box) return;
  const allIds = Object.keys(scenesCache || {}).sort((a, b) =>
    (scenesCache[a]?.name || a).localeCompare(scenesCache[b]?.name || b)
  );
  if(!allIds.length){
    box.innerHTML = '<div class="empty">Connect to LedFx to browse scenes.</div>';
    return;
  }
  const q = ($('#sdSceneSearch')?.value || '').trim().toLowerCase();
  const showAll = !!$('#sdAllScenesChk')?.checked;
  const visFilt = $('#sdVisFilterSel')?.value || 'all';
  const shown = allIds.filter(id => {
    const sc = scenesCache[id];
    const hid = typeof isSceneHidden === 'function' ? isSceneHidden(id) : false;
    if(visFilt === 'visible' && hid) return false;
    if(visFilt === 'hidden' && !hid) return false;
    if(!showAll && sdLayoutId && !sceneMatchesDesignerLayout(sc, sdLayoutId)) return false;
    if(!q) return true;
    const name = String(sc?.name || id).toLowerCase();
    const tags = String(sc?.scene_tags || '').toLowerCase();
    const notes = getSceneNotes(id).toLowerCase();
    const virts = Object.keys(sc?.virtuals || {}).join(' ').toLowerCase();
    const roles = Object.keys(sc?.roles || {}).join(' ').toLowerCase();
    return name.includes(q) || tags.includes(q) || notes.includes(q) || virts.includes(q) || roles.includes(q) || id.toLowerCase().includes(q);
  });

  if(!shown.length){
    if(q.includes('barrel roll') && !document.body.classList.contains('barrel-roll')){
      document.body.classList.add('barrel-roll');
      (window.eggToast || toast)('Do a barrel roll! 🌀');
      setTimeout(() => document.body.classList.remove('barrel-roll'), 1050);
    }
    box.innerHTML = q.includes('darude')
      ? '<div class="empty">dududududu 🌪️</div>'
      : '<div class="empty">No scenes match this layout or filter.</div>';
    return;
  }

  box.innerHTML = shown.map(id => {
    const sc = scenesCache[id];
    const hid = typeof isSceneHidden === 'function' ? isSceneHidden(id) : false;
    const isPort = typeof isPortableScene === 'function' && isPortableScene(sc);
    const noteText = getSceneNotes(id).replace(/\s+/g, ' ').trim();
    const activeEffs = isPort
      ? Object.entries(sc?.roles || {}).filter(([, eff]) => eff && eff.type)
      : Object.entries(sc?.virtuals || {}).filter(([, eff]) => eff && eff.type);
    const vList = isPort
      ? activeEffs.map(([role]) => `@${role}`).slice(0, 3).join(', ') + (activeEffs.length > 3 ? ` +${activeEffs.length - 3}` : '')
      : activeEffs.map(([vid]) => virtualsCache[vid]?.config?.name || vid).slice(0, 2).join(', ') + (activeEffs.length > 2 ? ` +${activeEffs.length - 2}` : '');
    const segStyles = [...new Set(activeEffs.map(([, eff]) => sceneSegmentStyle(eff)))];
    const strip = segStyles.length
      ? segStyles.map(st => `<span style="${escHtml(st)}"></span>`).join('')
      : '<span style="background:var(--panel);opacity:.4"></span>';
    return `<div class="sd-scene-item ${id === sdSceneId ? 'cur' : ''} ${hid ? 'is-hidden' : ''}" data-sd-scene="${escHtml(id)}" role="button" tabindex="0">
      <div class="st-scard-top">
        <span class="st-scard-name" title="${escHtml(sc?.name || id)}">${escHtml(sc?.name || id)}</span>
        <div style="display:inline-flex;align-items:center;gap:6px;flex:none">
          ${isPort ? '<span class="portable-badge" title="Portable role-based scene">PORTABLE</span>' : ''}
          <span class="status">${activeEffs.length}${isPort ? 'r' : 'v'}</span>
          <button type="button" class="st-hide-btn ${hid ? 'on' : ''}" data-sd-hide="${escHtml(id)}" title="${hid ? 'Show in Live Controls' : 'Hide from Live Controls'}">${hid ? 'Hidden' : 'Hide'}</button>
        </div>
      </div>
      <div class="st-scard-meta">${escHtml(vList || 'empty')}${sc?.scene_tags ? ` · ${escHtml(sc.scene_tags)}` : ''}</div>
      ${noteText ? `<div class="sd-scene-note-snip" title="${escHtml(noteText)}">&#9998; ${escHtml(noteText)}</div>` : ''}
      <div class="scene-strip">${strip}</div>
    </div>`;
  }).join('');

  box.querySelectorAll('[data-sd-scene]').forEach(card => {
    card.addEventListener('click', e => {
      if(e.target.closest('[data-sd-hide]')) return;
      loadDesignerScene(card.dataset.sdScene);
    });
  });
  box.querySelectorAll('[data-sd-hide]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      if(typeof toggleSceneHidden === 'function') toggleSceneHidden(btn.dataset.sdHide);
    });
  });
}

function jumpToVirtualEditor(vid){
  if(!vid) return;
  const isDmx = typeof isDmxVirtualId === 'function' && isDmxVirtualId(vid);
  if(isDmx){
    document.querySelector('#tabs button[data-t="dmx"]')?.click();
    return;
  }
  document.querySelector('#tabs button[data-t="virtuals"]')?.click();
  if(typeof virtViewMode !== 'undefined') virtViewMode = 'virtuals';
  if(typeof syncVirtSubtabs === 'function') syncVirtSubtabs();
  if(typeof selectArrangerVirtual === 'function'){
    selectArrangerVirtual(vid);
  }else if($('#arrVirtSel')){
    $('#arrVirtSel').value = vid;
    if(typeof loadArrangerFromVirtual === 'function') loadArrangerFromVirtual(vid);
  }
}

function renderDesignerVirtChips(){
  const box = $('#sdVirtChips');
  if(!box) return;
  syncDesignerTargetModeUI();

  if(sdTargetMode === 'roles'){
    box.classList.remove('is-grouped');
    const roles = typeof CANONICAL_ROLES !== 'undefined' ? CANONICAL_ROLES : ['all', 'copy', 'matrix', 'rings', 'left', 'right', 'top', 'mid', 'bottom'];
    const sem = typeof effectiveSemanticRoles === 'function' && sdLayoutId ? effectiveSemanticRoles(sdLayoutId) : {};
    const draftKeys = Object.keys(sdDraftVirtuals);
    const layoutName = layoutsCache[sdLayoutId]?.name || sdLayoutId || 'layout';

    box.innerHTML = roles.map(role => {
      const inDraft = role in sdDraftVirtuals;
      const draftIdx = draftKeys.indexOf(role);
      const dotHtml = inDraft
        ? `<span class="sd-vdot" style="background:${sdColorAt(draftIdx)}"></span>`
        : '';
      const directVid = sem[role] || '';
      const prev = sdResolveSingleRolePreview(role, sdLayoutId);
      let targetHint = 'unmapped';
      let isFallback = false;
      if(directVid){
        targetHint = `→ ${virtualsCache[directVid]?.config?.name || directVid}`;
      }else if(prev?.targetVid){
        targetHint = `→ ${virtualsCache[prev.targetVid]?.config?.name || prev.targetVid} (fb)`;
        isFallback = true;
      }
      const roleLabel = (typeof ROLE_LABELS !== 'undefined' && ROLE_LABELS[role]) ? ROLE_LABELS[role] : role;
      return `<button type="button" class="sd-vchip ${inDraft ? 'on' : ''} ${!directVid ? 'is-extra' : ''}" data-sd-rchip="${escHtml(role)}" title="${escHtml(`${roleLabel} on ${layoutName}: ${targetHint}`)}">
        ${dotHtml}<span>@${escHtml(role)}</span><span class="status ${isFallback ? 'sd-role-fb' : ''}">${escHtml(targetHint)}</span>
      </button>`;
    }).join('');

    box.querySelectorAll('[data-sd-rchip]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const role = btn.dataset.sdRchip;
        if(!role) return;
        if(role in sdDraftVirtuals){
          const prevTarget = sdResolveDraftTargetMap(sdLayoutId)[role]?.targetVid || '';
          delete sdDraftVirtuals[role];
          renderDesignerVirtChips();
          renderDesignerVirtualCards();
          renderDesignerCoverage();
          if(sdLiveAuto) await pushDesignerLive(true, prevTarget ? [prevTarget] : []);
        }else{
          sdLastEditedVid = role;
          const prev = sdResolveSingleRolePreview(role, sdLayoutId);
          const liveEff = prev?.targetVid ? virtualsCache[prev.targetVid]?.effect : null;
          const type = (liveEff && liveEff.type) || effectTypes[0] || 'fade';
          sdDraftVirtuals[role] = {
            action: 'activate',
            type,
            config: JSON.parse(JSON.stringify({ ...defaultEffectConfig(type), ...((liveEff && liveEff.config) || {}) })),
            muted: false,
          };
          renderDesignerVirtChips();
          renderDesignerVirtualCards();
          renderDesignerCoverage();
          if(sdLiveAuto) await pushDesignerLive(true);
        }
      });
    });
    return;
  }

  const layout = layoutsCache[sdLayoutId];
  const layoutVids = Object.keys(layout?.virtuals || {});
  const layoutSet = new Set(layoutVids);
  const validSets = typeof getLayoutValidVirtualSets === 'function'
    ? getLayoutValidVirtualSets(sdLayoutId)
    : Object.entries((layout?.virtual_sets && typeof layout.virtual_sets === 'object') ? layout.virtual_sets : {})
      .map(([name, vids]) => {
        const members = (Array.isArray(vids) ? vids : []).filter(vid => typeof vid === 'string' && (vid in (virtualsCache || {}) || layoutSet.has(vid)));
        const uniqueTubes = new Set();
        members.forEach(vid => getVirtualTubeIds(vid).forEach(t => uniqueTubes.add(t)));
        return { name, members, tubeCount: uniqueTubes.size };
      })
      .filter(s => s.members.length >= 2);
  const showAll = !!$('#sdShowAllVirtChk')?.checked;
  const searchEl = $('#sdVirtSearch');

  const draftKeys = Object.keys(sdDraftVirtuals);
  const draftSet = new Set(draftKeys);
  const extraVids = showAll
    ? Object.keys(virtualsCache || {})
      .filter(vid => !virtualsCache[vid]?.is_device && !layoutSet.has(vid) && !draftSet.has(vid))
      .sort((a, b) => (virtualsCache[a]?.config?.name || a).localeCompare(virtualsCache[b]?.config?.name || b))
    : [];

  const showSearch = showAll || layoutVids.length > 6;
  if(searchEl){
    searchEl.hidden = !showSearch;
    if(!showSearch && searchEl.value) searchEl.value = '';
  }
  const q = showSearch ? (searchEl?.value || '').trim().toLowerCase() : '';

  if(!layoutVids.length && !draftKeys.length && !extraVids.length){
    box.innerHTML = layout
      ? '<div class="empty">No virtuals assigned to this layout. Check "Show All Virtuals" to pick others.</div>'
      : '<div class="empty">Select a layout to view virtuals.</div>';
    return;
  }

  const matchesQuery = vid => (typeof virtualMatchesQuery === 'function'
    ? virtualMatchesQuery(vid, q)
    : (!q || String(virtualsCache[vid]?.config?.name || vid).toLowerCase().includes(q) || vid.toLowerCase().includes(q)));

  const renderChip = vid => {
    const inDraft = vid in sdDraftVirtuals;
    const isExtra = !layoutSet.has(vid);
    const vName = virtualsCache[vid]?.config?.name || vid;
    const tubeCount = getVirtualTubeIds(vid).length;
    const draftIdx = draftKeys.indexOf(vid);
    const dotHtml = inDraft
      ? `<span class="sd-vdot" style="background:${sdColorAt(draftIdx)}"></span>`
      : '';
    const chipBtn = `<button type="button" class="sd-vchip ${inDraft ? 'on' : ''} ${isExtra ? 'is-extra' : ''}" data-sd-vchip="${escHtml(vid)}" title="${escHtml(vid)} (${tubeCount} tube${tubeCount === 1 ? '' : 's'})">
      ${dotHtml}<span>${escHtml(vName)}</span><span class="status">${tubeCount}t</span>
    </button>`;
    if(inDraft){
      return `<span class="sd-vchip-group">${chipBtn}<button type="button" class="sd-vchip-add" data-sd-add-copy="${escHtml(vid)}" title="Add another copy of ${escHtml(vName)} (auto-clones virtual)">+</button></span>`;
    }
    return chipBtn;
  };

  const sections = [];
  const matchingSets = validSets.filter(s => {
    if(!q) return true;
    if(s.name.toLowerCase().includes(q)) return true;
    return s.members.some(matchesQuery);
  });
  if(matchingSets.length){
    sections.push({ label: `Virtual Sets (${matchingSets.length})`, sets: matchingSets });
  }

  const inSceneVids = draftKeys.filter(matchesQuery);
  if(inSceneVids.length){
    sections.push({ label: `In Scene (${inSceneVids.length})`, vids: inSceneVids });
  }

  const remLayoutVids = layoutVids.filter(vid => !draftSet.has(vid) && matchesQuery(vid));
  if(remLayoutVids.length){
    const lName = layout?.name || sdLayoutId || 'Layout';
    sections.push({ label: `${lName} (${remLayoutVids.length})`, vids: remLayoutVids });
  }

  if(showAll && extraVids.length){
    const otherGroups = new Map();
    for(const vid of extraVids){
      if(!matchesQuery(vid)) continue;
      const bucket = typeof getVirtualLayoutBucket === 'function'
        ? getVirtualLayoutBucket(vid, sdLayoutId)
        : { key: 'unassigned', label: 'Unassigned', rank: 3 };
      if(!otherGroups.has(bucket.key)) otherGroups.set(bucket.key, { label: bucket.label, rank: bucket.rank, vids: [] });
      otherGroups.get(bucket.key).vids.push(vid);
    }
    const orderedOther = [...otherGroups.values()].sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label));
    for(const g of orderedOther){
      sections.push({ label: `${g.label} (${g.vids.length})`, vids: g.vids, isOther: true });
    }
  }

  if(!sections.length){
    box.innerHTML = '<div class="empty">No virtuals match this filter.</div>';
    return;
  }

  const renderSetChip = s => {
    const { name: setName, members: vids, tubeCount } = s;
    const inCount = vids.filter(vid => vid in sdDraftVirtuals).length;
    const allIn = inCount === vids.length;
    const someIn = inCount > 0 && !allIn;
    const memberNames = vids.map(vid => virtualsCache[vid]?.config?.name || vid).join(', ');
    const dotsHtml = inCount > 0
      ? `<span class="sd-vset-dots">${vids.filter(vid => vid in sdDraftVirtuals).map(vid => `<span class="sd-vdot" style="background:${sdColorAt(draftKeys.indexOf(vid))}"></span>`).join('')}</span>`
      : '<span class="sd-vset-badge">SET</span>';
    const countTxt = someIn ? `${inCount}/${vids.length}v · ${tubeCount}t` : `${vids.length}v · ${tubeCount}t`;
    const actionHint = allIn ? 'click to remove all' : 'click to add all';
    return `<button type="button" class="sd-vchip sd-vset-chip ${allIn ? 'on' : ''} ${someIn ? 'is-partial' : ''}" data-sd-vset="${escHtml(setName)}" title="${escHtml(`${setName}: ${memberNames} (${actionHint})`) }">
      ${dotsHtml}<span>${escHtml(setName)}</span><span class="status">${escHtml(countTxt)}</span>
    </button>`;
  };

  const useSections = sections.length > 1 || showAll || matchingSets.length > 0;
  if(!useSections){
    box.classList.remove('is-grouped');
    box.innerHTML = sections[0].vids.map(renderChip).join('');
  }else{
    box.classList.add('is-grouped');
    box.innerHTML = sections.map(sec =>
      `<div class="sd-vchip-sec ${sec.isOther ? 'is-other' : ''} ${sec.sets ? 'is-sets' : ''}">
        <div class="sd-vchip-sec-lbl">${escHtml(sec.label)}</div>
        <div class="sd-vchip-sec-row">${sec.sets ? sec.sets.map(renderSetChip).join('') : sec.vids.map(renderChip).join('')}</div>
      </div>`
    ).join('');
  }

  if(!box.dataset.sdDelegated){
    box.dataset.sdDelegated = '1';
    box.addEventListener('click', async e => {
      const addBtn = e.target.closest('[data-sd-add-copy]');
      if(addBtn && box.contains(addBtn)){
        e.stopPropagation();
        if(addBtn.dataset.sdAddCopy) addDesignerVirtualCopy(addBtn.dataset.sdAddCopy);
        return;
      }
      const setBtn = e.target.closest('[data-sd-vset]');
      if(setBtn && box.contains(setBtn)){
        const setName = setBtn.dataset.sdVset;
        const sets = typeof getLayoutValidVirtualSets === 'function' ? getLayoutValidVirtualSets(sdLayoutId) : [];
        const found = sets.find(s => s.name === setName);
        if(!found) return;
        const members = found.members;
        const allIn = members.every(vid => vid in sdDraftVirtuals);
        if(allIn){
          members.forEach(vid => { delete sdDraftVirtuals[vid]; });
          renderDesignerVirtChips();
          renderDesignerVirtualCards();
          renderDesignerCoverage();
          if(sdLiveAuto) await pushDesignerLive(true, members);
        }else{
          members.forEach(vid => {
            if(vid in sdDraftVirtuals) return;
            delete sdPreservedVirtuals[vid];
            const liveEff = virtualsCache[vid]?.effect;
            const type = (liveEff && liveEff.type) || effectTypes[0] || 'fade';
            sdDraftVirtuals[vid] = {
              action: 'activate',
              type,
              config: JSON.parse(JSON.stringify({ ...defaultEffectConfig(type), ...((liveEff && liveEff.config) || {}) })),
              muted: false,
            };
          });
          sdLastEditedVid = members[0];
          renderDesignerVirtChips();
          renderDesignerVirtualCards();
          renderDesignerCoverage();
          if(sdLiveAuto) await pushDesignerLive(true);
        }
        return;
      }
      const chipBtn = e.target.closest('[data-sd-vchip]');
      if(chipBtn && box.contains(chipBtn)){
        const vid = chipBtn.dataset.sdVchip;
        if(!vid) return;
        if(vid in sdDraftVirtuals){
          delete sdDraftVirtuals[vid];
          renderDesignerVirtChips();
          renderDesignerVirtualCards();
          renderDesignerCoverage();
          if(sdLiveAuto) await pushDesignerLive(true, [vid]);
        }else{
          sdLastEditedVid = vid;
          delete sdPreservedVirtuals[vid];
          const liveEff = virtualsCache[vid]?.effect;
          const type = (liveEff && liveEff.type) || effectTypes[0] || 'fade';
          sdDraftVirtuals[vid] = {
            action: 'activate',
            type,
            config: JSON.parse(JSON.stringify({ ...defaultEffectConfig(type), ...((liveEff && liveEff.config) || {}) })),
            muted: false,
          };
          renderDesignerVirtChips();
          renderDesignerVirtualCards();
          renderDesignerCoverage();
          if(sdLiveAuto) await pushDesignerLive(true);
        }
      }
    });
  }
}

function buildDesignerMappingBarHtml(vid, draft){
  const resolvedVid = (sdTargetMode === 'roles' && typeof effectiveSemanticRoles === 'function' && sdLayoutId)
    ? (effectiveSemanticRoles(sdLayoutId)[vid] || vid)
    : vid;
  const vCfg = { ...(virtualsCache[resolvedVid]?.config || {}), ...(draft?.virtual_config || {}) };
  const isCustom = !!(draft?.virtual_config && Object.keys(draft.virtual_config).length);
  return `<div class="arr-grid" style="margin-bottom:10px;padding:8px 10px;background:var(--panel2);border:1px solid ${isCustom ? 'var(--amber)' : 'var(--line)'};border-radius:8px">
    <label>Mapping
      <select data-sd-map="${escHtml(vid)}" style="background:var(--bg);border:1px solid var(--line);color:var(--text);padding:5px 8px;border-radius:6px">
        <option value="span" ${(vCfg.mapping||'span')==='span'?'selected':''}>span</option>
        <option value="copy" ${vCfg.mapping==='copy'?'selected':''}>copy</option>
      </select>
    </label>
    <label>Rows <input type="number" data-sd-rows="${escHtml(vid)}" min="1" max="32" value="${vCfg.rows || 1}" style="width:58px"></label>
    <label>Grouping
      <select data-sd-grp="${escHtml(vid)}" style="background:var(--bg);border:1px solid var(--line);color:var(--text);padding:5px 8px;border-radius:6px">
        <option value="1" ${Number(vCfg.grouping||1)===1?'selected':''}>1 (Full 36px)</option>
        <option value="4" ${Number(vCfg.grouping||1)===4?'selected':''}>4 (Ring-Grouped)</option>
      </select>
    </label>
    <label>Rotate
      <select data-sd-rot="${escHtml(vid)}" style="background:var(--bg);border:1px solid var(--line);color:var(--text);padding:5px 8px;border-radius:6px">
        ${[0,1,2,3].map(r => `<option value="${r}" ${Number(vCfg.rotate||0)===r?'selected':''}>${r * 90}°</option>`).join('')}
      </select>
    </label>
    <button type="button" class="btn" data-sd-apply-map="${escHtml(vid)}" style="padding:5px 10px;font-size:11px">Apply for Scene</button>
    ${isCustom ? `<button type="button" class="btn" data-sd-reset-map="${escHtml(vid)}" style="padding:5px 9px;font-size:11px" title="Reset to virtual default">Reset</button>` : ''}
    <span class="status" style="font-size:10px;color:${isCustom ? 'var(--amber)' : 'var(--muted)'}">${isCustom ? 'scene-specific (save scene to keep)' : 'virtual default'}</span>
  </div>`;
}

function readDesignerMappingBar(container, vid){
  return {
    mapping: container.querySelector(`[data-sd-map="${CSS.escape(vid)}"]`)?.value || 'span',
    rows: Math.max(1, Number(container.querySelector(`[data-sd-rows="${CSS.escape(vid)}"]`)?.value) || 1),
    grouping: Math.max(1, Number(container.querySelector(`[data-sd-grp="${CSS.escape(vid)}"]`)?.value) || 1),
    rotate: Number(container.querySelector(`[data-sd-rot="${CSS.escape(vid)}"]`)?.value) || 0,
  };
}

let sdEffectClipboard = null;

function renderDesignerVirtualCards(){
  const cardsEl = $('#sdVirtualCards');
  if(!cardsEl) return;
  const entries = Object.entries(sdDraftVirtuals);
  if(!entries.length){
    cardsEl.innerHTML = '<div class="empty">Select a scene on the left or click virtual chips above to compose effects.</div>';
    return;
  }

  closeDesignerEffectPicker();
  closeDesignerPalettePicker();

  const clipMeta = sdEffectClipboard ? getEffectMeta(sdEffectClipboard.type) : null;
  const resolvedMap = sdResolveDraftTargetMap(sdLayoutId);
  const layoutName = layoutsCache[sdLayoutId]?.name || sdLayoutId || '';

  cardsEl.innerHTML = entries.map(([vid, draft], idx) => {
    const color = sdColorAt(idx);
    const isRoleMode = sdTargetMode === 'roles';
    const res = resolvedMap[vid];
    const effTargetVid = isRoleMode ? (res?.targetVid || '') : vid;
    const vName = isRoleMode
      ? `@${vid}`
      : (virtualsCache[vid]?.config?.name || vid);
    const tubeNames = effTargetVid ? getVirtualTubeIds(effTargetVid).map(did => devicesCache[did]?.config?.name || did) : [];
    const tubeText = tubeNames.length ? tubeNames.join(', ') : (isRoleMode ? 'not mapped on this layout' : 'no tubes mapped');
    const effMeta = getEffectMeta(draft.type);
    const palBarHtml = buildDesignerPaletteBarHtml(vid, draft);
    const fieldsHtml = buildEffectFieldsHtml(vid, draft.type, draft.config || {});
    const pasteBtnHtml = sdEffectClipboard
      ? `<button type="button" class="btn" data-sd-paste-fx="${escHtml(vid)}" style="padding:5px 9px;font-size:11px;border-color:rgba(240,163,54,.45);color:var(--amber)" title="Paste ${escHtml(clipMeta?.name || sdEffectClipboard.type)} from ${escHtml(sdEffectClipboard.sourceName)} (Shift+click: paste matching keys only)">Paste FX</button>`
      : '';
    let roleTargetPillHtml = '';
    if(isRoleMode){
      if(res?.targetVid){
        const tName = virtualsCache[res.targetVid]?.config?.name || res.targetVid;
        if(res.fallbackFrom){
          roleTargetPillHtml = `<span class="sd-role-target-pill is-fb" title="On ${escHtml(layoutName)}, @${escHtml(vid)} falls back to ${escHtml(tName)}">→ ${escHtml(tName)} (fallback)</span>`;
        }else{
          roleTargetPillHtml = `<span class="sd-role-target-pill is-direct" title="On ${escHtml(layoutName)}, @${escHtml(vid)} maps directly to ${escHtml(tName)}">→ ${escHtml(tName)}</span>`;
        }
      }else if(res?.shadowed){
        const tName = virtualsCache[res.shadowedTargetVid]?.config?.name || res.shadowedTargetVid;
        roleTargetPillHtml = `<span class="sd-role-target-pill is-shadowed" title="Another higher-priority role already claimed ${escHtml(tName)} on ${escHtml(layoutName)}">shadowed on ${escHtml(tName)}</span>`;
      }else{
        roleTargetPillHtml = `<span class="sd-role-target-pill is-unmapped" title="No matching semantic role on ${escHtml(layoutName)}">unmapped on ${escHtml(layoutName || 'layout')}</span>`;
      }
    }
    const cloneBtnHtml = isRoleMode
      ? ''
      : `<button type="button" class="btn" data-sd-add-copy="${escHtml(vid)}" style="padding:5px 9px;font-size:11px" title="Auto-clone this virtual and add another card to this scene">+ Clone</button>`;
    const editTargetName = effTargetVid ? (virtualsCache[effTargetVid]?.config?.name || effTargetVid) : '';
    const editBtnHtml = effTargetVid
      ? `<button type="button" class="btn sd-edit-virt-btn" data-sd-edit-virt="${escHtml(effTargetVid)}" title="Open ${escHtml(editTargetName)} in ${typeof isDmxVirtualId === 'function' && isDmxVirtualId(effTargetVid) ? 'DMX tab' : 'Tube Virtuals editor'}">Edit ↗</button>`
      : '';
    return `<div class="se-vcard ${draft.muted ? 'sd-vcard-muted' : ''}" data-sd-vcard="${escHtml(vid)}">
      <div class="se-head" style="flex-wrap:wrap;gap:8px">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0">
          <span class="sd-vdot" style="background:${color}"></span>
          <span class="se-vname">${escHtml(vName)}</span>
          ${isRoleMode ? roleTargetPillHtml : `<span class="status">(${escHtml(vid)})</span>`}
          <span class="status">· ${escHtml(tubeText)}</span>
          ${editBtnHtml}
        </div>
        <div class="row2" style="margin:0;gap:8px">
          <button type="button" class="sd-eff-btn" data-sd-eff-btn="${escHtml(vid)}" aria-expanded="false" title="Choose effect (${escHtml(draft.type)})"><span class="sd-eff-btn-name">${escHtml(effMeta.name)}</span><span class="sd-eff-cat ${effMeta.category === 'Tube' ? 'is-tube' : ''}">${escHtml(effMeta.category)}</span><span aria-hidden="true">&#9662;</span></button>
          <button type="button" class="btn" data-sd-copy-fx="${escHtml(vid)}" style="padding:5px 9px;font-size:11px" title="Copy this virtual's effect type &amp; settings">Copy FX</button>
          ${pasteBtnHtml}
          ${cloneBtnHtml}
          <button type="button" class="tgl ${draft.muted ? 'on' : ''}" data-sd-mute="${escHtml(vid)}" style="padding:5px 9px;font-size:11px">${draft.muted ? 'Muted' : 'Mute'}</button>
          <button type="button" class="btn" data-sd-remove="${escHtml(vid)}" style="padding:5px 9px;font-size:11px;color:var(--bad)">Remove</button>
        </div>
      </div>
      ${buildDesignerMappingBarHtml(vid, draft)}
      ${palBarHtml}
      <div class="se-grid">${fieldsHtml || '<span class="status">No editable properties</span>'}</div>
    </div>`;
  }).join('');

  const applyCardMapping = async (vid, quiet) => {
    const draft = sdDraftVirtuals[vid];
    if(!draft) return;
    sdLastEditedVid = vid;
    const cfgPatch = readDesignerMappingBar(cardsEl, vid);
    draft.virtual_config = cfgPatch;
    renderDesignerVirtualCards();
    const targetVid = sdTargetMode === 'roles' ? (sdResolveDraftTargetMap(sdLayoutId)[vid]?.targetVid || '') : vid;
    if(sdLiveAuto && !draft.muted && targetVid){
      ensureDesignerSnapshot();
      try{
        await api('/virtuals', { method: 'POST', body: JSON.stringify({ id: targetVid, config: cfgPatch, runtime_only: true }) });
        if(virtualsCache[targetVid]?.config) Object.assign(virtualsCache[targetVid].config, cfgPatch);
        await pushDesignerLive(true);
      }catch(e){
        toast('Preview mapping update failed: ' + e.message, true);
        return;
      }
    }
    if(!quiet) toast('Applied mapping for this scene (click Save to persist)');
  };

  cardsEl.querySelectorAll('[data-sd-apply-map]').forEach(btn => {
    btn.addEventListener('click', () => applyCardMapping(btn.dataset.sdApplyMap, false));
  });

  cardsEl.querySelectorAll('[data-sd-map], [data-sd-rows], [data-sd-grp], [data-sd-rot]').forEach(el => {
    el.addEventListener('change', () => {
      const vid = el.dataset.sdMap || el.dataset.sdRows || el.dataset.sdGrp || el.dataset.sdRot;
      if(vid && sdLiveAuto) applyCardMapping(vid, true);
    });
  });

  cardsEl.querySelectorAll('[data-sd-reset-map]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const vid = btn.dataset.sdResetMap;
      const draft = sdDraftVirtuals[vid];
      if(!draft) return;
      sdLastEditedVid = vid;
      delete draft.virtual_config;
      const targetVid = (sdTargetMode === 'roles' && typeof sdResolveDraftTargetMap === 'function')
        ? (sdResolveDraftTargetMap(sdLayoutId)[vid]?.targetVid || '')
        : vid;
      if(sdLiveAuto && !draft.muted && targetVid && sdLiveSnapshot?.[targetVid]?.config){
        const baseCfg = sdLiveSnapshot[targetVid].config;
        const restorePatch = {
          mapping: baseCfg.mapping || 'span',
          rows: Number(baseCfg.rows) || 1,
          grouping: Number(baseCfg.grouping) || 1,
          rotate: Number(baseCfg.rotate) || 0,
        };
        try{
          await api('/virtuals', { method: 'POST', body: JSON.stringify({ id: targetVid, config: restorePatch, runtime_only: true }) });
          if(virtualsCache[targetVid]?.config) Object.assign(virtualsCache[targetVid].config, restorePatch);
        }catch(e){}
      }
      renderDesignerVirtualCards();
      if(sdLiveAuto && !draft.muted) await pushDesignerLive(true);
      toast('Reset mapping to virtual default');
    });
  });

  wireEffectFields(cardsEl, sdDraftVirtuals, (vid) => {
    if(!sdLiveAuto || sdDraftVirtuals[vid]?.muted) return false;
    sdLastEditedVid = vid;
    ensureDesignerSnapshot();
    scheduleDesignerPreview();
    if(sdTargetMode === 'roles'){
      const targetVid = sdResolveDraftTargetMap(sdLayoutId)[vid]?.targetVid || '';
      return targetVid || false;
    }
    return true;
  });

  cardsEl.querySelectorAll('[data-sd-pal-btn]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const vid = btn.dataset.sdPalBtn;
      if(vid) openDesignerPalettePicker(vid, btn);
    });
  });

  cardsEl.querySelectorAll('[data-sd-pal-quick]').forEach(btn => {
    btn.addEventListener('click', () => {
      const vid = btn.dataset.sdPalQuick;
      const idx = Number(btn.dataset.sdPalIdx);
      const pal = typeof PALETTES !== 'undefined' ? PALETTES[idx] : null;
      if(vid && pal) applyDesignerPalette(vid, pal);
    });
  });

  cardsEl.querySelectorAll('[data-sd-copy-fx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const vid = btn.dataset.sdCopyFx;
      const draft = sdDraftVirtuals[vid];
      if(!draft) return;
      const vName = virtualsCache[vid]?.config?.name || vid;
      const effMeta = getEffectMeta(draft.type);
      sdEffectClipboard = {
        type: draft.type,
        config: JSON.parse(JSON.stringify(draft.config || {})),
        sourceName: vName,
      };
      renderDesignerVirtualCards();
      toast(`Copied ${effMeta.name} settings from ${vName}`);
    });
  });

  cardsEl.querySelectorAll('[data-sd-paste-fx]').forEach(btn => {
    btn.addEventListener('click', async e => {
      const vid = btn.dataset.sdPasteFx;
      const draft = sdDraftVirtuals[vid];
      if(!draft || !sdEffectClipboard) return;
      const vName = virtualsCache[vid]?.config?.name || vid;
      const clip = sdEffectClipboard;
      const clipMeta = getEffectMeta(clip.type);
      sdLastEditedVid = vid;
      if(e.shiftKey && draft.type !== clip.type){
        const props = (typeof effectsSchema !== 'undefined' && effectsSchema[draft.type]?.schema?.properties) || {};
        const nextCfg = { ...(draft.config || {}) };
        let count = 0;
        for(const [k, v] of Object.entries(clip.config || {})){
          if(k === 'palette_slots' && v && typeof v === 'object'){
            const filteredSlots = {};
            for(const [sk, sv] of Object.entries(v)){
              if(Object.prototype.hasOwnProperty.call(props, sk)) filteredSlots[sk] = sv;
            }
            if(Object.keys(filteredSlots).length){
              nextCfg.palette_slots = filteredSlots;
              count++;
            }
          }else if(Object.prototype.hasOwnProperty.call(props, k)){
            nextCfg[k] = JSON.parse(JSON.stringify(v));
            count++;
          }
        }
        draft.config = nextCfg;
        renderDesignerVirtualCards();
        if(sdLiveAuto && !draft.muted){
          ensureDesignerSnapshot();
          await pushDesignerLive(true);
        }
        toast(`Pasted ${count} matching setting${count === 1 ? '' : 's'} onto ${vName}`);
      }else{
        draft.type = clip.type;
        draft.config = JSON.parse(JSON.stringify(clip.config || {}));
        renderDesignerVirtualCards();
        if(sdLiveAuto && !draft.muted){
          ensureDesignerSnapshot();
          await pushDesignerLive(true);
        }
        toast(`Pasted ${clipMeta.name} onto ${vName}`);
      }
    });
  });

  cardsEl.querySelectorAll('[data-sd-eff-btn]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const vid = btn.dataset.sdEffBtn;
      if(vid) openDesignerEffectPicker(vid, btn);
    });
  });

  cardsEl.querySelectorAll('[data-sd-edit-virt]').forEach(btn => {
    btn.addEventListener('click', () => {
      const vid = btn.dataset.sdEditVirt;
      if(vid) jumpToVirtualEditor(vid);
    });
  });

  cardsEl.querySelectorAll('[data-sd-add-copy]').forEach(btn => {
    btn.addEventListener('click', () => {
      const vid = btn.dataset.sdAddCopy;
      if(vid) addDesignerVirtualCopy(vid);
    });
  });

  cardsEl.querySelectorAll('[data-sd-mute]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const vid = btn.dataset.sdMute;
      if(!sdDraftVirtuals[vid]) return;
      const prevTarget = sdTargetMode === 'roles' ? (sdResolveDraftTargetMap(sdLayoutId)[vid]?.targetVid || '') : vid;
      sdDraftVirtuals[vid].muted = !sdDraftVirtuals[vid].muted;
      renderDesignerVirtualCards();
      renderDesignerCoverage();
      if(sdLiveAuto) await pushDesignerLive(true, sdDraftVirtuals[vid].muted && prevTarget ? [prevTarget] : []);
    });
  });

  cardsEl.querySelectorAll('[data-sd-remove]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const vid = btn.dataset.sdRemove;
      const prevTarget = sdTargetMode === 'roles' ? (sdResolveDraftTargetMap(sdLayoutId)[vid]?.targetVid || '') : vid;
      delete sdDraftVirtuals[vid];
      renderDesignerVirtChips();
      renderDesignerVirtualCards();
      renderDesignerCoverage();
      if(sdLiveAuto) await pushDesignerLive(true, prevTarget ? [prevTarget] : []);
    });
  });
}

function renderDesignerCoverage(){
  const summaryEl = $('#sdCoverageSummary');
  const barEl = $('#sdCoverageBar');
  if(!summaryEl || !barEl) return;

  const layout = layoutsCache[sdLayoutId];
  const devIds = layout && typeof getLayoutDevices === 'function' ? getLayoutDevices(layout) : [];
  if(!devIds.length){
    summaryEl.textContent = layout ? 'no tubes in layout' : 'no layout selected';
    barEl.innerHTML = '<span class="status">Assign tubes in Layouts &amp; Tubes to inspect coverage.</span>';
    return;
  }

  const devDrivers = new Map();
  for(const did of devIds) devDrivers.set(did, []);

  const draftEntries = Object.entries(sdDraftVirtuals);
  const resolvedMap = sdResolveDraftTargetMap(sdLayoutId);
  draftEntries.forEach(([vid, draft], idx) => {
    if(!draft || draft.muted) return;
    const targetVid = sdTargetMode === 'roles' ? (resolvedMap[vid]?.targetVid || '') : vid;
    if(!targetVid) return;
    const color = sdColorAt(idx);
    const vName = sdTargetMode === 'roles' ? `@${vid}` : (virtualsCache[targetVid]?.config?.name || targetVid);
    for(const did of getVirtualTubeIds(targetVid)){
      if(devDrivers.has(did)){
        devDrivers.get(did).push({ vid, name: vName, color });
      }
    }
  });

  let covered = 0, overlap = 0, empty = 0;
  for(const did of devIds){
    const list = devDrivers.get(did);
    if(list.length === 0) empty++;
    else{
      covered++;
      if(list.length >= 2) overlap++;
    }
  }

  summaryEl.textContent = `${covered}/${devIds.length} tubes covered · ${overlap} overlap · ${empty} empty`;
  barEl.innerHTML = devIds.map(did => {
    const drivers = devDrivers.get(did);
    const dName = devicesCache[did]?.config?.name || did;
    const cls = drivers.length === 0 ? 'is-empty' : (drivers.length >= 2 ? 'is-overlap' : 'is-ok');
    const dots = drivers.map(d => `<span class="sd-vdot" style="background:${d.color}"></span>`).join('');
    const warn = drivers.length >= 2 ? ' <span aria-hidden="true">&#9888;</span>' : '';
    const tip = drivers.length
      ? `Driven by: ${drivers.map(d => d.name).join(', ')}`
      : 'Empty: not driven by any active virtual in draft';
    const targetVid = drivers[0]?.vid || '';
    return `<button type="button" class="sd-tube-pill ${cls}" data-sd-tube="${escHtml(did)}" data-sd-target-vid="${escHtml(targetVid)}" title="${escHtml(tip)}">${dots}<span>${escHtml(dName)}</span>${warn}</button>`;
  }).join('');

  barEl.querySelectorAll('.sd-tube-pill[data-sd-target-vid]').forEach(pill => {
    pill.addEventListener('click', () => {
      const targetVid = pill.dataset.sdTargetVid;
      if(!targetVid) return;
      const card = $(`#sdVirtualCards .se-vcard[data-sd-vcard="${CSS.escape(targetVid)}"]`);
      if(card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  });
}

async function loadDesignerScene(sid){
  sdSceneId = (sid && scenesCache[sid]) ? sid : '';
  const sc = sdSceneId ? scenesCache[sdSceneId] : null;
  if($('#sdNameIn')) $('#sdNameIn').value = sc ? (sc.name || sdSceneId) : '';
  if($('#sdTagsIn')) $('#sdTagsIn').value = sc ? (sc.scene_tags || '') : '';
  if(typeof syncDesignerQuickTags === 'function') syncDesignerQuickTags();
  if($('#sdNotesIn')) $('#sdNotesIn').value = sdSceneId ? getSceneNotes(sdSceneId) : '';
  updateDesignerNotesPreview();

  sdDraftVirtuals = {};
  sdPreservedVirtuals = {};
  const isPort = !!(sc && typeof isPortableScene === 'function' && isPortableScene(sc));
  sdTargetMode = isPort ? 'roles' : 'virtuals';
  if(isPort){
    for(const [role, eff] of Object.entries(sc.roles || {})){
      if(eff && eff.type){
        const entry = {
          action: 'activate',
          type: eff.type,
          config: JSON.parse(JSON.stringify({ ...defaultEffectConfig(eff.type), ...(eff.config || {}) })),
          muted: false,
        };
        if(eff.virtual_config && typeof eff.virtual_config === 'object'){
          entry.virtual_config = JSON.parse(JSON.stringify(eff.virtual_config));
        }
        sdDraftVirtuals[role] = entry;
      }
    }
    if(sc.virtuals && typeof sc.virtuals === 'object'){
      for(const [vid, eff] of Object.entries(sc.virtuals)){
        if(eff && typeof eff === 'object' && Object.keys(eff).length){
          sdPreservedVirtuals[vid] = JSON.parse(JSON.stringify(eff));
        }
      }
    }
  }else if(sc && sc.virtuals){
    for(const [vid, eff] of Object.entries(sc.virtuals)){
      if(eff && eff.type){
        const entry = {
          action: 'activate',
          type: eff.type,
          config: JSON.parse(JSON.stringify({ ...defaultEffectConfig(eff.type), ...(eff.config || {}) })),
          muted: false,
        };
        if(eff.virtual_config && typeof eff.virtual_config === 'object'){
          entry.virtual_config = JSON.parse(JSON.stringify(eff.virtual_config));
        }
        sdDraftVirtuals[vid] = entry;
      }else if(eff && typeof eff === 'object'){
        sdPreservedVirtuals[vid] = JSON.parse(JSON.stringify(eff));
      }
    }
  }

  const activeVids = Object.keys(sdDraftVirtuals);
  if(sc && activeVids.length && !isPort){
    const curLayoutVirts = new Set(Object.keys(layoutsCache[sdLayoutId]?.virtuals || {}));
    const hasOverlap = activeVids.some(vid => curLayoutVirts.has(vid));
    if(!hasOverlap){
      const entries = typeof getOrderedLayoutEntries === 'function'
        ? getOrderedLayoutEntries(false)
        : Object.entries(layoutsCache || {});
      const match = entries.find(([, lp]) => {
        const lv = lp?.virtuals || {};
        return activeVids.some(vid => vid in lv);
      });
      if(match){
        let nextLid = match[0];
        if(match[1]?.parent_layout_id && layoutsCache[match[1].parent_layout_id]){
          nextLid = match[1].parent_layout_id;
        }
        sdLayoutId = nextLid;
        document.querySelectorAll('#sdLayoutPills [data-sd-layout]').forEach(b => {
          b.classList.toggle('cur', b.dataset.sdLayout === sdLayoutId);
        });
      }
    }
  }

  renderDesignerSceneList();
  renderDesignerVirtChips();
  renderDesignerVirtualCards();
  renderDesignerCoverage();
  scheduleDesignerPreview();
  if(sdLiveAuto && activeVids.length) await pushDesignerLive(true);
}

async function saveDesignerScene(){
  const name = ($('#sdNameIn')?.value || '').trim();
  if(!name){ toast('Enter a scene name', true); return; }
  if(!Object.keys(sdDraftVirtuals).length){ toast('Add at least one virtual to the scene', true); return; }

  const tags = [...new Set(
    ($('#sdTagsIn')?.value || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean)
  )].join(',');

  const layoutObj = layoutsCache[sdLayoutId];
  const revMap = {};
  if(layoutObj?.parent_layout_id && layoutObj.role_map){
    for(const [pVid, cVid] of Object.entries(layoutObj.role_map)){
      revMap[cVid] = pVid;
    }
  }

  const mergedVirtuals = {};
  for(const [vid, oldEff] of Object.entries(sdPreservedVirtuals)){
    const outVid = revMap[vid] || vid;
    mergedVirtuals[outVid] = JSON.parse(JSON.stringify(oldEff));
  }
  for(const [vid, draft] of Object.entries(sdDraftVirtuals)){
    if(!draft || !draft.type) continue;
    const entry = {
      action: 'activate',
      type: draft.type,
      config: JSON.parse(JSON.stringify(draft.config || {})),
    };
    if(draft.virtual_config && Object.keys(draft.virtual_config).length){
      entry.virtual_config = JSON.parse(JSON.stringify(draft.virtual_config));
    }
    const outVid = revMap[vid] || vid;
    mergedVirtuals[outVid] = entry;
  }

  const scene_notes = ($('#sdNotesIn')?.value || '').trim();
  const payload = { name, scene_tags: tags, scene_notes };
  if(sdTargetMode === 'roles'){
    const mergedRoles = {};
    for(const [role, draft] of Object.entries(sdDraftVirtuals)){
      if(!draft || !draft.type) continue;
      const entry = {
        action: 'activate',
        type: draft.type,
        config: JSON.parse(JSON.stringify(draft.config || {})),
      };
      if(draft.virtual_config && Object.keys(draft.virtual_config).length){
        entry.virtual_config = JSON.parse(JSON.stringify(draft.virtual_config));
      }
      mergedRoles[role] = entry;
    }
    payload.roles = mergedRoles;
    if(Object.keys(sdPreservedVirtuals).length){
      payload.virtuals = JSON.parse(JSON.stringify(sdPreservedVirtuals));
    }else{
      payload.virtuals = {};
    }
  }else{
    payload.virtuals = mergedVirtuals;
    payload.roles = null;
  }
  let existingEntry = null;
  if(sdSceneId && scenesCache[sdSceneId] && (scenesCache[sdSceneId]?.name || '').trim().toLowerCase() === name.toLowerCase()){
    existingEntry = [sdSceneId, scenesCache[sdSceneId]];
  }else{
    existingEntry = Object.entries(scenesCache || {}).find(([, sc]) => {
      if((sc?.name || '').trim().toLowerCase() !== name.toLowerCase()) return false;
      if(sdLayoutId && typeof sceneMatchesLayoutFor === 'function'){
        return sceneMatchesLayoutFor(sc, sdLayoutId);
      }
      return true;
    });
  }
  if(existingEntry){
    const [existingId, existingSc] = existingEntry;
    if(!(await uiConfirm(`Overwrite existing scene "${existingSc.name || existingId}"?`, { title: 'Overwrite Scene', okText: 'Overwrite' }))) return;
    payload.id = existingId;
  }

  try{
    const res = await api('/scenes', { method: 'POST', body: JSON.stringify(payload) });
    const savedId = res.scene?.id || payload.id || '';
    if(savedId) setLocalSceneNotes(savedId, scene_notes);
    toast(`${payload.id ? 'Updated' : 'Created'} scene "${name}"`);
    sdLiveSnapshot = null;
    await loadScenes();
    if(savedId) sdSceneId = savedId;
    updateDesignerNotesPreview();
    renderSceneDesigner();
  }catch(e){
    toast('Save scene failed: ' + e.message, true);
  }
}

function renderSceneDesigner({ syncActive = false } = {}){
  if(syncActive) sdSuppressAutoOpen = false;
  const allLayoutEntries = typeof getOrderedLayoutEntries === 'function'
    ? getOrderedLayoutEntries(false)
    : Object.entries(layoutsCache || {});
  const layoutEntries = allLayoutEntries.filter(([, lp]) => !lp?.parent_layout_id);
  if(sdLayoutId && layoutsCache[sdLayoutId]?.parent_layout_id && layoutsCache[layoutsCache[sdLayoutId].parent_layout_id]){
    sdLayoutId = layoutsCache[sdLayoutId].parent_layout_id;
  }
  if(!sdLayoutId || !layoutsCache[sdLayoutId]){
    let defId = (activeLayoutId && layoutsCache[activeLayoutId])
      ? activeLayoutId
      : (layoutEntries[0]?.[0] || '');
    if(defId && layoutsCache[defId]?.parent_layout_id && layoutsCache[layoutsCache[defId].parent_layout_id]){
      defId = layoutsCache[defId].parent_layout_id;
    }
    sdLayoutId = defId;
  }

  const parentIds = typeof getParentTemplateLayoutIds === 'function'
    ? getParentTemplateLayoutIds()
    : new Set(Object.values(layoutsCache || {}).map(lp => lp?.parent_layout_id).filter(Boolean));
  const pillsBox = $('#sdLayoutPills');
  if(pillsBox){
    if(!layoutEntries.length){
      pillsBox.innerHTML = '<span class="status">No layouts</span>';
    }else{
      pillsBox.innerHTML = layoutEntries.map(([lid, lp]) => {
        const isTemplate = parentIds.has(lid);
        const activeSid = getActiveSceneForDesignerLayout(lid);
        const activeName = activeSid ? (scenesCache[activeSid]?.name || activeSid) : '';
        const title = activeName ? `Active: ${activeName}` : (lp?.name || lid);
        return `<button type="button" class="sd-layout-pill ${lid === sdLayoutId ? 'cur' : ''}" data-sd-layout="${escHtml(lid)}" title="${escHtml(title)}">${activeSid ? '<span class="sd-lp-dot"></span>' : ''}<span>${escHtml(lp?.name || lid)}</span>${isTemplate ? '<span class="sd-lp-tpl">TPL</span>' : ''}</button>`;
      }).join('');
      pillsBox.querySelectorAll('[data-sd-layout]').forEach(btn => {
        btn.addEventListener('click', () => selectDesignerLayout(btn.dataset.sdLayout || ''));
      });
    }
  }

  const tplChildBadge = $('#sdTplChildBadge');
  if(tplChildBadge){
    if(sdLayoutId && parentIds.has(sdLayoutId)){
      const children = typeof getChildLayoutsForParent === 'function'
        ? getChildLayoutsForParent(sdLayoutId)
        : Object.entries(layoutsCache || {}).filter(([, cp]) => cp?.parent_layout_id === sdLayoutId);
      const activeChildren = children.filter(([, cp]) => cp.enabled !== false).map(([cid, cp]) => cp.name || cid);
      tplChildBadge.hidden = false;
      tplChildBadge.classList.toggle('is-active', activeChildren.length > 0);
      tplChildBadge.textContent = activeChildren.length
        ? `Active child: ${activeChildren.join(', ')}`
        : (children.length ? `${children.length} child layout${children.length === 1 ? '' : 's'} (none active)` : 'Template (no children)');
      tplChildBadge.title = children.length
        ? `Inherited by: ${children.map(([cid, cp]) => `${cp.name || cid}${cp.enabled !== false ? ' (Active)' : ''}`).join(', ')}`
        : 'Template layout with no child layouts yet';
    }else{
      tplChildBadge.hidden = true;
      tplChildBadge.textContent = '';
    }
  }

  if(!sdSuppressAutoOpen && sdLayoutId && (!sdSceneId || syncActive)){
    const autoSid = getActiveSceneForDesignerLayout(sdLayoutId);
    if(autoSid && autoSid !== sdSceneId){
      loadDesignerScene(autoSid);
      return;
    }
  }

  syncDesignerLiveUI();

  renderDesignerSceneList();
  renderDesignerVirtChips();
  renderDesignerVirtualCards();
  renderDesignerCoverage();
  scheduleDesignerPreview();
}

function getActiveSceneForDesignerLayout(lid){
  const lp = lid ? layoutsCache[lid] : null;
  if(!lp) return '';
  if(lp.enabled !== false && typeof getActiveSceneForScope === 'function'){
    const sid = getActiveSceneForScope(lid);
    if(sid && scenesCache[sid]) return sid;
  }
  if(lp.enabled !== false && typeof lastDeckScene !== 'undefined'){
    const direct = lastDeckScene[lid];
    if(direct && scenesCache[direct]) return direct;
  }
  for(const [cid, clp] of Object.entries(layoutsCache || {})){
    if(clp?.parent_layout_id === lid && clp.enabled !== false){
      const csid = typeof getActiveSceneForScope === 'function'
        ? getActiveSceneForScope(cid)
        : (typeof lastDeckScene !== 'undefined' ? lastDeckScene[cid] : '');
      if(csid && scenesCache[csid]) return csid;
    }
  }
  return '';
}

async function selectDesignerLayout(lid){
  if(!lid || lid === sdLayoutId) return;
  sdSuppressAutoOpen = false;
  sdLayoutId = lid;
  if(typeof syncVisSubscription === 'function') syncVisSubscription();
  // When authoring a Portable Roles scene, keep it open so the user can immediately
  // audition how it resolves onto the newly selected layout!
  if(sdTargetMode === 'roles' && Object.keys(sdDraftVirtuals).length){
    renderSceneDesigner();
    if(sdLiveAuto) await pushDesignerLive(true);
    return;
  }
  const activeSid = getActiveSceneForDesignerLayout(lid);
  if(activeSid && activeSid !== sdSceneId){
    loadDesignerScene(activeSid);
    return;
  }
  // If switching in concrete mode to a layout that has no active scene and doesn't own
  // the current draft's virtuals, clear the draft instead of pushing another layout's tubes.
  const targetVirts = layoutsCache[lid]?.virtuals || {};
  const draftVids = Object.keys(sdDraftVirtuals);
  if(draftVids.length && !draftVids.some(v => v in targetVirts)){
    sdSceneId = '';
    sdDraftVirtuals = {};
    sdPreservedVirtuals = {};
    if($('#sdNameIn')) $('#sdNameIn').value = '';
    if($('#sdTagsIn')) $('#sdTagsIn').value = '';
    if($('#sdNotesIn')) $('#sdNotesIn').value = '';
    renderSceneDesigner();
    return;
  }
  renderSceneDesigner();
  if(sdLiveAuto && Object.keys(sdDraftVirtuals).length) await pushDesignerLive(true);
}

function refreshSceneDesignerIfVisible(){
  const pane = $('#pane-designer');
  if(pane && !pane.hidden) renderSceneDesigner();
}

$('#sdNewBtn')?.addEventListener('click', () => {
  const prevName = (sdSceneId && scenesCache[sdSceneId]?.name) || $('#sdNameIn')?.value?.trim() || '';
  const suggested = (prevName && typeof suggestNextSceneVariantName === 'function')
    ? suggestNextSceneVariantName(prevName, sdLayoutId)
    : '';
  sdSuppressAutoOpen = true;
  sdSceneId = '';
  sdDraftVirtuals = {};
  sdPreservedVirtuals = {};
  const nameEl = $('#sdNameIn');
  if(nameEl) nameEl.value = suggested;
  if($('#sdTagsIn')) $('#sdTagsIn').value = '';
  if(typeof syncDesignerQuickTags === 'function') syncDesignerQuickTags();
  if($('#sdNotesIn')) $('#sdNotesIn').value = '';
  updateDesignerNotesPreview();
  renderSceneDesigner();
  if(nameEl && suggested){
    nameEl.focus();
    nameEl.select();
  }
});

$('#sdLiveAutoBtn')?.addEventListener('click', async () => {
  sdLiveAuto = !sdLiveAuto;
  syncDesignerLiveUI();
  if(sdLiveAuto){
    if(Object.keys(sdDraftVirtuals).length) await pushDesignerLive(true);
  }else if(sdLiveSnapshot){
    await revertDesignerLive();
  }
});

$('#sdRevertBtn')?.addEventListener('click', () => revertDesignerLive());
$('#sdSaveBtn')?.addEventListener('click', () => saveDesignerScene());

$('#sdDelBtn')?.addEventListener('click', async () => {
  if(!sdSceneId || !scenesCache[sdSceneId]){
    toast('Select a saved scene to delete', true);
    return;
  }
  const sName = scenesCache[sdSceneId].name || sdSceneId;
  if(!(await uiConfirm(`Delete scene "${sName}"?`, { title: 'Delete Scene', okText: 'Delete', danger: true }))) return;
  const deletedId = sdSceneId;
  const renames = [];
  if(typeof parseSceneVariantName === 'function' && typeof rankToRoman === 'function'){
    const delParsed = parseSceneVariantName(sName);
    if(delParsed.key){
      const scopeIds = (sdLayoutId && typeof sceneIdsForLayout === 'function')
        ? sceneIdsForLayout(sdLayoutId)
        : Object.keys(scenesCache || {});
      const siblings = [];
      for(const sid of scopeIds){
        if(sid === deletedId || !scenesCache[sid]) continue;
        const curName = scenesCache[sid].name || sid;
        const p = parseSceneVariantName(curName);
        if(p.key === delParsed.key){
          siblings.push({ id: sid, curName, base: p.base, rank: p.rank });
        }
      }
      if(siblings.length){
        siblings.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
        siblings.forEach((sib, idx) => {
          const targetRank = idx + 1;
          if(sib.rank !== targetRank){
            const newName = `${sib.base} ${rankToRoman(targetRank)}`;
            if(newName !== sib.curName){
              renames.push({ id: sib.id, newName });
            }
          }
        });
      }
    }
  }
  let deleted = false;
  try{
    await api('/scenes', { method: 'DELETE', body: JSON.stringify({ id: deletedId }) });
    deleted = true;
  }catch(e){
    toast('Delete failed: ' + e.message, true);
    return;
  }
  let renameErr = null;
  if(renames.length){
    try{
      await Promise.all(renames.map(r =>
        api('/scenes', { method: 'PUT', body: JSON.stringify({ id: r.id, action: 'rename', name: r.newName }) })
      ));
      toast(`Deleted "${sName}" — shifted ${renames.length} variant${renames.length > 1 ? 's' : ''} down`);
    }catch(e){
      renameErr = e;
      toast(`Deleted "${sName}", but variant rename failed: ` + e.message, true);
    }
  }else{
    toast(`Deleted "${sName}"`);
  }
  if(deleted){
    sdSceneId = '';
    sdDraftVirtuals = {};
    sdPreservedVirtuals = {};
    setLocalSceneNotes(deletedId, '');
    if($('#sdNameIn')) $('#sdNameIn').value = '';
    if($('#sdTagsIn')) $('#sdTagsIn').value = '';
    if(typeof syncDesignerQuickTags === 'function') syncDesignerQuickTags();
    if($('#sdNotesIn')) $('#sdNotesIn').value = '';
    updateDesignerNotesPreview();
    await loadScenes();
    renderSceneDesigner();
  }
});

function syncDesignerQuickTags(){
  const inp = $('#sdTagsIn');
  const box = $('#sdQuickTags');
  if(!inp || !box) return;
  const cur = new Set(inp.value.split(',').map(t => t.trim().toLowerCase()).filter(Boolean));
  box.querySelectorAll('[data-qtag]').forEach(b => {
    const tag = b.dataset.qtag;
    const active = cur.has(tag);
    b.classList.toggle('on', active);
    b.setAttribute('aria-pressed', active ? 'true' : 'false');
    b.textContent = (active ? '✓ ' : '+ ') + tag;
  });
}

let _sdTagsSaveT = null;
async function autoSaveDesignerTags(targetSceneId, rawTags){
  const sid = targetSceneId || sdSceneId;
  if(!sid || !scenesCache[sid]) return;
  const sc = scenesCache[sid];
  const src = rawTags !== undefined ? rawTags : ($('#sdTagsIn')?.value || '');
  const tags = [...new Set(
    String(src).split(',').map(t => t.trim().toLowerCase()).filter(Boolean)
  )].join(',');
  if((sc.scene_tags || '') === tags) return;
  const payload = {
    id: sid,
    name: sc.name || sid,
    scene_tags: tags,
    virtuals: sc.virtuals || {},
  };
  if(sc.roles !== undefined) payload.roles = sc.roles;
  if(sc.scene_notes !== undefined) payload.scene_notes = sc.scene_notes;
  if(sc.scene_group !== undefined) payload.scene_group = sc.scene_group;
  if(sc.variant_label !== undefined) payload.variant_label = sc.variant_label;
  try{
    await api('/scenes', { method: 'POST', body: JSON.stringify(payload) });
    sc.scene_tags = tags;
    renderDesignerSceneList();
    if(typeof renderScenes === 'function') renderScenes();
    if(typeof renderLiveSceneTriggerSelects === 'function') renderLiveSceneTriggerSelects();
  }catch(e){
    toast('Tag save failed: ' + e.message, true);
  }
}

$('#sdTagsIn')?.addEventListener('input', e => {
  syncDesignerQuickTags();
  const sid = sdSceneId;
  const val = e.target.value;
  clearTimeout(_sdTagsSaveT);
  _sdTagsSaveT = setTimeout(() => autoSaveDesignerTags(sid, val), 400);
});

$('#sdQuickTags')?.addEventListener('click', e => {
  const b = e.target.closest('[data-qtag]');
  const inp = $('#sdTagsIn');
  if(!b || !inp) return;
  const tag = b.dataset.qtag;
  const cur = new Set(inp.value.split(',').map(t => t.trim().toLowerCase()).filter(Boolean));
  if(cur.has(tag)) cur.delete(tag);
  else cur.add(tag);
  inp.value = [...cur].join(', ');
  syncDesignerQuickTags();
  clearTimeout(_sdTagsSaveT);
  autoSaveDesignerTags();
});

$('#sdSceneSearch')?.addEventListener('input', renderDesignerSceneList);
$('#sdVisFilterSel')?.addEventListener('change', renderDesignerSceneList);
$('#sdAllScenesChk')?.addEventListener('change', () => {
  renderDesignerSceneList();
});
$('#sdShowAllVirtChk')?.addEventListener('change', renderDesignerVirtChips);
$('#sdVirtSearch')?.addEventListener('input', renderDesignerVirtChips);

let _sdNotesSaveT = null;
async function autoSaveDesignerNotes(targetSceneId, text, force = false){
  const sid = targetSceneId || sdSceneId;
  if(!sid || !scenesCache[sid]) return;
  const sc = scenesCache[sid];
  const notes = String(text !== undefined ? text : ($('#sdNotesIn')?.value || '')).trim();
  if(!force && (sc.scene_notes || '').trim() === notes) return;
  const payload = {
    id: sid,
    name: sc.name || sid,
    scene_tags: sc.scene_tags || '',
    scene_notes: notes,
    virtuals: sc.virtuals || {},
  };
  if(sc.roles !== undefined) payload.roles = sc.roles;
  if(sc.scene_group !== undefined) payload.scene_group = sc.scene_group;
  if(sc.variant_label !== undefined) payload.variant_label = sc.variant_label;
  try{
    await api('/scenes', { method: 'POST', body: JSON.stringify(payload) });
    sc.scene_notes = notes;
    setLocalSceneNotes(sid, notes);
  }catch(e){
    toast('Note save failed: ' + e.message, true);
  }
}

async function migrateLocalSceneNotesToConfig(){
  if(localStorage.getItem('ledfx_scene_notes_migrated_v1') === '1') return;
  const entries = Object.entries(localSceneNotes || {}).filter(([sid, txt]) => {
    const sc = scenesCache?.[sid];
    return sc && typeof txt === 'string' && txt.trim() && !(sc.scene_notes || '').trim();
  });
  for(const [sid, txt] of entries){
    await autoSaveDesignerNotes(sid, txt);
  }
  try{ localStorage.setItem('ledfx_scene_notes_migrated_v1', '1'); }catch(e){}
}
window.migrateLocalSceneNotesToConfig = migrateLocalSceneNotesToConfig;

(() => {
  const box = $('#sdNotesBox');
  if(box){
    try{ box.open = localStorage.getItem(SD_NOTES_OPEN_KEY) !== '0'; }catch(e){ box.open = true; }
    box.addEventListener('toggle', () => {
      try{ localStorage.setItem(SD_NOTES_OPEN_KEY, box.open ? '1' : '0'); }catch(e){}
    });
  }
  $('#sdNotesIn')?.addEventListener('input', e => {
    updateDesignerNotesPreview();
    if(sdSceneId){
      const sid = sdSceneId;
      const val = e.target.value;
      setLocalSceneNotes(sid, val);
      renderDesignerSceneList();
      clearTimeout(_sdNotesSaveT);
      _sdNotesSaveT = setTimeout(() => autoSaveDesignerNotes(sid, val, true), 500);
    }
  });
})();

function convertDesignerDraftToPortable(){
  const sem = (typeof effectiveSemanticRoles === 'function' && sdLayoutId) ? effectiveSemanticRoles(sdLayoutId) : {};
  const invSem = {};
  const roleOrder = typeof CANONICAL_ROLES !== 'undefined' ? CANONICAL_ROLES : Object.keys(sem);
  for(const role of roleOrder){
    if(sem[role] && !invSem[sem[role]]) invSem[sem[role]] = role;
  }
  const nextRoles = {};
  const keptVirtuals = { ...sdPreservedVirtuals };
  let converted = 0;
  for(const [vid, draft] of Object.entries(sdDraftVirtuals || {})){
    if(!draft || !draft.type) continue;
    const role = invSem[vid] || (typeof inferRoleForVirtual === 'function' ? inferRoleForVirtual(vid) : null);
    if(role && !(role in nextRoles)){
      nextRoles[role] = JSON.parse(JSON.stringify(draft));
      converted++;
    }else if(role && (role in nextRoles)){
      // Secondary alias mapping to an already-claimed role: keep in preserved virtuals so nothing is lost.
      keptVirtuals[vid] = {
        action: 'activate',
        type: draft.type,
        config: JSON.parse(JSON.stringify(draft.config || {})),
        ...(draft.virtual_config ? { virtual_config: JSON.parse(JSON.stringify(draft.virtual_config)) } : {}),
      };
    }else{
      // Non-tube (e.g. DMX) virtual stays concrete alongside portable tube roles.
      keptVirtuals[vid] = {
        action: 'activate',
        type: draft.type,
        config: JSON.parse(JSON.stringify(draft.config || {})),
        ...(draft.virtual_config ? { virtual_config: JSON.parse(JSON.stringify(draft.virtual_config)) } : {}),
      };
    }
  }
  if(!converted && Object.keys(sdDraftVirtuals || {}).length){
    toast('No tube virtuals in this draft could be mapped to semantic roles', true);
    return false;
  }
  sdTargetMode = 'roles';
  sdDraftVirtuals = nextRoles;
  sdPreservedVirtuals = keptVirtuals;
  renderDesignerVirtChips();
  renderDesignerVirtualCards();
  renderDesignerCoverage();
  scheduleDesignerPreview();
  if(converted) toast(`Converted ${converted} virtual${converted === 1 ? '' : 's'} to Portable Roles (click Save to persist)`);
  return true;
}

function convertDesignerDraftToConcrete(){
  const resolved = sdResolveDraftTargetMap(sdLayoutId);
  const nextVirts = {};
  for(const item of Object.values(resolved)){
    if(!item || !item.draft) continue;
    const targetVid = item.targetVid || item.shadowedTargetVid || '';
    if(!targetVid || (targetVid in nextVirts)) continue;
    const draftCopy = JSON.parse(JSON.stringify(item.draft));
    if(item.extraVirtualConfig && !draftCopy.virtual_config){
      draftCopy.virtual_config = { ...item.extraVirtualConfig };
    }
    nextVirts[targetVid] = draftCopy;
  }
  sdTargetMode = 'virtuals';
  sdDraftVirtuals = nextVirts;
  renderDesignerVirtChips();
  renderDesignerVirtualCards();
  renderDesignerCoverage();
  scheduleDesignerPreview();
}

$('#sdTargetModeSeg')?.addEventListener('click', e => {
  const btn = e.target.closest('[data-sd-mode]');
  if(!btn) return;
  const nextMode = btn.dataset.sdMode;
  if(!nextMode || nextMode === sdTargetMode) return;
  if(nextMode === 'roles'){
    if(Object.keys(sdDraftVirtuals || {}).length){
      convertDesignerDraftToPortable();
    }else{
      sdTargetMode = 'roles';
      renderDesignerVirtChips();
      renderDesignerVirtualCards();
      renderDesignerCoverage();
    }
  }else{
    if(Object.keys(sdDraftVirtuals || {}).length){
      convertDesignerDraftToConcrete();
    }else{
      sdTargetMode = 'virtuals';
      renderDesignerVirtChips();
      renderDesignerVirtualCards();
      renderDesignerCoverage();
    }
  }
});

$('#sdConvertPortableBtn')?.addEventListener('click', () => {
  convertDesignerDraftToPortable();
});

refreshSceneDesignerIfVisible();

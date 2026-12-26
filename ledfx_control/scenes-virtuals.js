let backendActiveSceneId = '';

const ROMAN_RANK = { I:1, II:2, III:3, IV:4, V:5, VI:6, VII:7, VIII:8, IX:9, X:10, XI:11, XII:12, XIII:13, XIV:14, XV:15, XVI:16, XVII:17, XVIII:18, XIX:19, XX:20 };
const ROMAN_NUMERALS = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX'];
const lastGroupVariant = {};
const variantCycleState = {};

function rankToRoman(n){
  const i = Math.max(1, Math.round(Number(n) || 1));
  return i < ROMAN_NUMERALS.length ? ROMAN_NUMERALS[i] : String(i);
}

function parseSceneVariantName(name){
  const trimmed = String(name || '').trim();
  const m = trimmed.match(/^(.*?)\s+(XX|XIX|XVIII|XVII|XVI|XV|XIV|XIII|XII|XI|X|IX|IV|VI{0,3}|I{1,3})$/i);
  if(m){
    const roman = m[2].toUpperCase();
    const rank = ROMAN_RANK[roman];
    if(rank && m[1].trim()){
      const base = m[1].trim();
      return { base, key: base.toLowerCase(), roman, rank };
    }
  }
  return { base: trimmed, key: trimmed.toLowerCase(), roman: 'I', rank: 1 };
}

function sceneIdsForLayout(layoutId){
  const all = Object.keys(scenesCache || {});
  if(!layoutId || typeof sceneMatchesLayoutFor !== 'function') return all;
  return all.filter(sid => scenesCache[sid] && sceneMatchesLayoutFor(scenesCache[sid], layoutId));
}

function suggestNextSceneVariantName(currentName, layoutId){
  const trimmed = String(currentName || '').trim();
  if(!trimmed) return '';
  const parsed = parseSceneVariantName(trimmed);
  if(!parsed.base) return '';
  let maxRank = parsed.rank || 1;
  const scopeIds = (layoutId && typeof sceneIdsForLayout === 'function')
    ? sceneIdsForLayout(layoutId)
    : Object.keys(scenesCache || {});
  for(const sid of scopeIds){
    const sc = scenesCache[sid];
    if(!sc) continue;
    const p = parseSceneVariantName(sc.name || sid);
    if(p.key === parsed.key && p.rank > maxRank){
      maxRank = p.rank;
    }
  }
  return `${parsed.base} ${rankToRoman(maxRank + 1)}`;
}

function groupScenesByRoman(ids){
  const map = new Map();
  const order = [];
  for(const id of ids){
    const rawName = scenesCache[id]?.name || id;
    const parsed = parseSceneVariantName(rawName);
    const k = parsed.key || id.toLowerCase();
    if(!map.has(k)){
      map.set(k, {
        baseKey: k,
        displayName: parsed.base || rawName,
        variants: [],
      });
      order.push(k);
    }
    const g = map.get(k);
    if(parsed.base && parsed.base.length < g.displayName.length){
      g.displayName = parsed.base;
    }
    g.variants.push({
      id,
      name: rawName,
      roman: parsed.roman,
      rank: parsed.rank,
    });
  }
  return order.map(k => {
    const g = map.get(k);
    g.variants.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
    const seenRank = new Map();
    for(const v of g.variants){
      const cnt = (seenRank.get(v.roman) || 0) + 1;
      seenRank.set(v.roman, cnt);
      v.label = cnt === 1 ? v.roman : `${v.roman} (${cnt})`;
    }
    const primary = g.variants[0];
    if(g.variants.length === 1 && primary?.name){
      g.displayName = primary.name;
    }
    const tagSet = new Set();
    for(const v of g.variants){
      for(const t of getSceneTags(scenesCache[v.id])){
        if(!(typeof HIDDEN_MAIN_TAGS !== 'undefined' && HIDDEN_MAIN_TAGS.has(t))) tagSet.add(t);
      }
    }
    return {
      baseKey: g.baseKey,
      displayName: g.displayName,
      primaryId: primary.id,
      variants: g.variants,
      allTags: [...tagSet],
    };
  }).sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base', numeric: true }));
}

function sceneEffectGlyphSvg(effTypes){
  const list = (effTypes || []).map(x => String(x || '').toLowerCase());
  const t = list.join(' ');
  let inner = '';
  if(/strobe|kick_strobe|real_strobe|hit|bolt/.test(t)){
    inner = '<path d="M13.5 2.5L6.5 13h4.5l-.8 8.5L17.5 11H13l.5-8.5z" fill="currentColor"/>';
  }else if(/fluorescent/.test(t)){
    inner = '<rect x="3" y="9.5" width="18" height="5" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M7 9.5v5M17 9.5v5M12 4.5v2.2M12 17.3v2.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>';
  }else if(/monolith|shadow/.test(t)){
    inner = '<rect x="7" y="3" width="10" height="18" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M5 10h14M5 14.5h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>';
  }else if(/beat_flash|split_vu|piston|gate|\bbar\b/.test(t)){
    inner = '<rect x="3" y="4" width="11" height="3.2" rx="1.5" fill="currentColor"/><rect x="9" y="10.4" width="12" height="3.2" rx="1.5" fill="currentColor"/><rect x="4" y="16.8" width="10" height="3.2" rx="1.5" fill="currentColor" opacity=".72"/>';
  }else if(/beat_pulse|echo|halo|concentric|ring|ripple/.test(t)){
    inner = '<circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-dasharray="9 4"/>';
  }else if(/helix|lighthouse|vortex|interference|tiktok/.test(t)){
    inner = '<path d="M5 4c5 3.5 9 12.5 14 16M19 4c-5 3.5-9 12.5-14 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/>';
  }else if(/scan|relay|band_play/.test(t)){
    inner = '<path d="M3 12h18" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" opacity=".55"/><circle cx="7" cy="12" r="2.6" fill="currentColor"/><circle cx="16.5" cy="12" r="2.1" fill="currentColor" opacity=".78"/>';
  }else if(/twinkle|rain|sparkle|star|melt/.test(t)){
    inner = '<path d="M6 4v7.5M12 7v10M18 4v8.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="6" cy="16.5" r="1.4" fill="currentColor"/><circle cx="18" cy="17.5" r="1.4" fill="currentColor"/>';
  }else if(/solid|single/.test(t)){
    inner = '<rect x="5" y="5" width="14" height="14" rx="3.5" fill="currentColor" opacity=".82"/>';
  }else{
    inner = '<path d="M2.5 12c2.8-6.5 4.8-6.5 7.6 0s4.8 6.5 7.6 0 2.6-4.5 3.8-1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>';
  }
  return `<svg class="scene-ico" viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
}

function buildSceneCardVisuals(repScene, variants, chosenActive){
  const activeEffs = Object.entries(repScene?.virtuals || {}).filter(([,eff]) => eff && eff.type);
  const types = [...new Set(activeEffs.map(([,eff]) => eff.type))];
  const cols = (typeof extractSceneColors === 'function' ? extractSceneColors(repScene) : null) || [];
  const c1 = cols[0] || '';
  const c2 = cols[1] || c1;
  const styleAttr = c1 ? `style="--sc-c1:${escHtml(c1)};--sc-c2:${escHtml(c2)}"` : '';
  const glyphHtml = sceneEffectGlyphSvg(types);
  const pipsHtml = (variants && variants.length >= 2)
    ? `<div class="scene-pips" aria-label="Variants">${variants.map(v => {
        const on = v.id === chosenActive;
        return `<span class="scene-pip ${on ? 'on' : ''}" data-var-id="${escHtml(v.id)}" title="${escHtml(v.label + ': ' + v.name)}"></span>`;
      }).join('')}</div>`
    : '';
  return { styleAttr, glyphHtml, pipsHtml, types, activeEffs };
}
window.buildSceneCardVisuals = buildSceneCardVisuals;

function getVariantCycle(scopeKey){
  if(!variantCycleState[scopeKey]){
    variantCycleState[scopeKey] = { on: false, div: '16b', rand: false, nextAt: 0, busy: false };
  }
  return variantCycleState[scopeKey];
}

function getVisibleSceneIdsForScope(deckId){
  const allIds = Object.keys(scenesCache || {});
  if(deckId){
    return allIds.filter(sid => !isSceneHidden(sid) && sceneMatchesLayoutFor(scenesCache[sid], deckId));
  }
  return allIds.filter(sid => !isSceneHidden(sid) && sceneMatchesLayout(scenesCache[sid]));
}

function getActiveSceneForScope(deckId){
  const ids = getVisibleSceneIdsForScope(deckId);
  if(!ids.length) return '';
  const preferred = deckId ? lastDeckScene[deckId] : (activeDeckId ? lastDeckScene[activeDeckId] : lastScene);
  if(preferred && ids.includes(preferred)) return preferred;
  const scopeLid = deckId || activeDeckId || '';
  const activeIds = ids.filter(sid => isSceneLiveActive(scenesCache[sid], scopeLid));
  if(preferred && activeIds.includes(preferred)) return preferred;
  if(!deckId && !activeDeckId && backendActiveSceneId && activeIds.includes(backendActiveSceneId)) return backendActiveSceneId;
  return activeIds[0] || '';
}

function renderVariantBarInto(barEl, scopeKey, deckId, visibleIds, activeSid){
  if(!barEl) return;
  if(!activeSid){
    barEl.hidden = true;
    barEl.innerHTML = '';
    return;
  }
  const groups = groupScenesByRoman(visibleIds);
  const grp = groups.find(g => g.variants.some(v => v.id === activeSid));
  if(!grp || grp.variants.length < 2){
    barEl.hidden = true;
    barEl.innerHTML = '';
    return;
  }
  const vc = getVariantCycle(scopeKey);
  const keepOn = typeof isKeepPalette === 'function' && isKeepPalette(deckId || '');
  const pillsHtml = grp.variants.map(v =>
    `<button type="button" class="variant-pill ${v.id === activeSid ? 'cur' : ''}" data-var-sid="${escHtml(v.id)}" title="${escHtml(v.name)}">${escHtml(v.label)}</button>`
  ).join('');
  barEl.innerHTML = `
    <span class="variant-bar-lbl">${escHtml(grp.displayName)}</span>
    <div class="variant-pills">${pillsHtml}</div>
    <div class="variant-cyc">
      <button type="button" class="tgl ${keepOn ? 'on' : ''}" data-keep-pal="${escHtml(deckId || '')}" aria-pressed="${keepOn ? 'true' : 'false'}" title="Keep the active palette when switching scenes &amp; variants on this layout">Keep Pal</button>
      <button type="button" class="tgl ${vc.on ? 'on' : ''}" data-vcyc-btn title="Cycle through ${escHtml(grp.displayName)} variants">${vc.on ? 'Var Cycle ON' : 'Var Cycle OFF'}</button>
      <select data-vcyc-div title="Variant switch interval">
        <option value="4b" ${vc.div==='4b'?'selected':''}>1 Bar</option>
        <option value="8b" ${vc.div==='8b'?'selected':''}>2 Bars</option>
        <option value="16b" ${vc.div==='16b'?'selected':''}>4 Bars</option>
        <option value="32b" ${vc.div==='32b'?'selected':''}>8 Bars</option>
        <option value="15s" ${vc.div==='15s'?'selected':''}>15 s</option>
        <option value="30s" ${vc.div==='30s'?'selected':''}>30 s</option>
      </select>
      <button type="button" class="tgl ${vc.rand ? 'on' : ''}" data-vcyc-rand title="Toggle sequential vs random variant order">${vc.rand ? 'Rnd' : 'Seq'}</button>
    </div>`;
  barEl.hidden = false;

  barEl.querySelector('[data-keep-pal]')?.addEventListener('click', e => {
    e.stopPropagation();
    if(typeof toggleKeepPalette === 'function') toggleKeepPalette(deckId || '');
  });

  barEl.querySelectorAll('[data-var-sid]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const vid = btn.dataset.varSid;
      if(vid) activateScene(vid, deckId);
    });
  });
  barEl.querySelector('[data-vcyc-btn]')?.addEventListener('click', e => {
    e.stopPropagation();
    vc.on = !vc.on;
    vc.nextAt = Date.now() + (typeof sceneIntervalMs === 'function' ? sceneIntervalMs(vc.div) : 8000);
    syncVariantBars();
  });
  barEl.querySelector('[data-vcyc-div]')?.addEventListener('change', e => {
    e.stopPropagation();
    vc.div = e.target.value || '16b';
    if(vc.on) vc.nextAt = Date.now() + (typeof sceneIntervalMs === 'function' ? sceneIntervalMs(vc.div) : 8000);
    syncVariantBars();
  });
  barEl.querySelector('[data-vcyc-rand]')?.addEventListener('click', e => {
    e.stopPropagation();
    vc.rand = !vc.rand;
    syncVariantBars();
  });
}

function syncVariantBars(){
  const mainBar = $('#sceneVariantBar');
  if(mainBar){
    const mainScope = activeDeckId || '__main__';
    const mainIds = getVisibleSceneIdsForScope(activeDeckId);
    const mainActive = getActiveSceneForScope(activeDeckId);
    renderVariantBarInto(mainBar, mainScope, activeDeckId, mainIds, mainActive);
  }
  document.querySelectorAll('.lprev-card[data-deck]').forEach(card => {
    const did = card.dataset.deck;
    const bar = card.querySelector('[data-variant-bar]');
    if(!did || !bar) return;
    const deckIds = getVisibleSceneIdsForScope(did);
    const deckActive = getActiveSceneForScope(did);
    renderVariantBarInto(bar, did, did, deckIds, deckActive);
  });
}

function stepVariantCycler(scopeKey){
  const vc = getVariantCycle(scopeKey);
  if(vc.busy) return;
  if(scopeKey !== '__main__' && (!layoutsCache[scopeKey] || layoutsCache[scopeKey].enabled === false)){
    vc.on = false;
    return;
  }
  const deckId = scopeKey === '__main__' ? (activeDeckId || '') : scopeKey;
  const visibleIds = getVisibleSceneIdsForScope(deckId);
  const activeSid = getActiveSceneForScope(deckId);
  if(!activeSid || !visibleIds.length) return;
  const groups = groupScenesByRoman(visibleIds);
  const grp = groups.find(g => g.variants.some(v => v.id === activeSid));
  if(!grp || grp.variants.length < 2) return;
  const curIdx = Math.max(0, grp.variants.findIndex(v => v.id === activeSid));
  let nextIdx;
  if(vc.rand){
    const choices = grp.variants.map((_, i) => i).filter(i => i !== curIdx);
    nextIdx = choices[Math.floor(Math.random() * choices.length)] ?? ((curIdx + 1) % grp.variants.length);
  }else{
    nextIdx = (curIdx + 1) % grp.variants.length;
  }
  const next = grp.variants[nextIdx];
  if(!next) return;
  vc.busy = true;
  Promise.resolve(activateScene(next.id, deckId, { forceNow: true })).finally(() => { vc.busy = false; });
}

function tickVariantCyclers(now){
  for(const [scopeKey, vc] of Object.entries(variantCycleState)){
    if(!vc.on || vc.busy) continue;
    if(scopeKey !== '__main__' && (!layoutsCache[scopeKey] || layoutsCache[scopeKey].enabled === false)){
      vc.on = false;
      continue;
    }
    const interval = typeof sceneIntervalMs === 'function' ? sceneIntervalMs(vc.div) : 8000;
    if(now >= vc.nextAt){
      vc.nextAt = now + interval;
      stepVariantCycler(scopeKey);
    }
  }
}

function renderScenes(){
  const el = $('#scenes');
  const allIds = Object.keys(scenesCache);
  if(!allIds.length){
    el.innerHTML = '<div class="empty">No scenes saved in LedFx yet.</div>';
    if(typeof renderSceneEditor === 'function' && !cloningVirtualInEditor) renderSceneEditor('');
    if(typeof syncDropQueueUI === 'function') syncDropQueueUI();
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    return;
  }
  const ids = allIds.filter(id => !isSceneHidden(id) && sceneMatchesLayout(scenesCache[id]));
  if(!ids.length){
    el.innerHTML = '<div class="empty">No scenes match this layout tag. Click "All Scenes" to show everything.</div>';
    if(typeof renderSceneEditor === 'function' && !cloningVirtualInEditor) renderSceneEditor('');
    if(typeof syncDropQueueUI === 'function') syncDropQueueUI();
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    return;
  }
  const activeIds = ids.filter(id => isSceneLiveActive(scenesCache[id], activeDeckId));
  const deckLast = activeDeckId ? lastDeckScene[activeDeckId] : lastScene;
  let chosenActive = null;
  if(deckLast && activeIds.includes(deckLast)){
    chosenActive = deckLast;
  }else if(lastScene && activeIds.includes(lastScene)){
    chosenActive = lastScene;
  }else if(backendActiveSceneId && activeIds.includes(backendActiveSceneId)){
    chosenActive = backendActiveSceneId;
  }else if(activeIds.length){
    chosenActive = activeIds.sort((a,b)=>{
      const ca = Object.values(scenesCache[a]?.virtuals||{}).filter(e=>e&&e.type).length;
      const cb = Object.values(scenesCache[b]?.virtuals||{}).filter(e=>e&&e.type).length;
      return cb - ca;
    })[0];
  }
  if(chosenActive){
    syncSceneDisplay(chosenActive);
    if(activeDeckId) lastDeckScene[activeDeckId] = chosenActive;
  }
  if(typeof renderSceneEditor === 'function' && !cloningVirtualInEditor){
    const edTarget = activeDeckId ? (chosenActive || '') : '';
    if(!activeDeckId || editingSceneId !== edTarget || !Object.keys(sceneDraftVirtuals).length){
      renderSceneEditor(edTarget);
    }
  }
  const groups = groupScenesByRoman(ids);
  const scopeKey = activeDeckId || '__main__';
  if(chosenActive){
    const curParsed = parseSceneVariantName(scenesCache[chosenActive]?.name || chosenActive);
    lastGroupVariant[`${scopeKey}::${curParsed.key}`] = chosenActive;
  }
  el.innerHTML = groups.map(g => {
    const repId = g.primaryId;
    const repScene = scenesCache[repId];
    const vis = buildSceneCardVisuals(repScene, g.variants, chosenActive);
    const activeEffs = vis.activeEffs;
    const types = vis.types;
    const summary = types.length
      ? (types.length <= 2 ? types.join(' + ') : `${types[0]} +${types.length - 1}`) + ` · ${activeEffs.length}v`
      : 'no active effects';
    const segStyles = [...new Set(activeEffs.map(([,eff]) => sceneSegmentStyle(eff)))];
    const strip = segStyles.length
      ? segStyles.map(st => `<span style="${st}"></span>`).join('')
      : '<span style="background:var(--panel2);opacity:.4"></span>';
    const tip = g.variants.length > 1
      ? g.variants.map(v => `${v.label}: ${v.name}`).join('\n')
      : (activeEffs.length
          ? activeEffs.map(([vid, eff]) => `${vid}: ${eff.preset ? `${eff.type} (${eff.preset})` : eff.type}`).join('\n')
          : 'No active effects in this scene');
    const isCur = g.variants.some(v => v.id === chosenActive);
    const activePool = activeDeckId ? getDeckSceneCycle(activeDeckId).pool : sceneCycleSelected;
    const inPool = !activePool || g.variants.some(v => activePool.has(v.id));
    const groupIdsStr = g.variants.map(v => v.id).join(',');
    const tagTip = g.allTags.length ? `\nTags: ${g.allTags.join(', ')}` : '';
    return `<button class="scene ${isCur?'cur':''}" ${vis.styleAttr} data-id="${escHtml(repId)}" data-group-key="${escHtml(g.baseKey)}" data-group-ids="${escHtml(groupIdsStr)}" data-tags="${escHtml(g.allTags.join(','))}" data-fullname="${escHtml(g.displayName)}" title="${escHtml(tip + tagTip)}">
      <div class="scene-head">${vis.glyphHtml}<span class="scene-name">${escHtml(g.displayName)}</span><span class="cyc-pick ${inPool?'on':''}" data-scyc="${escHtml(repId)}" data-group-ids="${escHtml(groupIdsStr)}" title="Include in scene cycle">${inPool?'&#10003;':''}</span></div>
      ${renderTagBadges(g.allTags)}
      ${vis.pipsHtml}
      <div class="scene-strip">${strip}</div>
    </button>`;
  }).join('');
  el.querySelectorAll('.scene').forEach(b => {
    const resolveTargetId = () => {
      const groupIds = (b.dataset.groupIds || b.dataset.id || '').split(',').filter(Boolean);
      const activeSid = getActiveSceneForScope(activeDeckId || '');
      if(groupIds.length >= 2 && activeSid && groupIds.includes(activeSid)){
        const idx = groupIds.indexOf(activeSid);
        return groupIds[(idx + 1) % groupIds.length];
      }
      const remembered = b.dataset.groupKey ? lastGroupVariant[`${scopeKey}::${b.dataset.groupKey}`] : '';
      return (remembered && groupIds.includes(remembered)) ? remembered : b.dataset.id;
    };
    b.addEventListener('click', e => {
      if(e.target.closest('.cyc-pick')) return;
      const pip = e.target.closest('.scene-pip[data-var-id]');
      const targetId = pip ? pip.dataset.varId : resolveTargetId();
      if(e.shiftKey && typeof queueDropScene === 'function'){
        queueDropScene(targetId, activeDeckId || '');
        return;
      }
      activateScene(targetId);
    });
    b.addEventListener('contextmenu', e => {
      e.preventDefault();
      if(typeof queueDropScene === 'function') queueDropScene(resolveTargetId(), activeDeckId || '');
    });
  });
  el.querySelectorAll('.cyc-pick[data-scyc]').forEach(pk => pk.addEventListener('click', e => {
    e.stopPropagation();
    const groupIds = (pk.dataset.groupIds || pk.dataset.scyc || '').split(',').filter(Boolean);
    if(activeDeckId){
      const scyc = getDeckSceneCycle(activeDeckId);
      if(!scyc.pool) scyc.pool = new Set(getSceneCycleTargetIds(activeDeckId));
      const allIn = groupIds.every(gid => scyc.pool.has(gid));
      for(const gid of groupIds){
        if(allIn) scyc.pool.delete(gid);
        else scyc.pool.add(gid);
      }
      multiPreviewKey = '';
    }else{
      if(!sceneCycleSelected) sceneCycleSelected = new Set(Object.keys(scenesCache || {}));
      const allIn = groupIds.every(gid => sceneCycleSelected.has(gid));
      for(const gid of groupIds){
        if(allIn) sceneCycleSelected.delete(gid);
        else sceneCycleSelected.add(gid);
      }
      saveSceneCyclePool();
    }
    renderScenes();
    if(typeof syncSceneCycleUI === 'function') syncSceneCycleUI();
  }));
  syncVariantBars();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  if(typeof syncDropQueueUI === 'function') syncDropQueueUI();
}

async function loadScenes(){
  const el = $('#scenes');
  try{
    const data = await api('/scenes');
    const scenes = data.scenes || data;
    scenesCache = scenes || {};
    backendActiveSceneId = data.active_scene_id || '';
    if(Object.keys(scenesCache).length){
      let pruned = false;
      for(const sid of [...hiddenScenes]){
        if(!(sid in scenesCache)){ hiddenScenes.delete(sid); pruned = true; }
      }
      if(pruned) saveHiddenScenes();
    }
    multiPreviewKey = '';
    if(typeof window.clearSceneHoverPreviewCache === 'function') window.clearSceneHoverPreviewCache();
    renderScenes();
  }catch(e){ el.innerHTML = `<div class="empty">Failed to load scenes: ${e.message}</div>`; }
}

const lastDeckScene = {};
const activePalettePatch = {};
const sceneActivateTokens = {};
let cloningVirtualInEditor = false;
async function activateScene(id, deckId, opts){
  if(guardLock()) return;
  const targetDeck = opts?.globalScope ? '' : (deckId || activeDeckId || '');
  if(!opts?.forceNow && typeof tryQueueDropScene === 'function' && tryQueueDropScene(id, targetDeck)) return;
  if(typeof whiteoutOn !== 'undefined' && whiteoutOn){
    whiteoutOn = false;
    whiteoutSnap = null;
    if(typeof syncWhiteoutUI === 'function') syncWhiteoutUI();
  }
  const scopeKey = targetDeck || '__global__';
  const tok = (sceneActivateTokens[scopeKey] = (sceneActivateTokens[scopeKey] || 0) + 1);
  const sc = scenesCache[id];
  const keepOn = typeof isKeepPalette === 'function' ? isKeepPalette(targetDeck) : false;
  const keptPal = keepOn
    ? ((targetDeck && typeof getDeckCycle === 'function' ? getDeckCycle(targetDeck).pal : null)
      || (typeof extractLivePaletteForZone === 'function' ? extractLivePaletteForZone(targetDeck) : null)
      || (typeof curPalette !== 'undefined' ? curPalette : null))
    : null;
  const keptHueDeg = keepOn && typeof getPaletteHueShift === 'function' ? getPaletteHueShift(targetDeck) : 0;
  const keptHueBase = keepOn
    ? ((typeof paletteHueBaseByZone !== 'undefined' && paletteHueBaseByZone[targetDeck]) || keptPal)
    : null;
  const rm = typeof getLayoutRoleMap === 'function' ? getLayoutRoleMap(targetDeck) : null;
  const resolvedEntries = typeof resolveSceneVirtualsForLayout === 'function'
    ? resolveSceneVirtualsForLayout(sc, targetDeck)
    : Object.entries(sc?.virtuals || {}).map(([vid, eff]) => ({ sourceVid: vid, targetVid: vid, eff }));
  for(const { targetVid } of resolvedEntries) delete activePalettePatch[targetVid];
  await quantWait(S.trans==='Quantize'?(S.qnt==='Now'?'Bar':S.qnt):'Now');
  if(sceneActivateTokens[scopeKey] !== tok) return;
  try{
    const sceneActiveVids = new Set(
      resolvedEntries
        .filter(({ eff }) => eff && eff.type && eff.action !== 'stop' && eff.action !== 'ignore')
        .map(({ targetVid }) => targetVid)
    );
    const ignoredTargetVids = new Set(
      resolvedEntries
        .filter(({ eff }) => eff?.action === 'ignore')
        .map(({ targetVid }) => targetVid)
    );
    const touchedDevs = new Set();
    for(const vid of sceneActiveVids){
      const segs = virtualsCache[vid]?.segments || (targetDeck && layoutsCache[targetDeck]?.virtuals?.[vid]?.segments) || [];
      for(const seg of segs){
        if(Array.isArray(seg) && seg[0]) touchedDevs.add(seg[0]);
      }
    }
    const deckVids = new Set(targetDeck ? Object.keys(layoutsCache[targetDeck]?.virtuals || {}) : []);
    const staleVids = [];
    for(const [otherVid, v] of Object.entries(virtualsCache || {})){
      if(!v?.active) continue;
      if(sceneActiveVids.has(otherVid) || ignoredTargetVids.has(otherVid)) continue;
      const inDeck = !v.is_device && deckVids.has(otherVid);
      const overlapsTube = Array.isArray(v.segments) && v.segments.some(seg => Array.isArray(seg) && touchedDevs.has(seg[0]));
      if(inDeck || overlapsTube) staleVids.push(otherVid);
    }

    const activateBody = { id, action: 'activate' };
    if(rm && targetDeck) activateBody.layout_id = targetDeck;
    await api('/scenes', {method:'PUT', body: JSON.stringify(activateBody)});
    if(sceneActivateTokens[scopeKey] !== tok) return;

    if(targetDeck){
      lastDeckScene[targetDeck] = id;
      if(typeof deckOutMode !== 'undefined') deckOutMode[targetDeck] = '';
      if(typeof deckOutSnapshot !== 'undefined') delete deckOutSnapshot[targetDeck];
      if(typeof getDeckCycle === 'function') getDeckCycle(targetDeck).pal = keptPal || null;
      if(!keepOn && typeof resetPaletteHueState === 'function') resetPaletteHueState(targetDeck);
    }else{
      if(!keepOn && typeof resetPaletteHueState === 'function') resetPaletteHueState('');
      const sObj = scenesCache[id];
      for(const [lid, lp] of Object.entries(layoutsCache || {})){
        if(!lp || lp.enabled === false) continue;
        if(typeof sceneMatchesLayoutFor === 'function' && sceneMatchesLayoutFor(sObj, lid)){
          lastDeckScene[lid] = id;
          if(typeof deckOutMode !== 'undefined') deckOutMode[lid] = '';
          if(typeof deckOutSnapshot !== 'undefined') delete deckOutSnapshot[lid];
        }
      }
    }
    const actParsed = parseSceneVariantName(scenesCache[id]?.name || id);
    lastGroupVariant[`${targetDeck || '__main__'}::${actParsed.key}`] = id;
    if(targetDeck === activeDeckId || (!targetDeck && !activeDeckId)) syncSceneDisplay(id);
    const btnMatchesSid = b => b.dataset.id === id || (b.dataset.groupIds || '').split(',').includes(id);
    const syncBtnActive = b => {
      b.classList.toggle('cur', btnMatchesSid(b));
      b.querySelectorAll('.scene-pip[data-var-id]').forEach(p => p.classList.toggle('on', p.dataset.varId === id));
    };
    if(targetDeck === activeDeckId || (!targetDeck && !activeDeckId)){
      document.querySelectorAll('#scenes .scene').forEach(syncBtnActive);
    }
    document.querySelectorAll('.lprev-card').forEach(card=>{
      const cid = card.dataset.deck;
      const cardBtns = [...card.querySelectorAll('.lprev-scenes .scene')];
      const hasScene = cardBtns.some(btnMatchesSid);
      if(targetDeck ? cid === targetDeck : hasScene){
        cardBtns.forEach(syncBtnActive);
        if(!targetDeck && cid){
          lastDeckScene[cid] = id;
          if(typeof deckOutMode !== 'undefined') deckOutMode[cid] = '';
          if(typeof deckOutSnapshot !== 'undefined') delete deckOutSnapshot[cid];
          lastGroupVariant[`${cid}::${actParsed.key}`] = id;
          if(typeof getDeckCycle === 'function'){
            const keepCid = typeof isKeepPalette === 'function' && isKeepPalette(cid);
            if(!keepCid){
              getDeckCycle(cid).pal = null;
              if(typeof resetPaletteHueState === 'function') resetPaletteHueState(cid);
            }
          }
        }
      }
    });
    syncVariantBars();
    if(typeof syncPaletteDisplay === 'function') syncPaletteDisplay();
    for(const { targetVid, eff } of resolvedEntries){
      if(eff?.action === 'stop'){
        if(virtualsCache[targetVid]) virtualsCache[targetVid].active = false;
        delete virtualFrames[targetVid];
        delete virtualFrameAt[targetVid];
        delete virtualShapes[targetVid];
      }else if(eff && eff.type && eff.action !== 'ignore'){
        if(!virtualsCache[targetVid]) virtualsCache[targetVid] = {};
        virtualsCache[targetVid].active = true;
        virtualsCache[targetVid].effect = { type: eff.type, config: { ...(eff.config || {}) } };
      }
    }
    if(staleVids.length){
      await Promise.all(staleVids.map(otherVid => {
        delete virtualFrames[otherVid];
        delete virtualFrameAt[otherVid];
        delete virtualShapes[otherVid];
        return api(`/virtuals/${encodeURIComponent(otherVid)}`, { method: 'PUT', body: JSON.stringify({ active: false }) }).catch(()=>{});
      }));
      if(sceneActivateTokens[scopeKey] !== tok) return;
    }
    toast('Scene activated');
    await loadVirtuals();
    if(sceneActivateTokens[scopeKey] !== tok) return;
    if(typeof restoreSceneCtl === 'function') await restoreSceneCtl(id, targetDeck);
    if(sceneActivateTokens[scopeKey] !== tok) return;
    const packActive = typeof activeGenrePackId !== 'undefined' && !!activeGenrePackId && hypeState?.packDriveEnergy;
    const ambOffsetActive = hypeState?.scaleAmbience && Number(hypeState?.ambBaseline || 0) !== 0;
    if(typeof hypeState !== 'undefined' && (hypeState.hype !== 55 || packActive || ambOffsetActive) && typeof applyHypeToDevices === 'function'){
      if(typeof syncHypeUI === 'function') syncHypeUI(true);
      const sceneVids = resolvedEntries
        .filter(e => e.eff && e.eff.type && e.eff.action !== 'stop' && e.eff.action !== 'ignore')
        .map(e => e.targetVid);
      await applyHypeToDevices(targetDeck, sceneVids);
      if(sceneActivateTokens[scopeKey] !== tok) return;
    }
    if(keptPal && typeof applyPalette === 'function'){
      if(keptHueDeg !== 0 && keptHueBase){
        if(typeof paletteHueBaseByZone !== 'undefined') paletteHueBaseByZone[targetDeck] = keptHueBase;
        if(typeof paletteHueShiftByZone !== 'undefined') paletteHueShiftByZone[targetDeck] = keptHueDeg;
        await applyPalette(keptPal, false, targetDeck, { fromHueShift: true });
        if(typeof syncPaletteHueUI === 'function') syncPaletteHueUI();
      }else{
        await applyPalette(keptPal, false, targetDeck);
      }
      if(sceneActivateTokens[scopeKey] !== tok) return;
    }else if(typeof syncPaletteHueUI === 'function'){
      syncPaletteHueUI();
    }
    if(typeof blackoutOn !== 'undefined' && blackoutOn && typeof applyBlackoutToVirtuals === 'function'){
      await applyBlackoutToVirtuals(resolvedEntries.map(e => e.targetVid));
    }
    if(sceneActivateTokens[scopeKey] !== tok) return;
    if(typeof renderSceneEditor === 'function' && activeDeckId && targetDeck === activeDeckId) renderSceneEditor(id);
  }catch(e){ toast('Scene failed: ' + e.message, true); }
}

$('#updateSceneBtn').addEventListener('click', async ()=>{
  if(guardLock()) return;
  if(activeDeckId && editingSceneId && editingSceneId === lastScene && Object.keys(sceneDraftVirtuals).length){
    await saveEditedScene(false);
    return;
  }
  if(!lastScene || lastScene === '—' || !scenesCache[lastScene]){
    toast('Select or activate a scene first', true);
    return;
  }
  const sceneName = scenesCache[lastScene].name || lastScene;
  if(!(await uiConfirm(`Overwrite scene "${sceneName}" with current live effects?`, { title: 'Overwrite Scene', okText: 'Overwrite' }))) return;
  try{
    const existing = scenesCache[lastScene].virtuals || {};
    const hasTracked = Object.values(existing).some(e => e && (e.type || e.action === 'activate'));
    if(!hasTracked){
      await api('/scenes', {method:'POST', body: JSON.stringify({id:lastScene, snapshot:true})});
    }else{
      const vData = await api('/virtuals');
      const liveV = vData.virtuals || {};
      const merged = {};
      for(const [vid, oldEntry] of Object.entries(existing)){
        const act = oldEntry?.action;
        if(act === 'ignore' || act === 'stop' || act === 'forceblack' || (!act && !oldEntry?.type)){
          merged[vid] = oldEntry;
          continue;
        }
        const eff = liveV[vid]?.effect;
        merged[vid] = eff && eff.type
          ? {action:'activate', type:eff.type, config:eff.config || {}}
          : {action:'stop'};
      }
      await api('/scenes', {method:'POST', body: JSON.stringify({id:lastScene, virtuals:merged})});
    }
    toast(`Updated scene "${sceneName}"`);
    await loadScenes();
  }catch(e){
    toast('Update scene failed: ' + e.message, true);
  }
});

// ---- Layout Tab Scene / Effect Settings Editor ----
let editingSceneId = '', sceneDraftVirtuals = {}, sceneDraftSourceVid = {}, sceneReplacedVirtuals = new Set();
const SE_SKIP_KEYS = new Set(['diag', 'test', 'dump', 'advanced', 'palette_slots']);

function resolveGradientCss(val){
  if(typeof val !== 'string') return 'linear-gradient(90deg, #ff0000, #0000ff)';
  const g = LEDFX_GRADIENTS[val] || val.trim();
  return /^(#|rgb|hsl|linear-gradient|radial-gradient)/i.test(g) ? g : 'linear-gradient(90deg, #ff0000, #0000ff)';
}

let _cssColorCtx = null;
function _resolveCssColorToHex(token){
  const t = String(token || '').trim();
  if(!t) return '';
  if(/^#[0-9a-f]{6}$/i.test(t)) return t.toLowerCase();
  const m3 = t.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i);
  if(m3) return `#${m3[1]}${m3[1]}${m3[2]}${m3[2]}${m3[3]}${m3[3]}`.toLowerCase();
  const rgbToHex = (r, g, b) => '#' + [r, g, b].map(x => Math.max(0, Math.min(255, Math.round(Number(x)))).toString(16).padStart(2, '0')).join('');
  if(/^rgba?\(/i.test(t)){
    const nums = t.match(/\d+(?:\.\d+)?/g);
    if(nums && nums.length >= 3) return rgbToHex(nums[0], nums[1], nums[2]);
  }
  if(typeof document !== 'undefined'){
    if(!_cssColorCtx){
      const c = document.createElement('canvas');
      c.width = 1; c.height = 1;
      _cssColorCtx = c.getContext('2d');
    }
    if(_cssColorCtx){
      _cssColorCtx.fillStyle = '#010203';
      _cssColorCtx.fillStyle = t;
      const out = _cssColorCtx.fillStyle;
      if(out !== '#010203' || t.toLowerCase() === '#010203'){
        if(/^#[0-9a-f]{6}$/i.test(out)) return out.toLowerCase();
        const nums = String(out).match(/\d+(?:\.\d+)?/g);
        if(nums && nums.length >= 3) return rgbToHex(nums[0], nums[1], nums[2]);
      }
    }
  }
  return '';
}

function _lookupGradientPreset(raw){
  if(typeof raw !== 'string') return '';
  if(LEDFX_GRADIENTS[raw]) return LEDFX_GRADIENTS[raw];
  const low = raw.trim().toLowerCase();
  if(!low) return '';
  for(const [k, v] of Object.entries(LEDFX_GRADIENTS)){
    if(k.toLowerCase() === low) return v;
  }
  return '';
}

function parseGradientStops(raw){
  const resolved = String(_lookupGradientPreset(raw) || raw || '').trim();
  const singleHex = _resolveCssColorToHex(resolved);
  if(singleHex) return [{color: singleHex, pos: 0}, {color: singleHex, pos: 100}];
  const stops = [];
  const inner = resolved.replace(/^(?:linear|radial)-gradient\(\s*(?:[^,]*deg\s*,|to\s+[^,]*,|circle[^,]*,)?/i, '').replace(/\)\s*$/, '');
  const parts = [];
  let depth = 0, cur = '';
  for(const ch of inner){
    if(ch === '(') depth++;
    else if(ch === ')') depth = Math.max(0, depth - 1);
    if(ch === ',' && depth === 0){ parts.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  if(cur.trim()) parts.push(cur.trim());
  for(const part of parts){
    const m = part.match(/^(#[0-9a-f]{3,6}|rgba?\([^)]*\)|hsla?\([^)]*\)|[a-z]+)(?:\s+(-?[\d.]+)%)?$/i);
    if(!m) continue;
    const hex = _resolveCssColorToHex(m[1]);
    if(!hex) continue;
    const parsedPos = m[2] !== undefined ? Number(m[2]) : NaN;
    stops.push({ color: hex, pos: Number.isFinite(parsedPos) ? Math.round(parsedPos) : null });
  }
  if(!stops.length) return [{color:'#ff0000', pos:0}, {color:'#0000ff', pos:100}];
  if(stops.length === 1) return [{color: stops[0].color, pos: 0}, {color: stops[0].color, pos: 100}];
  return stops.map((s, i) => ({
    color: s.color,
    pos: s.pos !== null && Number.isFinite(s.pos) ? Math.max(0, Math.min(100, s.pos)) : Math.round((i / (stops.length - 1)) * 100),
  }));
}
function buildGradientString(stops){
  const sorted = [...stops].sort((a, b) => a.pos - b.pos);
  return `linear-gradient(90deg, ${sorted.map(s => `${s.color} ${s.pos.toFixed(2)}%`).join(', ')})`;
}
function sampleGradientAt(stops, pct){
  const sorted = [...stops].sort((a, b) => a.pos - b.pos);
  if(!sorted.length) return '#ffffff';
  if(pct <= sorted[0].pos) return sorted[0].color;
  if(pct >= sorted[sorted.length - 1].pos) return sorted[sorted.length - 1].color;
  for(let i = 0; i < sorted.length - 1; i++){
    const a = sorted[i], b = sorted[i + 1];
    if(pct >= a.pos && pct <= b.pos){
      const t = (b.pos === a.pos) ? 0 : (pct - a.pos) / (b.pos - a.pos);
      const pa = [parseInt(a.color.slice(1,3),16), parseInt(a.color.slice(3,5),16), parseInt(a.color.slice(5,7),16)];
      const pb = [parseInt(b.color.slice(1,3),16), parseInt(b.color.slice(3,5),16), parseInt(b.color.slice(5,7),16)];
      return '#' + [0,1,2].map(k => Math.round(pa[k] + (pb[k] - pa[k]) * t).toString(16).padStart(2, '0')).join('');
    }
  }
  return sorted[0].color;
}
function gradStopHsv(hex){
  if(typeof hexToHsv === 'function') return hexToHsv(hex);
  const m = String(hex || '').trim().match(/^#([0-9a-f]{6})$/i);
  if(!m) return [0, 1, 1];
  const r = parseInt(m[1].slice(0,2), 16) / 255;
  const g = parseInt(m[1].slice(2,4), 16) / 255;
  const b = parseInt(m[1].slice(4,6), 16) / 255;
  return [0, 1, Math.max(r, g, b)];
}
function gradStopCoords(s, W, H){
  const padX = 10, plotW = Math.max(10, W - padX * 2);
  const barTop = 6, barH = Math.max(40, H - 12);
  const [, , v] = gradStopHsv(s.color);
  return {
    x: padX + (s.pos / 100) * plotW,
    y: barTop + (1 - v) * barH,
    v,
    padX,
    plotW,
    barTop,
    barH,
  };
}
function drawGradCanvas(canvas, stops, activeIdx, hoverIdx){
  if(!canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  if(!rect.width || !rect.height) return;
  const W = rect.width, H = rect.height;
  const cw = Math.round(W * dpr), ch = Math.round(H * dpr);
  if(canvas.width !== cw || canvas.height !== ch){ canvas.width = cw; canvas.height = ch; }
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);

  const padX = 10, plotW = Math.max(10, W - padX * 2);
  const barTop = 6, barH = Math.max(40, H - 12);
  const sorted = [...stops].sort((a, b) => a.pos - b.pos);

  // Single tall gradient bar
  const grad = ctx.createLinearGradient(padX, 0, padX + plotW, 0);
  sorted.forEach(s => grad.addColorStop(Math.max(0, Math.min(1, s.pos / 100)), s.color));
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(padX, barTop, plotW, barH, 7) : ctx.rect(padX, barTop, plotW, barH);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.2)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Straight brightness (HSV Value) segments connecting sorted stop points
  if(sorted.length >= 2){
    const pts = sorted.map(s => gradStopCoords(s, W, H));
    const traceLine = () => {
      ctx.beginPath();
      pts.forEach((pt, i) => { if(i === 0) ctx.moveTo(pt.x, pt.y); else ctx.lineTo(pt.x, pt.y); });
    };
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    traceLine();
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 3.2;
    ctx.stroke();
    traceLine();
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  // Single handle dot per stop inside the gradient bar
  stops.forEach((s, idx) => {
    const { x, y } = gradStopCoords(s, W, H);
    const isAct = idx === activeIdx || idx === hoverIdx;
    const rad = isAct ? 6.5 : 5.5;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.beginPath(); ctx.arc(x, y, rad + 1.6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = s.color;
    ctx.strokeStyle = isAct ? '#f0a336' : '#ffffff';
    ctx.lineWidth = isAct ? 2.4 : 1.6;
    ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  });

  // Hover / drag tooltip pill inside the bar
  const tipIdx = activeIdx >= 0 ? activeIdx : hoverIdx;
  if(tipIdx >= 0 && stops[tipIdx]){
    const ts = stops[tipIdx];
    const { x: tx, y: ty, v: tv } = gradStopCoords(ts, W, H);
    const txt = `${ts.color.toUpperCase()} · ${Math.round(ts.pos)}% · Bri ${Math.round(tv * 100)}%`;
    ctx.font = 'bold 10px ui-monospace,monospace';
    const tw = ctx.measureText(txt).width + 12;
    const bx = Math.min(W - tw - 4, Math.max(4, tx - tw * 0.5));
    const by = ty > barTop + 28 ? barTop + 6 : barTop + barH - 24;
    ctx.fillStyle = 'rgba(12,13,18,0.88)';
    ctx.strokeStyle = ts.color;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(bx, by, tw, 18, 5) : ctx.rect(bx, by, tw, 18);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#eae7e0';
    ctx.textAlign = 'center';
    ctx.fillText(txt, bx + tw * 0.5, by + 12.5);
  }
  ctx.restore();
}

const EFFECT_FIELD_LAYOUTS = {
  tube_beat_flash: {
    hide: ['background_color', 'background_brightness'],
    labels: {
      base_color: 'Base Color',
      base_brightness: 'Base Brightness',
      base_pulse: 'Base Pulse',
      base_pulse_source: 'Pulse Frequency',
      base_decay: 'Pulse Decay',
      flash_color: 'Flash Color',
      alt_flash_color: 'Alternate Color',
      flash_alt_color: 'Alt Color',
      flash_brightness: 'Brightness',
      flash_element: 'Element',
      flash_count: 'Count',
      pick_mode: 'Pattern',
      flash_style: 'Shape',
      trigger_source: 'Frequency',
      min_beat_gap: 'Min Gap',
      beat_skip: 'Beat Skip',
      flash_blend_mode: 'Blend Mode',
      energy_count_scale: 'Energy Count Scale',
      flash_2_enabled: 'Enable Flash 2',
      flash_2_color: 'Color',
      flash_2_brightness: 'Brightness',
      flash_2_element: 'Element',
      flash_2_trigger: 'Frequency',
      flash_2_count: 'Count',
      flash_2_decay: 'Decay',
      flash_2_sensitivity: 'Sensitivity',
      flash_2_min_gap: 'Min Gap',
      flash_2_blend_mode: 'Blend Mode',
    },
    hints: {
      base_pulse: ['Steady', 'Heavy Swell'],
      decay_curve: ['Linear', 'Snappy Punch'],
      energy_count_scale: ['Fixed Count', 'Full Scaling'],
    },
    groups: [
      { title: 'Base Layer', sub: 'resting glow across all tubes', keys: ['base_color', 'base_brightness', 'base_pulse', { key: 'base_pulse_source', cond: 'base_pulse' }, { key: 'base_decay', cond: 'base_pulse' }] },
      {
        title: 'Flash 1 · Primary',
        sub: 'main beat / band flash',
        keys: [
          'flash_color', 'alt_flash_color',
          { key: 'flash_alt_color', cond: 'alt_flash_color' },
          'flash_brightness', 'flash_element', 'flash_count', 'pick_mode', 'flash_style', 'flash_blend_mode',
          'trigger_source', 'sensitivity', 'decay', 'decay_curve', 'attack_hold', 'min_beat_gap', 'beat_skip', 'energy_count_scale',
        ],
      },
      {
        title: 'Flash 2 · Secondary Layer',
        sub: 'independent element & frequency band',
        keys: [
          'flash_2_enabled',
          { key: 'flash_2_color', cond: 'flash_2_enabled' },
          { key: 'flash_2_brightness', cond: 'flash_2_enabled' },
          { key: 'flash_2_element', cond: 'flash_2_enabled' },
          { key: 'flash_2_trigger', cond: 'flash_2_enabled' },
          { key: 'flash_2_count', cond: 'flash_2_enabled' },
          { key: 'flash_2_decay', cond: 'flash_2_enabled' },
          { key: 'flash_2_sensitivity', cond: 'flash_2_enabled' },
          { key: 'flash_2_min_gap', cond: 'flash_2_enabled' },
          { key: 'flash_2_blend_mode', cond: 'flash_2_enabled' },
        ],
      },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_band_play: {
    hide: ['gradient', 'gradient_roll', 'color_by_intensity', 'reactivity', 'beat_flash', 'background_color', 'background_brightness'],
    labels: {
      base_color: 'Base Color',
      base_brightness: 'Base Brightness',
      color: 'Active Color',
      threshold: 'Noise Gate',
      smoothing: 'Pulse Smooth',
      sparkle_rate: 'Sparkle Rate',
      sparkle_attack: 'Sparkle Attack',
    },
    groups: [
      { title: 'Band & Motion', sub: 'frequency band, gating & ring/side pattern', keys: ['band', 'mode', 'sensitivity', 'threshold', 'smoothing', 'decay', 'speed'] },
      { title: 'Sparkle', sub: 'rate & fade-in for ring/band sparkle modes', keys: ['sparkle_rate', 'sparkle_attack'] },
      { title: 'Colors', sub: 'two-color resting to active blend', keys: ['base_color', 'base_brightness', 'color'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_tide: {
    hide: ['background_color', 'background_brightness'],
    labels: {
      base_color: 'Base Color',
      base_brightness: 'Base Brightness',
      tide_mode: 'Swell Mode',
      tide_color: 'Swell Color',
      tide_brightness: 'Swell Brightness',
      tide_width: 'Width / Softness',
      tube_spread: 'Tube Spread',
      audio_band: 'Audio Band',
      accent_enabled: 'Enable Accent Bloom',
      accent_color: 'Accent Color',
      accent_brightness: 'Accent Brightness',
      accent_element: 'Element',
      accent_band: 'Trigger Band',
      accent_sensitivity: 'Sensitivity',
      accent_attack: 'Attack Time',
      accent_decay: 'Decay',
    },
    hints: {
      tide_width: ['Tight', 'Wide'],
    },
    groups: [
      { title: 'Base Layer', sub: 'uniform resting glow', keys: ['base_color', 'base_brightness'] },
      { title: 'Primary Swell', sub: 'ring tide, horizon & pendulum', keys: ['tide_mode', 'tide_color', 'tide_brightness', 'tide_width', 'speed', 'tube_spread', 'audio_band', 'reactivity'] },
      {
        title: 'Accent Bloom Layer',
        sub: 'optional slow-attack ring / bar / tube shimmer',
        keys: [
          'accent_enabled',
          { key: 'accent_color', cond: 'accent_enabled' },
          { key: 'accent_brightness', cond: 'accent_enabled' },
          { key: 'accent_element', cond: 'accent_enabled' },
          { key: 'accent_band', cond: 'accent_enabled' },
          { key: 'accent_sensitivity', cond: 'accent_enabled' },
          { key: 'accent_attack', cond: 'accent_enabled' },
          { key: 'accent_decay', cond: 'accent_enabled' },
        ],
      },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_echo: {
    hide: ['background_color', 'background_brightness'],
    labels: {
      base_color: 'Base Color',
      base_brightness: 'Base Brightness',
      base_pulse: 'Base Pulse',
      base_pulse_source: 'Pulse Frequency',
      base_decay: 'Pulse Decay',
      ripple_mode: 'Path',
      ripple_color: 'Ripple Color',
      alt_ripple_color: 'Alternate Color',
      ripple_alt_color: 'Alt Color',
      ripple_brightness: 'Ripple Brightness',
      ripple_width: 'Ring Width',
      ripple_scope: 'Tube Scope',
      ripple_trigger: 'Trigger',
      ripple_min_gap: 'Min Gap',
      bloom_enabled: 'Enable Filament Bloom',
      bloom_color: 'Bloom Color',
      bloom_brightness: 'Bloom Brightness',
      bloom_element: 'Element',
      bloom_trigger: 'Trigger',
      bloom_count: 'Count',
      bloom_attack: 'Warm-up Time',
      bloom_decay: 'Cool-down',
      bloom_sensitivity: 'Sensitivity',
    },
    hints: {
      base_pulse: ['Steady', 'Heavy Swell'],
      ripple_width: ['Thin', 'Wide'],
    },
    groups: [
      { title: 'Base Layer', sub: 'resting glow & subtle breathing', keys: ['base_color', 'base_brightness', 'base_pulse', { key: 'base_pulse_source', cond: 'base_pulse' }] },
      {
        title: 'Echo Ripples',
        sub: 'traveling soft Gaussian rings / cascades',
        keys: [
          'ripple_mode', 'ripple_color', 'alt_ripple_color',
          { key: 'ripple_alt_color', cond: 'alt_ripple_color' },
          'ripple_brightness', 'speed', 'ripple_width', 'ripple_scope', 'ripple_trigger', 'sensitivity', 'ripple_min_gap',
        ],
      },
      {
        title: 'Filament Bloom Layer',
        sub: 'slow warm-up & cool-down bars / rings / tubes',
        keys: [
          'bloom_enabled',
          { key: 'bloom_color', cond: 'bloom_enabled' },
          { key: 'bloom_brightness', cond: 'bloom_enabled' },
          { key: 'bloom_element', cond: 'bloom_enabled' },
          { key: 'bloom_trigger', cond: 'bloom_enabled' },
          { key: 'bloom_count', cond: 'bloom_enabled' },
          { key: 'bloom_attack', cond: 'bloom_enabled' },
          { key: 'bloom_decay', cond: 'bloom_enabled' },
          { key: 'bloom_sensitivity', cond: 'bloom_enabled' },
        ],
      },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_halo: {
    hide: ['background_color', 'background_brightness'],
    labels: {
      halo_mode: 'Orbit Mode',
      base_color: 'Shadow Color',
      halo_color: 'Highlight Color',
      halo_mid_color: 'Mid / Veil Color',
      shadow_floor: 'Shadow Floor',
      halo_brightness: 'Highlight Brightness',
      halo_softness: 'Wrap Tightness',
      tube_spread: 'Tube Spread',
      halo_band: 'Audio Band',
      curtain_enabled: 'Enable Ring Curtain',
      curtain_mode: 'Curtain Style',
      curtain_amount: 'Curtain Depth',
      curtain_band: 'Curtain Band',
      shimmer_enabled: 'Enable Shimmer',
      shimmer_color: 'Shimmer Color',
      shimmer_brightness: 'Shimmer Brightness',
      shimmer_element: 'Element',
      shimmer_band: 'Trigger Band',
      shimmer_decay: 'Decay',
    },
    hints: {
      halo_softness: ['Hard Edge', 'Soft Wrap'],
      shadow_floor: ['Black', 'Lifted'],
      curtain_amount: ['Subtle', 'Deep'],
    },
    groups: [
      { title: 'Halo & Orbit (4 Bars)', sub: '3D light & shadow wrap around each tube', keys: ['halo_mode', 'base_color', 'halo_mid_color', 'halo_color', 'shadow_floor', 'halo_brightness', 'halo_softness', 'speed', 'tube_spread', 'halo_band', 'reactivity'] },
      {
        title: 'Ring Curtain Layer',
        sub: 'vertical 9-ring depth shaping',
        keys: [
          'curtain_enabled',
          { key: 'curtain_mode', cond: 'curtain_enabled' },
          { key: 'curtain_amount', cond: 'curtain_enabled' },
          { key: 'curtain_band', cond: 'curtain_enabled' },
        ],
      },
      {
        title: 'Shimmer Accent Layer',
        sub: 'optional subtle ring / bar / tube glow',
        keys: [
          'shimmer_enabled',
          { key: 'shimmer_color', cond: 'shimmer_enabled' },
          { key: 'shimmer_brightness', cond: 'shimmer_enabled' },
          { key: 'shimmer_element', cond: 'shimmer_enabled' },
          { key: 'shimmer_band', cond: 'shimmer_enabled' },
          { key: 'shimmer_decay', cond: 'shimmer_enabled' },
        ],
      },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_fluorescent: {
    hide: ['background_color', 'background_brightness', 'cathode_color', 'arc_color'],
    labels: {
      base_color: 'Ballast Base (BG)',
      idle_glow: 'Idle Hum Glow',
      hum_depth: 'Ballast Hum Depth',
      cathode_glow: 'Cathode Glow',
      base_wave_mode: 'Background Wave',
      wave_color: 'Wave Color',
      wave_amount: 'Wave Intensity',
      wave_speed: 'Wave Speed',
      wave_band: 'Wave Audio Band',
      tube_color: 'Tube Color',
      alt_tube_color: 'Alternate Tube Color',
      tube_alt_color: 'Alt Tube Color',
      flicker_mode: 'Flicker Mode',
      strike_style: 'Strike Style',
      trigger_source: 'Trigger Source',
      flicker_rate: 'Sputter Rate (Hz)',
      min_gap: 'Min Strike Gap (s)',
      double_strike_chance: 'Double-Strike Chance',
      dying_ballast: 'Dying Ballast',
      drop_all_tubes: 'Drop Ignites All',
      voltage_mode: 'Voltage Mode',
      sag_amount: 'Sub-Bass Sag / Surge',
      sag_recovery: 'Voltage Recovery',
      element_2_enabled: 'Enable Element 2',
      element_2_shape: 'Element Shape',
      element_2_motion: 'Motion',
      element_2_trigger: 'Trigger Source',
      element_2_color: 'Element Color',
      element_2_brightness: 'Brightness',
      element_2_speed: 'Speed',
      element_2_decay: 'Decay',
      element_2_sensitivity: 'Sensitivity',
      element_2_min_gap: 'Min Gap (s)',
      element_2_count: 'Count',
    },
    hints: {
      dying_ballast: ['Steady', 'Heavy Flicker'],
      hum_depth: ['Still', 'Deep Hum'],
      flicker_rate: ['Slow', 'Rapid'],
      double_strike_chance: ['Never', 'Always'],
      sag_amount: ['None', 'Heavy'],
      sag_recovery: ['Slow', 'Snap'],
    },
    groups: [
      {
        title: 'Ballast, Cathodes & Neon Wave',
        sub: 'resting glow, auto-tinted end-caps, and optional background wave',
        keys: ['base_color', 'idle_glow', 'hum_depth', 'cathode_glow', 'base_wave_mode', 'wave_color', 'wave_amount', 'wave_speed', 'wave_band'],
      },
      {
        title: 'Ignition & Strikes',
        sub: 'stylized & industrial gas strikes across tubes (arc auto-tinted from tube color)',
        keys: ['tube_color', 'alt_tube_color', { key: 'tube_alt_color', cond: 'alt_tube_color' }, 'flicker_mode', 'strike_style', 'trigger_source', 'sensitivity', 'flicker_rate', 'decay', 'min_gap', 'double_strike_chance', 'dying_ballast', 'drop_all_tubes'],
      },
      {
        title: 'Element 2 Overlay',
        sub: 'independent rings, bars, bolts, or tubes',
        keys: [
          'element_2_enabled',
          { key: 'element_2_shape', cond: 'element_2_enabled' },
          { key: 'element_2_motion', cond: 'element_2_enabled' },
          { key: 'element_2_trigger', cond: 'element_2_enabled' },
          { key: 'element_2_color', cond: 'element_2_enabled' },
          { key: 'element_2_brightness', cond: 'element_2_enabled' },
          { key: 'element_2_speed', cond: 'element_2_enabled' },
          { key: 'element_2_decay', cond: 'element_2_enabled' },
          { key: 'element_2_sensitivity', cond: 'element_2_enabled' },
          { key: 'element_2_min_gap', cond: 'element_2_enabled' },
          { key: 'element_2_count', cond: 'element_2_enabled' },
        ],
      },
      { title: 'Sub-Bass Voltage', sub: 'sag brownout or bass brightness surge', keys: ['voltage_mode', 'sag_amount', 'sag_recovery'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_amp_glow: {
    hide: ['background_color', 'background_brightness'],
    labels: {
      ember_color: 'Ember Base',
      ember_brightness: 'Ember Brightness',
      filament_color: 'Filament Core',
      bloom_color: 'Peak Bloom Color',
      filament_brightness: 'Filament Brightness',
      core_width: 'Core Width',
      bloom_spread: 'Bloom Spread',
      drive_band: 'Drive Band',
      warmup_speed: 'Warm-Up Speed',
      cooldown_speed: 'Cool-Down Speed',
      hum_depth: 'Cathode Hum',
      beat_punch: 'Transient Flare',
      spark_enabled: 'Enable Pick Sparkle',
      spark_color: 'Spark Color',
      spark_brightness: 'Spark Brightness',
    },
    hints: {
      core_width: ['Narrow', 'Full Tube'],
      bloom_spread: ['Tight', 'Wide'],
      beat_punch: ['None', 'Strong Flare'],
      hum_depth: ['Still', 'Deep Hum'],
    },
    groups: [
      { title: 'Vacuum Filament & Bloom', sub: 'warm-up center glow that expands on sustain', keys: ['ember_color', 'ember_brightness', 'filament_color', 'bloom_color', 'filament_brightness', 'core_width', 'bloom_spread'] },
      { title: 'Thermal Envelope', sub: 'audio drive, warm-up/cool-down curves, and beat flare', keys: ['drive_band', 'sensitivity', 'warmup_speed', 'cooldown_speed', 'beat_punch', 'hum_depth'] },
      { title: 'Outer Ring Sparkle', sub: 'high-frequency cymbal & pick-attack shimmer', keys: ['spark_enabled', { key: 'spark_color', cond: 'spark_enabled' }, { key: 'spark_brightness', cond: 'spark_enabled' }] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_reese_swell: {
    hide: ['background_color', 'background_brightness'],
    labels: {
      base_color: 'Sub Floor Color',
      base_brightness: 'Base Brightness',
      sub_color: 'Sub Core Color',
      reese_color: 'Reese Grit Color',
      swell_brightness: 'Swell Brightness',
      twist_speed: 'Bar Twist Speed',
      twist_depth: 'Twist Depth',
      attack_speed: 'Attack Speed',
      release_speed: 'Release Speed',
      grit_shimmer: 'Grit Color Mix',
      spread_mode: 'Spread Mode',
    },
    hints: {
      twist_depth: ['Flat', 'Full Twist'],
      grit_shimmer: ['Sub Only', 'Full Grit'],
    },
    groups: [
      { title: 'Sub & Reese Core', sub: 'low-end core expansion and mid-bass grit crest', keys: ['base_color', 'base_brightness', 'sub_color', 'reese_color', 'swell_brightness', 'spread_mode'] },
      { title: 'Helical Twist & Envelope', sub: 'smooth low-frequency response for fast DnB', keys: ['sensitivity', 'attack_speed', 'release_speed', 'twist_speed', 'twist_depth', 'grit_shimmer'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_break_relay: {
    hide: ['background_color', 'background_brightness'],
    labels: {
      base_color: 'Background Color',
      base_brightness: 'Base Brightness',
      base_pulse: 'Base Pulse',
      base_pulse_source: 'Pulse Source',
      kick_color: 'Kick Color',
      kick_brightness: 'Kick Brightness',
      kick_placement: 'Kick Tubes',
      kick_style: 'Kick Shape',
      kick_decay: 'Kick Decay',
      min_kick_gap: 'Min Kick Gap (s)',
      snare_color: 'Snare Color',
      snare_brightness: 'Snare Brightness',
      snare_placement: 'Snare Tubes',
      snare_style: 'Snare Shape',
      snare_decay: 'Snare Decay',
      min_snare_gap: 'Min Snare Gap (s)',
      hat_color: 'Hi-Hat Color',
      hat_brightness: 'Hi-Hat Brightness',
      hat_placement: 'Hi-Hat Position',
      hat_style: 'Hi-Hat Shape',
      hat_count: 'Hi-Hat Count',
      hat_decay: 'Hi-Hat Decay',
      hat_min_gap: 'Min Hat Gap (s)',
    },
    groups: [
      { title: 'Background', sub: 'resting base layer between drum hits', keys: ['base_color', 'base_brightness', 'base_pulse', 'base_pulse_source'] },
      { title: 'Kick', sub: 'low-end punch routing, shape, and gating', keys: ['kick_color', 'kick_brightness', 'kick_placement', 'kick_style', 'kick_decay', 'min_kick_gap'] },
      { title: 'Snare', sub: 'mid-band slam routing, shape, and gating', keys: ['snare_color', 'snare_brightness', 'snare_placement', 'snare_style', 'snare_decay', 'min_snare_gap'] },
      { title: 'Hi-Hat', sub: 'high-frequency darts, symmetry, and count', keys: ['hat_color', 'hat_brightness', 'hat_placement', 'hat_style', 'hat_count', 'hat_decay', 'hat_min_gap'] },
      { title: 'Detection & Output', sub: 'drum sensitivity and virtual post-processing', keys: ['sensitivity', 'mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_monolith_shadow: {
    hide: ['background_color', 'background_brightness'],
    labels: {
      base_color: 'Monolith Color',
      base_brightness: 'Monolith Brightness',
      hum_depth: 'Hum Depth',
      hum_speed: 'Hum Speed',
      base_pulse: 'Base Pulse',
      base_pulse_source: 'Pulse Frequency',
      base_decay: 'Pulse Decay',
      carve_mode: 'Carve Mode',
      carve_trigger: 'Carve Trigger',
      shadow_color: 'Shadow Color',
      speed: 'Carve Speed',
      shadow_depth: 'Shadow Depth',
      shadow_width: 'Shadow Width',
      shadow_decay: 'Shadow Decay',
      tube_spread: 'Tube Spread',
      bass_sensitivity: 'Sensitivity',
      spark_enabled: 'Enable Sparks',
      accent_color: 'Spark Color',
      spark_brightness: 'Spark Brightness',
      accent_amount: 'Spark Amount',
      spark_trigger: 'Spark Trigger',
      spark_style: 'Spark Style',
      spark_placement: 'Placement',
      spark_decay: 'Spark Decay',
      high_sensitivity: 'Sensitivity',
      spark_2_enabled: 'Enable Sparks 2',
      spark_2_color: 'Spark 2 Color',
      spark_2_brightness: 'Spark 2 Brightness',
      spark_2_amount: 'Spark 2 Amount',
      spark_2_trigger: 'Spark 2 Trigger',
      spark_2_style: 'Spark 2 Style',
      spark_2_placement: 'Placement',
      spark_2_decay: 'Spark 2 Decay',
      spark_2_sensitivity: 'Sensitivity',
    },
    hints: {
      base_pulse: ['Steady', 'Heavy Swell'],
      hum_depth: ['Still', 'Deep Hum'],
      shadow_depth: ['Subtle', 'Full Black'],
      shadow_width: ['Thin Cut', 'Wide Void'],
      accent_amount: ['Sparse', 'Dense'],
      spark_2_amount: ['Sparse', 'Dense'],
    },
    groups: [
      {
        title: 'Monolith Base',
        sub: 'steady glow, industrial hum & optional audio swell',
        keys: [
          'base_color', 'base_brightness', 'hum_depth', 'hum_speed',
          'base_pulse', { key: 'base_pulse_source', cond: 'base_pulse' },
        ],
      },
      {
        title: 'Shadow Carve',
        sub: 'negative-space slices, sweeps & dips',
        keys: [
          'carve_mode', 'carve_trigger', 'shadow_color', 'speed',
          'shadow_depth', 'shadow_width', 'shadow_decay', 'tube_spread', 'bass_sensitivity',
        ],
      },
      {
        title: 'Static Sparks',
        sub: 'metallic sparks over lit monolith, shadow voids, or rims',
        keys: [
          'spark_enabled',
          { key: 'accent_color', cond: 'spark_enabled' },
          { key: 'spark_brightness', cond: 'spark_enabled' },
          { key: 'accent_amount', cond: 'spark_enabled' },
          { key: 'spark_trigger', cond: 'spark_enabled' },
          { key: 'spark_style', cond: 'spark_enabled' },
          { key: 'spark_placement', cond: 'spark_enabled' },
          { key: 'spark_decay', cond: 'spark_enabled' },
          { key: 'high_sensitivity', cond: 'spark_enabled' },
        ],
      },
      {
        title: 'Static Sparks 2',
        sub: 'optional second independent spark layer',
        keys: [
          'spark_2_enabled',
          { key: 'spark_2_color', cond: 'spark_2_enabled' },
          { key: 'spark_2_brightness', cond: 'spark_2_enabled' },
          { key: 'spark_2_amount', cond: 'spark_2_enabled' },
          { key: 'spark_2_trigger', cond: 'spark_2_enabled' },
          { key: 'spark_2_style', cond: 'spark_2_enabled' },
          { key: 'spark_2_placement', cond: 'spark_2_enabled' },
          { key: 'spark_2_decay', cond: 'spark_2_enabled' },
          { key: 'spark_2_sensitivity', cond: 'spark_2_enabled' },
        ],
      },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_interference: {
    hide: ['background_color', 'background_brightness'],
    labels: {
      base_color: 'Base Color',
      base_brightness: 'Base Brightness',
      wave_a_color: 'Wave A Color',
      wave_b_color: 'Wave B Color',
      wave_brightness: 'Wave Brightness',
      symmetry_mode: 'Tube Layout',
      speed: 'Drift Speed',
      detune: 'Detune / Beat',
      spatial_freq: 'Wave Density',
      tube_spread: 'Tube Spread',
      side_twist: '4-Side Twist',
      node_contrast: 'Dark Void Contrast',
      bass_push: 'Bass Pressure',
      phase_band: 'Phase Band',
      phase_reactivity: 'Phase Drift',
      sensitivity: 'Sensitivity',
      pulse_enabled: 'Enable Pulse',
      pulse_color: 'Pulse Color',
      pulse_brightness: 'Pulse Brightness',
      pulse_style: 'Pulse Style',
      pulse_trigger: 'Pulse Trigger',
      pulse_decay: 'Pulse Decay',
      pulse_min_gap: 'Min Gap',
      grain_enabled: 'Enable Grain',
      grain_color: 'Grain Color',
      grain_amount: 'Grain Density',
      grain_trigger: 'Grain Trigger',
      grain_decay: 'Grain Decay',
    },
    hints: {
      detune: ['Locked', 'Heavy Moire'],
      spatial_freq: ['Long Swell', 'Tight Bands'],
      side_twist: ['Flat Rings', 'Full Spiral'],
      node_contrast: ['Soft', 'Stark Voids'],
      bass_push: ['Steady', 'Heavy Push'],
      phase_reactivity: ['Static', 'Heavy Drift'],
      grain_amount: ['Sparse', 'Dense'],
    },
    groups: [
      {
        title: 'Base Layer',
        sub: 'resting dark floor beneath the interference waves',
        keys: ['base_color', 'base_brightness'],
      },
      {
        title: 'Standing Waves',
        sub: 'counter-propagating detuned wave colors, motion & contrast',
        keys: [
          'wave_a_color', 'wave_b_color', 'wave_brightness',
          'speed', 'detune', 'node_contrast',
        ],
      },
      {
        title: 'Wave Geometry',
        sub: 'tube phase layout, ring density & 4-side spiral twist',
        keys: ['symmetry_mode', 'spatial_freq', 'tube_spread', 'side_twist'],
      },
      {
        title: 'Audio Pressure & Phase',
        sub: 'sub-bass lift and band-driven node drift',
        keys: ['bass_push', 'phase_band', 'phase_reactivity', 'sensitivity'],
      },
      {
        title: 'Beat / Bass Pulse',
        sub: 'shock rings, inverted void flashes, crest flares, or phase kicks',
        keys: [
          'pulse_enabled',
          { key: 'pulse_color', cond: 'pulse_enabled' },
          { key: 'pulse_brightness', cond: 'pulse_enabled' },
          { key: 'pulse_style', cond: 'pulse_enabled' },
          { key: 'pulse_trigger', cond: 'pulse_enabled' },
          { key: 'pulse_decay', cond: 'pulse_enabled' },
          { key: 'pulse_min_gap', cond: 'pulse_enabled' },
        ],
      },
      {
        title: 'Dark-Node Grain',
        sub: 'faint metallic static inside dark cancellation voids',
        keys: [
          'grain_enabled',
          { key: 'grain_color', cond: 'grain_enabled' },
          { key: 'grain_amount', cond: 'grain_enabled' },
          { key: 'grain_trigger', cond: 'grain_enabled' },
          { key: 'grain_decay', cond: 'grain_enabled' },
        ],
      },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_twinkle: {
    hide: ['background_color', 'background_brightness'],
    labels: {
      base_color: 'Base Color',
      base_brightness: 'Base Brightness',
      breathe_depth: 'Breathe Depth',
      breathe_speed: 'Breathe Speed',
      ring_enabled: 'Ornament Rings',
      ring_color: 'Ring Color',
      ring_alt_enabled: 'Alt Ring Color',
      ring_alt_color: 'Ring Alt Color',
      ring_brightness: 'Ring Brightness',
      ring_count: 'Rings / Tube',
      ring_width: 'Ring Width',
      ring_placement: 'Ring Layout',
      ring_drift: 'Ring Drift',
      twinkle_enabled: 'Fairy Twinkles',
      twinkle_color: 'Twinkle Color',
      twinkle_alt_color: 'Twinkle Alt',
      twinkle_brightness: 'Twinkle Brightness',
      twinkle_density: 'Density',
      twinkle_speed: 'Twinkle Pace',
      twinkle_style: 'Twinkle Style',
    },
    hints: {
      breathe_depth: ['Static', 'Soft Breath'],
      ring_drift: ['Static', 'Slow Drift'],
      ring_width: ['Crisp', 'Soft Band'],
      twinkle_density: ['Sparse', 'Starry'],
      twinkle_speed: ['Dreamy', 'Lively'],
    },
    groups: [
      {
        title: 'Base Glow',
        sub: 'steady or gently breathing ambient backdrop',
        keys: ['base_color', 'base_brightness', 'breathe_depth', 'breathe_speed'],
      },
      {
        title: 'Ornament Rings',
        sub: 'static or slowly drifting rings across tubes',
        keys: [
          'ring_enabled',
          { key: 'ring_color', cond: 'ring_enabled' },
          { key: 'ring_alt_enabled', cond: 'ring_enabled' },
          { key: 'ring_alt_color', cond: 'ring_alt_enabled' },
          { key: 'ring_brightness', cond: 'ring_enabled' },
          { key: 'ring_count', cond: 'ring_enabled' },
          { key: 'ring_width', cond: 'ring_enabled' },
          { key: 'ring_placement', cond: 'ring_enabled' },
          { key: 'ring_drift', cond: 'ring_enabled' },
        ],
      },
      {
        title: 'Fairy Twinkles',
        sub: 'autonomous slow sine-bell twinkles (no audio needed)',
        keys: [
          'twinkle_enabled',
          { key: 'twinkle_color', cond: 'twinkle_enabled' },
          { key: 'twinkle_alt_color', cond: 'twinkle_enabled' },
          { key: 'twinkle_brightness', cond: 'twinkle_enabled' },
          { key: 'twinkle_density', cond: 'twinkle_enabled' },
          { key: 'twinkle_speed', cond: 'twinkle_enabled' },
          { key: 'twinkle_style', cond: 'twinkle_enabled' },
        ],
      },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  scan_multi: {
    labels: {
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
      speed: 'Base Speed',
      min_speed: 'Cruise Floor',
      multiplier: 'Audio Speed Boost',
      bounce: 'Bounce Edges',
      direction: 'Direction',
      beat_reverse: 'Beat Reverse',
      stagger_start: 'Stagger Start',
      scan_width: 'Eye Width',
      width_reactive: 'Audio Width',
      eye_shape: 'Eye Shape',
      trail_decay: 'Motion Trails',
      blend_mode: 'Blend Mode',
      use_grad: 'Use Gradient',
      gradient: 'Gradient',
      color_intensity: 'Audio Brightness',
      min_brightness: 'Min Eye Brightness',
      enable_low: 'Bass Eye',
      color_low: 'Bass Color',
      enable_mid: 'Mid / Low-Mid Eye',
      color_mid: 'Mid / Low-Mid Color',
      enable_high_mid: 'High-Mid Eye (4-Band)',
      color_high_mid: 'High-Mid Color',
      enable_high: 'Highs Eye',
      color_high: 'Highs Color',
      input_source: 'Audio Source',
      filter: 'Smooth Filter',
      attack: 'Filter Attack',
      decay: 'Filter Decay',
    },
    hints: {
      speed: ['Slow Crawl', 'Warp Speed'],
      min_speed: ['Stop on Silence', 'Steady Cruise'],
      multiplier: ['Calm', 'Hyper'],
      scan_width: ['Razor', 'Full Strip'],
      trail_decay: ['Crisp', 'Long Trails'],
      min_brightness: ['Fade to Dark', 'Always Lit'],
      attack: ['Smooth', 'Instant'],
      decay: ['Lingering', 'Snappy'],
    },
    groups: [
      {
        title: 'Background',
        sub: 'steady backdrop behind scanning eyes',
        keys: ['background_color', 'background_brightness'],
      },
      {
        title: 'Scanner Motion',
        sub: 'base travel speed, cruise floor, bounce & beat reversal',
        keys: ['speed', 'min_speed', 'multiplier', 'bounce', 'direction', 'beat_reverse', 'stagger_start'],
      },
      {
        title: 'Eye Shape & Trails',
        sub: 'width, audio pulse, profile, motion trails & overlap blend',
        keys: ['scan_width', 'width_reactive', 'eye_shape', 'trail_decay', 'blend_mode'],
      },
      {
        title: 'Band Colors',
        sub: 'enable 3-band or full 4-band eyes, colors & audio brightness',
        keys: [
          'use_grad',
          { key: 'gradient', cond: 'use_grad' },
          'color_intensity',
          { key: 'min_brightness', cond: 'color_intensity' },
          'enable_low',
          { key: 'color_low', cond: 'enable_low' },
          'enable_mid',
          { key: 'color_mid', cond: 'enable_mid' },
          'enable_high_mid',
          { key: 'color_high_mid', cond: 'enable_high_mid' },
          'enable_high',
          { key: 'color_high', cond: 'enable_high' },
        ],
      },
      {
        title: 'Audio & Filtering',
        sub: 'band power source and optional smoothing envelope',
        keys: [
          'input_source',
          'filter',
          { key: 'attack', cond: 'filter' },
          { key: 'decay', cond: 'filter' },
        ],
      },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_beat_pulse: {
    labels: {
      pulse_width: 'Pulse Width',
      wave_count: 'Wave Count',
      origin: 'Wave Origin',
      direction: 'Direction',
      symmetry_mode: 'Tube Layout',
      tube_phase_spread: 'Tube Spread',
      mirror_sides: 'Mirror Sides',
      audio_punch: 'Audio Punch',
      beat_flash: 'Beat Shockwave',
      beat_speed_boost: 'Beat Speed Boost',
      flip_on_beat: 'Flip on Beat',
      bg_layer: 'BG Layer Mode',
      bg_intensity: 'BG Layer Intensity',
      base_floor: 'Base Floor',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
      gradient_roll: 'Gradient Roll',
      color_by_intensity: 'Color by Intensity',
    },
    hints: {
      pulse_width: ['Razor', 'Wide Wave'],
      audio_punch: ['Steady', 'Hard Punch'],
      beat_speed_boost: ['Constant', 'Kick Surge'],
      base_floor: ['Dark', 'Lifted'],
    },
    groups: [
      {
        title: 'Wave & Geometry',
        sub: 'travel speed, wave count, origin & multi-tube phase layout',
        keys: ['speed', 'pulse_width', 'wave_count', 'origin', 'direction', 'symmetry_mode', 'tube_phase_spread', 'mirror_sides'],
      },
      {
        title: 'Audio & Beat',
        sub: 'audio punch, shockwave rings & beat-driven motion',
        keys: ['reactivity', 'audio_punch', 'decay', 'beat_flash', 'beat_speed_boost', 'flip_on_beat'],
      },
      {
        title: 'Background Layer',
        sub: 'optional counter-wave, ambient glow & resting floor',
        keys: ['bg_layer', 'bg_intensity', 'base_floor', 'background_color', 'background_brightness'],
      },
      {
        title: 'Color & Gradient',
        sub: 'gradient mapping & roll speed',
        keys: ['gradient', 'gradient_roll', 'color_by_intensity'],
      },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_helix: {
    labels: {
      twist: 'Spiral Twist',
      flip_on_kick: 'Flip on Kick',
      beat_flash: 'Beat Flash',
      gradient_roll: 'Gradient Roll',
      color_by_intensity: 'Color by Intensity',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    hints: {
      twist: ['Gentle', 'Tight Spiral'],
    },
    groups: [
      { title: 'Helix Motion', sub: 'rotation speed, spiral pitch & kick reversal', keys: ['speed', 'twist', 'flip_on_kick'] },
      { title: 'Audio Response', sub: 'audio lift, decay & beat flash', keys: ['reactivity', 'decay', 'beat_flash'] },
      { title: 'Colors & Background', sub: 'gradient mapping & resting backdrop', keys: ['gradient', 'gradient_roll', 'color_by_intensity', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_lighthouse: {
    labels: {
      spread: 'Beam Spread',
      orientation: 'Orientation',
      beat_flash: 'Beat Flash',
      gradient_roll: 'Gradient Roll',
      color_by_intensity: 'Color by Intensity',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    hints: {
      spread: ['Narrow Beam', 'Wide Sweep'],
    },
    groups: [
      { title: 'Beam & Rotation', sub: 'sweep speed, beam width & tube orientation', keys: ['speed', 'spread', 'orientation'] },
      { title: 'Audio Response', sub: 'audio reactivity, decay & beat punch', keys: ['reactivity', 'decay', 'beat_flash'] },
      { title: 'Colors & Background', sub: 'gradient mapping & resting backdrop', keys: ['gradient', 'gradient_roll', 'color_by_intensity', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_kick_strobe: {
    labels: {
      strobe_color: 'Segment Color',
      segment_length: 'Max Segment Length',
      drift_speed: 'Glide Speed',
      single_side_line: 'Single Side Line',
      strobe_decay: 'Segment Decay',
      bass_decay: 'Kick BG Decay',
      kick_cooldown: 'Kick Cooldown (s)',
      idle_glow: 'Idle Glow',
      decay: 'Audio Decay',
      gradient_roll: 'Gradient Roll',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    hints: {
      drift_speed: ['Static', 'Fast Glide'],
      idle_glow: ['Black', 'Dim Glow'],
    },
    groups: [
      { title: 'Segment Flashes', sub: 'gliding percussive bursts along tube sides', keys: ['strobe_color', 'segment_length', 'drift_speed', 'single_side_line', 'strobe_decay'] },
      { title: 'Kick Background', sub: 'whole-tube kick flashes & resting glow', keys: ['bass_decay', 'kick_cooldown', 'idle_glow', 'background_color', 'background_brightness'] },
      { title: 'Colors & Audio', sub: 'kick flash gradient & audio envelope', keys: ['gradient', 'gradient_roll', 'decay'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_strobe_helix: {
    labels: {
      twist: 'Spiral Twist',
      beat_flash: 'Beat Strobe',
      gradient_roll: 'Gradient Roll',
      color_by_intensity: 'Color by Intensity',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    hints: {
      twist: ['Gentle', 'Tight Spiral'],
    },
    groups: [
      { title: 'Helix & Strobe', sub: 'spiral speed, twist & beat strobe punch', keys: ['speed', 'twist', 'beat_flash'] },
      { title: 'Audio Response', sub: 'audio lift & decay envelope', keys: ['reactivity', 'decay'] },
      { title: 'Colors & Background', sub: 'gradient mapping & resting backdrop', keys: ['gradient', 'gradient_roll', 'color_by_intensity', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_piston: {
    labels: {
      beat_flash: 'Beat Flash',
      sparkle_color: 'Sparkle Color',
      sparkle_amount: 'Sparkle Amount',
      sparkle_sensitivity: 'Sparkle Sensitivity',
      sparkle_decay: 'Sparkle Decay',
      gradient_roll: 'Gradient Roll',
      color_by_intensity: 'Color by Intensity',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    hints: {
      sparkle_amount: ['Off', 'Dense'],
    },
    groups: [
      { title: 'Piston Motion', sub: 'vertical audio-driven piston travel & beat punch', keys: ['speed', 'reactivity', 'decay', 'beat_flash'] },
      { title: 'Sparkle Overlay', sub: 'high-frequency sparks (black carves through bright bars)', keys: ['sparkle_color', 'sparkle_amount', 'sparkle_sensitivity', 'sparkle_decay'] },
      { title: 'Colors & Background', sub: 'gradient mapping & resting backdrop', keys: ['gradient', 'gradient_roll', 'color_by_intensity', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_ring_beat: {
    labels: {
      ring_width: 'Ring Width',
      beat_flash: 'Beat Flash',
      gradient_roll: 'Gradient Roll',
      color_by_intensity: 'Color by Intensity',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    hints: {
      ring_width: ['Thin', 'Wide'],
    },
    groups: [
      { title: 'Ring Pulse', sub: 'ring thickness, travel speed & beat pop', keys: ['ring_width', 'speed', 'beat_flash'] },
      { title: 'Audio Response', sub: 'reactivity & decay tail', keys: ['reactivity', 'decay'] },
      { title: 'Colors & Background', sub: 'gradient mapping & resting backdrop', keys: ['gradient', 'gradient_roll', 'color_by_intensity', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_solid_beat: {
    labels: {
      base_level: 'Resting Level',
      alternate: 'Alternate Tubes',
      beat_flash: 'Beat Flash',
      gradient_roll: 'Gradient Roll',
      color_by_intensity: 'Color by Intensity',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    hints: {
      base_level: ['Black', 'Bright Floor'],
    },
    groups: [
      { title: 'Beat Wash', sub: 'full-tube beat flash, resting floor & alternating tubes', keys: ['base_level', 'alternate', 'beat_flash'] },
      { title: 'Audio & Motion', sub: 'color scroll speed, reactivity & decay', keys: ['speed', 'reactivity', 'decay'] },
      { title: 'Colors & Background', sub: 'gradient mapping & resting backdrop', keys: ['gradient', 'gradient_roll', 'color_by_intensity', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_gate: {
    labels: {
      step_size: 'Gate Step',
      beat_flash: 'Beat Flash',
      gradient_roll: 'Gradient Roll',
      color_by_intensity: 'Color by Intensity',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    groups: [
      { title: 'Gate Pattern', sub: 'stepped shutter cadence, speed & beat flash', keys: ['step_size', 'speed', 'beat_flash'] },
      { title: 'Audio Response', sub: 'audio lift & decay tail', keys: ['reactivity', 'decay'] },
      { title: 'Colors & Background', sub: 'gradient mapping & resting backdrop', keys: ['gradient', 'gradient_roll', 'color_by_intensity', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_split_vu: {
    labels: {
      beat_flash: 'Beat Flash',
      gradient_roll: 'Gradient Roll',
      color_by_intensity: 'Color by Intensity',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    groups: [
      { title: 'VU Meter', sub: 'split-band tube meter sensitivity, decay & motion', keys: ['reactivity', 'decay', 'speed', 'beat_flash'] },
      { title: 'Colors & Background', sub: 'gradient mapping & resting backdrop', keys: ['gradient', 'gradient_roll', 'color_by_intensity', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_wave: {
    labels: {
      ripple: 'Ripple Density',
      beat_flash: 'Beat Flash',
      gradient_roll: 'Gradient Roll',
      color_by_intensity: 'Color by Intensity',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    hints: {
      ripple: ['Long Swell', 'Tight Ripples'],
    },
    groups: [
      { title: 'Wave Motion', sub: 'travel speed, ripple density & beat flash', keys: ['speed', 'ripple', 'beat_flash'] },
      { title: 'Audio Response', sub: 'audio reactivity & decay tail', keys: ['reactivity', 'decay'] },
      { title: 'Colors & Background', sub: 'gradient mapping & resting backdrop', keys: ['gradient', 'gradient_roll', 'color_by_intensity', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_tiktok: {
    labels: {
      flash_color: 'Segment Color',
      segment_length: 'Segment Length',
      ring_scale: 'Ring Scale',
      bg_kick_flash: 'BG Kick Flash',
      idle_speed: 'Idle Speed',
      beat_flash: 'Beat Flash',
      gradient_roll: 'Gradient Roll',
      color_by_intensity: 'Color by Intensity',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    hints: {
      bg_kick_flash: ['Off', 'Full Flash'],
    },
    groups: [
      { title: 'Segments & Kick', sub: 'flashing segment color, size & kick backdrop pop', keys: ['flash_color', 'segment_length', 'ring_scale', 'bg_kick_flash'] },
      { title: 'Motion & Audio', sub: 'active/idle speed, reactivity & decay', keys: ['speed', 'idle_speed', 'reactivity', 'decay', 'beat_flash'] },
      { title: 'Colors & Background', sub: 'gradient mapping & resting backdrop', keys: ['gradient', 'gradient_roll', 'color_by_intensity', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  tube_vortex: {
    labels: {
      twist: 'Vortex Twist',
      beat_flash: 'Beat Flash',
      gradient_roll: 'Gradient Roll',
      color_by_intensity: 'Color by Intensity',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    hints: {
      twist: ['Gentle', 'Tight Spiral'],
    },
    groups: [
      { title: 'Vortex Motion', sub: 'rotation speed, twist & beat flash', keys: ['speed', 'twist', 'beat_flash'] },
      { title: 'Audio Response', sub: 'audio reactivity & decay tail', keys: ['reactivity', 'decay'] },
      { title: 'Colors & Background', sub: 'gradient mapping & resting backdrop', keys: ['gradient', 'gradient_roll', 'color_by_intensity', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  strobe: {
    labels: {
      strobe_pattern: 'Pattern',
      strobe_frequency: 'Strobe Rate',
      strobe_decay: 'Strobe Decay',
      beat_decay: 'Beat Decay',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    groups: [
      { title: 'Strobe Timing', sub: 'flash cadence, pattern & beat envelope', keys: ['strobe_pattern', 'strobe_frequency', 'strobe_decay', 'beat_decay'] },
      { title: 'Colors & Background', sub: 'strobe gradient & resting backdrop', keys: ['gradient', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  scan: {
    labels: {
      speed: 'Base Speed',
      multiplier: 'Audio Speed Boost',
      scan_width: 'Eye Width',
      count: 'Eye Count',
      bounce: 'Bounce Edges',
      frequency_range: 'Audio Band',
      color_scan: 'Eye Color',
      color_intensity: 'Audio Brightness',
      use_grad: 'Use Gradient',
      full_grad: 'Full Gradient',
      gradient_roll: 'Gradient Roll',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
      modulate: 'Enable Modulation',
      modulation_effect: 'Modulation Type',
      modulation_speed: 'Modulation Speed',
    },
    hints: {
      scan_width: ['Thin', 'Wide'],
      multiplier: ['Calm', 'Fast Boost'],
    },
    groups: [
      { title: 'Scanner Motion', sub: 'speed, audio boost, width, count & bounce', keys: ['speed', 'multiplier', 'scan_width', 'count', 'bounce', 'frequency_range'] },
      {
        title: 'Colors & Gradient',
        sub: 'solid eye color or gradient fill',
        keys: [
          'color_scan', 'color_intensity', 'use_grad',
          { key: 'gradient', cond: 'use_grad' },
          { key: 'full_grad', cond: 'use_grad' },
          { key: 'gradient_roll', cond: 'use_grad' },
        ],
      },
      {
        title: 'Background & Modulation',
        sub: 'backdrop & optional brightness modulation',
        keys: [
          'background_color', 'background_brightness', 'modulate',
          { key: 'modulation_effect', cond: 'modulate' },
          { key: 'modulation_speed', cond: 'modulate' },
        ],
      },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  real_strobe: {
    labels: {
      strobe_color: 'Strobe Color',
      strobe_width: 'Strobe Width',
      strobe_trigger: 'Strobe Trigger',
      strobe_decay_rate: 'Strobe Decay',
      bass_strobe_trigger: 'Bass Trigger',
      bass_strobe_decay_rate: 'Bass Decay',
      color_step: 'Color Step',
      color_shift_delay: 'Color Shift Delay',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    groups: [
      { title: 'Primary Strobe', sub: 'sharp strobe flashes & trigger threshold', keys: ['strobe_color', 'strobe_width', 'strobe_trigger', 'strobe_decay_rate'] },
      { title: 'Bass Strobe & Color', sub: 'bass-triggered gradient wash & color stepping', keys: ['bass_strobe_trigger', 'bass_strobe_decay_rate', 'gradient', 'color_step', 'color_shift_delay'] },
      { title: 'Background', sub: 'resting backdrop', keys: ['background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  bar: {
    labels: {
      mode: 'Bar Mode',
      ease_method: 'Easing Curve',
      color_step: 'Color Step',
      beat_skip: 'Beat Skip',
      beat_offset: 'Beat Offset',
      skip_every: 'Skip Every',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    groups: [
      { title: 'Bar Animation', sub: 'wipe/bounce style, easing & color progression', keys: ['mode', 'ease_method', 'color_step'] },
      { title: 'Beat Cadence', sub: 'beat skipping & phase offset', keys: ['beat_skip', 'beat_offset', 'skip_every'] },
      { title: 'Colors & Background', sub: 'gradient & resting backdrop', keys: ['gradient', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  rain: {
    labels: {
      lows_color: 'Bass Drop Color',
      mids_color: 'Mid Drop Color',
      high_color: 'High Drop Color',
      lows_sensitivity: 'Bass Sensitivity',
      mids_sensitivity: 'Mid Sensitivity',
      high_sensitivity: 'High Sensitivity',
      raindrop_animation: 'Drop Shape',
      speed: 'Fall Speed',
      pulse_strip: 'Pulse Whole Strip',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    hints: {
      speed: ['Slow', 'Fast'],
    },
    groups: [
      { title: 'Band Colors', sub: 'drop colors per frequency band', keys: ['lows_color', 'mids_color', 'high_color'] },
      { title: 'Band Sensitivity', sub: 'trigger threshold per band', keys: ['lows_sensitivity', 'mids_sensitivity', 'high_sensitivity'] },
      { title: 'Animation & Motion', sub: 'drop animation style, speed & full-strip pulse', keys: ['raindrop_animation', 'speed', 'pulse_strip'] },
      { title: 'Background', sub: 'resting backdrop', keys: ['background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  fade: {
    labels: {
      speed: 'Cycle Speed',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    groups: [
      { title: 'Fade Motion', sub: 'smooth gradient cycle', keys: ['speed', 'gradient'] },
      { title: 'Background', sub: 'resting backdrop', keys: ['background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  power: {
    labels: {
      sparks_color: 'Sparks Color',
      bass_decay_rate: 'Bass Decay',
      sparks_decay_rate: 'Sparks Decay',
      gradient_roll: 'Gradient Roll',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    groups: [
      { title: 'Bass & Sparks', sub: 'bass bar decay & high-frequency spark overlay (black carves)', keys: ['sparks_color', 'bass_decay_rate', 'sparks_decay_rate'] },
      { title: 'Colors & Background', sub: 'gradient mapping & resting backdrop', keys: ['gradient', 'gradient_roll', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  gradient: {
    labels: {
      gradient_roll: 'Roll Speed',
      speed: 'Drift Speed',
      modulate: 'Enable Modulation',
      modulation_effect: 'Modulation Type',
      modulation_speed: 'Modulation Speed',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    groups: [
      { title: 'Gradient & Motion', sub: 'static or scrolling gradient', keys: ['gradient', 'gradient_roll', 'speed'] },
      {
        title: 'Modulation',
        sub: 'optional brightness breathing / wave modulation',
        keys: [
          'modulate',
          { key: 'modulation_effect', cond: 'modulate' },
          { key: 'modulation_speed', cond: 'modulate' },
        ],
      },
      { title: 'Background', sub: 'resting backdrop', keys: ['background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  plasma2d: {
    labels: {
      density: 'Density',
      density_vertical: 'Vertical Density',
      twist: 'Twist',
      radius: 'Radius',
      lower: 'Lower Cut',
      frequency_range: 'Audio Band',
      flip_horizontal: 'Flip H',
      flip_vertical: 'Flip V',
      rotate: 'Rotate',
    },
    groups: [
      { title: 'Plasma Pattern', sub: '2D plasma geometry & audio drive', keys: ['density', 'density_vertical', 'twist', 'radius', 'lower', 'frequency_range'] },
      { title: 'Colors & Transform', sub: 'gradient & 2D orientation', keys: ['gradient', 'flip_horizontal', 'flip_vertical', 'rotate'] },
      { title: 'Output', sub: 'virtual brightness', keys: ['brightness'] },
    ],
  },
  concentric: {
    labels: {
      frequency_range: 'Audio Band',
      power_multiplier: 'Audio Drive',
      idle_speed: 'Idle Speed',
      center_smoothing: 'Center Smooth',
      invert: 'Invert Direction',
      gradient_scale: 'Gradient Scale',
      stretch_height: 'Stretch Height',
      background_mode: 'Blend Mode',
      flip_horizontal: 'Flip H',
      flip_vertical: 'Flip V',
      rotate: 'Rotate',
    },
    groups: [
      { title: 'Rings & Audio', sub: 'audio-driven concentric ring expansion', keys: ['frequency_range', 'power_multiplier', 'idle_speed', 'center_smoothing', 'invert'] },
      { title: 'Scale & Color', sub: 'gradient stretch & blend mode', keys: ['gradient', 'gradient_scale', 'stretch_height', 'background_mode'] },
      { title: 'Transform & Output', sub: '2D orientation & brightness', keys: ['flip_horizontal', 'flip_vertical', 'rotate', 'brightness'] },
    ],
  },
  energy: {
    labels: {
      color_lows: 'Bass Color',
      color_mids: 'Mid Color',
      color_high: 'High Color',
      color_cycler: 'Color Cycler',
      mixing_mode: 'Mix Mode',
      sensitivity: 'Sensitivity',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    groups: [
      { title: 'Band Colors', sub: '3-band color mapping & blending', keys: ['color_lows', 'color_mids', 'color_high', 'color_cycler', 'mixing_mode'] },
      { title: 'Audio & Background', sub: 'band sensitivity & resting backdrop', keys: ['sensitivity', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  blade_power_plus: {
    labels: {
      frequency_range: 'Audio Band',
      multiplier: 'Audio Drive',
      decay: 'Decay',
      gradient_roll: 'Gradient Roll',
      fix_hues: 'Fix Hues',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    groups: [
      { title: 'Audio Response', sub: 'band drive & decay smoothness', keys: ['frequency_range', 'multiplier', 'decay'] },
      { title: 'Colors & Background', sub: 'gradient mapping & resting backdrop', keys: ['gradient', 'gradient_roll', 'fix_hues', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  scroll_plus: {
    labels: {
      color_lows: 'Bass Color',
      color_mids: 'Mid Color',
      color_high: 'High Color',
      scroll_per_sec: 'Scroll Speed',
      decay_per_sec: 'Decay Rate',
      threshold: 'Noise Gate',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    groups: [
      { title: 'Band Colors', sub: '3-band scrolling pixel colors', keys: ['color_lows', 'color_mids', 'color_high'] },
      { title: 'Scroll & Gate', sub: 'scroll speed, trail decay & noise floor', keys: ['scroll_per_sec', 'decay_per_sec', 'threshold'] },
      { title: 'Background', sub: 'resting backdrop', keys: ['background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  lava_lamp: {
    labels: {
      speed: 'Flow Speed',
      contrast: 'Blob Contrast',
      reactivity: 'Audio Reactivity',
      gradient_roll: 'Gradient Roll',
      fix_hues: 'Fix Hues',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
    },
    hints: {
      contrast: ['Soft', 'Sharp Blobs'],
    },
    groups: [
      { title: 'Lava Motion', sub: 'flow speed, blob contrast & audio lift', keys: ['speed', 'contrast', 'reactivity'] },
      { title: 'Colors & Background', sub: 'gradient mapping & resting backdrop', keys: ['gradient', 'gradient_roll', 'fix_hues', 'background_color', 'background_brightness'] },
      { title: 'Output', sub: 'virtual post-processing', keys: ['mirror', 'flip', 'blur', 'brightness'] },
    ],
  },
  digitalrain2d: {
    labels: {
      direction: 'Direction',
      count: 'Stream Count',
      add_speed: 'Spawn Rate',
      run_seconds: 'Fall Time (s)',
      element_size: 'Element Size',
      width: 'Stream Width',
      tail: 'Tail Length (%)',
      tail_segments: 'Tail Segments',
      white_head: 'Bright White Head',
      multiplier: 'Audio Boost',
      impulse_decay: 'Impulse Decay',
      background_color: 'BG Color',
      background_brightness: 'BG Brightness',
      background_mode: 'Blend Mode',
      flip_horizontal: 'Flip H',
      flip_vertical: 'Flip V',
      rotate: 'Rotate',
    },
    groups: [
      { title: 'Rain Streams', sub: 'direction, density, spawn pace & sizing', keys: ['direction', 'count', 'add_speed', 'run_seconds', 'element_size', 'width'] },
      { title: 'Tails & Head', sub: 'trail fade & optional white leading pixel', keys: ['tail', 'tail_segments', 'white_head'] },
      { title: 'Audio Impulse', sub: 'audio-reactive speed boost & decay', keys: ['multiplier', 'impulse_decay'] },
      { title: 'Colors & Background', sub: 'stream gradient & backdrop blend', keys: ['gradient', 'background_color', 'background_brightness', 'background_mode'] },
      { title: 'Transform & Output', sub: '2D orientation & brightness', keys: ['flip_horizontal', 'flip_vertical', 'rotate', 'brightness'] },
    ],
  },
};

function findMatchingGradientName(raw){
  const cur = String(raw || '').trim();
  const userHit = typeof userGradients === 'object'
    ? Object.keys(userGradients).find(pn => pn === cur || userGradients[pn] === cur)
    : '';
  if(userHit) return userHit;
  return Object.keys(LEDFX_GRADIENTS).find(pn => pn === cur || LEDFX_GRADIENTS[pn] === cur) || '';
}
const SE_ENUM_LABELS = {
  beat: 'Beat',
  bass: 'Bass',
  low_mids: 'Low Mids',
  high_mids: 'High Mids',
  mids: 'Mids',
  highs: 'Highs',
  any_onset: 'Any Onset',
  auto_slow: 'Auto (Slow)',
  full: 'Full Mix',
  none: 'None',
  off: 'Off',
  continuous: 'Continuous',
  overwrite: 'Overwrite',
  additive: 'Additive',
  all_tubes: 'All Tubes',
  single_tube: 'Single Tube',
  pairs: 'Pairs',
  alternate_sides: 'Alternate Sides',
  center_out: 'Center Out',
  head_fade: 'Head Fade',
  tip_fade: 'Tip Fade',
  counter_wave: 'Counter Wave',
  ends_meet: 'Ends Meet',
  scan_sweep: 'Scan Sweep',
  ignition_sputter: 'Ignition Sputter',
  bar_arc: 'Bar Arc',
  bar_slam: 'Bar Slam',
  ring_burst: 'Ring Burst',
  bottom_half: 'Bottom Half',
  full_tube: 'Full Tube',
  bottom_up: 'Bottom Up',
  breathe_orbit: 'Breathe Orbit',
  vertical_fade: 'Vertical Fade',
  center_glow: 'Center Glow',
  slow_drift: 'Slow Drift',
  band_lift: 'Band Lift',
  travel_up: 'Travel Up',
  travel_down: 'Travel Down',
  head_expand: 'Head Expand',
  ring_sparkle: 'Ring Sparkle',
  band_sparkle: 'Band Sparkle',
  ring_wave: 'Ring Wave',
  side_spin: 'Side Spin',
  slice_up: 'Slice Up',
  slice_down: 'Slice Down',
  center_split: 'Center Split',
  center_in: 'Center In',
  bar_sweep: 'Bar Sweep (4 Sides)',
  random_tube: 'Random Tube',
  alternate_tubes: 'Alternate Tubes',
  blackout_dip: 'Blackout Dip',
  pixel: 'Single Pixel',
  ring: 'Full Ring',
  bar: 'Vertical Bar',
  anywhere: 'Anywhere',
  in_shadow: 'Inside Shadow',
  rim: 'Shadow Rim',
  forward: 'Forward',
  reverse: 'Reverse',
  alternate: 'Alternate (Crossing)',
  solid: 'Solid Bar',
  soft: 'Soft Glow Orb',
  comet: 'Comet Tail',
  alpha: 'Alpha Blend',
  max: 'Peak (Max)',
};
function formatSeEnumLabel(ev, isLegacyMids){
  const s = String(ev);
  if(isLegacyMids) return 'Mids (Legacy)';
  if(SE_ENUM_LABELS[s]) return SE_ENUM_LABELS[s];
  if(/[A-Z]/.test(s) && !s.includes('_')) return s;
  return s.replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}
function filterSeEnumOptions(rawEnum, curVal){
  const list = rawEnum.map(String);
  const hasLowerSplit = list.includes('low_mids') && list.includes('high_mids');
  const hasTitleSplit = list.includes('Low Mids') && list.includes('High Mids');
  return rawEnum
    .filter(ev => {
      const s = String(ev);
      if(hasLowerSplit && s === 'mids') return false;
      if(hasTitleSplit && s === 'Mids') return false;
      return true;
    })
    .map(ev => ({ value: ev, label: formatSeEnumLabel(ev, false) }));
}
function closeAllSeDropdowns(exceptEl){
  document.querySelectorAll('.se-dd.open').forEach(dd => {
    if(dd !== exceptEl) dd.classList.remove('open', 'flip-up');
  });
}
if(!window._seDdGlobalBound){
  window._seDdGlobalBound = true;
  document.addEventListener('pointerdown', e => {
    if(!e.target.closest?.('.se-dd')) closeAllSeDropdowns(null);
  });
  document.addEventListener('keydown', e => {
    if(e.key === 'Escape') closeAllSeDropdowns(null);
  });
}

const SE_DEFAULT_HINTS = {
  // Brightness / intensity (cheeky!)
  brightness: ['Stealth Mode', 'MY EYEEES'],
  base_brightness: ['Cave', 'Mood Lamp'],
  ember_brightness: ['Cave', 'Mood Lamp'],
  background_brightness: ['Cave', 'Mood Lamp'],
  flash_brightness: ['Polite Blink', 'MY EYEEES'],
  flash_2_brightness: ['Polite Blink', 'MY EYEEES'],
  element_2_brightness: ['Polite Blink', 'MY EYEEES'],
  spark_brightness: ['Dust', 'Welding Arc'],
  spark_2_brightness: ['Dust', 'Welding Arc'],
  filament_brightness: ['Whisper', 'Sun Core'],
  halo_brightness: ['Whisper', 'Blinding'],
  tide_brightness: ['Whisper', 'Blinding'],
  ripple_brightness: ['Whisper', 'Blinding'],
  bloom_brightness: ['Whisper', 'Blinding'],
  accent_brightness: ['Whisper', 'Blinding'],
  shimmer_brightness: ['Whisper', 'Blinding'],
  swell_brightness: ['Whisper', 'Blinding'],
  idle_glow: ['Pitch Black', 'Cozy Hum'],
  cathode_glow: ['Cold Ends', 'Hot Filaments'],
  // Counts (cheeky!)
  flash_count: ['Just One', 'All of Them'],
  flash_2_count: ['Just One', 'All of Them'],
  element_2_count: ['Just One', 'All of Them'],
  bloom_count: ['Just One', 'All of Them'],
  wave_count: ['Solo Wave', 'Tsunami'],
  // Useful directional hints
  speed: ['Slow', 'Fast'],
  wave_speed: ['Slow', 'Fast'],
  hum_speed: ['Slow', 'Fast'],
  twist_speed: ['Slow', 'Fast'],
  element_2_speed: ['Slow', 'Fast'],
  decay: ['Snappy', 'Long Tail'],
  base_decay: ['Snappy', 'Long Tail'],
  flash_2_decay: ['Snappy', 'Long Tail'],
  element_2_decay: ['Snappy', 'Long Tail'],
  accent_decay: ['Snappy', 'Long Tail'],
  bloom_decay: ['Snappy', 'Long Tail'],
  shimmer_decay: ['Snappy', 'Long Tail'],
  kick_decay: ['Snappy', 'Long Tail'],
  snare_decay: ['Snappy', 'Long Tail'],
  hat_decay: ['Snappy', 'Long Tail'],
  shadow_decay: ['Snappy', 'Long Tail'],
  spark_decay: ['Snappy', 'Long Tail'],
  spark_2_decay: ['Snappy', 'Long Tail'],
  decay_curve: ['Linear', 'Snappy Punch'],
  sensitivity: ['Calm', 'Reactive'],
  flash_2_sensitivity: ['Calm', 'Reactive'],
  element_2_sensitivity: ['Calm', 'Reactive'],
  accent_sensitivity: ['Calm', 'Reactive'],
  bloom_sensitivity: ['Calm', 'Reactive'],
  bass_sensitivity: ['Calm', 'Reactive'],
  high_sensitivity: ['Calm', 'Reactive'],
  spark_2_sensitivity: ['Calm', 'Reactive'],
  reactivity: ['Subtle', 'Strong'],
  blur: ['Crispy', 'Vaseline Lens'],
  threshold: ['Sensitive', 'Strict'],
  smoothing: ['Instant', 'Smooth'],
  tube_spread: ['In Sync', 'Staggered'],
  attack_hold: ['Instant', 'Long Hold'],
  beat_skip: ['Every Beat', 'Slower'],
  energy_count_scale: ['Fixed Count', 'Full Energy Swing'],
  base_pulse: ['Steady', 'Heavy Swell'],
  wave_amount: ['Flat', 'Full Wave'],
  sparkle_rate: ['Rare', 'Glitter Storm'],
  min_beat_gap: ['Rapid', 'Spaced'],
  min_gap: ['Rapid', 'Spaced'],
  flash_2_min_gap: ['Rapid', 'Spaced'],
  element_2_min_gap: ['Rapid', 'Spaced'],
  ripple_min_gap: ['Rapid', 'Spaced'],
  min_kick_gap: ['Rapid', 'Spaced'],
  min_snare_gap: ['Rapid', 'Spaced'],
  hat_min_gap: ['Rapid', 'Spaced'],
  warmup_speed: ['Slow Rise', 'Fast'],
  bloom_attack: ['Instant', 'Slow Rise'],
  accent_attack: ['Instant', 'Slow Rise'],
  sparkle_attack: ['Instant', 'Slow Rise'],
  cooldown_speed: ['Slow', 'Fast'],
  release_speed: ['Slow', 'Fast'],
};

function resolveEffectSliderHints(k, mode, explicitHints){
  if(Array.isArray(explicitHints) && explicitHints.length === 2) return explicitHints;
  if(SE_DEFAULT_HINTS[k]) return SE_DEFAULT_HINTS[k];
  if(k === 'gradient_roll') return mode === 'signed-pct' ? ['Reverse', 'Forward'] : ['Static', 'Fast Roll'];
  if(/brightness|_bri$/.test(k)) return ['Pitch Dark', 'MY EYEEES'];
  if(/count|bars|rings|balls|drops|stars|bands|segments|pixels|^num_/.test(k)) return ['Lonely', 'Chaos'];
  if(/decay|fade|tail|release/.test(k)) return ['Snappy', 'Long Tail'];
  if(/speed|rate|vel|freq/.test(k)) return ['Glacial', 'Warp Speed'];
  if(/sens|react|punch|gain|mult/.test(k)) return ['Zen', 'Twitchy'];
  if(/width|size|thick|radius|spread/.test(k)) return ['Tiny', 'Chonky'];
  if(/gap|delay|hold|period|time|duration|attack/.test(k)) return ['Instant', 'Eventually'];
  if(/blur|smooth|soft/.test(k)) return ['Crispy', 'Vaseline Lens'];
  if(/amount|depth|intensity|mix|opacity|level|glow|chance|prob/.test(k)) return ['Barely There', 'Full Send'];
  if(/scale/.test(k)) return ['Fixed', 'Max Swing'];
  if(/thresh|gate|floor|^min_/.test(k)) return ['Anything Goes', 'Strict'];
  if(mode === 'signed-pct') return ['Full Reverse', 'Full Forward'];
  return ['Chill', 'Full Send'];
}

function roundSliderRaw(v, span){
  const dec = span < 0.5 ? 4 : (span < 10 ? 3 : 2);
  return Number(Number(v).toFixed(dec));
}

function getEffectSliderMeta(key, def, val, labelText, explicitHints){
  const k = String(key || '').toLowerCase();
  const desc = String(def?.description || '').toLowerCase();
  const lbl = String(labelText || '').toLowerCase();
  const min = typeof def?.minimum === 'number' ? def.minimum : 0;
  const rawMax = typeof def?.maximum === 'number' ? def.maximum : (typeof val === 'number' && val > 1 ? Math.max(10, val * 2) : 1);
  const max = rawMax > min ? rawMax : min + 1;
  const span = max - min;

  let mode = 'pct';
  let step = 1;
  let sliderMin = 0;
  let sliderMax = 100;

  if(def?.type === 'integer'){
    mode = 'int';
    sliderMin = Math.round(min);
    sliderMax = Math.round(max);
    step = 1;
  }else if(/(^|_)(hz)$|flicker_rate/.test(k) || /\(hz\)|\bhz\b/.test(lbl) || /\bhz\b/.test(desc)){
    mode = 'unit-hz';
    sliderMin = min;
    sliderMax = max;
    step = span <= 5 ? 0.1 : (span <= 30 ? 0.5 : 1);
  }else if(/_db$/.test(k) || /\(db\)|\bdecibels?\b/.test(desc)){
    mode = 'unit-db';
    sliderMin = min;
    sliderMax = max;
    step = 0.5;
  }else if(/(angle|deg|rotation)/.test(k) || /\bdegrees?\b|\(°\)/.test(desc)){
    mode = 'unit-deg';
    sliderMin = min;
    sliderMax = max;
    step = span >= 90 ? 1 : 0.5;
  }else if(/bpm/.test(k)){
    mode = 'unit-bpm';
    sliderMin = min;
    sliderMax = max;
    step = 1;
  }else if(
    /(^|_)(gap|hold|delay|duration|time|period|attack|min_gap|min_beat_gap|min_kick_gap|min_snare_gap|hat_min_gap|ripple_min_gap|flash_2_min_gap|element_2_min_gap|attack_hold|fade_time|hold_time|step_period|scroll_time|pulse_period|bloom_attack|accent_attack|sparkle_attack)$/.test(k)
    || (/\(s\)|\bseconds\b/.test(lbl + ' ' + desc) && !/per second|\/s\b|\bhz\b/.test(desc))
  ){
    mode = 'unit-s';
    sliderMin = min;
    sliderMax = max;
    step = span <= 0.5 ? 0.01 : (span <= 2 ? 0.05 : (span <= 10 ? 0.1 : 0.5));
  }else if(/(multiplier|gain|_mult$|_scale$)/.test(k) && !/(color|count|brightness)/.test(k)){
    mode = 'mult';
    sliderMin = min;
    sliderMax = max;
    step = span <= 2 ? 0.05 : 0.1;
  }else if(min < 0 && max > 0){
    mode = 'signed-pct';
    sliderMin = -100;
    sliderMax = 100;
    step = 1;
  }else{
    mode = 'pct';
    sliderMin = 0;
    sliderMax = 100;
    step = 1;
  }

  const hints = resolveEffectSliderHints(k, mode, explicitHints);
  return { mode, min, max, span, sliderMin, sliderMax, step, hints };
}

function rawToSeSliderVal(rawVal, meta){
  const v = Number.isFinite(Number(rawVal)) ? Number(rawVal) : meta.min;
  const clamped = Math.max(meta.min, Math.min(meta.max, v));
  if(meta.mode === 'int') return Math.round(clamped);
  if(meta.mode === 'pct'){
    return Math.round(((clamped - meta.min) / meta.span) * 100);
  }
  if(meta.mode === 'signed-pct'){
    if(clamped >= 0) return meta.max > 0 ? Math.round((clamped / meta.max) * 100) : 0;
    return meta.min < 0 ? -Math.round((clamped / meta.min) * 100) : 0;
  }
  return roundSliderRaw(clamped, meta.span);
}

function seSliderValToRaw(sliderVal, meta){
  const sv = Number(sliderVal);
  if(!Number.isFinite(sv)) return meta.min;
  if(meta.mode === 'int') return Math.round(Math.max(meta.min, Math.min(meta.max, sv)));
  let raw = sv;
  if(meta.mode === 'pct'){
    raw = meta.min + (sv / 100) * meta.span;
  }else if(meta.mode === 'signed-pct'){
    raw = sv >= 0 ? (sv / 100) * meta.max : (-sv / 100) * meta.min;
  }
  const rounded = roundSliderRaw(raw, meta.span);
  return Math.max(meta.min, Math.min(meta.max, rounded));
}

function formatEffectSliderValue(rawVal, meta){
  const v = Number.isFinite(Number(rawVal)) ? Number(rawVal) : meta.min;
  const clamped = Math.max(meta.min, Math.min(meta.max, v));
  switch(meta.mode){
    case 'int':
      return String(Math.round(clamped));
    case 'pct':
      return `${Math.round(((clamped - meta.min) / meta.span) * 100)}%`;
    case 'signed-pct': {
      const p = rawToSeSliderVal(clamped, meta);
      return p > 0 ? `+${p}%` : `${p}%`;
    }
    case 'unit-s':
      return meta.span <= 2 ? `${Number(clamped.toFixed(2))}s` : `${clamped.toFixed(1)}s`;
    case 'unit-hz':
      return `${Number(clamped.toFixed(meta.span <= 5 ? 1 : 0))} Hz`;
    case 'unit-db':
      return `${clamped > 0 ? '+' : ''}${Number(clamped.toFixed(1))} dB`;
    case 'unit-deg':
      return `${Math.round(clamped)}°`;
    case 'unit-bpm':
      return `${Math.round(clamped)} BPM`;
    case 'mult':
      return `${clamped.toFixed(1)}x`;
    default:
      return String(roundSliderRaw(clamped, meta.span));
  }
}

function formatEffectSliderRawTip(rawVal, meta){
  if(meta.mode !== 'pct' && meta.mode !== 'signed-pct') return '';
  const v = Number.isFinite(Number(rawVal)) ? Number(rawVal) : meta.min;
  const r = Number(v.toFixed(4));
  const lo = Number(meta.min.toFixed(4));
  const hi = Number(meta.max.toFixed(4));
  return `Raw: ${r} (${lo}–${hi})`;
}

function getSliderMetaFromInput(inp){
  const mode = inp.dataset.seMode || (inp.dataset.num === 'int' ? 'int' : 'pct');
  const min = Number(inp.dataset.seMin ?? inp.min ?? 0);
  const max = Number(inp.dataset.seMax ?? inp.max ?? 1);
  const span = max > min ? (max - min) : 1;
  return { mode, min, max, span };
}

function updateSeFieldSliderValue(field, rawVal){
  const inp = field?.querySelector('input[type="range"][data-se-input]');
  if(!inp) return;
  const meta = getSliderMetaFromInput(inp);
  inp.value = String(rawToSeSliderVal(rawVal, meta));
  const valEl = field.querySelector('[data-se-val]');
  if(valEl){
    valEl.textContent = formatEffectSliderValue(rawVal, meta);
    const rawTip = formatEffectSliderRawTip(rawVal, meta);
    if(rawTip) valEl.title = rawTip;
  }
}

function renderSingleEffectField(vid, k, def, val, labelText, condKey, isDim, explicitHints, slotCtx){
  const dispLbl = labelText || k.replace(/_/g, ' ');
  const tipAttr = def.description ? ` title="${escHtml(def.description)}"` : '';
  const condAttr = condKey ? ` data-se-cond="${escHtml(condKey)}"` : '';
  const dimCls = isDim ? ' se-field-dim' : '';
  const isGrad = k === 'gradient' || def.format === 'gradient' || (typeof val === 'string' && val.includes('gradient('));
  if(isGrad){
    const curGrad = String(val || '');
    const matchedPreset = findMatchingGradientName(curGrad);
    const savedList = typeof getSavedGradientsList === 'function'
      ? getSavedGradientsList()
      : Object.keys(LEDFX_GRADIENTS).map(name => ({ name, css: LEDFX_GRADIENTS[name], isUser: false }));
    const presetsHtml = savedList.map(g => {
      const css = g.css || LEDFX_GRADIENTS[g.name] || '';
      const curCls = g.name === matchedPreset ? ' cur' : '';
      const usrCls = g.isUser ? ' is-user' : '';
      return `<button type="button" class="se-gpre${curCls}${usrCls}" data-se-gpre="${escHtml(g.name)}" title="${escHtml(g.name)}">
        <span class="se-gpre-bar" style="background:${escHtml(css)}"></span>
        <span class="se-gpre-name">${escHtml(g.name)}</span>
      </button>`;
    }).join('');
    return `<div class="se-field se-grad-field${dimCls}" data-vid="${escHtml(vid)}" data-key="${escHtml(k)}"${condAttr} data-orig-grad="${escHtml(curGrad)}">
      <div class="se-grad-head">
        <label${tipAttr}><span>${escHtml(dispLbl)}</span><span class="se-grad-name">${escHtml(matchedPreset || 'custom')}</span></label>
        <div class="se-grad-actions">
          <button type="button" class="btn" data-se-grad-rev>Reverse</button>
          <button type="button" class="btn" data-se-grad-reset title="Reset gradient to original">Reset</button>
          <button type="button" class="btn" data-se-grad-raw-btn title="Show/hide raw CSS gradient text">CSS</button>
        </div>
      </div>
      <canvas class="se-grad-canvas" data-se-grad-canvas></canvas>
      <div class="se-grad-hint"><b>Click</b> dot to pick color &middot; <b>Drag</b> left/right (%) or up/down (brightness) &middot; <b>Click</b> bar to add &middot; <b>Right-click</b> dot to remove</div>
      <input type="text" data-se-input value="${escHtml(curGrad)}" hidden style="margin-top:6px;width:100%;font-size:11px" />
      <div class="se-grad-presets" data-se-grad-presets>${presetsHtml}</div>
    </div>`;
  }
  if(def.type === 'boolean' || typeof val === 'boolean'){
    return `<div class="se-field${dimCls}" data-vid="${escHtml(vid)}" data-key="${escHtml(k)}"${condAttr}>
      <label class="se-bool"${tipAttr}><span>${escHtml(dispLbl)}</span><input type="checkbox" data-se-input ${val?'checked':''} /></label>
    </div>`;
  }
  if(Array.isArray(def.enum) && def.enum.length){
    const items = filterSeEnumOptions(def.enum, val);
    const curItem = items.find(it => String(it.value) === String(val)) || items[0];
    const menuHtml = items.map(it => {
      const isSel = String(it.value) === String(val);
      return `<button type="button" class="se-dd-opt${isSel?' is-sel':''}" role="option" aria-selected="${isSel?'true':'false'}" data-se-dd-val="${escHtml(it.value)}"><span class="se-dd-lbl">${escHtml(it.label)}</span><span class="se-dd-chk">${isSel?'✓':''}</span></button>`;
    }).join('');
    return `<div class="se-field${dimCls}" data-vid="${escHtml(vid)}" data-key="${escHtml(k)}"${condAttr}>
      <label${tipAttr}><span>${escHtml(dispLbl)}</span></label>
      <div class="se-dd" data-se-dd>
        <input type="hidden" data-se-input value="${escHtml(val ?? '')}" />
        <button type="button" class="se-dd-btn" data-se-dd-btn aria-haspopup="listbox">
          <span class="se-dd-cur"><span class="se-dd-lbl">${escHtml(curItem ? curItem.label : String(val ?? ''))}</span></span>
          <span class="se-dd-chev" aria-hidden="true">▾</span>
        </button>
        <div class="se-dd-menu" role="listbox">${menuHtml}</div>
      </div>
    </div>`;
  }
  if(def.type === 'number' || def.type === 'integer' || typeof val === 'number'){
    const meta = getEffectSliderMeta(k, def, val, dispLbl, explicitHints);
    const numVal = Number.isFinite(Number(val)) ? Number(val) : meta.min;
    const sliderVal = rawToSeSliderVal(numVal, meta);
    const dispVal = formatEffectSliderValue(numVal, meta);
    const rawTip = formatEffectSliderRawTip(numVal, meta);
    const rawTipAttr = rawTip ? ` title="${escHtml(rawTip)}"` : '';
    const hintsHtml = meta.hints
      ? `<div class="se-slider-hints"><span>${escHtml(meta.hints[0])}</span><span>${escHtml(meta.hints[1])}</span></div>`
      : '';
    return `<div class="se-field${dimCls}" data-vid="${escHtml(vid)}" data-key="${escHtml(k)}"${condAttr}>
      <label${tipAttr}><span>${escHtml(dispLbl)}</span><span data-se-val${rawTipAttr}>${escHtml(dispVal)}</span></label>
      <input type="range" data-se-input data-num="${meta.mode==='int'?'int':'float'}" data-se-mode="${escHtml(meta.mode)}" data-se-min="${meta.min}" data-se-max="${meta.max}" min="${meta.sliderMin}" max="${meta.sliderMax}" step="${meta.step}" value="${sliderVal}" />
      ${hintsHtml}
    </div>`;
  }
  const isColor = !isGrad && (def.type === 'color' || def.format === 'color' || (typeof val === 'string' && (k.includes('color') || /^#[0-9a-f]{6}$/i.test(val))));
  if(isColor){
    const hex = /^#[0-9a-f]{6}$/i.test(String(val)) ? String(val).toLowerCase() : '#ffffff';
    const rawSlot = String(slotCtx?.slotOverrides?.[k] || '').toLowerCase().trim();
    const isLocked = rawSlot === 'fixed' || rawSlot === 'locked';
    const validNonFixed = (rawSlot === 'bg' || rawSlot === 'low' || rawSlot === 'low_mid' || rawSlot === 'high_mid' || rawSlot === 'high') ? rawSlot : '';
    const autoSlot = slotCtx?.autoSlotMap?.[k] || '';
    const autoLbl = typeof formatAutoPaletteSlotLabel === 'function' ? formatAutoPaletteSlotLabel(autoSlot) : 'Auto';
    const selCls = validNonFixed ? ' is-custom' : '';
    const lockCls = isLocked ? ' is-locked' : '';
    const lockTitle = isLocked
      ? 'Locked — protected from palette changes (click to unlock)'
      : 'Unlocked — follows palette slot (click to lock this color)';
    const opt = (v, lbl) => `<option value="${v}"${validNonFixed === v ? ' selected' : ''}>${escHtml(lbl)}</option>`;
    return `<div class="se-field${dimCls}" data-vid="${escHtml(vid)}" data-key="${escHtml(k)}"${condAttr}>
      <label${tipAttr}><span>${escHtml(dispLbl)}</span></label>
      <div class="se-color-row">
        <input type="hidden" data-se-input value="${escHtml(hex)}" />
        <button type="button" class="se-color-btn" data-se-color-btn style="background:${escHtml(hex)}" title="${escHtml(hex)} — Open Color Picker"></button>
        <select class="se-slot-sel${selCls}" data-se-slot-sel aria-label="Palette slot for ${escHtml(dispLbl)}" title="Palette slot mapping"${isLocked ? ' disabled' : ''}>
          <option value=""${!validNonFixed ? ' selected' : ''} data-se-slot-auto>${escHtml(autoLbl)}</option>
          ${opt('bg', 'BG')}
          ${opt('low', 'Low')}
          ${opt('low_mid', 'Low-Mid')}
          ${opt('high_mid', 'High-Mid')}
          ${opt('high', 'High')}
        </select>
        <button type="button" class="se-lock-btn${lockCls}" data-se-lock-btn data-prev-slot="${escHtml(validNonFixed)}" aria-pressed="${isLocked ? 'true' : 'false'}" title="${escHtml(lockTitle)}">${isLocked ? '🔒' : '🔓'}</button>
      </div>
    </div>`;
  }
  return `<div class="se-field${dimCls}" data-vid="${escHtml(vid)}" data-key="${escHtml(k)}"${condAttr}>
    <label${tipAttr}><span>${escHtml(dispLbl)}</span></label>
    <input type="text" data-se-input value="${escHtml(val ?? '')}" />
  </div>`;
}

function buildEffectFieldsHtml(vid, type, mergedCfg){
  const effMeta = effectsSchema[type] || {};
  const schemaProps = effMeta.schema?.properties || {};
  const layout = EFFECT_FIELD_LAYOUTS[type];
  const hiddenKeys = new Set([
    ...(Array.isArray(effMeta.hidden_keys) ? effMeta.hidden_keys : []),
    ...(layout?.hide || []),
  ]);
  const keys = Object.keys(schemaProps).length ? Object.keys(schemaProps) : Object.keys(mergedCfg);
  const activeKeys = keys.filter(k => !SE_SKIP_KEYS.has(k) && !hiddenKeys.has(k) && k in mergedCfg);
  const autoSlotMap = typeof resolveAutoPaletteSlotMap === 'function'
    ? resolveAutoPaletteSlotMap(type, mergedCfg)
    : {};
  const slotOverrides = (mergedCfg?.palette_slots && typeof mergedCfg.palette_slots === 'object')
    ? mergedCfg.palette_slots
    : {};
  const slotCtx = { autoSlotMap, slotOverrides };

  if(!layout){
    return activeKeys.map(k => renderSingleEffectField(vid, k, schemaProps[k] || {}, mergedCfg[k], '', '', false, null, slotCtx)).join('');
  }

  const activeSet = new Set(activeKeys);
  const used = new Set();
  const labels = layout.labels || {};
  const hintsMap = layout.hints || {};
  const parts = [];

  for(const grp of layout.groups || []){
    const grpHtml = [];
    for(const item of grp.keys){
      const k = typeof item === 'string' ? item : item.key;
      const condKey = typeof item === 'string' ? '' : (item.cond || '');
      if(!activeSet.has(k)) continue;
      used.add(k);
      const isDim = !!(condKey && !mergedCfg[condKey]);
      grpHtml.push(renderSingleEffectField(vid, k, schemaProps[k] || {}, mergedCfg[k], labels[k], condKey, isDim, hintsMap[k], slotCtx));
    }
    if(grpHtml.length){
      parts.push(`<div class="se-group-head"><span>${escHtml(grp.title)}</span>${grp.sub ? `<span class="se-group-sub">— ${escHtml(grp.sub)}</span>` : ''}</div>`);
      parts.push(...grpHtml);
    }
  }

  const extraHtml = activeKeys
    .filter(k => !used.has(k))
    .map(k => renderSingleEffectField(vid, k, schemaProps[k] || {}, mergedCfg[k], labels[k], '', false, hintsMap[k], slotCtx));
  if(extraHtml.length){
    parts.push(`<div class="se-group-head"><span>Other</span></div>`);
    parts.push(...extraHtml);
  }
  return parts.join('');
}

function wireEffectFields(container, draftMap, livePush){
  const refreshAutoSlotLabels = (targetVid) => {
    if(typeof resolveAutoPaletteSlotMap !== 'function' || typeof formatAutoPaletteSlotLabel !== 'function') return;
    const draft = draftMap[targetVid];
    if(!draft) return;
    const autoMap = resolveAutoPaletteSlotMap(draft.type, draft.config || {});
    container.querySelectorAll(`.se-field[data-vid="${CSS.escape(targetVid)}"]`).forEach(f => {
      const autoOpt = f.querySelector('[data-se-slot-auto]');
      if(!autoOpt) return;
      autoOpt.textContent = formatAutoPaletteSlotLabel(autoMap[f.dataset.key] || '');
    });
  };
  const getPreviewPaletteForDraft = (draft) => {
    let pal = null;
    if(draft?._paletteName && typeof PALETTES !== 'undefined'){
      pal = PALETTES.find(p => p.name === draft._paletteName) || null;
    }
    if(!pal && typeof curPalette !== 'undefined' && curPalette) pal = curPalette;
    if(pal && pal.kind === 'parametric' && typeof resolveParametricPalette === 'function'){
      const zoneKey = (typeof activeDeckId === 'string' && activeDeckId) ? activeDeckId : '';
      const hue = typeof getParamBaseHue === 'function' ? getParamBaseHue(zoneKey, pal.default_hue) : pal.default_hue;
      pal = resolveParametricPalette(pal, hue);
    }
    return pal;
  };
  container.querySelectorAll('.se-field[data-vid][data-key]').forEach(field => {
    const vid = field.dataset.vid, key = field.dataset.key;
    const inp = field.querySelector('[data-se-input]');
    const gradCanvas = field.querySelector('[data-se-grad-canvas]');
    let sendT = null;
    const pushConfigPatch = (patchObj, immediate) => {
      if(!draftMap[vid] || !patchObj || !Object.keys(patchObj).length) return;
      Object.assign(draftMap[vid].config, patchObj);
      const firstKey = Object.keys(patchObj)[0];
      const shouldPush = typeof livePush === 'function' ? livePush(vid, firstKey, patchObj[firstKey]) : !!livePush;
      if(!shouldPush) return;
      if(virtualsCache[vid]?.effect?.config) Object.assign(virtualsCache[vid].effect.config, patchObj);
      const send = () => {
        const draft = draftMap[vid];
        if(!draft) return;
        const isLiveActive = !!(virtualsCache[vid]?.active && virtualsCache[vid]?.effect?.type === draft.type);
        const req = isLiveActive
          ? api(`/virtuals/${vid}/effects`, {method:'PUT', body: JSON.stringify({type: draft.type, config: patchObj})})
              .catch(() => api(`/virtuals/${vid}/effects`, {method:'POST', body: JSON.stringify({type: draft.type, config: draft.config})}))
          : api(`/virtuals/${vid}/effects`, {method:'POST', body: JSON.stringify({type: draft.type, config: draft.config})});
        return req
          .then(() => {
            if(virtualsCache[vid]){
              virtualsCache[vid].active = true;
              if(!virtualsCache[vid].effect || virtualsCache[vid].effect.type !== draft.type){
                virtualsCache[vid].effect = { type: draft.type, config: { ...draft.config } };
              }
            }
            if(typeof scheduleDesignerPreview === 'function') scheduleDesignerPreview();
          })
          .catch(e => toast('Update failed: ' + e.message, true));
      };
      if(immediate){ clearTimeout(sendT); send(); }
      else{ clearTimeout(sendT); sendT = setTimeout(send, 100); }
    };
    const pushUpdate = (newVal, immediate) => pushConfigPatch({ [key]: newVal }, immediate);
    if(gradCanvas && inp){
      let dragStopIdx = -1, hoverStopIdx = -1;
      let stopHsMem = [];
      const seedHsMem = (list) => {
        stopHsMem = list.map(st => {
          const [h, s, v] = gradStopHsv(st.color);
          return (s > 0.01 && v > 0.01) ? [h, s] : null;
        });
      };
      const nearestColoredHs = (list, targetPos, skipIdx) => {
        let bestDist = Infinity, bestHs = null;
        list.forEach((other, idx) => {
          if(idx === skipIdx) return;
          const [oh, os, ov] = gradStopHsv(other.color);
          if(os > 0.05 && ov > 0.05){
            const d = Math.abs(other.pos - targetPos);
            if(d < bestDist){ bestDist = d; bestHs = [oh, os]; }
          }
        });
        return bestHs;
      };
      const syncMemOnSort = (list) => {
        const tagged = list.map((s, idx) => ({ ...s, _hs: stopHsMem[idx] || null }));
        tagged.sort((a, b) => a.pos - b.pos);
        stopHsMem = tagged.map(s => s._hs);
      };
      const setActivePresetChip = (presetName) => {
        field.querySelectorAll('.se-gpre').forEach(btn => {
          btn.classList.toggle('cur', !!presetName && btn.dataset.seGpre === presetName);
        });
      };
      seedHsMem(parseGradientStops(inp.value));
      const redrawCanvas = (stopsList) => {
        drawGradCanvas(gradCanvas, stopsList || parseGradientStops(inp.value), dragStopIdx, hoverStopIdx);
      };
      if(typeof ResizeObserver !== 'undefined'){
        const ro = new ResizeObserver(() => redrawCanvas());
        ro.observe(gradCanvas);
      }
      const syncGradUI = (gVal, labelTxt, immediate, stopsList) => {
        inp.value = gVal;
        redrawCanvas(stopsList || parseGradientStops(gVal));
        const lbl = field.querySelector('.se-grad-name');
        if(lbl) lbl.textContent = labelTxt || 'custom';
        setActivePresetChip(labelTxt && labelTxt !== 'custom' ? labelTxt : '');
        pushUpdate(gVal, immediate);
      };
      const pickStopColor = (anchorEl, stopIdx) => {
        const list = parseGradientStops(inp.value);
        const st = list[stopIdx];
        if(!st || typeof openPureColorPopover !== 'function') return;
        openPureColorPopover(anchorEl, st.color, (hx, isLive) => {
          const curList = parseGradientStops(inp.value);
          if(!curList[stopIdx]) return;
          curList[stopIdx].color = hx;
          const [h, sat, v] = gradStopHsv(hx);
          if(sat > 0.01 && v > 0.01) stopHsMem[stopIdx] = [h, sat];
          syncGradUI(buildGradientString(curList), 'custom', !isLive, curList);
        });
      };
      requestAnimationFrame(() => redrawCanvas());
      let liveStops = parseGradientStops(inp.value);
      let downX = 0, downY = 0, didDrag = false, dragHue = 0, dragSat = 1;
      const hitStop = (lx, ly, rect, list) => {
        let best = -1, bestD = 14;
        list.forEach((s, idx) => {
          const { x: sx, y: sy } = gradStopCoords(s, rect.width, rect.height);
          const d = Math.hypot(lx - sx, ly - sy);
          if(d < bestD){ bestD = d; best = idx; }
        });
        return best;
      };
      gradCanvas.addEventListener('pointerdown', e => {
        if(e.button === 2) return;
        const rect = gradCanvas.getBoundingClientRect();
        const lx = e.clientX - rect.left, ly = e.clientY - rect.top;
        liveStops = parseGradientStops(inp.value);
        const hit = hitStop(lx, ly, rect, liveStops);
        if(hit >= 0){
          dragStopIdx = hit;
          hoverStopIdx = hit;
          downX = lx;
          downY = ly;
          didDrag = false;
          const [h, sat, v] = gradStopHsv(liveStops[hit].color);
          if(sat < 0.01 && v < 0.02){
            const mem = stopHsMem[hit] || nearestColoredHs(liveStops, liveStops[hit].pos, hit) || [0, 0];
            dragHue = mem[0];
            dragSat = mem[1];
          }else{
            dragHue = h;
            dragSat = sat;
          }
          if(dragSat > 0.01) stopHsMem[hit] = [dragHue, dragSat];
          gradCanvas.setPointerCapture?.(e.pointerId);
          redrawCanvas(liveStops);
        }else{
          const padX = 10, plotW = Math.max(10, rect.width - padX * 2);
          const barTop = 6, barH = Math.max(40, rect.height - 12);
          const pct = Math.round(Math.max(0, Math.min(100, ((lx - padX) / plotW) * 100)));
          const v = Math.max(0.02, Math.min(1, 1 - (ly - barTop) / barH));
          const col = sampleGradientAt(liveStops, pct);
          let [h, sat] = gradStopHsv(col);
          if(sat < 0.01){
            const nb = nearestColoredHs(liveStops, pct, -1);
            if(nb){ h = nb[0]; sat = nb[1]; }
          }
          const newCol = typeof hsvToHex === 'function' ? hsvToHex(h, sat, v) : col;
          liveStops.push({ color: newCol, pos: pct });
          stopHsMem.push(sat > 0.01 ? [h, sat] : null);
          syncMemOnSort(liveStops);
          syncGradUI(buildGradientString(liveStops), 'custom', true);
        }
      });
      gradCanvas.addEventListener('pointermove', e => {
        const rect = gradCanvas.getBoundingClientRect();
        const lx = e.clientX - rect.left, ly = e.clientY - rect.top;
        if(dragStopIdx < 0){
          const hit = hitStop(lx, ly, rect, parseGradientStops(inp.value));
          gradCanvas.style.cursor = hit >= 0 ? 'grab' : 'crosshair';
          if(hit !== hoverStopIdx){ hoverStopIdx = hit; redrawCanvas(); }
          return;
        }
        if(Math.hypot(lx - downX, ly - downY) > 3) didDrag = true;
        if(!didDrag) return;
        gradCanvas.style.cursor = 'grabbing';
        const padX = 10, plotW = Math.max(10, rect.width - padX * 2);
        const barTop = 6, barH = Math.max(40, rect.height - 12);
        const pct = Math.round(Math.max(0, Math.min(100, ((lx - padX) / plotW) * 100)));
        const v = Math.max(0, Math.min(1, 1 - (ly - barTop) / barH));
        const st = liveStops[dragStopIdx];
        if(!st) return;
        st.pos = pct;
        if(typeof hsvToHex === 'function') st.color = hsvToHex(dragHue, dragSat, v);
        syncGradUI(buildGradientString(liveStops), 'custom', false, liveStops);
      });
      const endGradDrag = () => {
        if(dragStopIdx < 0) return;
        const idx = dragStopIdx;
        dragStopIdx = -1;
        gradCanvas.style.cursor = 'grab';
        if(!didDrag){
          redrawCanvas(liveStops);
          pickStopColor(gradCanvas, idx);
          return;
        }
        syncMemOnSort(liveStops);
        syncGradUI(buildGradientString(liveStops), 'custom', true);
      };
      gradCanvas.addEventListener('pointerup', endGradDrag);
      gradCanvas.addEventListener('pointercancel', endGradDrag);
      gradCanvas.addEventListener('pointerleave', () => { if(dragStopIdx < 0 && hoverStopIdx >= 0){ hoverStopIdx = -1; redrawCanvas(); } });
      gradCanvas.addEventListener('contextmenu', e => {
        e.preventDefault();
        const rect = gradCanvas.getBoundingClientRect();
        const list = parseGradientStops(inp.value);
        if(list.length <= 2) return;
        const hit = hitStop(e.clientX - rect.left, e.clientY - rect.top, rect, list);
        if(hit >= 0){
          list.splice(hit, 1);
          stopHsMem.splice(hit, 1);
          syncGradUI(buildGradientString(list), 'custom', true);
        }
      });
      field.querySelector('[data-se-grad-raw-btn]')?.addEventListener('click', e => {
        inp.hidden = !inp.hidden;
        e.currentTarget.classList.toggle('on', !inp.hidden);
      });
      field.querySelector('[data-se-grad-rev]')?.addEventListener('click', () => {
        const list = parseGradientStops(inp.value).map(s => ({ color: s.color, pos: 100 - s.pos })).reverse();
        stopHsMem.reverse();
        syncGradUI(buildGradientString(list), 'custom', true);
      });
      field.querySelector('[data-se-grad-reset]')?.addEventListener('click', () => {
        const origGrad = field.dataset.origGrad ?? '';
        const matched = findMatchingGradientName(origGrad);
        seedHsMem(parseGradientStops(origGrad));
        syncGradUI(origGrad, matched || 'custom', true);
      });
      field.querySelectorAll('[data-se-gpre]').forEach(btn => {
        btn.addEventListener('click', () => {
          const pname = btn.dataset.seGpre;
          const gVal = (typeof userGradients === 'object' && userGradients[pname]) || LEDFX_GRADIENTS[pname] || pname;
          seedHsMem(parseGradientStops(gVal));
          syncGradUI(gVal, pname, true);
        });
      });
    }
    if(!inp) return;
    if(inp.type === 'range'){
      const readRawVal = () => seSliderValToRaw(inp.value, getSliderMetaFromInput(inp));
      inp.addEventListener('input', () => {
        const meta = getSliderMetaFromInput(inp);
        const v = seSliderValToRaw(inp.value, meta);
        const valEl = field.querySelector('[data-se-val]');
        if(valEl){
          valEl.textContent = formatEffectSliderValue(v, meta);
          const rawTip = formatEffectSliderRawTip(v, meta);
          if(rawTip) valEl.title = rawTip;
        }
        container.querySelectorAll(`.se-field[data-vid="${CSS.escape(vid)}"][data-se-cond="${CSS.escape(key)}"]`).forEach(dep => {
          dep.classList.toggle('se-field-dim', !(v > 0));
        });
        pushUpdate(v, false);
      });
      inp.addEventListener('change', () => {
        pushUpdate(readRawVal(), true);
      });
    }else if(inp.type === 'color' || field.querySelector('[data-se-color-btn]')){
      const colBtn = field.querySelector('[data-se-color-btn]');
      const hexEl = field.querySelector('.se-color-hex');
      const slotSel = field.querySelector('[data-se-slot-sel]');
      const lockBtn = field.querySelector('[data-se-lock-btn]');
      if(colBtn){
        colBtn.addEventListener('click', e => {
          e.stopPropagation();
          if(typeof openPureColorPopover !== 'function') return;
          openPureColorPopover(colBtn, inp.value || '#ffffff', (hx, isLive) => {
            inp.value = hx;
            colBtn.style.background = hx;
            colBtn.title = `${hx} — Open Color Picker`;
            if(hexEl) hexEl.textContent = hx;
            pushUpdate(hx, !isLive);
          });
        });
      }else{
        inp.addEventListener('input', () => {
          if(hexEl) hexEl.textContent = inp.value;
          pushUpdate(inp.value, false);
        });
        inp.addEventListener('change', () => pushUpdate(inp.value, true));
      }
      if(slotSel){
        slotSel.addEventListener('change', () => {
          const draft = draftMap[vid];
          if(!draft) return;
          const nextSlot = slotSel.value || '';
          const nextSlots = { ...(draft.config?.palette_slots && typeof draft.config.palette_slots === 'object' ? draft.config.palette_slots : {}) };
          if(nextSlot) nextSlots[key] = nextSlot;
          else delete nextSlots[key];
          slotSel.classList.toggle('is-custom', !!nextSlot);
          if(lockBtn) lockBtn.dataset.prevSlot = nextSlot;
          const patchToSend = { palette_slots: nextSlots };
          const previewPal = getPreviewPaletteForDraft(draft);
          if(previewPal && typeof buildColorPatch === 'function'){
            const tempCfg = { ...(draft.config || {}), palette_slots: nextSlots };
            const colorPatch = buildColorPatch(draft.type, tempCfg, previewPal.colors || [], previewPal);
            if(typeof colorPatch[key] === 'string'){
              patchToSend[key] = colorPatch[key];
              inp.value = colorPatch[key];
              if(colBtn){
                colBtn.style.background = colorPatch[key];
                colBtn.title = `${colorPatch[key]} — Open Color Picker`;
              }
              if(hexEl) hexEl.textContent = colorPatch[key];
            }
          }
          pushConfigPatch(patchToSend, true);
        });
      }
      if(lockBtn){
        lockBtn.addEventListener('click', () => {
          const draft = draftMap[vid];
          if(!draft) return;
          const wasLocked = lockBtn.classList.contains('is-locked');
          const nextSlots = { ...(draft.config?.palette_slots && typeof draft.config.palette_slots === 'object' ? draft.config.palette_slots : {}) };
          if(!wasLocked){
            const curNonFixed = slotSel ? slotSel.value : '';
            lockBtn.dataset.prevSlot = curNonFixed;
            nextSlots[key] = 'fixed';
            lockBtn.classList.add('is-locked');
            lockBtn.setAttribute('aria-pressed', 'true');
            lockBtn.textContent = '🔒';
            lockBtn.title = 'Locked — protected from palette changes (click to unlock)';
            if(slotSel) slotSel.disabled = true;
          }else{
            const prevSlot = lockBtn.dataset.prevSlot || '';
            if(prevSlot) nextSlots[key] = prevSlot;
            else delete nextSlots[key];
            lockBtn.classList.remove('is-locked');
            lockBtn.setAttribute('aria-pressed', 'false');
            lockBtn.textContent = '🔓';
            lockBtn.title = 'Unlocked — follows palette slot (click to lock this color)';
            if(slotSel){
              slotSel.disabled = false;
              slotSel.value = prevSlot;
              slotSel.classList.toggle('is-custom', !!prevSlot);
            }
          }
          pushConfigPatch({ palette_slots: nextSlots }, true);
        });
      }
    }else if(field.querySelector('[data-se-dd]')){
      const dd = field.querySelector('[data-se-dd]');
      const ddBtn = dd.querySelector('[data-se-dd-btn]');
      const ddMenu = dd.querySelector('.se-dd-menu');
      const curWrap = dd.querySelector('.se-dd-cur');
      const openMenu = () => {
        closeAllSeDropdowns(dd);
        const rect = ddBtn.getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        dd.classList.toggle('flip-up', spaceBelow < 220 && rect.top > 220);
        dd.classList.add('open');
      };
      ddBtn.addEventListener('click', e => {
        e.stopPropagation();
        if(dd.classList.contains('open')) dd.classList.remove('open', 'flip-up');
        else openMenu();
      });
      ddBtn.addEventListener('keydown', e => {
        if(e.key === 'ArrowDown' || e.key === 'ArrowUp'){
          e.preventDefault();
          const opts = [...ddMenu.querySelectorAll('.se-dd-opt')];
          if(!opts.length) return;
          const idx = Math.max(0, opts.findIndex(o => o.classList.contains('is-sel')));
          const next = opts[(idx + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length];
          next.click();
        }
      });
      ddMenu.querySelectorAll('.se-dd-opt').forEach(opt => {
        opt.addEventListener('click', e => {
          e.stopPropagation();
          const nextVal = opt.dataset.seDdVal ?? '';
          const nextLbl = opt.querySelector('.se-dd-lbl')?.textContent || nextVal;
          inp.value = nextVal;
          curWrap.innerHTML = `<span class="se-dd-lbl">${escHtml(nextLbl)}</span>`;
          ddMenu.querySelectorAll('.se-dd-opt').forEach(o => {
            const sel = o === opt;
            o.classList.toggle('is-sel', sel);
            o.setAttribute('aria-selected', sel ? 'true' : 'false');
            const chk = o.querySelector('.se-dd-chk');
            if(chk) chk.textContent = sel ? '✓' : '';
          });
          dd.classList.remove('open', 'flip-up');
          pushUpdate(nextVal, true);
          refreshAutoSlotLabels(vid);
        });
      });
    }else if(inp.type === 'checkbox'){
      inp.addEventListener('change', () => {
        container.querySelectorAll(`.se-field[data-vid="${CSS.escape(vid)}"][data-se-cond="${CSS.escape(key)}"]`).forEach(dep => {
          dep.classList.toggle('se-field-dim', !inp.checked);
        });
        pushUpdate(inp.checked, true);
        refreshAutoSlotLabels(vid);
      });
    }else{
      inp.addEventListener('change', () => {
        const gc = field.querySelector('[data-se-grad-canvas]');
        if(gc) drawGradCanvas(gc, parseGradientStops(inp.value), -1, -1);
        pushUpdate(inp.value, true);
      });
    }
  });
}

let mainScenesHidden = localStorage.getItem('ledfx_main_scenes_hidden') === '1';
function syncMainScenesVisibility(){
  const sec = $('#mainScenesSec'), btn = $('#toggleMainScenesBtn');
  if(sec) sec.classList.toggle('collapsed', mainScenesHidden);
  if(btn) btn.setAttribute('aria-expanded', String(!mainScenesHidden));
}
syncMainScenesVisibility();
$('#toggleMainScenesBtn')?.addEventListener('click', ()=>{
  mainScenesHidden = !mainScenesHidden;
  localStorage.setItem('ledfx_main_scenes_hidden', mainScenesHidden ? '1' : '0');
  syncMainScenesVisibility();
});
$('#toggleMainScenesBtn')?.addEventListener('keydown', e => {
  if(e.key === 'Enter' || e.key === ' '){
    e.preventDefault();
    $('#toggleMainScenesBtn').click();
  }
});

let mainPaletteHidden = localStorage.getItem('ledfx_main_palette_hidden') === '1';
function syncMainPaletteVisibility(){
  const sec = $('#mainPaletteSec'), btn = $('#toggleMainPaletteBtn');
  if(sec) sec.classList.toggle('collapsed', mainPaletteHidden);
  if(btn) btn.setAttribute('aria-expanded', String(!mainPaletteHidden));
}
syncMainPaletteVisibility();
$('#toggleMainPaletteBtn')?.addEventListener('click', ()=>{
  mainPaletteHidden = !mainPaletteHidden;
  localStorage.setItem('ledfx_main_palette_hidden', mainPaletteHidden ? '1' : '0');
  syncMainPaletteVisibility();
});
$('#toggleMainPaletteBtn')?.addEventListener('keydown', e => {
  if(e.key === 'Enter' || e.key === ' '){
    e.preventDefault();
    $('#toggleMainPaletteBtn').click();
  }
});

function defaultEffectConfig(type){
  const props = (effectsSchema[type] || {}).schema?.properties || {};
  const out = {};
  for(const [k, def] of Object.entries(props)){
    if(def && 'default' in def) out[k] = def.default;
  }
  return out;
}

function buildVirtualMappingBarHtml(vid){
  const vCfg = virtualsCache[vid]?.config || {};
  return `<div class="arr-grid" style="margin-bottom:10px;padding:8px 10px;background:var(--panel2);border:1px solid var(--line);border-radius:8px">
    <label>Mapping
      <select data-st-map="${escHtml(vid)}" style="background:var(--bg);border:1px solid var(--line);color:var(--text);padding:5px 8px;border-radius:6px">
        <option value="span" ${(vCfg.mapping||'span')==='span'?'selected':''}>span</option>
        <option value="copy" ${vCfg.mapping==='copy'?'selected':''}>copy</option>
      </select>
    </label>
    <label>Rows <input type="number" data-st-rows="${escHtml(vid)}" min="1" max="32" value="${vCfg.rows || 1}" style="width:58px"></label>
    <label>Grouping
      <select data-st-grp="${escHtml(vid)}" style="background:var(--bg);border:1px solid var(--line);color:var(--text);padding:5px 8px;border-radius:6px">
        <option value="1" ${Number(vCfg.grouping||1)===1?'selected':''}>1 (Full 36px)</option>
        <option value="4" ${Number(vCfg.grouping||1)===4?'selected':''}>4 (Ring-Grouped)</option>
      </select>
    </label>
    <label>Rotate
      <select data-st-rot="${escHtml(vid)}" style="background:var(--bg);border:1px solid var(--line);color:var(--text);padding:5px 8px;border-radius:6px">
        ${[0,1,2,3].map(r => `<option value="${r}" ${Number(vCfg.rotate||0)===r?'selected':''}>${r * 90}°</option>`).join('')}
      </select>
    </label>
    <button type="button" class="btn" data-st-apply-virt="${escHtml(vid)}" style="padding:5px 10px;font-size:11px">Apply Virtual Mapping</button>
    <button type="button" class="btn" data-st-clone-virt="${escHtml(vid)}" style="padding:5px 10px;font-size:11px" title="Create a new virtual copy with these mapping settings for this scene">+ Clone Virtual for Scene</button>
    <span class="status" style="font-size:10px">(virtual-wide unless cloned)</span>
  </div>`;
}

function readVirtualMappingBar(container, vid){
  return {
    mapping: container.querySelector(`[data-st-map="${CSS.escape(vid)}"]`)?.value || 'span',
    rows: Math.max(1, Number(container.querySelector(`[data-st-rows="${CSS.escape(vid)}"]`)?.value) || 1),
    grouping: Math.max(1, Number(container.querySelector(`[data-st-grp="${CSS.escape(vid)}"]`)?.value) || 1),
    rotate: Number(container.querySelector(`[data-st-rot="${CSS.escape(vid)}"]`)?.value) || 0,
  };
}

function wireVirtualMappingBar(container, draftMap, onCloned){
  container.querySelectorAll('[data-st-apply-virt]').forEach(btn => btn.addEventListener('click', async () => {
    const vid = btn.dataset.stApplyVirt;
    const cfgPatch = readVirtualMappingBar(container, vid);
    try{
      await api('/virtuals', {method:'POST', body: JSON.stringify({id: vid, config: cfgPatch})});
      if(virtualsCache[vid]?.config) Object.assign(virtualsCache[vid].config, cfgPatch);
      toast(`Updated virtual "${vid}" mapping`);
    }catch(e){ toast('Failed to update virtual: ' + e.message, true); }
  }));
  container.querySelectorAll('[data-st-clone-virt]').forEach(btn => btn.addEventListener('click', async () => {
    const vid = btn.dataset.stCloneVirt;
    const orig = virtualsCache[vid];
    if(!orig){ toast('Virtual not loaded', true); return; }
    const origName = orig.config?.name || vid;
    const newName = await uiPrompt(`New virtual name (cloned from "${origName}"):`, `${origName} Copy`, { title: 'Clone Virtual', okText: 'Clone' });
    if(!newName || !newName.trim()) return;
    const cfgPatch = readVirtualMappingBar(container, vid);
    const newCfg = { ...(orig.config || {}), ...cfgPatch, name: newName.trim() };
    try{
      const created = await api('/virtuals', {method:'POST', body: JSON.stringify({config: newCfg})});
      const newVid = created.virtual?.id;
      if(!newVid) throw new Error('Server did not return new virtual id');
      if(Array.isArray(orig.segments) && orig.segments.length){
        await api(`/virtuals/${newVid}`, {method:'POST', body: JSON.stringify({segments: orig.segments})});
      }
      for(const [lid, lp] of Object.entries(layoutsCache)){
        if(lp?.virtuals && vid in lp.virtuals){
          const updatedVirts = {
            ...lp.virtuals,
            [newVid]: { segments: orig.segments || [], rows: cfgPatch.rows, grouping: cfgPatch.grouping },
          };
          await api('/layouts', {method:'POST', body: JSON.stringify({
            id: lid, name: lp.name || lid, scene_tag: lp.scene_tag || '', devices: lp.devices || [],
            virtuals: updatedVirts, grid_cells: lp.grid_cells, enabled: lp.enabled !== false,
          })});
        }
      }
      if(draftMap && draftMap[vid]){
        const draft = draftMap[vid];
        delete draftMap[vid];
        draftMap[newVid] = draft;
        await api(`/virtuals/${vid}`, {method:'PUT', body: JSON.stringify({active: false})}).catch(()=>{});
        await api(`/virtuals/${newVid}/effects`, {method:'POST', body: JSON.stringify({type: draft.type, config: draft.config})});
      }
      cloningVirtualInEditor = true;
      try{
        await loadLayouts();
        await loadVirtuals();
      }finally{
        cloningVirtualInEditor = false;
      }
      toast(`Cloned "${newName.trim()}" (${newVid}) — click Save/Update Scene to bind it`);
      if(typeof onCloned === 'function') onCloned(vid, newVid);
    }catch(e){ toast('Clone virtual failed: ' + e.message, true); }
  }));
}

function renderSceneEditor(sceneId){
  const sec = $('#sceneEditorSec'), body = $('#sceneEditorBody'), titleEl = $('#sceneEditorTitle');
  if(!sec || !body) return;
  if(!activeDeckId){
    sec.hidden = true;
    editingSceneId = '';
    sceneDraftVirtuals = {};
    sceneDraftSourceVid = {};
    sceneReplacedVirtuals = new Set();
    return;
  }
  if(!sceneId || !scenesCache[sceneId]){
    sec.hidden = false;
    editingSceneId = '';
    sceneDraftVirtuals = {};
    sceneDraftSourceVid = {};
    sceneReplacedVirtuals = new Set();
    if(titleEl) titleEl.textContent = '';
    body.innerHTML = '<div class="empty">Select a scene above to adjust its effect &amp; mapping settings.</div>';
    return;
  }
  const s = scenesCache[sceneId];
  const resolved = typeof resolveSceneVirtualsForLayout === 'function'
    ? resolveSceneVirtualsForLayout(s, activeDeckId)
    : Object.entries(s.virtuals || {}).map(([vid, eff]) => ({ sourceVid: vid, targetVid: vid, eff }));
  const entries = resolved.filter(({ eff }) => eff && eff.type);
  const deckParentId = layoutsCache[activeDeckId]?.parent_layout_id || '';
  const parentSuffix = deckParentId ? ` (via ${layoutsCache[deckParentId]?.name || deckParentId})` : '';
  if(!entries.length){
    sec.hidden = false;
    editingSceneId = sceneId;
    sceneDraftVirtuals = {};
    sceneDraftSourceVid = {};
    sceneReplacedVirtuals = new Set();
    if(titleEl) titleEl.textContent = `— ${s.name || sceneId}${parentSuffix}`;
    body.innerHTML = '<div class="empty">This scene has no active effects to edit.</div>';
    return;
  }
  sec.hidden = false;
  editingSceneId = sceneId;
  if(titleEl) titleEl.textContent = `— ${s.name || sceneId}${parentSuffix}`;
  sceneDraftVirtuals = {};
  sceneDraftSourceVid = {};
  sceneReplacedVirtuals = new Set();

  body.innerHTML = entries.map(({ sourceVid, targetVid, eff }) => {
    const type = eff.type;
    const mergedCfg = { ...defaultEffectConfig(type), ...(eff.config || {}), ...(activePalettePatch[targetVid] || {}) };
    sceneDraftVirtuals[targetVid] = { action: 'activate', type, config: JSON.parse(JSON.stringify(mergedCfg)) };
    sceneDraftSourceVid[targetVid] = sourceVid;
    const fieldsHtml = buildEffectFieldsHtml(targetVid, type, mergedCfg);
    const vName = virtualsCache[targetVid]?.config?.name || targetVid;
    return `<div class="se-vcard">
      <div class="se-head"><span class="se-vname">${escHtml(vName)}</span><span class="se-etype">${escHtml(type)}</span></div>
      ${buildVirtualMappingBarHtml(targetVid)}
      <div class="se-grid">${fieldsHtml || '<span class="status">No editable properties</span>'}</div>
    </div>`;
  }).join('');

  const bindInline = () => {
    wireEffectFields(body, sceneDraftVirtuals, true);
    wireVirtualMappingBar(body, sceneDraftVirtuals, (oldVid) => {
      sceneReplacedVirtuals.add(sceneDraftSourceVid[oldVid] || oldVid);
      body.innerHTML = Object.entries(sceneDraftVirtuals).map(([vid, d]) => {
        const fieldsHtml = buildEffectFieldsHtml(vid, d.type, d.config);
        const vName = virtualsCache[vid]?.config?.name || vid;
        return `<div class="se-vcard">
          <div class="se-head"><span class="se-vname">${escHtml(vName)}</span><span class="se-etype">${escHtml(d.type)}</span></div>
          ${buildVirtualMappingBarHtml(vid)}
          <div class="se-grid">${fieldsHtml || '<span class="status">No editable properties</span>'}</div>
        </div>`;
      }).join('');
      bindInline();
    });
  };
  bindInline();
}

async function saveEditedScene(asNew){
  if(!editingSceneId || !scenesCache[editingSceneId]){
    toast('Select a scene first', true);
    return;
  }
  const orig = scenesCache[editingSceneId];
  const remappedDraft = {};
  for(const [targetVid, draft] of Object.entries(sceneDraftVirtuals)){
    const srcVid = sceneDraftSourceVid[targetVid] || targetVid;
    remappedDraft[srcVid] = draft;
  }
  const mergedVirtuals = {};
  for(const [vid, oldEntry] of Object.entries(orig.virtuals || {})){
    if(sceneReplacedVirtuals.has(vid)){
      mergedVirtuals[vid] = { action: 'stop' };
      continue;
    }
    if(remappedDraft[vid]) mergedVirtuals[vid] = remappedDraft[vid];
    else mergedVirtuals[vid] = oldEntry;
  }
  for(const [vid, draft] of Object.entries(remappedDraft)){
    if(!(vid in mergedVirtuals)) mergedVirtuals[vid] = draft;
  }
  try{
    if(asNew){
      const suggested = suggestNextSceneVariantName(orig.name || editingSceneId, activeDeckId);
      const newName = await uiPrompt('Save modified scene as:', suggested, { title: 'Save New Scene', okText: 'Save' });
      if(!newName || !newName.trim()) return;
      const cleanName = newName.trim();
      const dup = Object.values(scenesCache).find(sc => (sc?.name || '').toLowerCase() === cleanName.toLowerCase());
      if(dup && !(await uiConfirm(`A scene named "${dup.name}" already exists. Save anyway?`, { title: 'Duplicate Scene Name', okText: 'Save Anyway' }))) return;
      const res = await api('/scenes', {
        method: 'POST',
        body: JSON.stringify({
          name: cleanName,
          scene_tags: orig.scene_tags || '',
          virtuals: JSON.parse(JSON.stringify(mergedVirtuals)),
        }),
      });
      const newId = res.scene?.id;
      toast(`Saved new scene "${cleanName}"`);
      await loadScenes();
      if(newId) await activateScene(newId, activeDeckId);
    }else{
      if(!(await uiConfirm(`Overwrite scene "${orig.name || editingSceneId}"?`, { title: 'Overwrite Scene', okText: 'Overwrite' }))) return;
      await api('/scenes', {
        method: 'POST',
        body: JSON.stringify({ id: editingSceneId, virtuals: JSON.parse(JSON.stringify(mergedVirtuals)) }),
      });
      for(const vid of Object.keys(mergedVirtuals)) delete activePalettePatch[vid];
      for(const vid of Object.keys(sceneDraftVirtuals)) delete activePalettePatch[vid];
      toast(`Updated scene "${orig.name || editingSceneId}"`);
      await loadScenes();
      renderSceneEditor(editingSceneId);
    }
  }catch(e){
    toast('Save scene failed: ' + e.message, true);
  }
}

$('#sceneEditorSaveBtn')?.addEventListener('click', () => saveEditedScene(false));
$('#sceneEditorSaveAsBtn')?.addEventListener('click', () => saveEditedScene(true));

// ---- Live Scene Visibility (Hide from Main & Deck Cards) ----
let hiddenScenes = new Set();
try{
  const savedHidden = JSON.parse(localStorage.getItem('ledfx_hidden_scenes') || '[]');
  if(Array.isArray(savedHidden)) hiddenScenes = new Set(savedHidden);
}catch(e){}
function isSceneHidden(sid){ return !!sid && hiddenScenes.has(sid); }
function saveHiddenScenes(){
  try{ localStorage.setItem('ledfx_hidden_scenes', JSON.stringify([...hiddenScenes])); }catch(e){}
}
function toggleSceneHidden(sid, force){
  if(!sid) return;
  const hide = force !== undefined ? !!force : !hiddenScenes.has(sid);
  if(hide) hiddenScenes.add(sid);
  else hiddenScenes.delete(sid);
  saveHiddenScenes();
  if(typeof renderDesignerSceneList === 'function') renderDesignerSceneList();
  if(typeof multiPreviewKey !== 'undefined') multiPreviewKey = '';
  renderScenes();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
}

let virtViewMode = 'virtuals';
let layoutVirtDmxOnly = true;
function isDmxVirtualId(vid){
  if(!vid) return false;
  if(String(vid).toLowerCase().startsWith('dmx-')) return true;
  const v = (virtualsCache || {})[vid];
  if(!v) return false;
  if(v.is_device && (devicesCache || {})[vid]?.type === 'dmx_usb') return true;
  if(Array.isArray(v.segments) && v.segments.length){
    return v.segments.every(seg => (devicesCache || {})[seg[0]]?.type === 'dmx_usb');
  }
  return false;
}
function applyLayoutVirtDmxFilter(){
  document.querySelectorAll('#layoutVirtualsBox [data-lvirt]').forEach(btn => {
    const vid = btn.dataset.lvirt || '';
    if(!vid) return;
    btn.hidden = layoutVirtDmxOnly && !isDmxVirtualId(vid);
  });
}
$('#layoutVirtDmxOnlyBtn')?.addEventListener('click', () => {
  layoutVirtDmxOnly = !layoutVirtDmxOnly;
  $('#layoutVirtDmxOnlyBtn').classList.toggle('on', layoutVirtDmxOnly);
  applyLayoutVirtDmxFilter();
});
function syncVirtSubtabs(){
  const subV = $('#virtSubVirtuals'), subT = $('#virtSubTubes');
  if(subV) subV.hidden = virtViewMode !== 'virtuals';
  if(subT) subT.hidden = virtViewMode !== 'tubes';
  const logicalCount = Object.entries(virtualsCache || {}).filter(([id, v]) => v && !v.is_device && !isDmxVirtualId(id)).length;
  const tubeList = typeof getTubeDevices === 'function' ? getTubeDevices() : Object.entries(devicesCache || {});
  document.querySelectorAll('#virtViewSeg button').forEach(b => {
    const mode = b.dataset.vv;
    b.classList.toggle('on', mode === virtViewMode);
    b.textContent = mode === 'virtuals' ? `Tube Virtuals (${logicalCount})` : `Physical Tubes (${tubeList.length})`;
  });
  if(virtViewMode === 'virtuals' && typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview();
}

function renderPhysicalTubes(){
  const grid = $('#physicalTubesGrid');
  if(!grid) return;
  const tubes = typeof getTubeDevices === 'function'
    ? getTubeDevices()
    : Object.entries(devicesCache || {}).filter(([, d]) => d && d.type !== 'dummy');
  if(!tubes.length){
    grid.innerHTML = '<div class="empty">No physical tubes loaded yet.</div>';
    return;
  }
  grid.innerHTML = tubes.map(([id, d]) => {
    const cfg = d?.config || {};
    const online = d?.online !== false;
    const devVirt = virtualsCache[id];
    const active = devVirt ? !!devVirt.active : online;
    const activeIn = Array.isArray(d?.active_virtuals) && d.active_virtuals.length
      ? d.active_virtuals.map(vid => `<span class="layout-pill">${escHtml(virtualsCache[vid]?.config?.name || vid)}</span>`).join('')
      : '<span class="status">no active virtual</span>';
    const invRot = typeof getTubeInvRot === 'function' ? getTubeInvRot(id) : false;
    const syncMode = cfg.sync_mode || 'DDP';
    return `
    <div class="vcard" data-tube-id="${escHtml(id)}">
      <div class="row">
        <div>
          <div class="vname">${escHtml(cfg.name || id)}</div>
          <div class="veffect">${escHtml(id)} · <span style="color:${online?'var(--ok)':'var(--bad)'}">${online?'online':'offline'}</span> · ${Number(cfg.pixel_count)||36}px</div>
        </div>
        <div class="switch ${active?'on':''}" data-tube-act="switch" title="Enable/disable device virtual"><i></i></div>
      </div>
      <div class="layout-card-tubes" style="margin-top:6px">${activeIn}</div>
      <div class="tube-card-fields">
        <label>Name<input type="text" data-tube-field="name" value="${escHtml(cfg.name || id)}"></label>
        <label>IP / Host<input type="text" data-tube-field="ip_address" value="${escHtml(cfg.ip_address || '')}"></label>
        <label>Refresh (Hz)<input type="number" min="10" max="120" data-tube-field="refresh_rate" value="${Number(cfg.refresh_rate) || 62}"></label>
        <label>Center Offset<input type="number" min="0" max="35" data-tube-field="center_offset" value="${Number(cfg.center_offset) || 0}"></label>
        <label>Sync Mode
          <select data-tube-field="sync_mode">
            ${['DDP','UDP','E131'].map(m => `<option value="${m}" ${syncMode===m?'selected':''}>${m}</option>`).join('')}
          </select>
        </label>
        <label style="justify-content:flex-end">
          <button type="button" class="tgl ${invRot?'on':''}" data-tube-act="invrot" title="Mark this tube as having inverted 4-bar rotation (bars 3→0)">${invRot?'Inv Rotation ON':'Inv Rotation OFF'}</button>
        </label>
      </div>
      <div class="row2" style="margin:0">
        <button type="button" class="btn primary" data-tube-act="save">Save</button>
        <button type="button" class="btn" data-tube-act="reconnect">Reconnect</button>
        <button type="button" class="btn" data-tube-act="identify" title="Briefly flash this tube white">Identify</button>
      </div>
    </div>`;
  }).join('');

  grid.querySelectorAll('.vcard[data-tube-id]').forEach(card => {
    const id = card.dataset.tubeId;
    card.querySelector('[data-tube-act="switch"]')?.addEventListener('click', async e => {
      const sw = e.currentTarget;
      const on = !sw.classList.contains('on');
      try{
        await api(`/virtuals/${id}`, {method:'PUT', body: JSON.stringify({active: on})});
        sw.classList.toggle('on', on);
        if(virtualsCache[id]) virtualsCache[id].active = on;
      }catch(err){ toast('Toggle failed: ' + err.message, true); }
    });
    card.querySelector('[data-tube-act="invrot"]')?.addEventListener('click', e => {
      const btn = e.currentTarget;
      const next = !btn.classList.contains('on');
      if(typeof setTubeInvRot === 'function') setTubeInvRot(id, next);
      btn.classList.toggle('on', next);
      btn.textContent = next ? 'Inv Rotation ON' : 'Inv Rotation OFF';
      if(typeof loadArrangerFromVirtual === 'function' && $('#arrVirtSel')?.value){
        loadArrangerFromVirtual($('#arrVirtSel').value);
      }
      toast(`${devicesCache[id]?.config?.name || id}: Inverted Rotation ${next ? 'ON' : 'OFF'}`);
    });
    card.querySelector('[data-tube-act="save"]')?.addEventListener('click', async () => {
      const patch = {
        name: (card.querySelector('[data-tube-field="name"]')?.value || '').trim(),
        ip_address: (card.querySelector('[data-tube-field="ip_address"]')?.value || '').trim(),
        refresh_rate: Math.max(10, Math.min(120, Number(card.querySelector('[data-tube-field="refresh_rate"]')?.value) || 62)),
        center_offset: Math.max(0, Number(card.querySelector('[data-tube-field="center_offset"]')?.value) || 0),
        sync_mode: card.querySelector('[data-tube-field="sync_mode"]')?.value || 'DDP',
      };
      if(!patch.name || !patch.ip_address){ toast('Name and IP/Host are required', true); return; }
      try{
        await api(`/devices/${id}`, {method:'PUT', body: JSON.stringify({config: patch})});
        if(devicesCache[id]?.config) Object.assign(devicesCache[id].config, patch);
        if(typeof refreshArranger === 'function') refreshArranger();
        renderPhysicalTubes();
        toast(`Saved "${patch.name}"`);
      }catch(err){ toast('Save failed: ' + err.message, true); }
    });
    card.querySelector('[data-tube-act="reconnect"]')?.addEventListener('click', async e => {
      const btn = e.currentTarget;
      const name = devicesCache[id]?.config?.name || id;
      const prevText = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Connecting...';
      try{
        const res = await api(`/devices/${id}`, {method:'POST', body:'{}'});
        if(typeof loadDevices === 'function') await loadDevices();
        if(res?.online === false || devicesCache[id]?.online === false){
          toast(`${name} is offline / unreachable`, true);
        }else{
          toast(`Connected ${name}`);
        }
      }catch(err){
        toast(`Reconnect ${name} failed: ` + err.message, true);
      }finally{
        btn.disabled = false;
        btn.textContent = prevText;
      }
    });
    card.querySelector('[data-tube-act="identify"]')?.addEventListener('click', async () => {
      try{
        await api(`/virtuals/${id}/effects`, {method:'POST', body: JSON.stringify({type:'singleColor', config:{color:'#ffffff', brightness:1.0}, fallback: 1.0})});
        toast(`Flashing ${devicesCache[id]?.config?.name || id} for 1s`);
      }catch(err){ toast('Identify failed: ' + err.message, true); }
    });
  });
}

function renderVirtualsList(){
  syncVirtSubtabs();
  renderPhysicalTubes();
  if(typeof window.renderDmxVirtuals === 'function') window.renderDmxVirtuals();
}

$('#virtViewSeg')?.addEventListener('click', e => {
  const b = e.target.closest('button[data-vv]');
  if(!b) return;
  virtViewMode = b.dataset.vv;
  syncVirtSubtabs();
});

async function loadVirtuals(){
  try{
    const data = await api('/virtuals');
    const virtuals = data.virtuals || data;
    virtualsCache = virtuals || {};
    renderVirtualsList();
    refreshArranger();
    if(typeof scheduleLayoutPreview === 'function') scheduleLayoutPreview();
    if(typeof scheduleVirtualsPreview === 'function') scheduleVirtualsPreview();
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
    if(typeof scheduleDesignerPreview === 'function') scheduleDesignerPreview();
  }catch(e){
    if($('#physicalTubesGrid')) $('#physicalTubesGrid').innerHTML = `<div class="empty">Failed to load virtuals: ${e.message}</div>`;
  }
}


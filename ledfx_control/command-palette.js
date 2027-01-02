// Quick Command Palette (Ctrl+K / Cmd+K / '/') for LedFx Control
// Fuzzy-searches Scenes, Palettes, Genre Packs, Layouts/Tabs, and Live Actions.

(function initCommandPalette(){
  let isOpen = false;
  let results = [];
  let selIdx = 0;

  function fuzzyScore(query, text){
    const q = String(query || '').trim().toLowerCase();
    const t = String(text || '').toLowerCase();
    if(!q) return 1;
    if(t === q) return 1000;
    const idx = t.indexOf(q);
    if(idx === 0) return 500 - t.length * 0.1;
    if(idx > 0) return 300 - idx - t.length * 0.05;
    // Tokenized prefix/substring match
    const tokens = q.split(/\s+/).filter(Boolean);
    if(tokens.length > 1 && tokens.every(tok => t.includes(tok))){
      return 240 - t.length * 0.05;
    }
    // Character-order fuzzy match
    let qi = 0;
    let streak = 0;
    let score = 0;
    for(let ti = 0; ti < t.length && qi < q.length; ti++){
      if(t[ti] === q[qi]){
        qi++;
        streak++;
        score += 10 + streak * 4;
      }else{
        streak = 0;
      }
    }
    return qi === q.length ? score : 0;
  }

  function buildCatalog(){
    const items = [];

    // 1. Live Actions
    const actions = [
      {
        title: 'Toggle Master Blackout',
        sub: 'Live Action · shortcut B',
        keywords: 'blackout dark off mute kill',
        run: () => $('#stBlackoutBtn')?.click(),
      },
      {
        title: 'Toggle Master Whiteout',
        sub: 'Live Action · full white blinder',
        keywords: 'whiteout blinder bright',
        run: () => $('#stWhiteoutBtn')?.click(),
      },
      {
        title: 'Toggle Compact / Gig Density Mode',
        sub: 'UI · single-screen live layout',
        keywords: 'compact gig density live mode minimal',
        run: () => typeof window.toggleCompactMode === 'function' && window.toggleCompactMode(),
      },
      {
        title: 'Master Energy → Chill (20%)',
        sub: 'Energy Snap',
        keywords: 'energy hype chill calm slow 20',
        run: () => document.querySelector('.hype-snap[data-hype="20"]')?.click(),
      },
      {
        title: 'Master Energy → Groove (55%)',
        sub: 'Energy Snap',
        keywords: 'energy hype groove mid 55',
        run: () => document.querySelector('.hype-snap[data-hype="55"]')?.click(),
      },
      {
        title: 'Master Energy → Peak (95%)',
        sub: 'Energy Snap',
        keywords: 'energy hype peak max high 95',
        run: () => document.querySelector('.hype-snap[data-hype="95"]')?.click(),
      },
      {
        title: 'Toggle Keep Palette',
        sub: 'Palette · preserve colors across scene switches',
        keywords: 'keep palette lock color',
        run: () => $('#keepPaletteBtn')?.click(),
      },
      {
        title: 'Toggle Apply BG',
        sub: 'Palette · apply background slot to effects',
        keywords: 'apply bg background',
        run: () => $('#applyBgBtn')?.click(),
      },
      {
        title: 'Tube Preview → Optics (Diffused)',
        sub: 'Preview · frosted polycarbonate diffuser',
        keywords: 'optics diffuse preview frosted',
        run: () => document.querySelector('[data-optics-mode="optics"]')?.click(),
      },
      {
        title: 'Tube Preview → Grid (Raw LEDs)',
        sub: 'Preview · crisp 4x9 segments',
        keywords: 'grid raw preview',
        run: () => document.querySelector('[data-optics-mode="grid"]')?.click(),
      },
      {
        title: 'Scenes Filter → ★ Setlist',
        sub: 'Main Tab · show pinned favorites',
        keywords: 'setlist favorites star filter scenes',
        run: () => {
          if($('#pane-main')?.hidden) document.querySelector('#tabs button[data-t="main"]')?.click();
          if(typeof window.setSceneVibeFilter === 'function') window.setSceneVibeFilter('setlist');
          if($('#deckGridMain')?.hidden && typeof toast === 'function') toast('Switch to a Layout Deck tab to view filtered scenes');
        },
      },
      {
        title: 'Scenes Filter → All',
        sub: 'Main Tab · show all scenes',
        keywords: 'all scenes filter reset',
        run: () => {
          if($('#pane-main')?.hidden) document.querySelector('#tabs button[data-t="main"]')?.click();
          if(typeof window.setSceneVibeFilter === 'function') window.setSceneVibeFilter('all');
        },
      },
      {
        title: 'Palette View → Parametric',
        sub: 'Main Tab · OKLCH parametric recipes + Base Hue',
        keywords: 'parametric palette tab hue oklch',
        run: () => {
          if($('#pane-main')?.hidden) document.querySelector('#tabs button[data-t="main"]')?.click();
          if(typeof window.setMainPalTab === 'function') window.setMainPalTab('parametric');
          if($('#deckGridMain')?.hidden && typeof toast === 'function') toast('Switch to a Layout Deck tab to view Parametric palettes');
        },
      },
      {
        title: 'Palette View → Core',
        sub: 'Main Tab · top 8 pack palettes',
        keywords: 'core palette tab',
        run: () => {
          if($('#pane-main')?.hidden) document.querySelector('#tabs button[data-t="main"]')?.click();
          if(typeof window.setMainPalTab === 'function') window.setMainPalTab('core');
        },
      },
    ];
    for(const a of actions){
      items.push({ kind: 'Action', ...a });
    }

    // 2. Navigation Tabs & Decks
    document.querySelectorAll('#tabs button').forEach(btn => {
      const label = (btn.textContent || '').trim();
      if(!label) return;
      const isDeck = !!btn.dataset.deck;
      items.push({
        kind: isDeck ? 'Layout' : 'Tab',
        title: label,
        sub: isDeck ? 'Switch to Layout Deck' : 'Navigate to Tab',
        keywords: `${label} ${btn.dataset.t || ''} ${btn.dataset.deck || ''} tab view`,
        run: () => btn.click(),
      });
    });

    // 3. Genre Packs
    if(typeof genrePacksCache === 'object' && genrePacksCache){
      for(const [id, pack] of Object.entries(genrePacksCache)){
        const name = pack?.name || id;
        items.push({
          kind: 'Pack',
          title: name,
          sub: `Genre Pack · ${(pack?.palettes || []).length} palettes`,
          keywords: `${name} ${id} genre pack mood`,
          run: () => {
            if(typeof selectGenrePack === 'function') selectGenrePack(id);
            else document.querySelector(`[data-gpack="${CSS.escape(id)}"]`)?.click();
          },
        });
      }
    }

    // 4. Palettes
    if(typeof getPaletteGroups === 'function'){
      for(const g of getPaletteGroups()){
        const p = g.items[0];
        const cols = [p?.low, p?.low_mid, p?.high_mid, p?.high].filter(Boolean);
        const isParam = p?.kind === 'parametric';
        items.push({
          kind: 'Palette',
          title: g.displayName,
          sub: isParam ? 'Parametric Recipe' : (g.items.length > 1 ? `Color Palette · ${g.items.length} variants` : 'Color Palette'),
          keywords: `${g.displayName} ${g.key} ${isParam ? 'parametric' : 'color'} palette`,
          colors: cols,
          run: () => {
            if(typeof clickPaletteGroupTile === 'function') clickPaletteGroupTile(g.key, undefined);
          },
        });
      }
    }

    // 5. Scenes
    if(typeof scenesCache === 'object' && scenesCache){
      const deckScope = typeof activeDeckId !== 'undefined' ? activeDeckId : '';
      const curSid = typeof getActiveSceneForScope === 'function' ? getActiveSceneForScope(deckScope) : '';
      for(const [sid, sc] of Object.entries(scenesCache)){
        if(typeof isSceneHidden === 'function' && isSceneHidden(sid)) continue;
        if(deckScope && typeof sceneMatchesLayoutFor === 'function' && !sceneMatchesLayoutFor(sc, deckScope)) continue;
        const name = sc?.name || sid;
        const tags = Array.isArray(sc?.scene_tags) ? sc.scene_tags : (typeof sc?.scene_tags === 'string' ? sc.scene_tags.split(',').map(s => s.trim()).filter(Boolean) : []);
        items.push({
          kind: 'Scene',
          title: name,
          sub: (sid === curSid ? '● Active · ' : '') + (tags.length ? tags.join(', ') : 'Scene') + ' · Shift+Enter to Queue',
          keywords: `${name} ${sid} ${tags.join(' ')} scene`,
          run: (ev) => {
            if(ev?.shiftKey && typeof queueDropScene === 'function'){
              queueDropScene(sid, typeof activeDeckId !== 'undefined' ? activeDeckId : '');
            }else if(typeof activateScene === 'function'){
              activateScene(sid);
            }
          },
        });
      }
    }

    return items;
  }

  function renderList(){
    const listEl = $('#cmdPalList');
    const q = $('#cmdPalInput')?.value || '';
    if(!listEl) return;
    const catalog = buildCatalog();
    const scored = [];
    for(const item of catalog){
      const sTitle = fuzzyScore(q, item.title);
      const sKw = fuzzyScore(q, item.keywords || '') * 0.65;
      const score = Math.max(sTitle, sKw);
      if(score > 0){
        scored.push({ item, score });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    results = scored.slice(0, 40).map(x => x.item);
    if(selIdx >= results.length) selIdx = Math.max(0, results.length - 1);

    if(!results.length){
      listEl.innerHTML = '<div class="cmd-pal-empty">No matching scenes, palettes, or commands.</div>';
      return;
    }
    listEl.innerHTML = results.map((item, i) => {
      const swatches = Array.isArray(item.colors) && item.colors.length
        ? `<span class="cmd-pal-swatches">${item.colors.map(c => `<i style="background:${escHtml(c)}"></i>`).join('')}</span>`
        : '';
      return `<button type="button" class="cmd-pal-item ${i === selIdx ? 'sel' : ''}" data-cidx="${i}">
        <span class="cmd-pal-kind kind-${item.kind.toLowerCase()}">${escHtml(item.kind)}</span>
        <span class="cmd-pal-main">
          <span class="cmd-pal-title">${escHtml(item.title)}</span>
          <span class="cmd-pal-sub">${escHtml(item.sub || '')}</span>
        </span>
        ${swatches}
      </button>`;
    }).join('');
    const activeRow = listEl.querySelector('.cmd-pal-item.sel');
    if(activeRow && typeof activeRow.scrollIntoView === 'function'){
      activeRow.scrollIntoView({ block: 'nearest' });
    }
  }

  let prevFocusEl = null;

  function syncSelectionHighlight(){
    const listEl = $('#cmdPalList');
    if(!listEl) return;
    listEl.querySelectorAll('.cmd-pal-item').forEach((row, i) => {
      row.classList.toggle('sel', i === selIdx);
    });
    const activeRow = listEl.querySelector('.cmd-pal-item.sel');
    if(activeRow && typeof activeRow.scrollIntoView === 'function'){
      activeRow.scrollIntoView({ block: 'nearest' });
    }
  }

  function openCmdPalette(){
    const modal = $('#cmdPalModal');
    const inp = $('#cmdPalInput');
    if(!modal || !inp) return;
    prevFocusEl = document.activeElement;
    if(typeof window.hideSceneHoverPreview === 'function') window.hideSceneHoverPreview();
    const hoverPop = document.querySelector('.scene-hover-pop');
    if(hoverPop) hoverPop.hidden = true;
    isOpen = true;
    selIdx = 0;
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
    inp.value = '';
    renderList();
    requestAnimationFrame(() => inp.focus());
  }

  function closeCmdPalette(){
    const modal = $('#cmdPalModal');
    if(!modal) return;
    isOpen = false;
    modal.hidden = true;
    document.body.style.overflow = '';
    if(prevFocusEl && typeof prevFocusEl.focus === 'function' && document.contains(prevFocusEl)){
      try{ prevFocusEl.focus(); }catch(_){}
    }
    prevFocusEl = null;
  }

  function runSelected(ev){
    const item = results[selIdx];
    if(!item) return;
    closeCmdPalette();
    try{ item.run(ev); }catch(err){
      if(typeof toast === 'function') toast('Command failed: ' + (err?.message || err), true);
    }
  }

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
  const cmdBtn = $('#cmdPaletteBtn');
  if(cmdBtn && !isMac) cmdBtn.textContent = 'Ctrl+K';

  $('#cmdPaletteBtn')?.addEventListener('click', openCmdPalette);
  $('#cmdPalCloseBtn')?.addEventListener('click', closeCmdPalette);
  $('#cmdPalModal')?.addEventListener('click', e => {
    if(e.target.id === 'cmdPalModal') closeCmdPalette();
  });
  $('#cmdPalInput')?.addEventListener('input', () => {
    selIdx = 0;
    renderList();
  });
  $('#cmdPalList')?.addEventListener('click', e => {
    const row = e.target.closest('.cmd-pal-item[data-cidx]');
    if(!row) return;
    selIdx = Number(row.dataset.cidx) || 0;
    runSelected(e);
  });

  document.addEventListener('keydown', e => {
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    const inInput = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
    if((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k'){
      e.preventDefault();
      if(isOpen) closeCmdPalette();
      else openCmdPalette();
      return;
    }
    if(isOpen){
      if(e.key === 'Escape'){
        e.preventDefault();
        closeCmdPalette();
      }else if(e.key === 'ArrowDown'){
        e.preventDefault();
        if(results.length){ selIdx = (selIdx + 1) % results.length; syncSelectionHighlight(); }
      }else if(e.key === 'ArrowUp'){
        e.preventDefault();
        if(results.length){ selIdx = (selIdx - 1 + results.length) % results.length; syncSelectionHighlight(); }
      }else if(e.key === 'Enter'){
        e.preventDefault();
        runSelected(e);
      }
      return;
    }
    if(e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !inInput && $('#uiModal')?.hidden !== false){
      e.preventDefault();
      openCmdPalette();
    }
  });

  window.openCmdPalette = openCmdPalette;
  window.closeCmdPalette = closeCmdPalette;
})();

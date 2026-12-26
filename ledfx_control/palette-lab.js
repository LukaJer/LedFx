// ---- Palette Lab, Pure Color Picker & Parametric Palette Editor ----
let labBgColor = '#240901';
let labBaseColors = ['#8a2b06','#c2410c','#f0a336','#ffe08a'];
let labAltColors = {}; // { low?: '#...', low_mid?: '#...', high_mid?: '#...', high?: '#...' }
let labEditingOrigName = '';

function hexToHsl(hex){
  let r=parseInt(hex.slice(1,3),16)/255, g=parseInt(hex.slice(3,5),16)/255, b=parseInt(hex.slice(5,7),16)/255;
  const max=Math.max(r,g,b), min=Math.min(r,g,b), l=(max+min)/2;
  let h=0, s=0;
  if(max!==min){
    const d=max-min;
    s = l>0.5 ? d/(2-max-min) : d/(max+min);
    h = max===r ? (g-b)/d + (g<b?6:0) : max===g ? (b-r)/d + 2 : (r-g)/d + 4;
    h *= 60;
  }
  return [h, s*100, l*100];
}
function hslToHex(h, s, l){
  h = ((h % 360) + 360) % 360;
  s = Math.max(0, Math.min(100, s)) / 100;
  l = Math.max(0, Math.min(100, l)) / 100;
  const a = s * Math.min(l, 1 - l);
  const f = n => {
    const k = (n + h / 30) % 12;
    const c = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * c).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}
function shiftHexByLabHsl(hex){
  const dh = Number($('#labHue')?.value) || 0;
  const sm = (Number($('#labSat')?.value) || 100) / 100;
  const lm = (Number($('#labLight')?.value) || 100) / 100;
  if(dh === 0 && sm === 1 && lm === 1) return hex;
  const [h, s, l] = hexToHsl(hex);
  return hslToHex(h + dh, s * sm, l * lm);
}
function labColors(){
  return labBaseColors.map(shiftHexByLabHsl);
}
function buildLabPaletteObj(){
  const cols = labColors();
  const roll = Number($('#labRoll')?.value);
  const alt = {};
  for(const k of BAND_KEYS){
    if(labAltColors[k]) alt[k] = shiftHexByLabHsl(labAltColors[k]);
  }
  return normalizePaletteObj({
    name: $('#labName')?.value.trim() || 'Custom',
    bg: shiftHexByLabHsl(labBgColor),
    low: cols[0],
    low_mid: cols[1],
    high_mid: cols[2],
    high: cols[3],
    alt,
    group: $('#labGroup')?.value.trim() || '',
    variant_label: $('#labVariantLabel')?.value.trim() || '',
    role_map: $('#labRoleMap')?.value || 'normal',
    roll: roll >= 0 ? roll : undefined,
  });
}
function syncLabUI(){
  const pal = buildLabPaletteObj();
  const strip = $('#labPreviewStrip');
  if(strip){
    strip.innerHTML = BAND_KEYS.map(k => `<span style="${renderBandSegStyle(pal, k)}"></span>`).join('');
  }
  const bgBar = $('#labBgPreviewBar');
  if(bgBar) bgBar.style.background = pal.bg;
  const bgInp = $('#labBgColor');
  if(bgInp) bgInp.value = pal.bg;
  const bgHx = $('#labBgHex');
  if(bgHx) bgHx.textContent = pal.bg;

  BAND_KEYS.forEach((k, i) => {
    const stopEl = document.querySelector(`#labStops .lab-stop[data-band="${k}"]`);
    if(!stopEl) return;
    const inp = stopEl.querySelector('input[data-role]');
    const hx = stopEl.querySelector('.hex');
    if(inp) inp.value = pal[k];
    if(hx) hx.textContent = pal[k];
    const altBtn = stopEl.querySelector(`[data-alt-tgl="${k}"]`);
    const altInp = stopEl.querySelector(`[data-alt-col="${k}"]`);
    const hasAlt = !!labAltColors[k];
    if(altBtn){
      altBtn.classList.toggle('on', hasAlt);
      altBtn.textContent = hasAlt ? 'Alt Split' : 'Alt Auto';
    }
    if(altInp){
      altInp.disabled = !hasAlt;
      altInp.value = hasAlt ? pal.alt[k] : pal[AUTO_ALT_MAP[k]];
    }
  });
  if($('#labHueVal')) $('#labHueVal').textContent = `${$('#labHue').value}°`;
  if($('#labSatVal')) $('#labSatVal').textContent = `${$('#labSat').value}%`;
  if($('#labLightVal')) $('#labLightVal').textContent = `${$('#labLight').value}%`;
  const rv = Number($('#labRoll')?.value);
  const rvEl = $('#labRollVal');
  if(rvEl){
    if(rv < 0){ rvEl.textContent = 'keep'; rvEl.title = 'Keep current scene gradient roll'; }
    else{ rvEl.textContent = `${Math.round((rv / 10) * 100)}%`; rvEl.title = `Raw: ${rv.toFixed(1)} (0–10)`; }
  }
}
function setLabStops(colors, bg, alt){
  if(Array.isArray(colors) && colors.length >= 4){
    labBaseColors = [colors[0], colors[1], colors[2], colors[3]];
  }
  if(typeof bg === 'string' && bg) labBgColor = bg;
  labAltColors = (alt && typeof alt === 'object') ? { ...alt } : {};
  if($('#labHue')) $('#labHue').value = 0;
  if($('#labSat')) $('#labSat').value = 100;
  if($('#labLight')) $('#labLight').value = 100;
  if($('#labRoll')) $('#labRoll').value = -1;
  syncLabUI();
}

let labSelectedIdx = -1;
function loadPaletteIntoLab(idx){
  const p = PALETTES[idx];
  if(!p) return;
  labSelectedIdx = idx;
  labEditingOrigName = p.name;
  labBgColor = p.bg || '#090b10';
  labBaseColors = [p.low, p.low_mid, p.high_mid, p.high];
  labAltColors = { ...(p.alt || {}) };
  if($('#labName')) $('#labName').value = p.name;
  if($('#labGroup')) $('#labGroup').value = p.group || '';
  if($('#labVariantLabel')) $('#labVariantLabel').value = p.variant_label || '';
  if($('#labHue')) $('#labHue').value = 0;
  if($('#labSat')) $('#labSat').value = 100;
  if($('#labLight')) $('#labLight').value = 100;
  if($('#labRoleMap')) $('#labRoleMap').value = p.role_map || 'normal';
  if($('#labRoll')) $('#labRoll').value = p.roll !== undefined ? p.roll : -1;
  syncLabUI();
  renderLabSavedPalettes();
}
syncLabUI();

const PURE_COLORS = [
  {name:'Red', hex:'#ff0000'}, {name:'Orange', hex:'#ff6600'}, {name:'Yellow', hex:'#ffff00'},
  {name:'Green', hex:'#00ff00'}, {name:'Cyan', hex:'#00ffff'}, {name:'Blue', hex:'#0000ff'},
  {name:'Purple', hex:'#8b00ff'}, {name:'Magenta', hex:'#ff00ff'}, {name:'White', hex:'#ffffff'},
  {name:'Black', hex:'#000000'},
];
const SAVED_COLORS_KEY = 'ledfx_saved_colors';
const DEFAULT_SAVED_COLORS = ['#ff0000', '#ff7800', '#f0a336', '#00e5ff', '#3b82f6', '#a855f7', '#ff2e88', '#ffffff'];
let savedColors = (() => {
  try{
    const raw = JSON.parse(localStorage.getItem(SAVED_COLORS_KEY) || 'null');
    if(Array.isArray(raw)) return raw.filter(c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)).map(c => c.toLowerCase());
  }catch(e){}
  return [...DEFAULT_SAVED_COLORS];
})();
function persistSavedColors(){
  try{ localStorage.setItem(SAVED_COLORS_KEY, JSON.stringify(savedColors)); }catch(e){}
}
function hsvToHex(h, s, v){
  h = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if(h < 60){ r = c; g = x; }
  else if(h < 120){ r = x; g = c; }
  else if(h < 180){ g = c; b = x; }
  else if(h < 240){ g = x; b = c; }
  else if(h < 300){ r = x; b = c; }
  else{ r = c; b = x; }
  return '#' + [r + m, g + m, b + m].map(n => Math.max(0, Math.min(255, Math.round(n * 255))).toString(16).padStart(2, '0')).join('');
}
function hexToHsv(hex){
  const m = String(hex || '').trim().match(/^#([0-9a-f]{6})$/i);
  if(!m) return [0, 1, 1];
  const r = parseInt(m[1].slice(0,2), 16) / 255;
  const g = parseInt(m[1].slice(2,4), 16) / 255;
  const b = parseInt(m[1].slice(4,6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if(d > 1e-6){
    if(max === r) h = 60 * (((g - b) / d) % 6);
    else if(max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    if(h < 0) h += 360;
  }
  const s = max <= 1e-6 ? 0 : d / max;
  return [h, s, max];
}
let purePopoverEl = null;
function closePureColorPopover(){
  if(purePopoverEl){
    purePopoverEl._cleanup?.();
    purePopoverEl.remove();
    purePopoverEl = null;
  }
}
document.addEventListener('pointerdown', e => {
  if(purePopoverEl && !purePopoverEl.contains(e.target)) closePureColorPopover();
});
document.addEventListener('keydown', e => {
  if(e.key === 'Escape' && purePopoverEl){
    e.preventDefault();
    closePureColorPopover();
  }
});
function openPureColorPopover(anchorEl, currentHex, onPick){
  closePureColorPopover();
  const initHex = /^#[0-9a-f]{6}$/i.test(String(currentHex || '')) ? String(currentHex).toLowerCase() : '#ff0000';
  let [curH, curS, curV] = hexToHsv(initHex);
  let curHex = initHex;
  const pop = document.createElement('div');
  pop.className = 'pure-pop';
  pop.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center">
      <span class="status" style="font-weight:700;color:var(--text)">Color Picker</span>
      <button type="button" class="btn" data-pop-close style="padding:1px 6px;font-size:11px">&times;</button>
    </div>
    <div class="cw-wrap">
      <canvas class="cw-canvas" width="176" height="176" data-cw-canvas></canvas>
      <div class="cw-val-row">
        <span>Bri</span>
        <input type="range" class="cw-val-slider" data-cw-val min="0" max="100" value="${Math.round(curV * 100)}">
      </div>
    </div>
    <div class="cw-hex-row">
      <span class="cw-prev-dot" data-cw-dot style="background:${escHtml(curHex)}"></span>
      <input type="text" class="cw-hex-in" data-cw-hex value="${escHtml(curHex)}" maxlength="7" spellcheck="false" title="Hex color">
      <button type="button" class="btn" data-cw-save style="padding:4px 8px;font-size:11px" title="Save current color below">+ Save</button>
    </div>
    <div class="pure-pop-grid">
      ${PURE_COLORS.map(c => `<button type="button" class="pure-swatch" data-hex="${c.hex}" title="${c.name} (${c.hex})" style="background:${c.hex}"></button>`).join('')}
    </div>
    <div class="saved-colors-sec">
      <div class="saved-colors-head">
        <span class="status" style="font-size:10px;font-weight:700;letter-spacing:.05em;text-transform:uppercase">Saved Colors</span>
      </div>
      <div class="saved-colors-grid" data-cw-saved></div>
    </div>`;
  document.body.appendChild(pop);
  purePopoverEl = pop;
  const r = anchorEl.getBoundingClientRect();
  const pw = 268, ph = pop.offsetHeight || 360;
  const left = Math.min(window.innerWidth - pw - 8, Math.max(8, r.left));
  const top = (r.bottom + ph + 8 <= window.innerHeight) ? (r.bottom + 6) : Math.max(8, r.top - ph - 6);
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';

  let liveTimer = 0, lastLiveAt = 0, pendingHex = null;
  const clearLiveTimer = () => {
    if(liveTimer){ clearTimeout(liveTimer); liveTimer = 0; }
    pendingHex = null;
  };
  const emitColor = (hex, isLive) => {
    if(!isLive){
      clearLiveTimer();
      onPick(hex, false);
      return;
    }
    const now = performance.now();
    const elapsed = now - lastLiveAt;
    if(elapsed >= 75){
      clearLiveTimer();
      lastLiveAt = now;
      onPick(hex, true);
    }else{
      pendingHex = hex;
      if(!liveTimer){
        liveTimer = setTimeout(() => {
          liveTimer = 0;
          const next = pendingHex;
          pendingHex = null;
          if(next != null && purePopoverEl === pop){
            lastLiveAt = performance.now();
            onPick(next, true);
          }
        }, 75 - elapsed);
      }
    }
  };
  pop._cleanup = clearLiveTimer;

  const cwCanvas = pop.querySelector('[data-cw-canvas]');
  const valSlider = pop.querySelector('[data-cw-val]');
  const hexIn = pop.querySelector('[data-cw-hex]');
  const dotEl = pop.querySelector('[data-cw-dot]');
  const savedBox = pop.querySelector('[data-cw-saved]');

  // Cache HiDPI anti-aliased wheel pixels at full brightness (V=1); Bri slider controls brightness independently
  const cssSize = 176, dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pxSize = Math.round(cssSize * dpr);
  const center = cssSize / 2, wheelRad = center - 9;
  if(cwCanvas && (cwCanvas.width !== pxSize || cwCanvas.height !== pxSize)){
    cwCanvas.width = pxSize;
    cwCanvas.height = pxSize;
  }
  let wheelCanvas = null;
  const drawWheel = () => {
    if(!cwCanvas) return;
    const ctx = cwCanvas.getContext('2d');
    if(!wheelCanvas){
      wheelCanvas = document.createElement('canvas');
      wheelCanvas.width = pxSize;
      wheelCanvas.height = pxSize;
      const wctx = wheelCanvas.getContext('2d');
      const img = wctx.createImageData(pxSize, pxSize);
      const d = img.data;
      const pxCenter = pxSize / 2, pxRad = wheelRad * dpr;
      for(let y = 0; y < pxSize; y++){
        for(let x = 0; x < pxSize; x++){
          const dx = x - pxCenter + 0.5, dy = y - pxCenter + 0.5;
          const dist = Math.hypot(dx, dy);
          if(dist <= pxRad + 1.0){
            const s = Math.min(1, dist / pxRad);
            const h = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
            const c = s, xx = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = 1 - c;
            let rr = 0, gg = 0, bb = 0;
            if(h < 60){ rr = c; gg = xx; }
            else if(h < 120){ rr = xx; gg = c; }
            else if(h < 180){ gg = c; bb = xx; }
            else if(h < 240){ gg = xx; bb = c; }
            else if(h < 300){ rr = xx; bb = c; }
            else{ rr = c; bb = xx; }
            const alpha = dist <= pxRad - 0.5 ? 255 : Math.max(0, Math.min(255, Math.round((pxRad + 0.5 - dist) * 255)));
            const off = (y * pxSize + x) * 4;
            d[off] = Math.round((rr + m) * 255);
            d[off + 1] = Math.round((gg + m) * 255);
            d[off + 2] = Math.round((bb + m) * 255);
            d[off + 3] = alpha;
          }
        }
      }
      wctx.putImageData(img, 0, 0);
      wctx.save();
      wctx.scale(dpr, dpr);
      wctx.strokeStyle = 'rgba(255,255,255,0.20)';
      wctx.lineWidth = 1.2;
      wctx.beginPath();
      wctx.arc(center, center, wheelRad, 0, Math.PI * 2);
      wctx.stroke();
      wctx.restore();
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pxSize, pxSize);
    ctx.drawImage(wheelCanvas, 0, 0);
    ctx.scale(dpr, dpr);
    const ang = curH * Math.PI / 180;
    const rr = curS * wheelRad;
    const px = center + Math.cos(ang) * rr;
    const py = center + Math.sin(ang) * rr;
    ctx.fillStyle = hsvToHex(curH, curS, 1);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.arc(px, py, 6.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(px, py, 7.6, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  };

  const syncWheelUI = () => {
    curHex = hsvToHex(curH, curS, curV);
    if(dotEl) dotEl.style.background = curHex;
    if(hexIn && document.activeElement !== hexIn) hexIn.value = curHex;
    if(valSlider){
      valSlider.value = String(Math.round(curV * 100));
      valSlider.style.background = `linear-gradient(90deg, #000000, ${hsvToHex(curH, curS, 1)})`;
    }
    drawWheel();
  };

  const renderSavedColors = () => {
    if(!savedBox) return;
    if(!savedColors.length){
      savedBox.innerHTML = '<span class="status" style="font-size:11px">No saved colors yet — click + Save</span>';
      return;
    }
    savedBox.innerHTML = savedColors.map((hx, idx) => `
      <div class="saved-col-wrap">
        <button type="button" class="saved-col-chip" data-sc-hex="${escHtml(hx)}" title="${escHtml(hx)}" style="background:${escHtml(hx)}"></button>
        <button type="button" class="saved-col-del" data-sc-del="${idx}" title="Delete ${escHtml(hx)}">&times;</button>
      </div>`).join('');
    savedBox.querySelectorAll('[data-sc-hex]').forEach(btn => btn.addEventListener('click', () => {
      const hx = btn.dataset.scHex;
      [curH, curS, curV] = hexToHsv(hx);
      syncWheelUI();
      emitColor(hx, false);
      closePureColorPopover();
    }));
    savedBox.querySelectorAll('[data-sc-del]').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      const idx = Number(btn.dataset.scDel);
      if(idx >= 0 && idx < savedColors.length){
        savedColors.splice(idx, 1);
        persistSavedColors();
        renderSavedColors();
      }
    }));
  };

  syncWheelUI();
  renderSavedColors();

  pop.addEventListener('pointerdown', e => e.stopPropagation());
  pop.querySelector('[data-pop-close]')?.addEventListener('click', closePureColorPopover);
  pop.querySelectorAll('.pure-swatch').forEach(sw => sw.addEventListener('click', () => {
    const hx = sw.dataset.hex;
    [curH, curS, curV] = hexToHsv(hx);
    syncWheelUI();
    emitColor(hx, false);
    closePureColorPopover();
  }));

  if(cwCanvas){
    let draggingWheel = false;
    const pickFromWheel = (e, isLive) => {
      const rect = cwCanvas.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * cssSize - center;
      const y = ((e.clientY - rect.top) / rect.height) * cssSize - center;
      curH = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
      curS = Math.min(1, Math.hypot(x, y) / wheelRad);
      if(curV < 0.05) curV = 1.0;
      syncWheelUI();
      emitColor(curHex, isLive);
    };
    cwCanvas.addEventListener('pointerdown', e => {
      draggingWheel = true;
      cwCanvas.setPointerCapture?.(e.pointerId);
      pickFromWheel(e, true);
    });
    cwCanvas.addEventListener('pointermove', e => {
      if(draggingWheel) pickFromWheel(e, true);
    });
    const endWheel = e => {
      if(!draggingWheel) return;
      draggingWheel = false;
      pickFromWheel(e, false);
    };
    cwCanvas.addEventListener('pointerup', endWheel);
    cwCanvas.addEventListener('pointercancel', () => { draggingWheel = false; });
  }

  valSlider?.addEventListener('input', () => {
    curV = Math.max(0, Math.min(1, Number(valSlider.value) / 100));
    syncWheelUI();
    emitColor(curHex, true);
  });
  valSlider?.addEventListener('change', () => {
    curV = Math.max(0, Math.min(1, Number(valSlider.value) / 100));
    syncWheelUI();
    emitColor(curHex, false);
  });
  hexIn?.addEventListener('input', () => {
    const v = hexIn.value.trim();
    if(/^#[0-9a-f]{6}$/i.test(v)){
      [curH, curS, curV] = hexToHsv(v);
      syncWheelUI();
      emitColor(v.toLowerCase(), true);
    }
  });
  hexIn?.addEventListener('change', () => {
    const v = hexIn.value.trim();
    if(/^#[0-9a-f]{6}$/i.test(v)){
      [curH, curS, curV] = hexToHsv(v);
      syncWheelUI();
      emitColor(v.toLowerCase(), false);
    }else{
      hexIn.value = curHex;
    }
  });
  pop.querySelector('[data-cw-save]')?.addEventListener('click', () => {
    const hx = curHex.toLowerCase();
    if(!savedColors.includes(hx)){
      savedColors.unshift(hx);
      if(savedColors.length > 20) savedColors.pop();
      persistSavedColors();
      renderSavedColors();
    }
  });
}

const deckFullColor = {};
let globalFullColor = '';
function syncFullColorUI(){
  const btn = $('#fullColorBtn'), dot = $('#fullColorDot');
  if(!btn || !dot) return;
  const z = activeDeckId || mainTargetZone || '';
  const hex = z ? (deckFullColor[z] || '') : globalFullColor;
  dot.style.background = hex || '';
  btn.style.borderColor = hex || '';
}
$('#fullColorBtn')?.addEventListener('click', e => {
  e.stopPropagation();
  const z = activeDeckId || mainTargetZone || undefined;
  const curHex = (z ? deckFullColor[z] : globalFullColor) || curPalette?.colors?.[0] || '#ff0000';
  openPureColorPopover(e.currentTarget, curHex, (hex, isLiveInput) => {
    const pal = { name: `Full ${hex}`, colors: [hex, hex, hex, hex] };
    if(z) deckFullColor[z] = hex;
    else globalFullColor = hex;
    if(activeDeckId) getDeckCycle(activeDeckId).pal = pal;
    if(!isLiveInput) multiPreviewKey = '';
    syncFullColorUI();
    applyPalette(pal, !!isLiveInput, z);
  });
});

document.querySelectorAll('#labStops .lab-stop').forEach(el => {
  const band = el.dataset.band;
  const mainWrap = el.querySelector('.lab-stop-main');
  const mainInp = band === 'bg' ? el.querySelector('#labBgColor') : el.querySelector('input[data-role]');
  const openStopPop = e => {
    e.preventDefault();
    e.stopPropagation();
    const curHex = band === 'bg' ? labBgColor : (labBaseColors[Number(el.dataset.stopIdx)] || '#ff0000');
    openPureColorPopover(mainWrap || el, curHex, hex => {
      $('#labHue').value = 0; $('#labSat').value = 100; $('#labLight').value = 100;
      if(band === 'bg') labBgColor = hex;
      else labBaseColors[Number(el.dataset.stopIdx)] = hex;
      syncLabUI();
    });
  };
  if(mainWrap) mainWrap.addEventListener('click', openStopPop);
  if(mainInp) mainInp.addEventListener('click', openStopPop);

  if(band && band !== 'bg'){
    const altBtn = el.querySelector(`[data-alt-tgl="${band}"]`);
    const altInp = el.querySelector(`[data-alt-col="${band}"]`);
    altBtn?.addEventListener('click', e => {
      e.stopPropagation();
      if(labAltColors[band]){
        delete labAltColors[band];
      }else{
        const pal = buildLabPaletteObj();
        labAltColors[band] = pal[AUTO_ALT_MAP[band]] || '#ffffff';
      }
      syncLabUI();
    });
    altInp?.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if(!labAltColors[band]) return;
      openPureColorPopover(altInp, labAltColors[band], hex => {
        $('#labHue').value = 0; $('#labSat').value = 100; $('#labLight').value = 100;
        labAltColors[band] = hex;
        syncLabUI();
      });
    });
  }
});
['#labHue','#labSat','#labLight','#labRoll'].forEach(id => $(id)?.addEventListener('input', syncLabUI));
$('#labResetHslBtn')?.addEventListener('click', () => {
  $('#labHue').value = 0; $('#labSat').value = 100; $('#labLight').value = 100; $('#labRoll').value = -1;
  syncLabUI();
});
$('#labReverseBtn')?.addEventListener('click', () => {
  labBaseColors.reverse();
  const nextAlt = {};
  if(labAltColors.low) nextAlt.high = labAltColors.low;
  if(labAltColors.low_mid) nextAlt.high_mid = labAltColors.low_mid;
  if(labAltColors.high_mid) nextAlt.low_mid = labAltColors.high_mid;
  if(labAltColors.high) nextAlt.low = labAltColors.high;
  labAltColors = nextAlt;
  syncLabUI();
});
$('#labRotateBtn')?.addEventListener('click', () => {
  labBaseColors.push(labBaseColors.shift());
  const nextAlt = {};
  if(labAltColors.low_mid) nextAlt.low = labAltColors.low_mid;
  if(labAltColors.high_mid) nextAlt.low_mid = labAltColors.high_mid;
  if(labAltColors.high) nextAlt.high_mid = labAltColors.high;
  if(labAltColors.low) nextAlt.high = labAltColors.low;
  labAltColors = nextAlt;
  syncLabUI();
});
$('#labAddVariantBtn')?.addEventListener('click', () => {
  const curName = ($('#labName')?.value || '').trim() || 'Palette';
  const grp = ($('#labGroup')?.value || '').trim() || curName;
  const existingInGrp = PALETTES.filter(p => getPaletteGroupKey(p).toLowerCase() === grp.toLowerCase());
  const romans = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
  const nextLabel = romans[existingInGrp.length] || `V${existingInGrp.length + 1}`;
  if($('#labGroup')) $('#labGroup').value = grp;
  if($('#labVariantLabel')) $('#labVariantLabel').value = nextLabel;
  if($('#labName')) $('#labName').value = `${grp} ${nextLabel}`;
  labEditingOrigName = '';
  labSelectedIdx = -1;
  renderLabSavedPalettes();
  toast(`Drafting variant "${grp} ${nextLabel}" — tweak colors & click Save Palette`);
});
function loadLabFromLayout(layoutId, label){
  const livePal = extractLivePaletteForZone(layoutId || '');
  if(!livePal){
    toast(`No active effect colors found${label ? ` in ${label}` : ''}`, true);
    return;
  }
  labBgColor = livePal.bg;
  labBaseColors = [livePal.low, livePal.low_mid, livePal.high_mid, livePal.high];
  labAltColors = { ...(livePal.alt || {}) };
  $('#labHue').value = 0; $('#labSat').value = 100; $('#labLight').value = 100;
  $('#labName').value = label ? `From ${label}` : 'From Active';
  labEditingOrigName = '';
  syncLabUI();
  toast(`Loaded colors from ${label || 'active effect'}`);
}
function renderLabFromActivePills(){
  const box = $('#labFromActivePills');
  if(!box) return;
  const enabled = Object.entries(layoutsCache || {})
    .filter(([, p]) => p && p.enabled !== false)
    .sort((a, b) => (a[1].order ?? 0) - (b[1].order ?? 0));
  if(!enabled.length){
    box.innerHTML = `<button type="button" class="sd-layout-pill" data-lab-from="">From Active Effect</button>`;
  }else{
    box.innerHTML = `<span class="status" style="margin-right:2px;font-size:11px">From Active:</span>` + enabled.map(([id, p]) => {
      const name = p.name || id;
      const vids = Object.keys(p.virtuals || {});
      const hasLive = vids.some(v => virtualsCache[v]?.active && virtualsCache[v]?.effect?.type);
      return `<button type="button" class="sd-layout-pill" data-lab-from="${escHtml(id)}" data-lab-from-name="${escHtml(name)}" title="Pull live colors from ${escHtml(name)}">${hasLive ? '<span class="sd-lp-dot"></span>' : ''}${escHtml(name)}</button>`;
    }).join('');
  }
  box.querySelectorAll('[data-lab-from]').forEach(btn => {
    btn.addEventListener('click', () => loadLabFromLayout(btn.dataset.labFrom || '', btn.dataset.labFromName || ''));
  });
}
window.renderLabFromActivePills = renderLabFromActivePills;
renderLabFromActivePills();
$('#labApply').addEventListener('click', () => applyPalette(buildLabPaletteObj(), false, undefined, { userClick: true }));
function renderLabSavedPalettes(){
  const box = $('#labSavedPalettes'), cnt = $('#labPalCount');
  const q = ($('#labSearch')?.value || '').trim().toLowerCase();
  const clr = $('#labSearchClear');
  if(clr) clr.hidden = !q;
  const colorPals = PALETTES.filter(p => (p.kind || 'color') === 'color');
  const groups = getPaletteGroups('color');
  const matchedGroups = [];
  let matchedPalCount = 0;
  for(const g of groups){
    const groupMatches = !q || g.displayName.toLowerCase().includes(q);
    const items = groupMatches
      ? g.items
      : g.items.filter(p => (p.name || '').toLowerCase().includes(q) || (p.variant_label || '').toLowerCase().includes(q));
    if(items.length){
      matchedGroups.push({ ...g, items });
      matchedPalCount += items.length;
    }
  }
  if(cnt) cnt.textContent = q ? `(${matchedPalCount} / ${colorPals.length})` : `(${colorPals.length})`;
  if(!box) return;
  if(!colorPals.length){
    box.innerHTML = '<div class="empty">No color palettes left. Create one below or click Restore Built-in Palettes.</div>';
    return;
  }
  if(!matchedGroups.length){
    box.innerHTML = `<div class="empty">No palettes matching "${escHtml(q)}".</div>`;
    return;
  }
  const renderCard = (p, inGroupBox) => {
    const i = PALETTES.indexOf(p);
    const subLabel = (!inGroupBox && p.group)
      ? `<span style="font-size:9px;color:var(--amber);opacity:.85">${escHtml(p.group)}</span>`
      : '';
    return `
    <div class="swatch ${i===labSelectedIdx?'cur':''}" data-pick-pal="${i}" role="button" tabindex="0" style="display:flex;flex-direction:column;gap:5px">
      ${renderPaletteBarsHtml(p)}
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
        <span class="name" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(p.name)}</span>
        <button type="button" class="btn" data-del-pal="${i}" style="padding:2px 7px;font-size:11px;color:var(--bad)" title="Delete ${escHtml(p.name)}">&times;</button>
      </div>
      ${subLabel}
    </div>`;
  };
  box.innerHTML = matchedGroups.map(g => {
    const isGrouped = g.items.length > 1 || !!g.items[0]?.group;
    if(!isGrouped) return renderCard(g.items[0], false);
    return `
    <div class="lab-pal-group" style="--grp-n:${g.items.length}">
      <div class="lab-pal-group-hdr">
        <span>${escHtml(g.displayName)}</span>
        <span class="lab-pal-group-cnt">${g.items.length} ${g.items.length === 1 ? 'variant' : 'variants'}</span>
      </div>
      <div class="lab-pal-group-items">${g.items.map(p => renderCard(p, true)).join('')}</div>
    </div>`;
  }).join('');
  box.querySelectorAll('[data-pick-pal]').forEach(sw => sw.addEventListener('click', e => {
    if(e.target.closest('[data-del-pal]')) return;
    loadPaletteIntoLab(Number(sw.dataset.pickPal));
  }));
  box.querySelectorAll('[data-del-pal]').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    deletePaletteAt(Number(b.dataset.delPal));
  }));
}
$('#labSearch')?.addEventListener('input', renderLabSavedPalettes);
$('#labSearchClear')?.addEventListener('click', () => {
  if($('#labSearch')) $('#labSearch').value = '';
  renderLabSavedPalettes();
  $('#labSearch')?.focus();
});

async function deletePaletteAt(idx){
  const p = PALETTES[idx];
  if(!p) return;
  if(!(await uiConfirm(`Delete palette "${p.name}"?`, { title: 'Delete Palette', okText: 'Delete', danger: true }))) return;
  const adjustSelection = () => {
    if(labSelectedIdx === idx){ labSelectedIdx = -1; labEditingOrigName = ''; }
    else if(labSelectedIdx > idx) labSelectedIdx--;
    if(plabSelectedIdx === idx){ plabSelectedIdx = -1; plabEditingOrigName = ''; }
    else if(plabSelectedIdx > idx) plabSelectedIdx--;
  };
  if(HOST){
    try{
      const res = await api('/palettes', { method: 'POST', body: JSON.stringify({ action: 'delete', name: p.name }) });
      if(Array.isArray(res?.palettes)){
        adjustSelection();
        replacePalettesList(res.palettes);
        toast(`Deleted palette "${p.name}"`);
        return;
      }
    }catch(e){
      toast(`Delete failed: ${e.message}`, true);
      return;
    }
  }
  PALETTES.splice(idx, 1);
  adjustSelection();
  multiPreviewKey = '';
  renderPalettes(); renderMacros(); renderLabSavedPalettes(); renderParamLabSavedList(); syncPalCycleUI();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  toast(`Deleted palette "${p.name}"`);
}

$('#labDelPresetBtn')?.addEventListener('click', () => {
  if(labSelectedIdx < 0 || !PALETTES[labSelectedIdx]){ toast('Click a palette box above first', true); return; }
  deletePaletteAt(labSelectedIdx);
});
$('#labRestoreDefaultsBtn')?.addEventListener('click', async () => {
  if(HOST){
    try{
      const res = await api('/palettes', { method: 'POST', body: JSON.stringify({ action: 'restore_defaults' }) });
      if(Array.isArray(res?.palettes)){
        replacePalettesList(res.palettes);
        toast('Restored built-in palettes');
        return;
      }
    }catch(e){
      toast(`Restore failed: ${e.message}`, true);
      return;
    }
  }
  for(const dp of DEFAULT_PALETTES){
    if(!PALETTES.some(p => p.name === dp.name)){
      PALETTES.push(normalizePaletteObj(dp));
      palCycleSelected?.add(getPaletteGroupKey(dp));
    }
  }
  sortPalettes();
  savePalCyclePool();
  multiPreviewKey = '';
  renderPalettes(); renderMacros(); renderLabSavedPalettes(); syncPalCycleUI();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  toast('Restored built-in palettes');
});

$('#labSave').addEventListener('click', async () => {
  const p = buildLabPaletteObj();
  if(!p || !p.name){ toast('Enter a palette name first', true); return; }
  const prevName = (labSelectedIdx >= 0 && labEditingOrigName) ? labEditingOrigName : '';
  const nameConflict = PALETTES.find(x => x.name.toLowerCase() === p.name.toLowerCase());
  if(prevName && p.name.toLowerCase() !== prevName.toLowerCase()){
    const msg = nameConflict
      ? `This will rename "${prevName}" and overwrite existing palette "${nameConflict.name}". Continue? (Use "+ Add Variant" to save as a new palette instead.)`
      : `This will rename & replace "${prevName}" with "${p.name}". Continue? (Use "+ Add Variant" to keep "${prevName}" and save as a new palette.)`;
    if(!(await uiConfirm(msg, { title: 'Overwrite Palette?', okText: 'Overwrite', danger: true }))) return;
  }else if(nameConflict){
    if(!(await uiConfirm(`Overwrite existing palette "${nameConflict.name}"?`, { title: 'Overwrite Palette?', okText: 'Overwrite' }))) return;
  }
  if(HOST){
    try{
      const res = await api('/palettes', {
        method: 'POST',
        body: JSON.stringify({ action: 'upsert', palette: p, prev_name: prevName }),
      });
      if(Array.isArray(res?.palettes)){
        palCycleSelected?.add(getPaletteGroupKey(p));
        savePalCyclePool();
        replacePalettesList(res.palettes);
        labSelectedIdx = PALETTES.findIndex(x => x.name.toLowerCase() === p.name.toLowerCase());
        labEditingOrigName = p.name;
        renderLabSavedPalettes();
        toast(`Saved palette "${p.name}" to config.json`);
        return;
      }
    }catch(e){
      toast(`Save failed: ${e.message}`, true);
      return;
    }
  }
  const existingIdx = PALETTES.findIndex(x => x.name.toLowerCase() === (prevName || p.name).toLowerCase());
  if(existingIdx >= 0) PALETTES[existingIdx] = p;
  else PALETTES.push(p);
  palCycleSelected?.add(getPaletteGroupKey(p));
  savePalCyclePool();
  sortPalettes();
  labSelectedIdx = PALETTES.findIndex(x => x.name === p.name);
  labEditingOrigName = p.name;
  multiPreviewKey = '';
  renderPalettes(); renderMacros(); renderLabSavedPalettes(); syncPalCycleUI();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  toast(`Saved palette "${p.name}"`);
});
renderLabSavedPalettes();

// ---- Palette Lab Subtabs & Parametric Palette Editor ----
let labActiveSubtab = 'color';
let plabSelectedIdx = -1;
let plabEditingOrigName = '';
let plabTestHue = 215;
let plabDraftSlots = normalizeParamSlots(DEFAULT_PARAMETRIC_PALETTES[0]?.slots);

const PLAB_SLOT_META = [
  ['low', 'Low (Bass)'],
  ['low_mid', 'Low-Mid (Beat)'],
  ['high_mid', 'High-Mid'],
  ['high', 'High (Sparks)'],
  ['bg', 'Background'],
];

function setLabSubtab(tab){
  labActiveSubtab = (tab === 'parametric' || tab === 'param') ? 'parametric' : 'color';
  document.querySelectorAll('#labSubtabSeg button').forEach(b => {
    const on = b.dataset.labTab === labActiveSubtab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  const cv = $('#labColorView'), pv = $('#labParamView');
  if(cv) cv.hidden = labActiveSubtab !== 'color';
  if(pv) pv.hidden = labActiveSubtab !== 'parametric';
  if(labActiveSubtab === 'parametric'){
    renderParamLabSavedList();
    if(plabSelectedIdx < 0){
      const firstIdx = PALETTES.findIndex(p => p.kind === 'parametric');
      if(firstIdx >= 0) loadParamIntoLab(firstIdx);
      else renderParamLabSlots();
    }else{
      updateParamLabPreview();
    }
  }
}
$('#labSubtabSeg')?.addEventListener('click', e => {
  const b = e.target.closest('button[data-lab-tab]');
  if(b) setLabSubtab(b.dataset.labTab);
});

function buildParamLabObj(){
  const name = ($('#plabName')?.value || '').trim() || 'My Recipe';
  const defHue = normHue360($('#plabDefaultHue')?.value ?? plabTestHue);
  const group = ($('#plabGroup')?.value || '').trim();
  const variant_label = ($('#plabVariantLabel')?.value || '').trim();
  const role_map = ($('#plabRoleMap')?.value || 'normal').trim() || 'normal';
  const slots = normalizeParamSlots(plabDraftSlots);
  return normalizePaletteObj({
    name,
    kind: 'parametric',
    default_hue: defHue,
    slots,
    group,
    variant_label,
    role_map,
    builtin: false,
  });
}

function updateParamLabPreview(){
  const previewPal = resolveParametricPalette({ kind: 'parametric', slots: plabDraftSlots, default_hue: plabTestHue }, plabTestHue);
  const strip = $('#plabPreviewStrip');
  if(strip){
    strip.innerHTML = BAND_KEYS.map(k => `<span style="background:${previewPal[k]}"></span>`).join('');
  }
  const bgBar = $('#plabBgPreviewBar');
  if(bgBar) bgBar.style.background = previewPal.bg;
  const th = $('#plabTestHue');
  if(th){
    th.style.background = buildParametricHueTrackGradient();
    if(Number(th.value) !== plabTestHue) th.value = String(plabTestHue);
  }
  const thVal = $('#plabTestHueVal');
  if(thVal) thVal.textContent = `${plabTestHue}°`;
  for(const [k] of PLAB_SLOT_META){
    const row = document.querySelector(`#plabSlots .plab-slot-row[data-slot="${k}"]`);
    if(!row) continue;
    const chip = row.querySelector('.plab-slot-chip');
    const hexEl = row.querySelector('.plab-slot-hex');
    if(chip) chip.style.background = previewPal[k];
    if(hexEl) hexEl.textContent = previewPal[k];
  }
}

function renderParamLabSlots(){
  const box = $('#plabSlots');
  if(!box) return;
  const previewPal = resolveParametricPalette({ kind: 'parametric', slots: plabDraftSlots, default_hue: plabTestHue }, plabTestHue);
  box.innerHTML = PLAB_SLOT_META.map(([k, lbl]) => {
    const sl = plabDraftSlots[k] || { mode: 'hue', dh: 0, s: 100, l: 50, hex: '' };
    const isFixed = sl.mode === 'fixed' || sl.mode === 'neutral';
    const fixedHex = sl.mode === 'neutral'
      ? resolveParametricSlotHex(sl, plabTestHue)
      : normHex(sl.hex, previewPal[k] || '#ffffff');
    return `
    <div class="plab-slot-row" data-slot="${k}">
      <div class="plab-slot-head">
        <span class="plab-slot-chip" style="background:${previewPal[k]}"></span>
        <div>
          <div class="plab-slot-lbl">${lbl}</div>
          <div class="plab-slot-hex">${previewPal[k]}</div>
        </div>
      </div>
      <select class="plab-slot-mode" data-plab-mode="${k}">
        <option value="hue" ${!isFixed?'selected':''}>Follow Hue</option>
        <option value="fixed" ${isFixed?'selected':''}>Fixed Color</option>
      </select>
      ${isFixed ? `
        <div class="plab-fixed-wrap se-color-row">
          <button type="button" class="se-color-btn" data-plab-color-btn="${k}" style="background:${fixedHex}" title="Open Color Picker"></button>
          <span class="se-color-hex" data-plab-hex-lbl="${k}">${fixedHex}</span>
          <span class="status">Pinned color (ignores Base Hue)</span>
        </div>
      ` : `
        <div class="plab-ctrl">
          <label><span>Hue Offset</span><span data-plab-val="${k}:dh">${sl.dh > 0 ? '+' : ''}${Math.round(sl.dh)}°</span></label>
          <input type="range" data-plab-r="${k}:dh" min="-180" max="180" step="1" value="${Math.round(sl.dh)}">
        </div>
        <div class="plab-ctrl">
          <label><span>Saturation</span><span data-plab-val="${k}:s">${Math.round(sl.s)}%</span></label>
          <input type="range" data-plab-r="${k}:s" min="0" max="100" step="1" value="${Math.round(sl.s)}">
        </div>
        <div class="plab-ctrl">
          <label><span>Lightness</span><span data-plab-val="${k}:l">${Math.round(sl.l)}%</span></label>
          <input type="range" data-plab-r="${k}:l" min="0" max="100" step="1" value="${Math.round(sl.l)}">
        </div>
      `}
    </div>`;
  }).join('');

  box.querySelectorAll('[data-plab-mode]').forEach(sel => sel.addEventListener('change', () => {
    const k = sel.dataset.plabMode;
    const prevHex = resolveParametricSlotHex(plabDraftSlots[k], plabTestHue);
    plabDraftSlots[k].mode = sel.value;
    if(sel.value === 'fixed' && !normHex(plabDraftSlots[k].hex, '')){
      plabDraftSlots[k].hex = prevHex;
    }
    renderParamLabSlots();
    updateParamLabPreview();
  }));
  box.querySelectorAll('[data-plab-r]').forEach(inp => inp.addEventListener('input', () => {
    const [k, field] = inp.dataset.plabR.split(':');
    const v = Number(inp.value);
    plabDraftSlots[k][field] = v;
    const valEl = box.querySelector(`[data-plab-val="${k}:${field}"]`);
    if(valEl){
      valEl.textContent = field === 'dh' ? `${v > 0 ? '+' : ''}${Math.round(v)}°` : `${Math.round(v)}%`;
    }
    updateParamLabPreview();
  }));
  box.querySelectorAll('[data-plab-color-btn]').forEach(btn => btn.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    const k = btn.dataset.plabColorBtn;
    const curHex = resolveParametricSlotHex(plabDraftSlots[k], plabTestHue);
    openPureColorPopover(btn, curHex, hex => {
      plabDraftSlots[k].mode = 'fixed';
      plabDraftSlots[k].hex = hex.toLowerCase();
      btn.style.background = hex;
      const lbl = box.querySelector(`[data-plab-hex-lbl="${k}"]`);
      if(lbl) lbl.textContent = hex.toLowerCase();
      updateParamLabPreview();
    });
  }));
  updateParamLabPreview();
}

function loadParamIntoLab(idx){
  const p = PALETTES[idx];
  if(!p || p.kind !== 'parametric') return;
  plabSelectedIdx = idx;
  plabEditingOrigName = p.name;
  plabDraftSlots = normalizeParamSlots(p.slots);
  plabTestHue = normHue360(p.default_hue ?? 215);
  if($('#plabName')) $('#plabName').value = p.name;
  if($('#plabDefaultHue')) $('#plabDefaultHue').value = String(plabTestHue);
  if($('#plabGroup')) $('#plabGroup').value = p.group || '';
  if($('#plabVariantLabel')) $('#plabVariantLabel').value = p.variant_label || '';
  if($('#plabRoleMap')) $('#plabRoleMap').value = p.role_map || 'normal';
  renderParamLabSavedList();
  renderParamLabSlots();
}

function newParamInLab(){
  plabSelectedIdx = -1;
  plabEditingOrigName = '';
  plabTestHue = 215;
  plabDraftSlots = normalizeParamSlots({});
  if($('#plabName')) $('#plabName').value = 'New Recipe';
  if($('#plabDefaultHue')) $('#plabDefaultHue').value = '215';
  if($('#plabGroup')) $('#plabGroup').value = '';
  if($('#plabVariantLabel')) $('#plabVariantLabel').value = '';
  if($('#plabRoleMap')) $('#plabRoleMap').value = 'normal';
  renderParamLabSavedList();
  renderParamLabSlots();
  $('#plabName')?.focus();
}

function renderParamLabSavedList(){
  const box = $('#plabSavedList'), cnt = $('#plabCount');
  const paramPals = PALETTES.filter(p => p.kind === 'parametric');
  if(cnt) cnt.textContent = `(${paramPals.length})`;
  if(!box) return;
  if(!paramPals.length){
    box.innerHTML = '<div class="empty">No parametric palettes yet. Click + New Recipe or Restore Built-ins.</div>';
    return;
  }
  box.innerHTML = paramPals.map(p => {
    const i = PALETTES.indexOf(p);
    const resolved = resolveParametricPalette(p, p.default_hue);
    return `
    <div class="swatch ${i===plabSelectedIdx?'cur':''}" data-pick-ppal="${i}" role="button" tabindex="0" style="display:flex;flex-direction:column;gap:5px">
      ${renderPaletteBarsHtml(resolved)}
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
        <span class="name" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(p.name)}</span>
        <button type="button" class="btn" data-del-ppal="${i}" style="padding:2px 7px;font-size:11px;color:var(--bad)" title="Delete ${escHtml(p.name)}">&times;</button>
      </div>
    </div>`;
  }).join('');
  box.querySelectorAll('[data-pick-ppal]').forEach(sw => sw.addEventListener('click', e => {
    if(e.target.closest('[data-del-ppal]')) return;
    loadParamIntoLab(Number(sw.dataset.pickPpal));
  }));
  box.querySelectorAll('[data-del-ppal]').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    deletePaletteAt(Number(b.dataset.delPpal));
  }));
}
window.renderParamLabSavedList = renderParamLabSavedList;

$('#plabTestHue')?.addEventListener('input', e => {
  plabTestHue = normHue360(e.target.value);
  updateParamLabPreview();
});
$('#plabSetDefHueBtn')?.addEventListener('click', () => {
  if($('#plabDefaultHue')) $('#plabDefaultHue').value = String(plabTestHue);
  toast(`Default hue set to ${plabTestHue}°`);
});
$('#plabNewBtn')?.addEventListener('click', newParamInLab);
$('#plabDelBtn')?.addEventListener('click', () => {
  if(plabSelectedIdx < 0 || !PALETTES[plabSelectedIdx]){ toast('Click a parametric recipe above first', true); return; }
  deletePaletteAt(plabSelectedIdx);
});
$('#plabRestoreDefaultsBtn')?.addEventListener('click', () => $('#labRestoreDefaultsBtn')?.click());
$('#plabApplyBtn')?.addEventListener('click', () => {
  const p = buildParamLabObj();
  const resolved = resolveParametricPalette(p, plabTestHue);
  const z = activeDeckId || '';
  paramBaseHueByZone[z] = plabTestHue;
  if(!z){
    for(const [id, lp] of Object.entries(layoutsCache || {})){
      if(lp?.enabled !== false){
        paramBaseHueByZone[id] = plabTestHue;
        updateParametricSwatchPreviews(id);
      }
    }
  }
  applyPalette(resolved, false, undefined, { userClick: true });
  updateParametricSwatchPreviews(z);
});
$('#plabSaveBtn')?.addEventListener('click', async () => {
  const p = buildParamLabObj();
  if(!p || !p.name){ toast('Enter a recipe name first', true); return; }
  const prevName = (plabSelectedIdx >= 0 && plabEditingOrigName) ? plabEditingOrigName : '';
  const nameConflict = PALETTES.find(x => x.name.toLowerCase() === p.name.toLowerCase());
  if(prevName && p.name.toLowerCase() !== prevName.toLowerCase()){
    const msg = nameConflict
      ? `This will rename "${prevName}" and overwrite existing palette "${nameConflict.name}". Continue?`
      : `This will rename & replace "${prevName}" with "${p.name}". Continue?`;
    if(!(await uiConfirm(msg, { title: 'Overwrite Recipe?', okText: 'Overwrite', danger: true }))) return;
  }else if(nameConflict){
    if(!(await uiConfirm(`Overwrite existing recipe "${nameConflict.name}"?`, { title: 'Overwrite Recipe?', okText: 'Overwrite' }))) return;
  }
  if(HOST){
    try{
      const res = await api('/palettes', {
        method: 'POST',
        body: JSON.stringify({ action: 'upsert', palette: p, prev_name: prevName }),
      });
      if(Array.isArray(res?.palettes)){
        palCycleSelected?.add(getPaletteGroupKey(p));
        savePalCyclePool();
        replacePalettesList(res.palettes);
        plabSelectedIdx = PALETTES.findIndex(x => x.name.toLowerCase() === p.name.toLowerCase());
        plabEditingOrigName = p.name;
        renderParamLabSavedList();
        toast(`Saved parametric recipe "${p.name}"`);
        return;
      }
    }catch(e){
      toast(`Save failed: ${e.message}`, true);
      return;
    }
  }
  const existingIdx = PALETTES.findIndex(x => x.name.toLowerCase() === (prevName || p.name).toLowerCase());
  if(existingIdx >= 0) PALETTES[existingIdx] = p;
  else PALETTES.push(p);
  palCycleSelected?.add(getPaletteGroupKey(p));
  savePalCyclePool();
  sortPalettes();
  plabSelectedIdx = PALETTES.findIndex(x => x.name === p.name);
  plabEditingOrigName = p.name;
  multiPreviewKey = '';
  renderPalettes(); renderMacros(); renderLabSavedPalettes(); renderParamLabSavedList(); syncPalCycleUI();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  toast(`Saved parametric recipe "${p.name}"`);
});

$('#labToParamBtn')?.addEventListener('click', async () => {
  const cur = buildLabPaletteObj();
  if(!cur || !cur.name){ toast('Enter a palette name first', true); return; }
  const paramPal = convertColorPaletteToParametric(cur);
  const wasSaved = labSelectedIdx >= 0 && PALETTES[labSelectedIdx];
  const prevName = wasSaved ? (labEditingOrigName || PALETTES[labSelectedIdx].name) : '';
  if(wasSaved){
    const nameConflict = PALETTES.find(x => x.name.toLowerCase() === paramPal.name.toLowerCase());
    if(nameConflict && paramPal.name.toLowerCase() !== prevName.toLowerCase()){
      const ok = await uiConfirm(
        `A palette named "${nameConflict.name}" already exists. Moving "${prevName}" as "${paramPal.name}" will overwrite it. Continue?`,
        { title: 'Overwrite Palette', okText: 'Overwrite', danger: true }
      );
      if(!ok) return;
    }
    if(HOST){
      try{
        const res = await api('/palettes', {
          method: 'POST',
          body: JSON.stringify({ action: 'upsert', palette: paramPal, prev_name: prevName }),
        });
        if(Array.isArray(res?.palettes)){
          replacePalettesList(res.palettes);
        }
      }catch(e){
        toast(`Move failed: ${e.message}`, true);
        return;
      }
    }else{
      PALETTES[labSelectedIdx] = paramPal;
      sortPalettes();
      multiPreviewKey = '';
      renderPalettes(); renderMacros(); renderLabSavedPalettes(); syncPalCycleUI();
    }
    labSelectedIdx = -1;
    labEditingOrigName = '';
    const newIdx = PALETTES.findIndex(x => x.name.toLowerCase() === paramPal.name.toLowerCase());
    setLabSubtab('parametric');
    renderParamLabSavedList();
    if(newIdx >= 0) loadParamIntoLab(newIdx);
    toast(`Moved "${paramPal.name}" to Parametric Palettes`);
  }else{
    setLabSubtab('parametric');
    plabSelectedIdx = -1;
    plabEditingOrigName = '';
    plabDraftSlots = normalizeParamSlots(paramPal.slots);
    plabTestHue = normHue360(paramPal.default_hue ?? 210);
    if($('#plabName')) $('#plabName').value = paramPal.name;
    if($('#plabGroup')) $('#plabGroup').value = paramPal.group || '';
    if($('#plabVariantLabel')) $('#plabVariantLabel').value = paramPal.variant_label || '';
    if($('#plabRoleMap')) $('#plabRoleMap').value = paramPal.role_map || 'normal';
    if($('#plabDefaultHue')) $('#plabDefaultHue').value = String(plabTestHue);
    if($('#plabTestHue')) $('#plabTestHue').value = String(plabTestHue);
    renderParamLabSlots();
    toast(`Converted "${paramPal.name}" to Parametric — click Save Recipe to keep`);
  }
});

$('#plabToColorBtn')?.addEventListener('click', async () => {
  const cur = buildParamLabObj();
  if(!cur || !cur.name){ toast('Enter a recipe name first', true); return; }
  const resolved = resolveParametricPalette(cur, plabTestHue);
  const colorPal = normalizePaletteObj({
    name: resolved.name,
    kind: 'color',
    bg: resolved.bg,
    low: resolved.low,
    low_mid: resolved.low_mid,
    high_mid: resolved.high_mid,
    high: resolved.high,
    alt: {},
    group: resolved.group || '',
    variant_label: resolved.variant_label || '',
    role_map: resolved.role_map || 'normal',
    builtin: false,
  });
  const wasSaved = plabSelectedIdx >= 0 && PALETTES[plabSelectedIdx];
  const prevName = wasSaved ? (plabEditingOrigName || PALETTES[plabSelectedIdx].name) : '';
  if(wasSaved){
    const nameConflict = PALETTES.find(x => x.name.toLowerCase() === colorPal.name.toLowerCase());
    if(nameConflict && colorPal.name.toLowerCase() !== prevName.toLowerCase()){
      const ok = await uiConfirm(
        `A palette named "${nameConflict.name}" already exists. Moving "${prevName}" as "${colorPal.name}" will overwrite it. Continue?`,
        { title: 'Overwrite Palette', okText: 'Overwrite', danger: true }
      );
      if(!ok) return;
    }
    if(HOST){
      try{
        const res = await api('/palettes', {
          method: 'POST',
          body: JSON.stringify({ action: 'upsert', palette: colorPal, prev_name: prevName }),
        });
        if(Array.isArray(res?.palettes)){
          replacePalettesList(res.palettes);
        }
      }catch(e){
        toast(`Move failed: ${e.message}`, true);
        return;
      }
    }else{
      PALETTES[plabSelectedIdx] = colorPal;
      sortPalettes();
      multiPreviewKey = '';
      renderPalettes(); renderMacros(); renderLabSavedPalettes(); renderParamLabSavedList(); syncPalCycleUI();
    }
    plabSelectedIdx = -1;
    plabEditingOrigName = '';
    const newIdx = PALETTES.findIndex(x => x.name.toLowerCase() === colorPal.name.toLowerCase());
    setLabSubtab('color');
    renderLabSavedPalettes();
    if(newIdx >= 0) loadPaletteIntoLab(newIdx);
    toast(`Moved "${colorPal.name}" to Color Palettes (at ${plabTestHue}°)`);
  }else{
    setLabSubtab('color');
    labSelectedIdx = -1;
    labEditingOrigName = '';
    if(typeof setLabStops === 'function'){
      setLabStops([colorPal.low, colorPal.low_mid, colorPal.high_mid, colorPal.high], colorPal.bg, {});
    }
    if($('#labName')) $('#labName').value = colorPal.name;
    if($('#labGroup')) $('#labGroup').value = colorPal.group || '';
    if($('#labVariantLabel')) $('#labVariantLabel').value = colorPal.variant_label || '';
    if($('#labRoleMap')) $('#labRoleMap').value = colorPal.role_map || 'normal';
    toast(`Converted "${colorPal.name}" to Color Palette — click Save Palette to keep`);
  }
});

$('#labCloneToParamBtn')?.addEventListener('click', () => {
  const cur = buildLabPaletteObj();
  if(!cur || !cur.name){ toast('Enter a palette name first', true); return; }
  const paramPal = convertColorPaletteToParametric(cur);
  const cloneName = `${cur.name} (Param)`;
  setLabSubtab('parametric');
  plabSelectedIdx = -1;
  plabEditingOrigName = '';
  plabDraftSlots = normalizeParamSlots(paramPal.slots);
  plabTestHue = normHue360(paramPal.default_hue ?? 210);
  if($('#plabName')) $('#plabName').value = cloneName;
  if($('#plabGroup')) $('#plabGroup').value = paramPal.group || '';
  if($('#plabVariantLabel')) $('#plabVariantLabel').value = paramPal.variant_label || '';
  if($('#plabRoleMap')) $('#plabRoleMap').value = paramPal.role_map || 'normal';
  if($('#plabDefaultHue')) $('#plabDefaultHue').value = String(plabTestHue);
  if($('#plabTestHue')) $('#plabTestHue').value = String(plabTestHue);
  renderParamLabSlots();
  toast(`Cloned "${cur.name}" to Parametric draft — click Save Recipe to keep`);
});

$('#plabCloneToColorBtn')?.addEventListener('click', () => {
  const cur = buildParamLabObj();
  if(!cur || !cur.name){ toast('Enter a recipe name first', true); return; }
  const resolved = resolveParametricPalette(cur, plabTestHue);
  const cloneName = `${cur.name} (${plabTestHue}°)`;
  setLabSubtab('color');
  labSelectedIdx = -1;
  labEditingOrigName = '';
  if(typeof setLabStops === 'function'){
    setLabStops([resolved.low, resolved.low_mid, resolved.high_mid, resolved.high], resolved.bg, {});
  }
  if($('#labName')) $('#labName').value = cloneName;
  if($('#labGroup')) $('#labGroup').value = resolved.group || '';
  if($('#labVariantLabel')) $('#labVariantLabel').value = resolved.variant_label || '';
  if($('#labRoleMap')) $('#labRoleMap').value = resolved.role_map || 'normal';
  toast(`Cloned "${cur.name}" at ${plabTestHue}° to Color draft — click Save Palette to keep`);
});
renderParamLabSavedList();


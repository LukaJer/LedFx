// ---- Palette ----
const BAND_KEYS = ['low', 'low_mid', 'high_mid', 'high'];
const ALL_SLOT_KEYS = ['bg', 'low', 'low_mid', 'high_mid', 'high'];
const AUTO_ALT_MAP = { low: 'high_mid', low_mid: 'high', high_mid: 'low', high: 'low_mid' };
// HEX6_RE and normHex() are provided by color-utils.js

// ---- OKLCH Parametric Color Engine ----
function normHue360(deg){
  const n = Number(deg);
  if(!Number.isFinite(n)) return 0;
  return ((Math.round(n) % 360) + 360) % 360;
}

function oklchToLinRgb(L, C, hDeg){
  const hRad = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

function oklchMaxChroma(L, hDeg){
  if(L <= 0.001 || L >= 0.999) return 0;
  let lo = 0, hi = 0.34;
  for(let i = 0; i < 8; i++){
    const mid = (lo + hi) * 0.5;
    const [r, g, b] = oklchToLinRgb(L, mid, hDeg);
    if(r >= -1e-4 && r <= 1.0001 && g >= -1e-4 && g <= 1.0001 && b >= -1e-4 && b <= 1.0001){
      lo = mid;
    }else{
      hi = mid;
    }
  }
  return lo;
}

function linToSrgbByte(c){
  const clamped = Math.max(0, Math.min(1, c));
  const gamma = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(gamma * 255)));
}

function oklchToHex(lPct, sPct, hDeg){
  const L = Math.max(0, Math.min(1, (Number(lPct) || 0) / 100));
  const sFrac = Math.max(0, Math.min(1, (Number(sPct) || 0) / 100));
  const h = ((Number(hDeg) || 0) % 360 + 360) % 360;
  const C = sFrac > 0.001 ? oklchMaxChroma(L, h) * sFrac : 0;
  const [rLin, gLin, bLin] = oklchToLinRgb(L, C, h);
  const toHex2 = n => linToSrgbByte(n).toString(16).padStart(2, '0');
  return `#${toHex2(rLin)}${toHex2(gLin)}${toHex2(bLin)}`;
}

function hexToOklch(hex){
  const h = normHex(hex, '#000000');
  const srgbToLin = v => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const r = srgbToLin(parseInt(h.slice(1, 3), 16));
  const g = srgbToLin(parseInt(h.slice(3, 5), 16));
  const b = srgbToLin(parseInt(h.slice(5, 7), 16));
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const bVal = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
  const C = Math.sqrt(a * a + bVal * bVal);
  const hDeg = C > 1e-5 ? ((Math.atan2(bVal, a) * 180 / Math.PI) % 360 + 360) % 360 : 0;
  const maxC = C > 1e-5 ? oklchMaxChroma(L, hDeg) : 0;
  const lPct = Math.max(0, Math.min(100, Math.round(L * 100)));
  const sPct = maxC > 1e-4 ? Math.max(0, Math.min(100, Math.round((C / maxC) * 100))) : 0;
  return { l: lPct, s: sPct, h: Math.round(hDeg), C };
}

function convertColorPaletteToParametric(pal){
  const keys = ['bg', 'low', 'low_mid', 'high_mid', 'high'];
  const parsed = {};
  for(const k of keys) parsed[k] = hexToOklch(pal[k]);
  // Pick anchor hue from the first clearly chromatic band
  let anchorHue = 210;
  for(const k of ['low_mid', 'low', 'high_mid', 'high', 'bg']){
    if(parsed[k].s >= 10 && parsed[k].l > 3 && parsed[k].l < 97){
      anchorHue = parsed[k].h;
      break;
    }
  }
  const slots = {};
  for(const k of keys){
    const o = parsed[k];
    const isNeutral = o.s < 8 || o.l <= 2 || o.l >= 98;
    let dh = ((o.h - anchorHue + 540) % 360) - 180;
    if(Math.abs(dh) < 2) dh = 0;
    slots[k] = isNeutral
      ? { mode: 'fixed', dh: 0, s: 0, l: o.l, hex: normHex(pal[k], '#ffffff') }
      : { mode: 'hue', dh: Math.round(dh), s: o.s, l: o.l, hex: '' };
  }
  const raw = {
    name: pal.name || 'Custom',
    kind: 'parametric',
    bg: pal.bg,
    low: pal.low,
    low_mid: pal.low_mid,
    high_mid: pal.high_mid,
    high: pal.high,
    alt: {},
    group: pal.group || '',
    variant_label: pal.variant_label || '',
    role_map: pal.role_map || 'normal',
    builtin: false,
    default_hue: anchorHue,
    slots,
  };
  return resolveParametricPalette(raw, anchorHue);
}

let _cachedParamHueTrack = '';
function buildParametricHueTrackGradient(){
  if(_cachedParamHueTrack) return _cachedParamHueTrack;
  const stops = [];
  for(let h = 0; h <= 360; h += 15){
    let bestL = 0.62, bestC = 0;
    for(let l = 0.42; l <= 0.90; l += 0.04){
      const c = oklchMaxChroma(l, h);
      if(c > bestC){ bestC = c; bestL = l; }
    }
    stops.push(oklchToHex(bestL * 100, 100, h));
  }
  _cachedParamHueTrack = `linear-gradient(90deg, ${stops.join(', ')})`;
  return _cachedParamHueTrack;
}
window.buildParametricHueTrackGradient = buildParametricHueTrackGradient;

function normalizeParamSlots(rawSlots){
  const out = {};
  const defaults = {
    bg: { mode: 'hue', dh: 0, s: 100, l: 14, hex: '' },
    low: { mode: 'hue', dh: 0, s: 100, l: 34, hex: '' },
    low_mid: { mode: 'hue', dh: 0, s: 100, l: 48, hex: '' },
    high_mid: { mode: 'hue', dh: 8, s: 100, l: 66, hex: '' },
    high: { mode: 'hue', dh: 12, s: 100, l: 84, hex: '' },
  };
  for(const k of ALL_SLOT_KEYS){
    const src = (rawSlots && typeof rawSlots === 'object' && rawSlots[k] && typeof rawSlots[k] === 'object') ? rawSlots[k] : defaults[k];
    const mode = ['hue', 'neutral', 'fixed'].includes(src.mode) ? src.mode : 'hue';
    const dh = Math.max(-180, Math.min(180, Number.isFinite(Number(src.dh)) ? Number(src.dh) : defaults[k].dh));
    const s = Math.max(0, Math.min(100, Number.isFinite(Number(src.s)) ? Number(src.s) : defaults[k].s));
    const l = Math.max(0, Math.min(100, Number.isFinite(Number(src.l)) ? Number(src.l) : defaults[k].l));
    const hex = normHex(src.hex, '');
    out[k] = { mode, dh, s, l, hex };
  }
  return out;
}

function resolveParametricSlotHex(slot, baseHue){
  if(!slot) return '#ffffff';
  if(slot.mode === 'fixed') return normHex(slot.hex, '#ffffff');
  if(slot.mode === 'neutral') return oklchToHex(slot.l ?? 50, 0, 0);
  return oklchToHex(slot.l ?? 50, slot.s ?? 75, (Number(baseHue) || 0) + (Number(slot.dh) || 0));
}

function resolveParametricPalette(pal, baseHue){
  if(!pal || pal.kind !== 'parametric') return pal;
  const h = normHue360(baseHue !== undefined && baseHue !== null ? baseHue : (pal.default_hue ?? 210));
  const slots = normalizeParamSlots(pal.slots);
  const bg = resolveParametricSlotHex(slots.bg, h);
  const low = resolveParametricSlotHex(slots.low, h);
  const low_mid = resolveParametricSlotHex(slots.low_mid, h);
  const high_mid = resolveParametricSlotHex(slots.high_mid, h);
  const high = resolveParametricSlotHex(slots.high, h);
  return {
    ...pal,
    kind: 'parametric',
    slots,
    resolved_hue: h,
    bg,
    low,
    low_mid,
    high_mid,
    high,
    colors: [low, low_mid, high_mid, high],
  };
}
window.resolveParametricPalette = resolveParametricPalette;

function normalizePaletteObj(raw){
  if(!raw || typeof raw !== 'object') return null;
  const kind = raw.kind === 'parametric' ? 'parametric' : 'color';
  const legacy = Array.isArray(raw.colors) ? raw.colors.filter(c => typeof c === 'string' && HEX6_RE.test(c.trim())).map(c => c.trim().toLowerCase()) : [];
  const pick = (i, fb) => legacy.length ? legacy[Math.min(i, legacy.length - 1)] : fb;
  const bg = normHex(raw.bg || raw.bgColor, pick(0, '#090b10'));
  const low = normHex(raw.low, pick(0, '#c2410c'));
  const low_mid = normHex(raw.low_mid, pick(legacy.length > 1 ? 1 : 0, '#ea580c'));
  const high_mid = normHex(raw.high_mid, pick(legacy.length > 2 ? 2 : legacy.length - 1, '#f0a336'));
  const high = normHex(raw.high, pick(legacy.length - 1, '#ffe08a'));
  const alt = {};
  if(raw.alt && typeof raw.alt === 'object'){
    for(const k of BAND_KEYS){
      if(typeof raw.alt[k] === 'string' && HEX6_RE.test(raw.alt[k].trim())){
        alt[k] = raw.alt[k].trim().toLowerCase();
      }
    }
  }
  const roll = (typeof raw.roll === 'number' && !Number.isNaN(raw.roll)) ? raw.roll : undefined;
  const default_hue = normHue360(raw.default_hue !== undefined ? raw.default_hue : 210);
  const slots = kind === 'parametric' ? normalizeParamSlots(raw.slots) : {};
  const obj = {
    name: String(raw.name || 'Custom').trim() || 'Custom',
    kind,
    bg,
    low,
    low_mid,
    high_mid,
    high,
    alt,
    group: String(raw.group || '').trim(),
    variant_label: String(raw.variant_label || '').trim(),
    role_map: String(raw.role_map || raw.roleMap || 'normal').trim() || 'normal',
    roll,
    builtin: !!raw.builtin,
    default_hue,
    slots,
    colors: [low, low_mid, high_mid, high],
  };
  if(kind === 'parametric'){
    const h = typeof raw.resolved_hue === 'number' ? normHue360(raw.resolved_hue) : default_hue;
    return resolveParametricPalette(obj, h);
  }
  return obj;
}

const DEFAULT_PALETTE_ROWS = [
  ['Warm Amber', '#240901', '#8a2b06', '#c2410c', '#f0a336', '#ffe08a'],
  ['Cold Steel', '#06101f', '#143866', '#1d4e89', '#5aa9e6', '#c9e4ff'],
  ['Neon Punch', '#1c051a', '#7e22ce', '#c026d3', '#ff2e88', '#ff8ad8'],
  ['Forest', '#062111', '#0f4d28', '#1f7a3f', '#5fbf6b', '#c7f2c1'],
  ['Violet Haze', '#100824', '#3b1475', '#5b21b6', '#8b5cf6', '#ddd6fe'],
  ['Sunset', '#240310', '#7c0a2b', '#b3123f', '#ff5e3a', '#ffb37a'],
  ['Aqua Acid', '#021c1c', '#065f5b', '#0d9488', '#2dd4bf', '#d9f99d'],
  ['Cyberpunk', '#06081f', '#1e3a8a', '#2563eb', '#ec4899', '#22d3ee'],
  ['Crimson Club', '#1a0006', '#6b0f1a', '#991b1b', '#ef4444', '#fecaca'],
  ['Ultraviolet', '#0d021f', '#4c1d95', '#7c3aed', '#d946ef', '#67e8f9'],
  ['Gold Rush', '#170d00', '#633808', '#a16207', '#eab308', '#fef08a'],
  ['Ice Mint', '#051d2e', '#0369a1', '#0284c7', '#38bdf8', '#a7f3d0'],
  ['Lava', '#140300', '#6e2208', '#c2410c', '#f97316', '#fde047'],
  ['Techno White', '#0d0d10', '#3f3f46', '#71717a', '#d4d4d8', '#ffffff'],
  ['Miami', '#121030', '#6d28d9', '#ec4899', '#f472b6', '#2dd4bf'],
  ['Disco', '#160829', '#7c3aed', '#ec4899', '#fbbf24', '#22d3ee'],
  ['Emerald', '#011c16', '#065f46', '#047857', '#10b981', '#a7f3d0'],
  ['Police', '#07091f', '#cc0018', '#ff3b00', '#0044ff', '#00a6ff'],
  ['Fire & Ice', '#080d1a', '#cc1b00', '#ff7700', '#0066ff', '#00d9ff'],
  ['Laser Mint', '#140414', '#cc0066', '#ff4da6', '#00d4aa', '#00ff9d'],
  ['Solar Storm', '#140824', '#d94800', '#ffb700', '#6200ea', '#b347ff'],
  ['Toxic Voltage', '#0c031a', '#5ec400', '#00e676', '#7c00ff', '#d500f9'],
  ['Club Ember', '#1a040c', '#be123c', '#fb7185', '#0284c7', '#38bdf8'],
  ['Berghain Strobe', '#09090b', '#71717a', '#d4d4d8', '#b91c1c', '#ffffff'],
  ['Acid 303', '#021c1c', '#0f766e', '#14b8a6', '#a3e635', '#ecfccb'],
  ['Industrial Steel', '#0f172a', '#334155', '#64748b', '#f97316', '#fbbf24'],
  ['Dark Warehouse', '#09090b', '#3b0764', '#7e22ce', '#e11d48', '#fb7185'],
  ['Cold Laser', '#08121a', '#475569', '#94a3b8', '#06b6d4', '#e2e8f0'],
  ['Sodium Concrete', '#141417', '#3f3f46', '#71717a', '#ea580c', '#fdba74'],
  ['Hardgroove', '#180412', '#b91c1c', '#f97316', '#7c3aed', '#c084fc'],
  ['Subzero Pulse', '#080e1c', '#1e3a8a', '#1d4ed8', '#93c5fd', '#ffffff'],
  ['Deep Ember', '#240300', '#5c0800', '#991b00', '#e83b00', '#ff7a33'],
  ['Campfire', '#2b0500', '#7a0e00', '#b82400', '#ff6a00', '#ffb347'],
  ['Molten Gold', '#290a00', '#8c1e00', '#cc4400', '#ff9900', '#ffe066'],
  ['Smoldering Coal', '#1a0200', '#3d0400', '#7a1200', '#c42400', '#ff5722'],
  ['Sunset Ember', '#260300', '#6b0a00', '#b32400', '#ff4d00', '#ff944d'],
  ['Amber Glow', '#290700', '#731300', '#b83200', '#ff7b00', '#ffc266'],
  ['Nocturne Streetlamp', '#070b14', '#1a2f4b', '#3b5978', '#e8872a', '#ffd7a8'],
  ['Miss You Mist', '#0a0d12', '#2e3b4e', '#52657d', '#7a94a6', '#d9e6f2'],
  ['Vamp Noir', '#090408', '#3b0a1a', '#7a122c', '#b81d3a', '#ff8c42'],
  ['Abyssal Echo', '#020b12', '#063b4d', '#0b6e78', '#12a89d', '#7ef9ff'],
  ['Submerged Moss', '#030f0c', '#0b4236', '#137a5e', '#1fd190', '#c8fff0'],
  ['Midnight Surface', '#050816', '#162c6b', '#245294', '#3a7ca5', '#d6eeff'],
];

const DEFAULT_PARAMETRIC_PALETTES = [
  { name: 'Steel', default_hue: 215, slots: { bg: { mode: 'hue', dh: 0, s: 65, l: 14 }, low: { mode: 'hue', dh: 0, s: 72, l: 34 }, low_mid: { mode: 'hue', dh: 0, s: 80, l: 48 }, high_mid: { mode: 'hue', dh: 4, s: 78, l: 68 }, high: { mode: 'hue', dh: 6, s: 48, l: 88 } } },
  { name: 'Drift', default_hue: 185, slots: { bg: { mode: 'hue', dh: -14, s: 72, l: 13 }, low: { mode: 'hue', dh: -8, s: 82, l: 34 }, low_mid: { mode: 'hue', dh: 0, s: 88, l: 48 }, high_mid: { mode: 'hue', dh: 24, s: 88, l: 64 }, high: { mode: 'hue', dh: 44, s: 82, l: 82 } } },
  { name: 'Split', default_hue: 18, slots: { bg: { mode: 'hue', dh: 0, s: 58, l: 12 }, low: { mode: 'hue', dh: 0, s: 92, l: 46 }, low_mid: { mode: 'hue', dh: 20, s: 96, l: 56 }, high_mid: { mode: 'hue', dh: 180, s: 92, l: 54 }, high: { mode: 'hue', dh: -162, s: 92, l: 72 } } },
  { name: 'Triadic', default_hue: 275, slots: { bg: { mode: 'hue', dh: 0, s: 62, l: 14 }, low: { mode: 'hue', dh: 0, s: 88, l: 46 }, low_mid: { mode: 'hue', dh: 45, s: 92, l: 56 }, high_mid: { mode: 'hue', dh: 130, s: 92, l: 62 }, high: { mode: 'hue', dh: -135, s: 90, l: 74 } } },
  { name: 'Concrete', default_hue: 25, slots: { bg: { mode: 'neutral', dh: 0, s: 0, l: 14 }, low: { mode: 'neutral', dh: 0, s: 0, l: 34 }, low_mid: { mode: 'neutral', dh: 0, s: 0, l: 52 }, high_mid: { mode: 'hue', dh: 0, s: 94, l: 56 }, high: { mode: 'hue', dh: 12, s: 86, l: 78 } } },
  { name: 'Mania White', default_hue: 275, slots: { bg: { mode: 'hue', dh: 0, s: 85, l: 28 }, low: { mode: 'neutral', dh: 0, s: 0, l: 100 }, low_mid: { mode: 'neutral', dh: 0, s: 0, l: 100 }, high_mid: { mode: 'neutral', dh: 0, s: 0, l: 100 }, high: { mode: 'neutral', dh: 0, s: 0, l: 100 } } },
  { name: 'Mania Slate', default_hue: 310, slots: { bg: { mode: 'neutral', dh: 0, s: 0, l: 62 }, low: { mode: 'hue', dh: 0, s: 96, l: 56 }, low_mid: { mode: 'hue', dh: 0, s: 96, l: 56 }, high_mid: { mode: 'hue', dh: -42, s: 96, l: 52 }, high: { mode: 'hue', dh: -42, s: 96, l: 52 } } },
  { name: 'Ember', default_hue: 16, slots: { bg: { mode: 'hue', dh: -8, s: 86, l: 13 }, low: { mode: 'hue', dh: 0, s: 94, l: 28 }, low_mid: { mode: 'hue', dh: 10, s: 96, l: 42 }, high_mid: { mode: 'hue', dh: 22, s: 98, l: 54 }, high: { mode: 'hue', dh: 34, s: 96, l: 66 } } },
];

const PALETTES = [
  ...DEFAULT_PALETTE_ROWS.map(([name, bg, low, low_mid, high_mid, high]) =>
    normalizePaletteObj({ name, kind: 'color', bg, low, low_mid, high_mid, high, builtin: true })
  ),
  ...DEFAULT_PARAMETRIC_PALETTES.map(r =>
    normalizePaletteObj({ ...r, kind: 'parametric', builtin: true })
  ),
];

let applyBgEnabled = localStorage.getItem('ledfx_apply_bg') !== '0';
function syncApplyBgButtons(){
  const mainBtn = $('#applyBgBtn');
  if(mainBtn){
    mainBtn.classList.toggle('on', applyBgEnabled);
    mainBtn.setAttribute('aria-pressed', applyBgEnabled ? 'true' : 'false');
  }
  document.querySelectorAll('[data-apply-bg]').forEach(btn => {
    btn.classList.toggle('on', applyBgEnabled);
    btn.setAttribute('aria-pressed', applyBgEnabled ? 'true' : 'false');
  });
}
function isApplyBgEnabled(){ return applyBgEnabled; }
function toggleApplyBg(){
  applyBgEnabled = !applyBgEnabled;
  try{ localStorage.setItem('ledfx_apply_bg', applyBgEnabled ? '1' : '0'); }catch(e){}
  syncApplyBgButtons();
  if(typeof window.patchLiveState === 'function'){
    window.patchLiveState({ applyBg: applyBgEnabled }).catch(()=>{});
  }
  toast(`Apply BG ${applyBgEnabled ? 'ON' : 'OFF'}`);
}
window.isApplyBgEnabled = isApplyBgEnabled;
window.toggleApplyBg = toggleApplyBg;
$('#applyBgBtn')?.addEventListener('click', toggleApplyBg);
syncApplyBgButtons();

function getPaletteGroupKey(p){
  return (p?.group && p.group.trim()) ? p.group.trim() : (p?.name || '');
}
function getPaletteGroups(kindFilter){
  const map = new Map();
  for(const p of PALETTES){
    if(kindFilter && (p.kind || 'color') !== kindFilter) continue;
    const key = getPaletteGroupKey(p);
    if(!map.has(key)) map.set(key, { key, displayName: key, kind: p.kind || 'color', items: [] });
    map.get(key).items.push(p);
  }
  const groups = [...map.values()];
  groups.forEach(g => {
    g.items.sort((a, b) => {
      const la = a.variant_label || a.name;
      const lb = b.variant_label || b.name;
      return la.localeCompare(lb, undefined, { sensitivity: 'base', numeric: true });
    });
  });
  groups.sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base', numeric: true }));
  return groups;
}
window.getPaletteGroups = getPaletteGroups;

const paramBaseHueByZone = {};
const paramHueTimers = {};
function getZoneActivePalette(zoneKey){
  const z = zoneKey || '';
  if(z) return getDeckCycle(z).pal || null;
  return curPalette || null;
}
function isZoneParametricActive(zoneKey){
  return getZoneActivePalette(zoneKey)?.kind === 'parametric';
}
function getParamBaseHue(zoneKey, fallbackHue){
  const z = zoneKey || '';
  if(z in paramBaseHueByZone) return paramBaseHueByZone[z];
  const active = getZoneActivePalette(z);
  if(active?.kind === 'parametric'){
    if(typeof active.resolved_hue === 'number') return normHue360(active.resolved_hue);
    return normHue360(active.default_hue ?? 210);
  }
  return normHue360(fallbackHue !== undefined ? fallbackHue : 210);
}
window.isZoneParametricActive = isZoneParametricActive;
window.getParamBaseHue = getParamBaseHue;

const palGroupActiveVariant = {};
function getActiveVariantForGroup(group, zoneKey){
  const zk = zoneKey || '__global__';
  const savedName = palGroupActiveVariant[zk]?.[group.key];
  if(savedName){
    const found = group.items.find(p => p.name === savedName);
    if(found) return found;
  }
  return group.items[0];
}
function rememberGroupVariant(pal, zoneKey){
  if(!pal) return;
  const zk = zoneKey || '__global__';
  const gk = getPaletteGroupKey(pal);
  if(!palGroupActiveVariant[zk]) palGroupActiveVariant[zk] = {};
  palGroupActiveVariant[zk][gk] = pal.name;
}

let palCycleSelected = null;
try{
  const savedPool = JSON.parse(localStorage.getItem('ledfx_cycle_pool') || 'null');
  if(Array.isArray(savedPool)) palCycleSelected = new Set(savedPool);
}catch(e){}
if(!palCycleSelected) palCycleSelected = new Set(getPaletteGroups().map(g => g.key));
function savePalCyclePool(){
  try{ localStorage.setItem('ledfx_cycle_pool', JSON.stringify([...palCycleSelected])); }catch(e){}
}

function isGroupInPool(group, pool){
  if(!pool) return false;
  if(pool.has(group.key)) return true;
  return group.items.some(p => pool.has(p.name));
}

function renderBandSegStyle(p, bandKey){
  const main = p[bandKey] || '#ffffff';
  const alt = p.alt?.[bandKey];
  if(alt) return `background:linear-gradient(135deg, ${main} 49%, ${alt} 51%)`;
  return `background:${main}`;
}

function renderPaletteBarsHtml(p){
  const labels = { low: 'Low', low_mid: 'Low-Mid', high_mid: 'High-Mid', high: 'High' };
  const segs = BAND_KEYS.map(k => {
    const tip = p.alt?.[k] ? `${labels[k]}: ${p[k]} / Alt: ${p.alt[k]}` : `${labels[k]}: ${p[k]}`;
    return `<span style="${renderBandSegStyle(p, k)}" title="${escHtml(tip)}"></span>`;
  }).join('');
  return `<div class="swatch-bars"><div class="strip2">${segs}</div><div class="bg-bar" style="background:${p.bg}" title="BG: ${escHtml(p.bg)}"></div></div>`;
}

function syncPaletteDisplay(){
  const mainPal = activeDeckId ? (getDeckCycle(activeDeckId).pal || null) : (curPalette || null);
  const mainGroup = mainPal ? getPaletteGroupKey(mainPal) : '';
  document.querySelectorAll('#palette .swatch, #paletteParam .swatch').forEach(el => {
    el.classList.toggle('cur', !!mainGroup && el.dataset.pgroup === mainGroup);
  });
  document.querySelectorAll('.lprev-card').forEach(card => {
    const did = card.dataset.deck;
    const deckPal = did ? (getDeckCycle(did).pal || null) : null;
    const deckGroup = deckPal ? getPaletteGroupKey(deckPal) : '';
    card.querySelectorAll('.lprev-pal .swatch, .lprev-pal-param .swatch').forEach(sw => {
      sw.classList.toggle('cur', !!deckGroup && sw.dataset.pgroup === deckGroup);
    });
  });
  if(typeof syncPaletteHueUI === 'function') syncPaletteHueUI();
}

const palOtherOpenByZone = {};
document.addEventListener('toggle', e => {
  const d = e.target;
  if(d && d.matches && d.matches('details.pal-other-details') && d.dataset.otherKey){
    palOtherOpenByZone[d.dataset.otherKey] = !!d.open;
  }
}, true);

function renderPaletteGridHtml(pool, activeName, idxAttr, zoneId, kindFilter, opts){
  const moodSet = typeof getActiveMoodPaletteSet === 'function' ? getActiveMoodPaletteSet() : null;
  const pack = typeof getActiveGenrePack === 'function' ? getActiveGenrePack() : null;
  const groups = getPaletteGroups(kindFilter);
  const activePal = activeName ? PALETTES.find(p => p.name === activeName) : null;
  const activeGroupKey = activePal ? getPaletteGroupKey(activePal) : '';
  const zKey = zoneId || (activeDeckId || '');
  const hasZoneHue = zKey in paramBaseHueByZone;
  const zoneHue = hasZoneHue ? paramBaseHueByZone[zKey] : null;
  const coreLimit = Number(opts?.coreLimit) || 0;
  const swatchHtml = g => {
    const inPool = isGroupInPool(g, pool);
    const isCur = !!activeGroupKey && g.key === activeGroupKey;
    const rawPal = isCur && activePal ? activePal : getActiveVariantForGroup(g, zKey);
    const displayPal = rawPal?.kind === 'parametric'
      ? resolveParametricPalette(rawPal, zoneHue !== null ? zoneHue : rawPal.default_hue)
      : rawPal;
    const pIdx = PALETTES.indexOf(rawPal);
    const varLines = g.items.length > 1
      ? `<div class="pal-var-lines">${g.items.map(v => `<span class="pal-var-line ${v.name===rawPal.name?'on':''}" title="${escHtml(v.variant_label || v.name)}"></span>`).join('')}</div>`
      : '';
    const tip = g.items.length > 1
      ? `${g.displayName} (${rawPal.variant_label || rawPal.name}) — click active tile to cycle variants`
      : (rawPal?.kind === 'parametric' ? `${g.displayName} — Parametric recipe (Base Hue ${displayPal.resolved_hue}°)` : g.displayName);
    return `
    <div class="swatch ${isCur?'cur':''}" data-${idxAttr}="${pIdx}" data-pgroup="${escHtml(g.key)}" data-pkind="${escHtml(rawPal?.kind || 'color')}" role="button" tabindex="0" title="${escHtml(tip)}">
      <span class="cyc-pick ${inPool?'on':''}" data-cyc="${pIdx}" data-cyc-group="${escHtml(g.key)}" title="Include in palette cycle">${inPool?'✓':''}</span>
      ${renderPaletteBarsHtml(displayPal)}
      <div class="name">${escHtml(g.displayName)}</div>
      ${varLines}
    </div>`;
  };
  if(!moodSet){
    if(coreLimit > 0 && groups.length > coreLimit){
      const coreHtml = groups.slice(0, coreLimit).map(swatchHtml).join('');
      const rest = groups.slice(coreLimit);
      const activeInRest = rest.some(g => activeGroupKey && g.key === activeGroupKey);
      const moreKey = `${zoneId || '__main__'}:${idxAttr || 'i'}:coremore`;
      const isMoreOpen = (moreKey in palOtherOpenByZone) ? !!palOtherOpenByZone[moreKey] : activeInRest;
      return coreHtml + `<details class="pal-other-details" data-other-key="${escHtml(moreKey)}"${isMoreOpen ? ' open' : ''}><summary>More (${rest.length})</summary><div class="pal-other-grid">${rest.map(swatchHtml).join('')}</div></details>`;
    }
    return groups.map(swatchHtml).join('');
  }
  const moodGroups = [];
  const otherItems = [];
  let activeInOther = false;
  for(const g of groups){
    if(moodSet.has(g.key) || g.items.some(p => moodSet.has(p.name))){
      moodGroups.push(g);
    }else{
      otherItems.push(swatchHtml(g));
      if(activeGroupKey && g.key === activeGroupKey) activeInOther = true;
    }
  }
  if(!moodGroups.length){
    return groups.map(swatchHtml).join('');
  }
  const packName = pack?.name || 'Pack';
  let moodBodyHtml = '';
  if(coreLimit > 0 && moodGroups.length > coreLimit){
    const coreGroups = moodGroups.slice(0, coreLimit);
    const extraGroups = moodGroups.slice(coreLimit);
    const activeInExtra = extraGroups.some(g => activeGroupKey && g.key === activeGroupKey);
    const moreKey = `${zoneId || '__main__'}:${idxAttr || 'i'}:packmore`;
    const isMoreOpen = (moreKey in palOtherOpenByZone) ? !!palOtherOpenByZone[moreKey] : activeInExtra;
    moodBodyHtml = coreGroups.map(swatchHtml).join('')
      + `<details class="pal-other-details" data-other-key="${escHtml(moreKey)}"${isMoreOpen ? ' open' : ''}><summary>More in ${escHtml(packName)} (${extraGroups.length})</summary><div class="pal-other-grid">${extraGroups.map(swatchHtml).join('')}</div></details>`;
  }else{
    moodBodyHtml = moodGroups.map(swatchHtml).join('');
  }
  const hdrHtml = `<div class="pal-mood-hdr"><span>${escHtml(packName)} Mood (${moodGroups.length})</span></div>`;
  const otherKey = `${zoneId || '__main__'}:${idxAttr || 'i'}:${kindFilter || 'all'}`;
  const isOtherOpen = (otherKey in palOtherOpenByZone) ? !!palOtherOpenByZone[otherKey] : activeInOther;
  const otherHtml = otherItems.length
    ? `<details class="pal-other-details" data-other-key="${escHtml(otherKey)}"${isOtherOpen ? ' open' : ''}><summary>Other (${otherItems.length})</summary><div class="pal-other-grid">${otherItems.join('')}</div></details>`
    : '';
  return hdrHtml + moodBodyHtml + otherHtml;
}
window.renderPaletteGridHtml = renderPaletteGridHtml;

function clickPaletteGroupTile(groupKey, zoneOverride){
  const group = getPaletteGroups().find(g => g.key === groupKey);
  if(!group || !group.items.length) return;
  const targetZone = zoneOverride !== undefined ? zoneOverride : (activeDeckId || '');
  const curZonePal = targetZone ? getDeckCycle(targetZone).pal : curPalette;
  const curGroup = curZonePal ? getPaletteGroupKey(curZonePal) : '';
  let nextPal;
  if(curGroup === group.key && group.items.length > 1){
    const curIdx = group.items.findIndex(p => p.name === curZonePal.name);
    nextPal = group.items[(curIdx + 1) % group.items.length];
  }else{
    nextPal = getActiveVariantForGroup(group, targetZone);
  }
  rememberGroupVariant(nextPal, targetZone);
  let palToApply = nextPal;
  if(nextPal.kind === 'parametric'){
    const liveHue = (targetZone in paramBaseHueByZone)
      ? paramBaseHueByZone[targetZone]
      : normHue360(nextPal.default_hue ?? 210);
    paramBaseHueByZone[targetZone] = liveHue;
    if(!targetZone){
      for(const id of Object.keys(layoutsCache || {})){
        if(layoutsCache[id]?.enabled !== false) paramBaseHueByZone[id] = liveHue;
      }
    }
    palToApply = resolveParametricPalette(nextPal, liveHue);
  }
  if(targetZone) getDeckCycle(targetZone).pal = palToApply;
  applyPalette(palToApply, false, zoneOverride, { userClick: true });
  renderPalettes();
  updateParametricSwatchPreviews(targetZone);
  if(typeof syncPalCycleUI === 'function') syncPalCycleUI();
  if(group.items.length > 1){
    multiPreviewKey = '';
    if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
  }
}
window.clickPaletteGroupTile = clickPaletteGroupTile;

function updateParametricSwatchPreviews(zoneKey){
  const z = zoneKey || '';
  const updateContainer = (root, hueZone) => {
    if(!root) return;
    const hasHue = hueZone in paramBaseHueByZone;
    const hVal = hasHue ? paramBaseHueByZone[hueZone] : null;
    root.querySelectorAll('.swatch[data-pkind="parametric"]').forEach(sw => {
      const idx = Number(sw.dataset.i ?? sw.dataset.pi);
      const raw = PALETTES[idx];
      if(!raw || raw.kind !== 'parametric') return;
      const resolved = resolveParametricPalette(raw, hVal !== null ? hVal : raw.default_hue);
      const spans = sw.querySelectorAll('.strip2 span');
      BAND_KEYS.forEach((k, bi) => {
        if(spans[bi]) spans[bi].style.background = resolved[k];
      });
      const bgBar = sw.querySelector('.bg-bar');
      if(bgBar) bgBar.style.background = resolved.bg;
    });
  };
  const mainZone = activeDeckId || '';
  if(!z || z === mainZone){
    updateContainer($('#paletteParam'), mainZone);
  }
  document.querySelectorAll('.lprev-card').forEach(card => {
    const did = card.dataset.deck || '';
    if(!z || z === did){
      updateContainer(card.querySelector('.lprev-pal-param'), did);
    }
  });
}
window.updateParametricSwatchPreviews = updateParametricSwatchPreviews;

function extractLivePaletteForZone(zoneId){
  const ids = typeof targets === 'function' ? targets(zoneId || undefined) : Object.keys(virtualsCache || {});
  const activeIds = ids.filter(id => virtualsCache[id]?.active && virtualsCache[id]?.effect?.type);
  const runIds = activeIds.length ? activeIds : ids.filter(id => virtualsCache[id]?.effect?.type);
  const hexRe = /^#[0-9a-f]{6}$/i;
  const cols = [];
  let bgHex = null;
  const pushHex = c => {
    if(typeof c !== 'string') return;
    const norm = c.trim().toLowerCase();
    if(hexRe.test(norm) && !cols.includes(norm)) cols.push(norm);
  };
  const bgKeys = ['base_color', 'ember_color', 'background_color'];
  const keyOrder = [
    'color_lows','lows_color','color_low','low_band','edge_color','sub_color','wave_color',
    'tide_color','ripple_color','halo_color','filament_color','tube_color','tube_alt_color','element_2_color','color_mids','mids_color','color_mid','color_high_mid','mid_band','flash_alt_color',
    'flash_2_color','halo_mid_color','ripple_alt_color','snare_color','hat_color','spark_color','spark_2_color',
    'flash_color','accent_color','bloom_color','shimmer_color','color_high','high_color','high_band','color_peak','peak_color','color_max','center_color','kick_color','color'
  ];
  const bandSlots = {};
  const altSlots = {};
  const normHex = v => (typeof v === 'string' && hexRe.test(v.trim())) ? v.trim().toLowerCase() : null;
  for(const id of runIds){
    const effType = virtualsCache[id]?.effect?.type || '';
    const cfg = virtualsCache[id]?.effect?.config || {};
    if(!bgHex){
      for(const bk of bgKeys){
        const h = normHex(cfg[bk]);
        if(h){ bgHex = h; break; }
      }
    }
    if(effType === 'tube_fluorescent'){
      const setSlot = (trig, hex) => {
        if(!hex) return;
        const slot = bandSlotForTrigger(trig);
        if(!bandSlots[slot]) bandSlots[slot] = hex;
        pushHex(hex);
      };
      if((cfg.base_wave_mode || 'plasma_wave') !== 'flat'){
        const wb = cfg.wave_band || 'bass';
        setSlot(wb === 'none' ? 'low' : wb, normHex(cfg.wave_color));
      }
      const t1 = cfg.trigger_source || 'highs';
      setSlot(t1, normHex(cfg.tube_color));
      if(cfg.alt_tube_color){
        const altHex = normHex(cfg.tube_alt_color);
        const s1 = bandSlotForTrigger(t1);
        if(altHex && !altSlots[s1]) altSlots[s1] = altHex;
      }
      if(cfg.element_2_enabled !== false){
        const t2Raw = cfg.element_2_trigger || 'beat';
        const t2 = t2Raw === 'continuous' ? 'high_mids' : t2Raw;
        setSlot(t2, normHex(cfg.element_2_color));
      }
      if(cols.length >= 2) break;
      continue;
    }
    if(effType === 'scan_multi'){
      const setSlot = (slot, hex) => {
        if(!hex) return;
        if(!bandSlots[slot]) bandSlots[slot] = hex;
        pushHex(hex);
      };
      if(cfg.enable_low !== false) setSlot('low', normHex(cfg.color_low));
      if(cfg.enable_mid !== false) setSlot('low_mid', normHex(cfg.color_mid));
      if(cfg.enable_high_mid) setSlot('high_mid', normHex(cfg.color_high_mid));
      if(cfg.enable_high !== false) setSlot('high', normHex(cfg.color_high));
      if(cols.length >= 2) break;
      continue;
    }
    if(effType === 'tube_monolith_shadow'){
      const setSlot = (trig, hex) => {
        if(!hex) return;
        const slot = bandSlotForTrigger(trig);
        if(!bandSlots[slot]) bandSlots[slot] = hex;
        pushHex(hex);
      };
      const sh = normHex(cfg.shadow_color);
      if(sh && sh !== '#000000') setSlot(cfg.carve_trigger || 'lows', sh);
      if(cfg.spark_enabled !== false) setSlot(cfg.spark_trigger || 'highs', normHex(cfg.accent_color));
      if(cfg.spark_2_enabled) setSlot(cfg.spark_2_trigger || 'high_mids', normHex(cfg.spark_2_color));
      if(cols.length >= 2) break;
      continue;
    }
    if(effType === 'tube_interference'){
      const setSlot = (slot, hex) => {
        if(!hex) return;
        if(!bandSlots[slot]) bandSlots[slot] = hex;
        pushHex(hex);
      };
      setSlot('low', normHex(cfg.wave_a_color));
      setSlot('low_mid', normHex(cfg.pulse_color));
      setSlot('high_mid', normHex(cfg.wave_b_color));
      setSlot('high', normHex(cfg.grain_color));
      if(cols.length >= 2) break;
      continue;
    }
    for(const k of keyOrder){
      if(k in cfg) pushHex(cfg[k]);
      if(cols.length >= 4) break;
    }
    if(cols.length < 2 && typeof cfg.gradient === 'string' && typeof parseGradientStops === 'function'){
      const stops = parseGradientStops(cfg.gradient);
      if(stops.length >= 2){
        const idxs = stops.length <= 4
          ? stops.map((_, i) => i)
          : [0, Math.floor((stops.length - 1) / 3), Math.floor((stops.length - 1) * 2 / 3), stops.length - 1];
        for(const idx of idxs) pushHex(stops[idx]?.color);
      }
    }
    if(cols.length >= 2) break;
  }
  if(!cols.length && !bgHex) return null;
  const c0 = bandSlots.low || cols[0] || bgHex || '#c2410c';
  const c1 = bandSlots.low_mid || cols[1] || c0;
  const c2 = bandSlots.high_mid || cols[2] || c1;
  const c3 = bandSlots.high || cols[3] || c2;
  return normalizePaletteObj({ name: 'Live Colors', bg: bgHex || '#090b10', low: c0, low_mid: c1, high_mid: c2, high: c3, alt: altSlots });
}
window.extractLivePaletteForZone = extractLivePaletteForZone;

const MAIN_PAL_TAB_KEY = 'ledfx_main_pal_tab_v1';
let mainPalTab = localStorage.getItem(MAIN_PAL_TAB_KEY) || 'core';
function syncMainPalTabUI(){
  const colorGroups = getPaletteGroups('color');
  const paramGroups = getPaletteGroups('parametric');
  const moodSet = typeof getActiveMoodPaletteSet === 'function' ? getActiveMoodPaletteSet() : null;
  const moodCount = moodSet
    ? colorGroups.filter(g => moodSet.has(g.key) || g.items.some(p => moodSet.has(p.name))).length
    : colorGroups.length;
  const coreCount = Math.min(8, moodCount || colorGroups.length);
  document.querySelectorAll('#mainPalTabSeg button[data-pal-tab]').forEach(b => {
    const t = b.dataset.palTab;
    const isOn = t === mainPalTab;
    b.classList.toggle('on', isOn);
    b.setAttribute('aria-selected', String(isOn));
    if(t === 'core') b.textContent = `Core (${coreCount})`;
    else if(t === 'parametric') b.textContent = `Parametric (${paramGroups.length})`;
    else if(t === 'all') b.textContent = `All Color (${colorGroups.length})`;
  });
  const cPane = $('#mainPalColorPane');
  const pPane = $('#mainPalParamPane');
  if(cPane) cPane.hidden = mainPalTab === 'parametric';
  if(pPane) pPane.hidden = mainPalTab !== 'parametric';
}
$('#mainPalTabSeg')?.addEventListener('click', e => {
  const b = e.target.closest('button[data-pal-tab]');
  if(!b) return;
  mainPalTab = b.dataset.palTab || 'core';
  try{ localStorage.setItem(MAIN_PAL_TAB_KEY, mainPalTab); }catch(_){}
  renderPalettes();
});
window.setMainPalTab = function(tab){
  if(!['core', 'parametric', 'all'].includes(tab)) return;
  mainPalTab = tab;
  try{ localStorage.setItem(MAIN_PAL_TAB_KEY, mainPalTab); }catch(_){}
  renderPalettes();
};

function renderPalettes(){
  const dc = activeDeckId ? getDeckCycle(activeDeckId) : null;
  const activeName = dc ? (dc.pal?.name || '') : (curPalette?.name || '');
  const pool = dc ? dc.pool : palCycleSelected;
  const colorBox = $('#palette');
  const paramBox = $('#paletteParam');
  const coreOpts = mainPalTab === 'core' ? { coreLimit: 8 } : undefined;
  if(colorBox) colorBox.innerHTML = renderPaletteGridHtml(pool, activeName, 'i', activeDeckId || '', 'color', coreOpts);
  if(paramBox) paramBox.innerHTML = renderPaletteGridHtml(pool, activeName, 'i', activeDeckId || '', 'parametric');
  syncMainPalTabUI();
  document.querySelectorAll('#palette .swatch, #paletteParam .swatch').forEach(el=>el.addEventListener('click', e => {
    if(e.target.closest('.cyc-pick')) return;
    const gk = el.dataset.pgroup;
    if(gk) clickPaletteGroupTile(gk, undefined);
  }));
  document.querySelectorAll('#palette .cyc-pick, #paletteParam .cyc-pick').forEach(el=>el.addEventListener('click', e => {
    e.stopPropagation();
    const gk = el.dataset.cycGroup;
    if(!gk) return;
    const targetPool = activeDeckId ? getDeckCycle(activeDeckId).pool : palCycleSelected;
    const grp = getPaletteGroups().find(g => g.key === gk);
    if(grp ? isGroupInPool(grp, targetPool) : targetPool.has(gk)){
      targetPool.delete(gk);
      if(grp){
        for(const item of grp.items) targetPool.delete(item.name);
      }
    }else{
      targetPool.add(gk);
    }
    if(activeDeckId) multiPreviewKey = '';
    else savePalCyclePool();
    renderPalettes();
    if(typeof syncPalCycleUI === 'function') syncPalCycleUI();
    if(typeof pushPaletteCyclerToServer === 'function') pushPaletteCyclerToServer(activeDeckId || '');
  }));
}
function toGradientString(colors){
  const list = Array.isArray(colors) && colors.length ? colors : ['#ffffff'];
  const n = list.length;
  const stops = list.map((c, i) => {
    const s = String(c ?? '').trim();
    let r = 255, g = 255, b = 255;
    let m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(s);
    if(m){
      r = parseInt(m[1].slice(0, 2), 16);
      g = parseInt(m[1].slice(2, 4), 16);
      b = parseInt(m[1].slice(4, 6), 16);
    }else if((m = /^#([0-9a-f]{3})$/i.exec(s))){
      r = parseInt(m[1][0] + m[1][0], 16);
      g = parseInt(m[1][1] + m[1][1], 16);
      b = parseInt(m[1][2] + m[1][2], 16);
    }else if((m = /^rgba?\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)(?:\s*,\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+))?\s*\)$/i.exec(s))){
      r = Math.max(0, Math.min(255, Math.round(Number(m[1]))));
      g = Math.max(0, Math.min(255, Math.round(Number(m[2]))));
      b = Math.max(0, Math.min(255, Math.round(Number(m[3]))));
    }
    const pct = n === 1 ? 0 : (i / (n - 1) * 100).toFixed(2);
    return `rgb(${r}, ${g}, ${b}) ${pct}%`;
  }).join(', ');
  return `linear-gradient(90deg, ${stops})`;
}

function bandSlotForTrigger(trigger){
  const t = String(trigger || '').toLowerCase().trim();
  if(t === 'bass' || t === 'lows' || t === 'low') return 'low';
  if(t === 'beat' || t === 'low_mids' || t === 'low_mid') return 'low_mid';
  if(t === 'high_mids' || t === 'high_mid' || t === 'mids' || t === 'mid') return 'high_mid';
  if(t === 'highs' || t === 'high' || t === 'any_onset') return 'high';
  return 'low_mid';
}
function mapBandSlot(slot, roleMap){
  if(roleMap === 'reverse' || roleMap === 'accent'){
    if(slot === 'low') return 'high';
    if(slot === 'low_mid') return 'high_mid';
    if(slot === 'high_mid') return 'low_mid';
    if(slot === 'high') return 'low';
  }
  return slot;
}
function pickBandColor(pal, trigger, roleMap){
  const slot = mapBandSlot(bandSlotForTrigger(trigger), roleMap);
  return pal[slot] || pal.low_mid;
}
function pickAltColor(pal, trigger, roleMap){
  const slot = mapBandSlot(bandSlotForTrigger(trigger), roleMap);
  if(pal.alt?.[slot]) return pal.alt[slot];
  const autoSlot = AUTO_ALT_MAP[slot] || 'high';
  return pal[autoSlot] || pal.high;
}

const BASE_COLOR_TUBE_EFFECTS = new Set([
  'tube_beat_flash', 'tube_tide', 'tube_echo', 'tube_halo',
  'tube_fluorescent', 'tube_amp_glow', 'tube_reese_swell',
  'tube_break_relay', 'tube_band_play', 'tube_twinkle', 'tube_interference',
]);
const NO_BG_EFFECTS = new Set([
  'tube_monolith_shadow', 'singleColor', 'filter',
]);

function buildColorPatch(effType, effConfig, colors, opts){
  const pal = normalizePaletteObj(
    (opts && (opts.low || opts.bg || opts.colors)) ? opts : { colors }
  );
  if(!pal) return {};
  const props = { ...(effConfig || {}), ...(effectsSchema[effType]?.schema?.properties || {}) };
  const has = k => Object.prototype.hasOwnProperty.call(props, k);
  const roleMap = opts?.role_map || opts?.roleMap || pal.role_map || 'normal';
  const applyBg = opts?.applyBg !== undefined ? !!opts.applyBg : applyBgEnabled;

  const cBg = pal.bg;
  const cLow = pickBandColor(pal, 'low', roleMap);
  const cLowMid = pickBandColor(pal, 'low_mid', roleMap);
  const cHighMid = pickBandColor(pal, 'high_mid', roleMap);
  const cHigh = pickBandColor(pal, 'high', roleMap);

  const bandColors = roleMap === 'reverse' || roleMap === 'accent'
    ? [pal.high, pal.high_mid, pal.low_mid, pal.low]
    : [pal.low, pal.low_mid, pal.high_mid, pal.high];
  const grad = toGradientString(bandColors);
  const patch = {};

  if(has('gradient')) patch.gradient = grad;
  if(has('use_gradient')) patch.use_gradient = true;
  if(has('power_gradient') && !Array.isArray(props.power_gradient?.enum)) patch.power_gradient = grad;
  if(opts?.roll !== undefined && opts.roll >= 0 && has('gradient_roll')) patch.gradient_roll = Number(opts.roll);

  // Background color: only for effects without their own base_color/ember_color (avoid double-adding in Effect.get_pixels),
  // and for gradient effects only when background_brightness > 10% (> 0.1)
  if(applyBg && has('background_color') && !BASE_COLOR_TUBE_EFFECTS.has(effType) && !NO_BG_EFFECTS.has(effType)){
    const isGradEff = has('gradient') || (has('power_gradient') && !Array.isArray(props.power_gradient?.enum));
    const bgBri = Number(effConfig?.background_brightness ?? props.background_brightness?.default ?? 1);
    if(!isGradEff || bgBri > 0.1){
      patch.background_color = cBg;
    }
  }

  // Generic / classic effect color fields
  if(has('color_lows')) patch.color_lows = cLow;
  if(has('color_mids')) patch.color_mids = cHighMid;
  if(has('color_high')) patch.color_high = cHigh;
  if(has('lows_color')) patch.lows_color = cLow;
  if(has('mids_color')) patch.mids_color = cHighMid;
  if(has('high_color')) patch.high_color = cHigh;
  if(has('color_low')) patch.color_low = cLow;
  if(has('color_high_mid')){
    if(has('color_mid')) patch.color_mid = cLowMid;
    patch.color_high_mid = cHighMid;
  }else if(has('color_mid')){
    patch.color_mid = cHighMid;
  }
  if(has('color_min')) patch.color_min = cLow;
  if(has('color_max')) patch.color_max = cHigh;
  if(has('color_peak')) patch.color_peak = cHigh;
  if(has('peak_color')) patch.peak_color = cHigh;
  if(has('sparks_color')) patch.sparks_color = cHigh;
  if(has('sparkle_color')) patch.sparkle_color = cHigh;
  if(has('low_band')) patch.low_band = cLow;
  if(has('mid_band')) patch.mid_band = cHighMid;
  if(has('high_band')) patch.high_band = cHigh;
  if(has('color_beat')) patch.color_beat = cLowMid;
  if(has('color_bar')) patch.color_bar = pickAltColor(pal, 'beat', roleMap);
  if(has('center_color')) patch.center_color = cHigh;
  if(has('edge_color')) patch.edge_color = cLow;
  if(has('color_scan')) patch.color_scan = cLowMid;
  if(has('strobe_color')) patch.strobe_color = cHigh;
  if(has('pixel_color')) patch.pixel_color = cHigh;
  if(has('hit_color')) patch.hit_color = cHigh;
  if(has('text_color')) patch.text_color = cHigh;
  if(has('color')) patch.color = cLowMid;
  if(has('flash_color')) patch.flash_color = cHigh;

  // Trigger-driven tube effect mappings
  if(effType === 'tube_beat_flash'){
    const t1 = effConfig?.trigger_source || 'beat';
    const t2 = effConfig?.flash_2_trigger || 'highs';
    if(applyBg) patch.base_color = cBg;
    patch.flash_color = pickBandColor(pal, t1, roleMap);
    patch.flash_alt_color = pickAltColor(pal, t1, roleMap);
    patch.flash_2_color = pickBandColor(pal, t2, roleMap);
  }else if(effType === 'tube_tide'){
    const tb = effConfig?.audio_band || 'lows';
    const ab = effConfig?.accent_band || 'highs';
    if(applyBg) patch.base_color = cBg;
    patch.tide_color = pickBandColor(pal, tb, roleMap);
    patch.accent_color = pickBandColor(pal, ab, roleMap);
  }else if(effType === 'tube_echo'){
    const rt = effConfig?.ripple_trigger || 'beat';
    const bt = effConfig?.bloom_trigger || 'highs';
    if(applyBg) patch.base_color = cBg;
    patch.ripple_color = pickBandColor(pal, rt, roleMap);
    patch.ripple_alt_color = pickAltColor(pal, rt, roleMap);
    patch.bloom_color = pickBandColor(pal, bt, roleMap);
  }else if(effType === 'tube_halo'){
    const hb = effConfig?.halo_band || 'lows';
    const cb = effConfig?.curtain_band || 'high_mids';
    const sb = effConfig?.shimmer_band || 'highs';
    if(applyBg) patch.base_color = cBg;
    patch.halo_color = pickBandColor(pal, hb, roleMap);
    patch.halo_mid_color = pickBandColor(pal, cb, roleMap);
    patch.shimmer_color = pickBandColor(pal, sb, roleMap);
  }else if(effType === 'tube_fluorescent'){
    const wb = effConfig?.wave_band || 'bass';
    const t1 = effConfig?.trigger_source || 'highs';
    const t2Raw = effConfig?.element_2_trigger || 'beat';
    const t2 = t2Raw === 'continuous' ? 'high_mids' : t2Raw;
    if(applyBg) patch.base_color = cBg;
    patch.wave_color = pickBandColor(pal, wb === 'none' ? 'low' : wb, roleMap);
    patch.tube_color = pickBandColor(pal, t1, roleMap);
    if(effConfig?.alt_tube_color) patch.tube_alt_color = pickAltColor(pal, t1, roleMap);
    if(effConfig?.element_2_enabled !== false){
      const sameSlot = bandSlotForTrigger(t2) === bandSlotForTrigger(t1);
      patch.element_2_color = sameSlot ? pickAltColor(pal, t2, roleMap) : pickBandColor(pal, t2, roleMap);
    }
  }else if(effType === 'tube_amp_glow'){
    const db = effConfig?.drive_band || 'low_mids';
    if(applyBg) patch.ember_color = cBg;
    patch.filament_color = pickBandColor(pal, db, roleMap);
    patch.bloom_color = cHighMid;
    patch.spark_color = cHigh;
  }else if(effType === 'tube_reese_swell'){
    if(applyBg) patch.base_color = cBg;
    patch.sub_color = cLow;
    patch.reese_color = cHighMid;
  }else if(effType === 'tube_break_relay'){
    if(applyBg) patch.base_color = cBg;
    patch.kick_color = cLowMid;
    patch.snare_color = cHighMid;
    patch.hat_color = cHigh;
  }else if(effType === 'tube_band_play'){
    const band = effConfig?.band || 'lows';
    if(applyBg) patch.base_color = cBg;
    patch.color = pickBandColor(pal, band, roleMap);
  }else if(effType === 'tube_twinkle'){
    if(applyBg) patch.base_color = cBg;
    patch.ring_color = cLowMid;
    patch.ring_alt_color = cHighMid;
    patch.twinkle_color = cHigh;
    patch.twinkle_alt_color = pickAltColor(pal, 'high', roleMap);
  }else if(effType === 'tube_monolith_shadow'){
    if(applyBg) patch.base_color = cBg;
    patch.accent_color = pickBandColor(pal, effConfig?.spark_trigger || 'highs', roleMap);
    if(effConfig?.spark_2_enabled){
      patch.spark_2_color = pickBandColor(pal, effConfig?.spark_2_trigger || 'high_mids', roleMap);
    }
    if(effConfig?.shadow_color && String(effConfig.shadow_color).toLowerCase() !== '#000000'){
      patch.shadow_color = pickBandColor(pal, effConfig?.carve_trigger || 'lows', roleMap);
    }
  }else if(effType === 'tube_interference'){
    if(applyBg) patch.base_color = cBg;
    patch.wave_a_color = cLow;
    patch.wave_b_color = cHighMid;
    patch.pulse_color = cLowMid;
    patch.grain_color = cHigh;
  }

  // Per-scene / per-virtual palette_slots overrides (bg, low, low_mid, high_mid, high, fixed)
  const slotOverrides = (!opts?.ignoreSlotOverrides && effConfig?.palette_slots && typeof effConfig.palette_slots === 'object')
    ? effConfig.palette_slots
    : null;
  if(slotOverrides){
    for(const [colorKey, rawSlot] of Object.entries(slotOverrides)){
      if(!has(colorKey)) continue;
      const slot = String(rawSlot || '').toLowerCase().trim();
      if(!slot || slot === 'auto') continue;
      if(slot === 'fixed' || slot === 'locked'){
        delete patch[colorKey];
      }else if(slot === 'bg'){
        if(applyBg) patch[colorKey] = cBg;
        else delete patch[colorKey];
      }else if(slot === 'low' || slot === 'low_mid' || slot === 'high_mid' || slot === 'high'){
        patch[colorKey] = pickBandColor(pal, slot, roleMap);
      }
    }
  }
  return patch;
}

const PALETTE_SLOT_LABELS = {
  bg: 'BG',
  low: 'Low',
  low_mid: 'Low-Mid',
  high_mid: 'High-Mid',
  high: 'High',
  low_alt: 'Low Alt',
  low_mid_alt: 'Low-Mid Alt',
  high_mid_alt: 'High-Mid Alt',
  high_alt: 'High Alt',
};
const SENTINEL_PALETTE_SLOTS = {
  '#010101': 'bg',
  '#020202': 'low',
  '#030303': 'low_mid',
  '#040404': 'high_mid',
  '#050505': 'high',
  '#121212': 'low_alt',
  '#131313': 'low_mid_alt',
  '#141414': 'high_mid_alt',
  '#151515': 'high_alt',
};
function resolveAutoPaletteSlotMap(effType, effConfig){
  const sentinelPal = {
    bg: '#010101',
    low: '#020202',
    low_mid: '#030303',
    high_mid: '#040404',
    high: '#050505',
    alt: {
      low: '#121212',
      low_mid: '#131313',
      high_mid: '#141414',
      high: '#151515',
    },
  };
  const patch = buildColorPatch(effType, effConfig || {}, null, {
    ...sentinelPal,
    applyBg: true,
    ignoreSlotOverrides: true,
  });
  const out = {};
  for(const [k, v] of Object.entries(patch)){
    if(typeof v !== 'string') continue;
    const slot = SENTINEL_PALETTE_SLOTS[v.toLowerCase()];
    if(slot) out[k] = slot;
  }
  return out;
}
function formatAutoPaletteSlotLabel(slotKey){
  const lbl = slotKey && PALETTE_SLOT_LABELS[slotKey];
  return lbl ? `Auto (${lbl})` : 'Auto (None)';
}

const paletteApplyTokens = {};
const paletteHueShiftByZone = {};
const paletteHueBaseByZone = {};
const paletteHueTimers = {};

function getPaletteHueShift(zoneKey){
  return Number(paletteHueShiftByZone[zoneKey || ''] || 0);
}

// shiftHexHue() is provided by color-utils.js

function shiftPaletteByHue(pal, deg){
  if(!pal || !deg) return pal;
  const shiftStr = s => typeof s === 'string' ? s.replace(/#[0-9a-f]{6}/gi, m => shiftHexHue(m, deg)) : s;
  const out = { ...pal };
  for(const k of ['bg', 'low', 'low_mid', 'high_mid', 'high']){
    if(typeof pal[k] === 'string') out[k] = shiftHexHue(pal[k], deg);
  }
  if(Array.isArray(pal.colors)){
    out.colors = pal.colors.map(c => shiftHexHue(c, deg));
  }
  if(pal.alt && typeof pal.alt === 'object'){
    const altOut = {};
    for(const [ak, av] of Object.entries(pal.alt)){
      altOut[ak] = shiftHexHue(av, deg);
    }
    out.alt = altOut;
  }
  if(typeof pal.grad === 'string') out.grad = shiftStr(pal.grad);
  return out;
}

function formatHueDeg(deg){
  const n = Math.round(Number(deg) || 0);
  return n > 0 ? `+${n}°` : `${n}°`;
}

function getZoneBasePaletteForHue(z){
  const dc = z ? getDeckCycle(z) : null;
  if(paletteHueBaseByZone[z]) return paletteHueBaseByZone[z];
  if(dc && dc.pal) return dc.pal;
  if(!z && curPalette) return curPalette;
  if(typeof extractLivePaletteForZone === 'function'){
    const live = extractLivePaletteForZone(z);
    if(live) return live;
  }
  return curPalette || PALETTES[0] || null;
}

function buildPaletteHueTrackGradient(pal){
  const candidates = [];
  if(pal){
    for(const k of ['low_mid', 'low', 'high_mid', 'high', 'bg']){
      if(typeof pal[k] === 'string' && /^#[0-9a-f]{6}$/i.test(pal[k].trim())) candidates.push(pal[k].trim());
    }
    if(Array.isArray(pal.colors)){
      for(const c of pal.colors){
        if(typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c.trim())) candidates.push(c.trim());
      }
    }
  }
  let anchor = null;
  let bestSat = 0;
  for(const hex of candidates){
    const [h, s, l] = hexToHsl(hex);
    if(s >= 12){ anchor = [h, s, l]; break; }
    if(s > bestSat){ bestSat = s; anchor = [h, s, l]; }
  }
  if(!anchor || anchor[1] < 2){
    return 'linear-gradient(90deg, #4b515e, #8d95a6, #4b515e)';
  }
  const h0 = anchor[0];
  const sPct = Math.round(Math.max(45, Math.min(80, anchor[1])));
  const lPct = Math.round(Math.max(42, Math.min(56, anchor[2])));
  const stops = [-180, -120, -60, 0, 60, 120, 180].map(off => {
    const hh = ((h0 + off) % 360 + 360) % 360;
    return `hsl(${Math.round(hh)}, ${sPct}%, ${lPct}%)`;
  });
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

function resetPaletteHueState(zoneKey){
  const z = zoneKey || '';
  clearTimeout(paletteHueTimers[z]);
  delete paletteHueTimers[z];
  clearTimeout(paramHueTimers[z]);
  delete paramHueTimers[z];
  paletteHueShiftByZone[z] = 0;
  delete paletteHueBaseByZone[z];
}

function syncPaletteHueUI(){
  const trackGrad = buildParametricHueTrackGradient();
  const applyBar = (bar, sl, val, rst, zoneKey) => {
    const active = getZoneActivePalette(zoneKey);
    const isParam = active?.kind === 'parametric';
    const defHue = normHue360(active?.default_hue ?? 210);
    const liveHue = isParam ? getParamBaseHue(zoneKey, defHue) : defHue;
    if(bar) bar.classList.toggle('is-disabled', !isParam);
    if(sl){
      sl.disabled = !isParam;
      sl.style.background = trackGrad;
      if(Number(sl.value) !== liveHue) sl.value = String(liveHue);
    }
    if(val){
      val.textContent = isParam ? `${liveHue}°` : '—';
      val.classList.toggle('is-shifted', isParam);
    }
    if(rst) rst.disabled = !isParam || liveHue === defHue;
  };
  const mainZone = activeDeckId || (typeof mainTargetZone === 'string' ? mainTargetZone : '') || '';
  applyBar($('#palHueBar'), $('#palHueSlider'), $('#palHueVal'), $('#palHueReset'), mainZone);
  document.querySelectorAll('[data-pal-hue-bar]').forEach(bar => {
    const z = bar.dataset.palHueBar || '';
    applyBar(
      bar,
      bar.querySelector('[data-pal-hue-slider]'),
      bar.querySelector('[data-pal-hue-val]'),
      bar.querySelector('[data-pal-hue-reset]'),
      z
    );
  });
  if(typeof syncAllHitBurstPickers === 'function'){
    try{ syncAllHitBurstPickers(); }catch(_){}
  }else if(typeof resolveBurstColor === 'function'){
    try{
      const updGrp = (container, zoneKey) => {
        if(!container) return;
        const hex = resolveBurstColor(zoneKey);
        container.querySelectorAll('.hit-burst').forEach(b => b.style.setProperty('--hit-tint', hex));
        container.querySelectorAll('[data-hit-burst-color]').forEach(btn => {
          btn.dataset.color = hex;
          btn.style.background = hex;
        });
      };
      updGrp($('#masterHitsBar'), '__master__');
      updGrp($('#hits'), activeDeckId || '__default__');
      document.querySelectorAll('.lprev-card[data-deck]').forEach(card => {
        updGrp(card.querySelector('.lprev-hits'), card.dataset.deck || '');
      });
    }catch(_){}
  }
}

function applyLivePaletteHueShift(zoneOverride, deg, immediate){
  if(guardLock()){ syncPaletteHueUI(); return; }
  const z = zoneOverride !== undefined ? zoneOverride : (activeDeckId || (typeof mainTargetZone === 'string' ? mainTargetZone : '') || '');
  const active = getZoneActivePalette(z);
  if(!active || active.kind !== 'parametric'){
    syncPaletteHueUI();
    return;
  }
  const nextHue = (deg === null || deg === undefined)
    ? normHue360(active.default_hue ?? 210)
    : normHue360(deg);
  paramBaseHueByZone[z] = nextHue;
  if(!z){
    for(const id of Object.keys(layoutsCache || {})){
      if(layoutsCache[id]?.enabled !== false) paramBaseHueByZone[id] = nextHue;
    }
  }
  syncPaletteHueUI();
  updateParametricSwatchPreviews(z);
  const run = () => {
    const resolved = resolveParametricPalette(active, nextHue);
    applyPalette(resolved, true, z, { fromParamHue: true });
  };
  clearTimeout(paramHueTimers[z]);
  if(immediate) run();
  else paramHueTimers[z] = setTimeout(run, 70);
}

async function applyPalette(p, quiet, zoneOverride, opts){
  if(!quiet && guardLock()) return;
  if(quiet && S.lock) return;
  const targetZone = zoneOverride !== undefined ? zoneOverride : (activeDeckId || (typeof mainTargetZone === 'string' ? mainTargetZone : '') || '');
  const tokKey = targetZone || '__global__';
  const tok = (paletteApplyTokens[tokKey] = (paletteApplyTokens[tokKey] || 0) + 1);
  if(p?.kind === 'parametric' && !opts?.fromParamHue){
    const h = typeof p.resolved_hue === 'number'
      ? normHue360(p.resolved_hue)
      : getParamBaseHue(targetZone, p.default_hue);
    paramBaseHueByZone[targetZone] = h;
    if(typeof p.resolved_hue !== 'number'){
      p = resolveParametricPalette(p, h);
    }
  }
  if(!opts?.fromHueShift && !opts?.fromParamHue){
    clearTimeout(paramHueTimers[targetZone]);
    delete paramHueTimers[targetZone];
    clearTimeout(paletteHueTimers[targetZone]);
    delete paletteHueTimers[targetZone];
    paletteHueShiftByZone[targetZone] = 0;
    paletteHueBaseByZone[targetZone] = p;
  }
  if(targetZone){
    getDeckCycle(targetZone).pal = p;
  }else{
    for(const [id, lp] of Object.entries(layoutsCache || {})){
      if(lp?.enabled !== false) getDeckCycle(id).pal = p;
    }
  }
  if(!targetZone || targetZone === activeDeckId){
    curPalette=p;
    if($('#stPal')) $('#stPal').textContent=p.name;
  }
  syncPaletteDisplay();
  if(!opts?.fromParamHue && typeof syncPalCycleUI === 'function') syncPalCycleUI();
  if(!quiet && p?.name){
    const pn = p.name.toLowerCase();
    if(opts?.userClick && Math.random() < 0.2){
      if(pn === 'police' && typeof window.triggerPoliceFlash === 'function') window.triggerPoliceFlash(2600);
      else if(pn === 'acid 303') (window.eggToast || toast)('TB-303 resonance: 100% 🎛️', 2600);
    }
    if(typeof window.setPaletteWeather === 'function'){
      const enabledDecks = Object.entries(layoutsCache || {})
        .filter(([, lp]) => lp?.enabled !== false)
        .map(([id]) => id);
      const names = enabledDecks.length
        ? enabledDecks.map(id => (getDeckCycle(id)?.pal?.name || '').toLowerCase()).filter(Boolean)
        : [pn];
      const allKnown = !enabledDecks.length || names.length === enabledDecks.length;
      const rules = [
        ['ice', /\b(ice|cold|frost|arctic|winter|glacier|snow|mint)\b/],
        ['lava', /\b(fire|lava|ember|inferno|coal|flame|campfire)\b/],
        ['rainbow', /\b(rainbow|disco|pride|spectrum|cyberpunk|miami|vapor|synth|retrowave|sunset)\b/],
        ['forest', /\b(forest|emerald|moss|jungle)\b/],
        ['ocean', /\b(ocean|sea|aqua|tide|coral|teal|lagoon)\b/],
        ['acid', /\b(acid|toxic|voltage|slime|radioactive)\b/],
        ['vamp', /\b(vamp|noir|crimson|blood|goth)\b/],
      ];
      const matched = (allKnown && names.length) ? rules.find(([, rx]) => names.every(n => rx.test(n))) : null;
      window.setPaletteWeather(matched ? matched[0] : '');
    }
  }
  // Non-destructive backend palette application (zero virtuals.json writes, zero restarts_effect flicker!)
  const isKnownServerPalette = !opts?.forceDirect && !!(p?.name && PALETTES.some(x => x.name === p.name));
  if(isKnownServerPalette && typeof window.runLiveAction === 'function'){
    try{
      const payload = {
        palette_name: p.name,
        zone_id: targetZone || undefined,
      };
      if(p.kind === 'parametric'){
        payload.base_hue = typeof p.resolved_hue === 'number'
          ? normHue360(p.resolved_hue)
          : getParamBaseHue(targetZone, p.default_hue);
      }
      await window.runLiveAction('set_palette', payload);
      if(!quiet) toast(`Palette: ${p.name}`);
      return;
    }catch(_liveErr){
      // Fall through to legacy per-virtual path if server unavailable
    }
  }
  // For ad-hoc palettes (Full Color / unsaved Palette Lab edits), clear any active server palette
  // first so LivePerformanceManager's composer does not immediately overwrite the direct color patch.
  if(typeof window.runLiveAction === 'function'){
    try{
      await window.runLiveAction('clear_palette', { zone_id: targetZone || undefined });
    }catch(_){}
  }
  if(!quiet){
    try{
      const vData = await api('/virtuals');
      if(vData?.virtuals || vData) virtualsCache = vData.virtuals || vData || virtualsCache;
    }catch(_e){}
    if(paletteApplyTokens[tokKey] !== tok) return;
  }
  let ok=0, skip=0;
  const targetIds = targets(zoneOverride).filter(id => virtualsCache[id]?.effect?.type);
  const activeIds = targetIds.filter(id => virtualsCache[id]?.active);
  const runIds = activeIds.length ? activeIds : targetIds;
  for(const id of runIds){
    if(paletteApplyTokens[tokKey] !== tok) return;
    const v = virtualsCache[id];
    const patch = buildColorPatch(v.effect.type, v.effect.config, p.colors, p);
    if(!Object.keys(patch).length){ skip++; continue; }
    const nextCfg = { ...(v.effect.config || {}), ...patch };
    try{
      let res;
      if(v.active){
        try{
          res = await api(`/virtuals/${id}/effects`, {method:'PUT', body: JSON.stringify({type:v.effect.type, config:patch})});
        }catch(_putErr){
          res = await api(`/virtuals/${id}/effects`, {method:'POST', body: JSON.stringify({type:v.effect.type, config:nextCfg})});
        }
      }else{
        res = await api(`/virtuals/${id}/effects`, {method:'POST', body: JSON.stringify({type:v.effect.type, config:nextCfg})});
      }
      v.effect.config = (res?.effect?.config && typeof res.effect.config === 'object') ? res.effect.config : nextCfg;
      v.active = true;
      activePalettePatch[id] = patch;
      ok++;
    }catch(e){
      console.error('applyPalette failed for', id, e);
      skip++;
    }
  }
  if(editingSceneId && runIds.some(id => id in sceneDraftVirtuals)){
    for(const id of runIds){
      if(sceneDraftVirtuals[id]?.config && activePalettePatch[id]){
        Object.assign(sceneDraftVirtuals[id].config, activePalettePatch[id]);
      }
    }
    const body = $('#sceneEditorBody');
    if(body){
      for(const id of runIds){
        const draft = sceneDraftVirtuals[id];
        if(!draft) continue;
        for(const [k, v] of Object.entries(activePalettePatch[id] || {})){
          const field = body.querySelector(`.se-field[data-vid="${CSS.escape(id)}"][data-key="${CSS.escape(k)}"]`);
          if(!field) continue;
          const inp = field.querySelector('[data-se-input]');
          if(inp){
            if(inp.type === 'checkbox') inp.checked = Boolean(v);
            else if(inp.type === 'range' && typeof updateSeFieldSliderValue === 'function') updateSeFieldSliderValue(field, v);
            else inp.value = String(v);
          }
          const gc = field.querySelector('[data-se-grad-canvas]');
          if(gc && typeof drawGradCanvas === 'function' && typeof parseGradientStops === 'function'){
            drawGradCanvas(gc, parseGradientStops(String(v)), -1, -1);
          }
          const colBtn = field.querySelector('.se-color-btn');
          if(colBtn){
            colBtn.style.background = String(v);
            colBtn.title = `${String(v)} — Open Color Picker`;
          }
          const hexEl = field.querySelector('.se-color-hex');
          if(hexEl) hexEl.textContent = String(v);
        }
      }
    }
  }
  if(!quiet){
    if(ok === 0) toast(skip ? `${p.name}: ${skip} virtual(s) could not be updated` : 'No active virtuals found for this layout', true);
    else toast(skip ? `${p.name} applied to ${ok} virtual(s) (${skip} fixed-color skipped)` : `${p.name} applied`);
  }
}


// ---- Palette Persistence & Defaults ----
const DEFAULT_PALETTES = PALETTES.map(p => normalizePaletteObj(p));
function sortPalettes(){
  PALETTES.sort((a, b) => String(a?.name || '').localeCompare(String(b?.name || ''), undefined, { sensitivity: 'base', numeric: true }));
}
sortPalettes();

function replacePalettesList(rawList){
  if(!Array.isArray(rawList) || !rawList.length) return;
  const prevGroupKeys = new Set(getPaletteGroups().map(g => g.key));
  PALETTES.length = 0;
  for(const item of rawList){
    const norm = normalizePaletteObj(item);
    if(norm) PALETTES.push(norm);
  }
  sortPalettes();
  // Reconcile Palette Lab selection indices after list reload/sort
  if(typeof labSelectedIdx === 'number' && labSelectedIdx >= 0){
    const orig = (typeof labEditingOrigName === 'string' && labEditingOrigName) ? labEditingOrigName.toLowerCase() : '';
    labSelectedIdx = orig ? PALETTES.findIndex(p => p.kind !== 'parametric' && p.name.toLowerCase() === orig) : -1;
  }
  if(typeof plabSelectedIdx === 'number' && plabSelectedIdx >= 0){
    const orig = (typeof plabEditingOrigName === 'string' && plabEditingOrigName) ? plabEditingOrigName.toLowerCase() : '';
    plabSelectedIdx = orig ? PALETTES.findIndex(p => p.kind === 'parametric' && p.name.toLowerCase() === orig) : -1;
  }
  // Ensure newly added groups are in the cycle pool by default (unless a Genre Pack owns the pool)
  const packDriven = typeof activeGenrePackId !== 'undefined' && typeof hypeState !== 'undefined'
    && hypeState?.packDrivePalettes && activeGenrePackId
    && genrePacksCache?.[activeGenrePackId]?.palettes?.length;
  if(!packDriven){
    for(const g of getPaletteGroups()){
      if(!prevGroupKeys.has(g.key)){
        palCycleSelected?.add(g.key);
        if(typeof deckCycleState !== 'undefined' && deckCycleState){
          for(const dc of Object.values(deckCycleState)){
            if(dc && dc.pool) dc.pool.add(g.key);
          }
        }
      }
    }
  }
  multiPreviewKey = '';
  renderPalettes();
  if(typeof renderMacros === 'function') renderMacros();
  if(typeof renderLabSavedPalettes === 'function') renderLabSavedPalettes();
  if(typeof renderParamLabSavedList === 'function') renderParamLabSavedList();
  if(typeof syncPalCycleUI === 'function') syncPalCycleUI();
  if(typeof scheduleTubePreview === 'function') scheduleTubePreview();
}

async function loadPalettes(){
  if(!HOST) return;
  try{
    const data = await api('/palettes');
    if(Array.isArray(data?.palettes) && data.palettes.length){
      replacePalettesList(data.palettes);
      // One-time migration of legacy localStorage custom palettes into config.json
      if(localStorage.getItem('ledfx_palettes_migrated_v1') !== '1'){
        try{
          const legacy = JSON.parse(localStorage.getItem('ledfx_custom_palettes') || '[]');
          if(Array.isArray(legacy) && legacy.length){
            const existing = new Set(PALETTES.map(p => p.name.toLowerCase()));
            for(const item of legacy){
              const norm = normalizePaletteObj(item);
              if(norm && !existing.has(norm.name.toLowerCase())){
                const res = await api('/palettes', { method: 'POST', body: JSON.stringify({ action: 'upsert', palette: norm }) });
                if(Array.isArray(res?.palettes)) replacePalettesList(res.palettes);
              }
            }
          }
          localStorage.setItem('ledfx_palettes_migrated_v1', '1');
        }catch(_migErr){}
      }
    }
  }catch(e){
    if(typeof logCall === 'function') logCall('loadPalettes: ' + e.message, 'GET', 'err', 0);
  }
}
window.loadPalettes = loadPalettes;


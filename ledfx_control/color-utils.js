// ---- Shared Color Parsing & Conversion Utilities ----
// Loaded first in ledfx-control.html so core.js, scenes-virtuals.js,
// palettes.js, and palette-lab.js share one canonical implementation.

const HEX6_RE = /^#[0-9a-f]{6}$/i;

function normHex(v, fallback){
  if(typeof v === 'string'){
    const s = v.trim().toLowerCase();
    if(HEX6_RE.test(s)) return s;
  }
  return fallback;
}

function _safeCssColorVal(val){
  if(typeof val !== 'string') return '';
  const s = val.trim();
  if(!s || /[;"'<>\\{}]/.test(s)) return '';
  return s;
}

let _cssColorCtx = null;
function _resolveCssColorToHex(token){
  const t = String(token || '').trim();
  if(!t) return '';
  if(HEX6_RE.test(t)) return t.toLowerCase();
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
        if(HEX6_RE.test(out)) return out.toLowerCase();
        const nums = String(out).match(/\d+(?:\.\d+)?/g);
        if(nums && nums.length >= 3) return rgbToHex(nums[0], nums[1], nums[2]);
      }
    }
  }
  return '';
}

function hexToHsl(hex){
  let r = parseInt(hex.slice(1,3), 16) / 255;
  let g = parseInt(hex.slice(3,5), 16) / 255;
  let b = parseInt(hex.slice(5,7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  let h = 0, s = 0;
  if(max !== min){
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return [h, s * 100, l * 100];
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

function shiftHexHue(hex, deg){
  if(!deg || typeof hex !== 'string' || !HEX6_RE.test(hex.trim())) return hex;
  const [h, s, l] = hexToHsl(hex.trim());
  if(s < 2) return hex.trim().toLowerCase();
  return hslToHex(h + deg, s, l);
}

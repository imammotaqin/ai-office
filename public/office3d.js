/* ============================================================
   AIIMUT OFFICE — 3D view (Three.js) v2
   Gedung kantor 3D dari peta 2D (56x30 tile). Bisa di-rotate, zoom, pan.
   Sumber data tetap state di index.html: agents[], F[], ROOMS, walls, DESKS.
   Optimasi: semua mesh statis di-merge per material (bakeStatic),
   tanpa PointLight / environment map, shadow map 1024 hanya untuk objek utama.
   ============================================================ */
import * as THREE from './vendor/three.module.min.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from './vendor/CSS2DRenderer.js';
import { mergeGeometries } from './vendor/BufferGeometryUtils.js';

const TILE = 1;                 // 1 tile = 1 unit dunia
const WALL_H = 1.42;            // tinggi dinding luar
const SHOW_WALL_H = 0.55;       // tinggi dinding dalam (cutaway) supaya interior kelihatan
const MIN_DPR = 1.25, MAX_DPR = 1.5;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;

/* ---------- warna ---------- */
const colCache = new Map();
function col(hex, k = 1) {
  const key = hex + '|' + k;
  let c = colCache.get(key);
  if (!c) { c = new THREE.Color(hex); if (k !== 1) c.multiplyScalar(k); colCache.set(key, c); }
  return c;
}
function rgbOf(hex) {
  const n = parseInt(String(hex || '#888888').replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function shadeHex(hex, f) {
  const [r, g, b] = rgbOf(hex);
  const h = (v) => Math.round(clamp(v * f, 0, 255)).toString(16).padStart(2, '0');
  return '#' + h(r) + h(g) + h(b);
}

/* ---------- material & geometri (cache) ---------- */
const matCache = new Map();
function mat(hex, opt = {}) {
  const key = hex + '|' + JSON.stringify(opt);
  if (matCache.has(key)) return matCache.get(key);
  const m = new THREE.MeshStandardMaterial({
    color: col(hex),
    roughness: opt.roughness !== undefined ? opt.roughness : 0.8,
    metalness: opt.metalness !== undefined ? opt.metalness : 0.04,
    emissive: opt.emissive ? col(opt.emissive) : new THREE.Color(0, 0, 0),
    emissiveIntensity: opt.emissiveIntensity !== undefined ? opt.emissiveIntensity : 1,
  });
  matCache.set(key, m);
  return m;
}
function glowMat(hex, k = 1) {
  const key = 'glow|' + hex + '|' + k;
  if (matCache.has(key)) return matCache.get(key);
  const m = new THREE.MeshBasicMaterial({ color: col(hex, k) });
  matCache.set(key, m);
  return m;
}
function basic(hex, opacity = 1, opt = {}) {
  const key = 'basic|' + hex + '|' + opacity + '|' + (opt.depthWrite === false ? 'n' : '') + (opt.side || '');
  if (matCache.has(key)) return matCache.get(key);
  const m = new THREE.MeshBasicMaterial({
    color: col(hex),
    transparent: opacity < 1 || opt.depthWrite === false,
    opacity,
    depthWrite: opt.depthWrite !== false,
    side: opt.side || THREE.FrontSide,
  });
  matCache.set(key, m);
  return m;
}

const geoCache = new Map();
function gBox(w, h, d) {
  const key = 'b' + w + ',' + h + ',' + d;
  let g = geoCache.get(key);
  if (!g) { g = new THREE.BoxGeometry(w, h, d); geoCache.set(key, g); }
  return g;
}
function gCyl(rt, rb, h, seg) {
  const key = 'c' + rt + ',' + rb + ',' + h + ',' + seg;
  let g = geoCache.get(key);
  if (!g) { g = new THREE.CylinderGeometry(rt, rb, h, seg || 12); geoCache.set(key, g); }
  return g;
}
function gSph(r, ws, hs, thetaLen) {
  const key = 's' + r + ',' + ws + ',' + hs + ',' + (thetaLen || 0);
  let g = geoCache.get(key);
  if (!g) {
    g = thetaLen
      ? new THREE.SphereGeometry(r, ws || 12, hs || 10, 0, Math.PI * 2, 0, thetaLen)
      : new THREE.SphereGeometry(r, ws || 12, hs || 10);
    geoCache.set(key, g);
  }
  return g;
}

function mesh(geo, m, x = 0, y = 0, z = 0) { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); return o; }
function box(w, h, d, m, x = 0, y = 0, z = 0) { return mesh(gBox(w, h, d), m, x, y, z); }
function cyl(rt, rb, h, seg, m, x = 0, y = 0, z = 0) { return mesh(gCyl(rt, rb, h, seg), m, x, y, z); }
function sph(r, m, x = 0, y = 0, z = 0, ws = 12, hs = 10) { return mesh(gSph(r, ws, hs), m, x, y, z); }
function plane(w, h, m, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const o = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
  o.position.set(x, y, z); o.rotation.set(rx, ry, rz);
  return o;
}

/* ---------- vertex-color merge untuk avatar ---------- */
function pushPart(list, geo, color, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(sx, sy, sz)
  );
  list.push({ geo, color, m });
}
function mergeColored(parts) {
  const geos = parts.map(p => {
    const g = p.geo.clone();
    g.applyMatrix4(p.m);
    const n = g.attributes.position.count;
    const c = col(p.color);
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  });
  const merged = mergeGeometries(geos, false);
  geos.forEach(g => g.dispose());
  return merged;
}

/* ============================================================
   TEXTURE (canvas) — layar monitor per-role (ANIMASI), papan, rack DC
   ============================================================ */
const hash01 = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
function rr(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
function drawScreenFrame(g, def, t) {
  const W = 256, H = 160;
  const id = def ? def.id : 'coder';
  const accent = def ? def.color : '#38bdf8';
  const F = '"Segoe UI",system-ui,sans-serif';
  // latar + scanline halus
  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0d1626'); bg.addColorStop(1, '#070c16');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(255,255,255,.022)';
  for (let y = (Math.floor(t * 30) % 4); y < H; y += 4) g.fillRect(0, y, W, 1);
  // title bar
  g.fillStyle = 'rgba(255,255,255,.05)'; g.fillRect(0, 0, W, 18);
  g.fillStyle = accent; g.beginPath(); g.arc(11, 9, 3.4, 0, 7); g.fill();
  g.fillStyle = 'rgba(226,236,250,.75)'; g.font = `700 9px ${F}`; g.textBaseline = 'middle'; g.textAlign = 'left';
  g.fillText((def ? def.name : 'Monitor').toUpperCase(), 20, 10);

  if (id === 'coder') {
    // sidebar file tree
    g.fillStyle = 'rgba(255,255,255,.045)'; g.fillRect(0, 18, 46, H - 18);
    for (let i = 0; i < 7; i++) {
      g.fillStyle = i === (Math.floor(t * 0.5) % 7) ? '#38bdf8' : 'rgba(148,163,184,.5)';
      g.fillRect(8, 28 + i * 16, 8 + hash01(i) * 22, 5);
    }
    // kode mengetik baris per baris
    const cols = ['#7dd3fc', '#86efac', '#fde68a', '#c4b5fd', '#f9a8d4'];
    const lines = 9, base = Math.floor(t * 1.6) % 24;
    const cursorLine = Math.floor(t * 3) % lines;
    for (let i = 0; i < lines; i++) {
      const y = 27 + i * 14;
      const ln = base + i;
      const active = i === cursorLine;
      if (active) { g.fillStyle = 'rgba(56,189,248,.12)'; g.fillRect(46, y - 5, W - 46, 12); }
      g.fillStyle = 'rgba(100,116,139,.55)'; g.fillRect(52, y, 8, 4);
      const indent = 2 + Math.floor(hash01(ln * 3.1) * 3) * 10;
      let x = 66 + indent;
      const segs = 2 + Math.floor(hash01(ln * 7.7) * 3);
      for (let s = 0; s < segs && x < W - 26; s++) {
        const w = 12 + hash01(ln * 11.3 + s * 5.7) * 42;
        let ww = w;
        if (active && s === segs - 1) ww = w * (((t * 2.2) % 1) * 0.9 + 0.1);
        g.fillStyle = cols[Math.floor(hash01(ln * 5.3 + s * 3.9) * cols.length)];
        g.globalAlpha = active ? 0.95 : 0.6;
        g.fillRect(x, y, Math.min(ww, W - 26 - x), 5);
        x += ww + 6;
      }
      g.globalAlpha = 1;
      if (active && Math.floor(t * 4) % 2) { g.fillStyle = '#fff'; g.fillRect(x, y - 2, 2, 9); }
    }
    g.fillStyle = 'rgba(56,189,248,.25)'; g.fillRect(46, H - 14, W - 46, 14);
    g.fillStyle = '#7dd3fc'; g.font = `700 8px ${F}`; g.fillText('main*  ●  build: ok  ' + (Math.floor(t * 3) % 100) + '%', 52, H - 7);
  } else if (id === 'cyber') {
    const cx = 128, cy = 88, R = 52;
    g.strokeStyle = 'rgba(255,179,0,.25)'; g.lineWidth = 1;
    for (const r of [R, R * 0.66, R * 0.33]) { g.beginPath(); g.arc(cx, cy, r, 0, 7); g.stroke(); }
    g.beginPath(); g.moveTo(cx - R, cy); g.lineTo(cx + R, cy); g.moveTo(cx, cy - R); g.lineTo(cx, cy + R); g.stroke();
    const ang = t * 1.8;
    const grd = g.createConicGradient ? g.createConicGradient(ang - 1.3, cx, cy) : null;
    if (grd) {
      grd.addColorStop(0, 'rgba(255,179,0,0)'); grd.addColorStop(0.16, 'rgba(255,179,0,.28)'); grd.addColorStop(0.2, 'rgba(255,179,0,0)'); grd.addColorStop(1, 'rgba(255,179,0,0)');
      g.fillStyle = grd; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.fill();
    } else { g.fillStyle = 'rgba(255,179,0,.15)'; g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R, ang - 0.5, ang); g.closePath(); g.fill(); }
    g.strokeStyle = '#ffb300'; g.lineWidth = 2; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(ang) * R, cy + Math.sin(ang) * R); g.stroke();
    // blip
    for (let i = 0; i < 7; i++) {
      const a = hash01(i * 3.3) * Math.PI * 2, r = 8 + hash01(i * 7.1) * (R - 10);
      const bx = cx + Math.cos(a) * r, by = cy + Math.sin(a) * r;
      const diff = Math.abs(((ang - a + Math.PI * 6) % (Math.PI * 2)) - Math.PI);
      const pulse = clamp(1 - diff / 1.6, 0, 1);
      g.fillStyle = i % 3 === 0 ? `rgba(248,113,113,${0.35 + pulse * 0.65})` : `rgba(255,209,102,${0.3 + pulse * 0.7})`;
      g.beginPath(); g.arc(bx, by, 2.6 + pulse * 1.6, 0, 7); g.fill();
    }
    g.fillStyle = '#ffb300'; g.font = `800 11px ${F}`; g.fillText('THREAT SCAN', 8, 28);
    g.textAlign = 'right'; g.fillStyle = Math.floor(t * 2) % 2 ? '#f87171' : '#fca5a5'; g.font = `800 11px ${F}`;
    g.fillText('ALERT ' + (2 + Math.floor(hash01(Math.floor(t * 0.7)) * 4)), W - 8, 28); g.textAlign = 'left';
    g.fillStyle = 'rgba(255,179,0,.55)'; g.font = `600 8px ${F}`; g.fillText('ports 1-65535 · packets ' + (1200 + Math.floor(t * 37) % 900), 8, H - 8);
  } else if (id === 'writer') {
    g.fillStyle = '#f8fafc'; rr(g, 18, 24, 220, 124, 6); g.fill();
    g.fillStyle = '#26C6DA'; g.fillRect(30, 34, 90, 9);
    g.fillStyle = '#94a3b8'; g.fillRect(30, 48, 140, 4);
    const rows = 6, typed = Math.floor((t * 5) % (rows + 4));
    for (let i = 0; i < rows; i++) {
      const y = 62 + i * 13;
      if (i < typed) {
        const w = 60 + hash01(i * 4.3) * 140;
        g.fillStyle = i === typed - 1 ? '#334155' : '#94a3b8';
        g.fillRect(30, y, i === typed - 1 ? w * (((t * 1.4) % 1) * 0.5 + 0.5) : w, 5);
      }
    }
    if (Math.floor(t * 3) % 2) { g.fillStyle = '#0f172a'; g.fillRect(30, 62 + Math.min(typed, rows - 1) * 13, 2, 8); }
    g.fillStyle = '#26C6DA'; g.font = `700 8px ${F}`; g.textAlign = 'right'; g.fillText('DOC · ' + (Math.floor(t / 4) % 9 + 1) + '/9', 230, 28); g.textAlign = 'left';
  } else if (id === 'pixel') {
    const cols = ['#f472b6', '#a78bfa', '#34d399', '#fbbf24'];
    for (let i = 0; i < 4; i++) { g.fillStyle = cols[i]; g.fillRect(10, 26 + i * 30, 22, 22); }
    g.fillStyle = 'rgba(255,255,255,.06)'; rr(g, 42, 24, 202, 122, 6); g.fill();
    const s = 0.5 + 0.5 * Math.sin(t * 1.4);
    g.fillStyle = cols[0]; g.beginPath(); g.arc(82, 72, 18 + s * 5, 0, 7); g.fill();
    g.fillStyle = cols[1]; rr(g, 118, 46, 42, 42 + s * 10, 8); g.fill();
    g.fillStyle = cols[2]; g.beginPath(); g.moveTo(184, 48); g.lineTo(214, 100); g.lineTo(154, 100); g.closePath(); g.fill();
    g.fillStyle = cols[3]; g.fillRect(76, 106, 120, 16);
    // selection handles
    const hx = 118 - 5 + Math.sin(t * 0.9) * 6, hy = 46 - 5;
    g.strokeStyle = '#fff'; g.lineWidth = 1.2; g.setLineDash([4, 3]); g.strokeRect(hx, hy, 52, 52 + s * 10); g.setLineDash([]);
    for (const [px, py] of [[hx, hy], [hx + 52, hy], [hx, hy + 52 + s * 10], [hx + 52, hy + 52 + s * 10]]) { g.fillStyle = '#fff'; g.fillRect(px - 2, py - 2, 5, 5); }
    g.fillStyle = '#c4b5fd'; g.font = `700 8px ${F}`; g.fillText('artboard 1080×1080 · zoom ' + (100 + Math.floor(Math.sin(t) * 4)) + '%', 46, H - 6);
  } else if (id === 'muse') {
    // preview: bola memantul
    g.fillStyle = '#0b1220'; rr(g, 10, 24, 112, 76, 5); g.fill();
    const bx = 20 + ((t * 46) % 92), by = 84 - Math.abs(Math.sin(t * 3.2)) * 42;
    g.fillStyle = '#e879f9'; g.beginPath(); g.arc(bx, by, 8, 0, 7); g.fill();
    g.fillStyle = 'rgba(232,121,249,.25)'; g.fillRect(14, 96, 104, 2);
    g.fillStyle = '#c084fc'; g.font = `700 9px ${F}`; g.fillText('PREVIEW · 60 fps', 128, 34);
    g.fillStyle = '#94a3b8'; g.fillText('frame ' + (Math.floor(t * 60) % 300), 128, 48);
    // timeline
    g.fillStyle = 'rgba(255,255,255,.05)'; rr(g, 10, 106, 236, 44, 4); g.fill();
    for (let tr = 0; tr < 3; tr++) {
      g.fillStyle = 'rgba(148,163,184,.18)'; g.fillRect(14, 112 + tr * 12, 228, 8);
      for (let k = 0; k < 4; k++) {
        const kx = 20 + k * 58 + (tr * 13);
        g.fillStyle = ['#e879f9', '#38bdf8', '#34d399'][tr];
        g.beginPath(); g.moveTo(kx, 112 + tr * 12); g.lineTo(kx + 4, 116 + tr * 12); g.lineTo(kx, 120 + tr * 12); g.lineTo(kx - 4, 116 + tr * 12); g.closePath(); g.fill();
      }
    }
    const ph = 14 + ((t * 34) % 228);
    g.fillStyle = '#fff'; g.fillRect(ph, 106, 1.5, 44);
    g.fillStyle = '#fff'; g.beginPath(); g.moveTo(ph - 3, 104); g.lineTo(ph + 4, 104); g.lineTo(ph + 0.5, 109); g.closePath(); g.fill();
  } else if (id === 'cutter') {
    // preview bergaris warna bergerak
    g.fillStyle = '#070b14'; rr(g, 10, 24, 140, 74, 4); g.fill();
    const cols = ['#7C4DFF', '#38bdf8', '#22c55e', '#f59e0b', '#ec4899'];
    for (let i = 0; i < 5; i++) {
      g.fillStyle = cols[i]; g.globalAlpha = 0.85;
      const w = 22, x = 14 + ((i * 28 + t * 30) % 150);
      g.fillRect(x, 28, w, 66);
    }
    g.globalAlpha = 1;
    g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(10, 84, 140, 14);
    g.fillStyle = '#fff'; g.font = `700 9px ${F}`; g.fillText('00:' + String(Math.floor(t / 60) % 60).padStart(2, '0') + ':' + String(Math.floor(t) % 60).padStart(2, '0'), 16, 92);
    g.fillStyle = '#7C4DFF'; g.beginPath(); g.moveTo(136, 86); g.lineTo(144, 91); g.lineTo(136, 96); g.closePath(); g.fill();
    // timeline
    g.fillStyle = 'rgba(255,255,255,.05)'; rr(g, 10, 104, 236, 46, 4); g.fill();
    for (let tr = 0; tr < 4; tr++) {
      g.fillStyle = 'rgba(148,163,184,.16)'; g.fillRect(14, 109 + tr * 10, 228, 7);
      for (let c = 0; c < 3; c++) {
        const cw = 30 + hash01(tr * 3 + c) * 50, cx = 16 + ((c * 70 + tr * 22) % 170);
        g.fillStyle = cols[(tr + c) % cols.length]; g.globalAlpha = 0.75;
        g.fillRect(cx, 109 + tr * 10, cw, 7); g.globalAlpha = 1;
      }
    }
    const ph = 14 + ((t * 40) % 228);
    g.fillStyle = '#f43f5e'; g.fillRect(ph, 104, 1.5, 46);
  } else if (id === 'viral') {
    // feed ponsel scroll
    g.fillStyle = '#0b1220'; rr(g, 82, 22, 92, 130, 10); g.fill();
    g.strokeStyle = '#334155'; g.lineWidth = 2; rr(g, 82, 22, 92, 130, 10); g.stroke();
    const scroll = (t * 16) % 44;
    for (let i = 0; i < 4; i++) {
      const y = 30 + i * 44 - scroll;
      if (y < 24 || y > 132) continue;
      g.fillStyle = ['#f472b6', '#38bdf8', '#fbbf24', '#34d399'][(i + Math.floor(t * 0.36)) % 4];
      g.globalAlpha = 0.8; rr(g, 88, y, 80, 34, 5); g.fill(); g.globalAlpha = 1;
      g.fillStyle = 'rgba(255,255,255,.75)'; g.fillRect(92, y + 38, 40, 3);
      g.fillStyle = '#f43f5e'; g.beginPath(); g.arc(160, y + 40, 3, 0, 7); g.fill();
    }
    // hati naik
    for (let i = 0; i < 4; i++) {
      const ph = (t * 0.5 + i * 0.25) % 1;
      g.globalAlpha = 1 - ph;
      g.fillStyle = '#fb7185'; g.font = `700 ${10 + i}px ${F}`; g.fillText('♥', 180 + Math.sin(t * 3 + i) * 5, 120 - ph * 80);
    }
    g.globalAlpha = 1;
    g.fillStyle = '#e2e8f0'; g.font = `800 11px ${F}`; g.fillText('▲ ' + (1 + Math.floor(t * 0.2) % 9) + '.2M', 12, 40);
    g.fillStyle = '#34d399'; g.font = `700 9px ${F}`; g.fillText('+' + (12 + Math.floor(t * 0.5) % 40) + ' follows', 12, 54);
  } else if (id === 'echo') {
    // notifikasi masuk satu per satu
    const n = 4, idx = Math.floor(t * 0.9) % n;
    g.strokeStyle = '#f43f5e'; g.lineWidth = 2.5;
    const shake = Math.sin(t * 18) * (Math.floor(t * 1.8) % 2 ? 2 : 0);
    g.save(); g.translate(34 + shake, 46); g.beginPath(); g.moveTo(-9, 4); g.quadraticCurveTo(-9, -10, 0, -10); g.quadraticCurveTo(9, -10, 9, 4); g.lineTo(12, 8); g.lineTo(-12, 8); g.closePath(); g.stroke(); g.beginPath(); g.arc(0, 11, 3, 0, 7); g.stroke(); g.restore();
    g.fillStyle = '#f43f5e'; g.beginPath(); g.arc(46, 36, 7, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.font = `800 9px ${F}`; g.fillText(String(3 + Math.floor(t * 0.5) % 7), 43, 37);
    for (let i = 0; i < n; i++) {
      const y = 66 + i * 22, active = i === idx;
      g.fillStyle = active ? 'rgba(244,63,94,.22)' : 'rgba(255,255,255,.05)';
      rr(g, 62, y - 9, 180, 18, 5); g.fill();
      g.fillStyle = ['#f43f5e', '#38bdf8', '#22c55e', '#fbbf24'][i];
      g.beginPath(); g.arc(74, y, 4, 0, 7); g.fill();
      g.fillStyle = active ? '#fff' : 'rgba(148,163,184,.6)';
      g.fillRect(84, y - 3, 60 + hash01(i * 3.7) * 80, 5);
    }
    g.fillStyle = '#fda4af'; g.font = `700 9px ${F}`; g.fillText('INBOX · ' + (18 + Math.floor(t * 0.3) % 60) + ' mentions', 62, 148);
  } else if (id === 'devops') {
    // pipeline
    const stages = ['build', 'test', 'deploy', 'live'];
    const cur = Math.floor(t * 0.8) % (stages.length + 1);
    for (let i = 0; i < 4; i++) {
      const x = 22 + i * 58, y = 42;
      const done = i < cur, act = i === cur;
      g.fillStyle = done ? '#22c55e' : (act ? '#38bdf8' : '#334155');
      if (act) g.globalAlpha = 0.55 + 0.45 * Math.sin(t * 8);
      rr(g, x, y, 42, 22, 5); g.fill(); g.globalAlpha = 1;
      g.fillStyle = '#06121f'; g.font = `800 8px ${F}`; g.textAlign = 'center'; g.fillText(stages[i], x + 21, y + 12); g.textAlign = 'left';
      if (i < 3) { g.strokeStyle = done ? '#22c55e' : '#334155'; g.lineWidth = 2; g.beginPath(); g.moveTo(x + 43, y + 11); g.lineTo(x + 57, y + 11); g.stroke(); }
    }
    // log terminal
    g.font = `600 8.5px "Consolas",monospace`;
    const base = Math.floor(t * 2.2);
    for (let i = 0; i < 6; i++) {
      const y = 82 + i * 12;
      g.fillStyle = i === 5 ? '#86efac' : 'rgba(148,163,184,.65)';
      g.fillText('> ' + ['npm ci', 'vite build', 'vitest run', 'docker push', 'kubectl apply', 'pipeline hijau ✓'][(base + i) % 6] + '  ' + (hash01(base + i) * 9).toFixed(1) + 's', 16, y);
    }
  } else if (id === 'sage') {
    // search bar + hasil bergilir
    g.fillStyle = 'rgba(255,255,255,.07)'; rr(g, 12, 26, 232, 18, 9); g.fill();
    g.strokeStyle = '#10b981'; g.lineWidth = 1.6; g.beginPath(); g.arc(26, 35, 5, 0, 7); g.moveTo(30, 39); g.lineTo(34, 43); g.stroke();
    g.fillStyle = '#a7f3d0'; g.font = `600 9px ${F}`;
    const q = 'riset tren konten 2026';
    g.fillText(q.slice(0, Math.max(1, Math.floor((t * 6) % (q.length + 6)))) + (Math.floor(t * 3) % 2 ? '▌' : ''), 42, 36);
    const sel = Math.floor(t * 1.3) % 5;
    for (let i = 0; i < 5; i++) {
      const y = 56 + i * 16;
      g.fillStyle = i === sel ? 'rgba(16,185,129,.22)' : 'rgba(255,255,255,.04)';
      rr(g, 12, y - 6, 176, 13, 3); g.fill();
      g.fillStyle = i === sel ? '#6ee7b7' : 'rgba(148,163,184,.6)';
      g.fillRect(18, y - 2, 60 + hash01(i * 5.1) * 100, 4);
    }
    for (let i = 0; i < 5; i++) {
      const h = 10 + (0.5 + 0.5 * Math.sin(t * 1.5 + i * 0.9)) * 36;
      g.fillStyle = i === sel ? '#34d399' : 'rgba(52,211,153,.45)';
      g.fillRect(200 + i * 10, 128 - h, 6, h);
    }
    g.fillStyle = 'rgba(16,185,129,.6)'; g.fillRect(12, 146, 176, 2);
    g.fillStyle = '#6ee7b7'; g.fillRect(12, 146, 176 * (((t * 0.35) % 1)), 2);
  } else if (id === 'bugsy') {
    const rows = 6;
    for (let i = 0; i < rows; i++) {
      const y = 32 + i * 18;
      const done = (i + Math.floor(t * 1.2)) % 6 !== 5;
      const bad = i === 2 && Math.floor(t * 1.6) % 5 === 0;
      g.fillStyle = bad ? 'rgba(239,68,68,.2)' : 'rgba(255,255,255,.045)';
      rr(g, 12, y - 8, 232, 15, 4); g.fill();
      g.fillStyle = bad ? '#ef4444' : (done ? '#22c55e' : '#f59e0b');
      g.beginPath(); g.arc(24, y, 4.5, 0, 7); g.fill();
      g.fillStyle = bad ? '#fca5a5' : 'rgba(203,213,225,.75)';
      g.fillRect(36, y - 2, 80 + hash01(i * 2.3) * 110, 5);
      g.fillStyle = bad ? '#ef4444' : '#22c55e'; g.font = `800 9px ${F}`; g.textAlign = 'right';
      g.fillText(bad ? '✕' : '✓', 236, y + 1); g.textAlign = 'left';
    }
    const p = ((t * 0.35) % 1);
    g.fillStyle = 'rgba(255,255,255,.08)'; rr(g, 12, 142, 232, 8, 4); g.fill();
    g.fillStyle = '#22c55e'; rr(g, 12, 142, 232 * p, 8, 4); g.fill();
    g.fillStyle = '#fff'; g.font = `800 8px ${F}`; g.fillText('TESTS ' + Math.round(p * 100) + '%', 18, 149);
  } else if (id === 'kapten') {
    // dashboard tim
    g.fillStyle = '#e2e8f0'; g.font = `800 11px ${F}`; g.fillText('TEAM OVERVIEW', 12, 32);
    g.fillStyle = '#94a3b8'; g.font = `600 8px ${F}`; g.fillText('12 anggota · ' + (2 + Math.floor(t * 0.3) % 5) + ' task aktif', 12, 46);
    for (let i = 0; i < 5; i++) {
      const h = 16 + (0.5 + 0.5 * Math.sin(t * 1.2 + i * 0.8)) * 44;
      const x = 14 + i * 26;
      g.fillStyle = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#f472b6'][i];
      g.globalAlpha = 0.85; rr(g, x, 128 - h, 16, h, 4); g.fill(); g.globalAlpha = 1;
    }
    // donut
    g.lineWidth = 9; g.strokeStyle = 'rgba(255,255,255,.08)'; g.beginPath(); g.arc(200, 90, 28, 0, 7); g.stroke();
    g.strokeStyle = '#38bdf8'; g.beginPath(); g.arc(200, 90, 28, -Math.PI / 2, -Math.PI / 2 + (0.5 + 0.4 * Math.sin(t * 0.7)) * Math.PI * 2); g.stroke();
    g.fillStyle = '#fff'; g.font = `800 11px ${F}`; g.textAlign = 'center'; g.fillText(Math.round((0.5 + 0.4 * Math.sin(t * 0.7)) * 100) + '%', 200, 91); g.textAlign = 'left';
    g.fillStyle = '#7dd3fc'; g.fillRect(14, 138, 228, 1.5); g.fillRect(14, 138, 228 * ((t * 0.3) % 1), 1.5);
  } else {
    // default: bar chart hidup
    const cols = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24'];
    for (let i = 0; i < 8; i++) {
      const h = 20 + (0.5 + 0.5 * Math.sin(t * 1.6 + i * 0.7)) * 90;
      g.fillStyle = cols[i % cols.length]; g.globalAlpha = 0.85;
      rr(g, 20 + i * 28, 140 - h, 18, h, 4); g.fill(); g.globalAlpha = 1;
    }
  }
  // border aksen
  g.strokeStyle = accent; g.lineWidth = 3; g.strokeRect(1.5, 1.5, W - 3, H - 3);
}

/* ---------- rack DC: wajah kabinet dengan unit server & LED berkedip ---------- */
function drawRackFace(g, seed, t) {
  const W = 256, H = 384;
  g.fillStyle = '#121b26'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#18232f'; g.fillRect(8, 8, W - 16, H - 16);
  const rows = 14;
  const y0 = 16, rowH = (H - 32) / rows;
  const tick = Math.floor(t * 1.4);
  for (let i = 0; i < rows; i++) {
    const y = y0 + i * rowH;
    g.fillStyle = i % 4 === 1 ? '#2a3a4d' : (i % 4 === 3 ? '#1f2d3d' : '#243345');
    g.fillRect(16, y + 2, W - 32, rowH - 4);
    // drive bay / blank panel
    g.fillStyle = '#0e1620';
    for (let b = 0; b < 4; b++) g.fillRect(26 + b * 34, y + 6, 28, rowH - 12);
    // ventilasi
    g.fillStyle = 'rgba(255,255,255,.14)';
    for (let v = 0; v < 3; v++) g.fillRect(166, y + 6 + v * 5, 66, 2);
    // LED status (deterministik dari seed + tick)
    const h = (n) => { const s = Math.sin(seed * 12.9898 + i * 78.233 + n * 37.719 + tick * (n + 1) * 4.13) * 43758.5453; return s - Math.floor(s); };
    const onG = h(1) > 0.28, onB = h(2) > 0.55, onA = h(3) > 0.8;
    g.fillStyle = onG ? '#3ddc84' : '#1a4436';
    g.beginPath(); g.arc(20, y + rowH / 2, 3.2, 0, 7); g.fill();
    g.fillStyle = onB ? '#38bdf8' : '#173d58';
    g.beginPath(); g.arc(166, y + 8, 2.8, 0, 7); g.fill();
    g.fillStyle = onA ? '#fbbf24' : '#4a3814';
    g.beginPath(); g.arc(166, y + 15, 2.8, 0, 7); g.fill();
    // garis unit
    g.fillStyle = 'rgba(0,0,0,.4)';
    g.fillRect(16, y + rowH - 2, W - 32, 1.5);
  }
  // bingkai pintu
  g.strokeStyle = '#3a4d66'; g.lineWidth = 5; g.strokeRect(5, 5, W - 10, H - 10);
}

function drawTVWallTex(g) {
  const W = 512, H = 128;
  g.fillStyle = '#0f2440'; g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(255,255,255,.92)'; g.fillRect(34, 20, 170, 88);
  g.fillStyle = '#3b82f6'; g.fillRect(50, 34, 76, 11);
  g.fillStyle = '#94a3b8'; g.fillRect(50, 58, 130, 6); g.fillRect(50, 74, 100, 6);
  g.strokeStyle = '#38bdf8'; g.lineWidth = 6; g.beginPath();
  for (let i = 0; i < 9; i++) { const bx = 240 + i * 27, by = 96 - (i % 3) * 18 - (i % 2) * 12; i ? g.lineTo(bx, by) : g.moveTo(bx, by); }
  g.stroke();
  g.fillStyle = '#22c55e'; g.font = '700 20px "Segoe UI",sans-serif'; g.fillText('Q4 REVIEW', 250, 118);
}

function drawArcadeTex(g, t = 0) {
  const W = 96, H = 72;
  g.fillStyle = '#0b0f1d'; g.fillRect(0, 0, W, H);
  const cols = ['#a78bfa', '#f472b6', '#38bdf8', '#fbbf24'];
  const off = Math.floor(t * 6);
  // labirin pixel bergulir
  for (let i = 0; i < 8; i++) for (let j = 0; j < 6; j++) {
    const v = (i * 3 + j * 2 + off) % 5;
    if (v !== 0) { g.fillStyle = cols[(i + j + off) % cols.length]; g.fillRect(6 + i * 11, 6 + j * 11, 7, 7); }
  }
  // pacman kecil + hantu
  const px = 10 + ((t * 26) % 70), py = 34 + Math.sin(t * 4) * 12;
  g.fillStyle = '#fde047'; g.beginPath(); g.arc(px, py, 6, 0.25, Math.PI * 2 - 0.25); g.lineTo(px, py); g.fill();
  const gx = 10 + ((t * 18 + 40) % 70), gy = 52 - Math.sin(t * 3 + 1) * 14;
  g.fillStyle = '#f87171'; g.beginPath(); g.arc(gx, gy, 5, Math.PI, 0); g.lineTo(gx + 5, gy + 6); g.lineTo(gx - 5, gy + 6); g.fill();
  // skor berkedip
  g.fillStyle = Math.floor(t * 2) % 2 ? '#ffffff' : '#fef08a'; g.font = '700 9px "Segoe UI",sans-serif'; g.textAlign = 'left';
  g.fillText('HI ' + (1200 + Math.floor(t * 3) % 900), 6, 12); g.textAlign = 'right';
  g.fillStyle = '#7dd3fc'; g.fillText('1UP', W - 6, 12); g.textAlign = 'left';
}

function drawTVTex(g, t = 0) {
  const W = 256, H = 128;
  g.fillStyle = '#0a1024'; g.fillRect(0, 0, W, H);
  const cols = ['#38bdf8', '#a78bfa', '#f472b6', '#fbbf24', '#34d399'];
  for (let i = 0; i < 6; i++) {
    g.fillStyle = cols[(i + Math.floor(t * 0.6)) % cols.length]; g.globalAlpha = 0.22;
    const y = 20 + i * 16 + Math.sin(t * 1.5 + i) * 6;
    g.beginPath(); g.moveTo(0, y);
    for (let x = 0; x <= W; x += 16) g.lineTo(x, y + Math.sin(x * 0.05 + t * 2 + i) * 10);
    g.lineTo(W, H); g.lineTo(0, H); g.closePath(); g.fill();
  }
  g.globalAlpha = 1;
  const cx = 128 + Math.sin(t * 0.6) * 26, cy = 60 + Math.sin(t * 0.9) * 8;
  g.fillStyle = 'rgba(255,255,255,.9)'; g.beginPath(); g.arc(cx, cy, 17, 0, 7); g.fill();
  g.fillStyle = '#0a1024'; g.beginPath(); g.moveTo(cx - 5, cy - 8); g.lineTo(cx + 9, cy); g.lineTo(cx - 5, cy + 8); g.closePath(); g.fill();
  g.fillStyle = '#e0f2fe'; g.font = '800 15px "Segoe UI",sans-serif'; g.fillText('AIIMUT TV', 12, 22);
  g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(12, H - 22, W - 24, 4);
  g.fillStyle = '#38bdf8'; g.fillRect(12, H - 22, (W - 24) * ((t * 0.08) % 1), 4);
  g.fillStyle = 'rgba(255,255,255,.78)'; g.font = '600 10px "Segoe UI",sans-serif';
  g.fillText('🎬 Sekarang: ' + ['Office Tour', 'Daily Standup', 'Design Review', 'Launch Trailer'][Math.floor(t * 0.15) % 4], 12, H - 30);
}

/* ============================================================
   CREATE OFFICE 3D
   ============================================================ */
export function createOffice3D(opts) {
  const { canvas, wrap, api } = opts;
  const { F, ROOMS, MW, MH, agents, ROSTER, selectedIndex } = api;
  const roomKeyAt = (x, y) => {
    for (const k in ROOMS) {
      const r = ROOMS[k];
      if (x >= r.x && x <= r.x2 && y >= r.y && y <= r.y2) return k;
    }
    return null;
  };

  /* ---------- renderer ---------- */
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(MAX_DPR, Math.max(MIN_DPR, window.devicePixelRatio || 1)));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0a0f19');
  scene.fog = new THREE.Fog('#0a0f19', 70, 140);

  /* ---------- kamera + orbit ---------- */
  const VIEWS = {
    iso: { pos: [MW * 0.55, 34, MH * 1.52 + 9], target: [MW / 2, 0.2, MH / 2 - 0.5] },
    top: { pos: [MW / 2, 50, MH / 2 + 12], target: [MW / 2, 0, MH / 2] },
    front: { pos: [MW / 2, 20, MH + 24], target: [MW / 2, 0.4, MH / 2] },
    side: { pos: [-23, 20, MH / 2 + 2], target: [MW / 2, 0.4, MH / 2] },
  };
  const camera = new THREE.PerspectiveCamera(40, 1, 0.5, 200);
  camera.position.set(...VIEWS.iso.pos);

  const controls = new OrbitControls(camera, canvas);
  controls.target.set(...VIEWS.iso.target);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.rotateSpeed = 0.75;
  controls.zoomSpeed = 0.9;
  controls.minDistance = 4;
  controls.maxDistance = 120;
  controls.minPolarAngle = 0.08;
  controls.maxPolarAngle = 1.4;
  // poros zoom = posisi kursor mouse (bukan cuma titik tengah target)
  controls.zoomToCursor = true;
  // PAN ditangani sendiri (screen-space, 2 sumbu) di bawah; OrbitControls hanya rotate + zoom + touch
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: -1 };
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  controls.update();

  /* state kamera (dipakai juga oleh handler pan di bawah) */
  let camAnim = null, savedDamping = null, pivotFx = 0, panMode = false;
  let autoRotate = false, autoPaused = false, userDragging = false;
  let povIndex = null, povFree = false, povDist = 2.4, povHasLast = false, povLastX = 0, povLastZ = 0;
  const AUTO_ROT_SPEED = 0.35;   // rad/detik
  function stopCamAnim() {
    camAnim = null;
    if (savedDamping !== null) { controls.enableDamping = savedDamping; savedDamping = null; }
  }
  function setPanMode(on) {
    panMode = !!on;
    canvas.style.cursor = panMode ? 'grab' : '';
  }
  function setAutoRotate(on) {
    autoRotate = !!on;
    autoPaused = false;
    if (autoRotate && povIndex !== null) stopPov(); // auto-rotate = mode orbit bebas
    btnRotSync();
  }
  function btnRotSync() { /* diisi dari index.html lewat callback opsional */ }

  // penanda titik poros (muncul saat double-click / fokus)
  const pivotMarker = new THREE.Mesh(
    new THREE.RingGeometry(0.34, 0.46, 32),
    new THREE.MeshBasicMaterial({ color: '#60a5fa', transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide })
  );
  pivotMarker.rotation.x = -Math.PI / 2;
  pivotMarker.position.y = 0.07;
  pivotMarker.visible = false;
  scene.add(pivotMarker);

  /* ---------- PAN kustom: klik kanan / Shift+drag / mode ✥ Geser / panah & WASD ---------- */
  const _panRight = new THREE.Vector3(), _panUp = new THREE.Vector3(), _panMove = new THREE.Vector3();
  function panByPixels(dx, dy) {
    const h = canvas.clientHeight || 600;
    const dist = camera.position.distanceTo(controls.target);
    const worldPerPx = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * dist / h;
    _panRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    _panUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
    _panMove.set(0, 0, 0).addScaledVector(_panRight, -dx * worldPerPx).addScaledVector(_panUp, dy * worldPerPx);
    camera.position.add(_panMove);
    controls.target.add(_panMove);
    // batasi supaya gedung tidak hilang terlalu jauh dari pandangan
    controls.target.x = clamp(controls.target.x, -14, MW + 14);
    controls.target.z = clamp(controls.target.z, -14, MH + 14);
    controls.target.y = clamp(controls.target.y, -2, 12);
  }
  let panDrag = null, suppressClickUntil = 0;
  wrap.addEventListener('pointerdown', e => {
    if (e.target !== canvas || e.pointerType === 'touch') return;
    if (povIndex !== null) return; // saat POV: drag kiri = putar sekitar worker (OrbitControls)
    const wantPan = e.button === 2 || (e.button === 0 && (e.shiftKey || panMode));
    if (!wantPan) return;
    e.preventDefault(); e.stopPropagation();
    stopCamAnim();
    panDrag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    suppressClickUntil = performance.now() + 200;
    canvas.style.cursor = 'grabbing';
  }, true);
  // wheel saat POV = ubah jarak kamera dari worker (tidak memakai zoom OrbitControls)
  wrap.addEventListener('wheel', e => {
    if (povIndex === null) return;
    e.preventDefault(); e.stopPropagation();
    povDist = clamp(povDist * Math.exp(e.deltaY * 0.0012), 1.2, 9);
    povFree = false; // langsung kembali menghadap POV worker
  }, { capture: true, passive: false });
  window.addEventListener('pointermove', e => {
    if (!panDrag || e.pointerId !== panDrag.id) return;
    const dx = e.clientX - panDrag.x, dy = e.clientY - panDrag.y;
    panDrag.x = e.clientX; panDrag.y = e.clientY;
    panByPixels(dx, dy);
  });
  function endPan(e) {
    if (!panDrag || (e && e.pointerId !== panDrag.id)) return;
    panDrag = null;
    suppressClickUntil = performance.now() + 150;
    canvas.style.cursor = panMode ? 'grab' : '';
  }
  window.addEventListener('pointerup', endPan);
  window.addEventListener('pointercancel', endPan);
  window.addEventListener('keydown', e => {
    const t = e.target || {};
    const tag = (t.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape' && povIndex !== null) { stopPov(); return; }
    const step = e.shiftKey ? 90 : 46;
    let dx = 0, dy = 0;
    const k = e.key;
    if (k === 'ArrowLeft' || k === 'a' || k === 'A') dx = step;
    else if (k === 'ArrowRight' || k === 'd' || k === 'D') dx = -step;
    else if (k === 'ArrowUp' || k === 'w' || k === 'W') dy = step;
    else if (k === 'ArrowDown' || k === 's' || k === 'S') dy = -step;
    else return;
    e.preventDefault();
    stopCamAnim();
    if (povIndex !== null) return; // saat POV, kamera selalu mengikuti worker
    panByPixels(dx, dy);
  });

  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.style.position = 'absolute';
  labelRenderer.domElement.style.inset = '0';
  labelRenderer.domElement.style.pointerEvents = 'none';
  wrap.appendChild(labelRenderer.domElement);

  /* ---------- cahaya (tanpa PointLight / env map → shader ringan) ---------- */
  scene.add(new THREE.HemisphereLight('#e3ecff', '#232c3f', 0.72));
  const sun = new THREE.DirectionalLight('#fff2dc', 1.28);
  sun.position.set(16, 44, 30);
  sun.target.position.set(MW / 2, 0, MH / 2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  const sc = sun.shadow.camera;
  sc.left = -34; sc.right = 34; sc.top = 30; sc.bottom = -30; sc.near = 4; sc.far = 110;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);
  const fill = new THREE.DirectionalLight('#8fb6ff', 0.34);
  fill.position.set(-24, 20, -16);
  scene.add(fill);

  /* ---------- root statis (akan di-bake/merge) ---------- */
  const staticRoot = new THREE.Group();
  scene.add(staticRoot);
  const animFurn = [];   // { update(t, dt) }

  /* ---------- tanah + slab gedung: dipisah cukup jauh dari lantai (0.07) supaya
     TIDAK z-fighting DAN tidak perlu polygonOffset (polygonOffset bikin lantai
     "hilang" / ditembus slab saat kamera miring/landai). ---------- */
  {
    const ground = plane(220, 220, mat('#0c111c', { roughness: 0.96 }), MW / 2, -0.5, MH / 2, -Math.PI / 2);
    staticRoot.add(ground);
    const slab = box(MW + 0.9, 0.4, MH + 0.9, mat('#1b2334', { roughness: 0.9 }), MW / 2, -0.27, MH / 2);
    staticRoot.add(slab);
    const rimMat = mat('#2c3b57', { roughness: 0.6, metalness: 0.3 });
    for (const [w, d, x, z] of [[MW + 1.1, 0.16, MW / 2, -0.05], [MW + 1.1, 0.16, MW / 2, MH + 0.05], [0.16, MH + 1.1, -0.05, MH / 2], [0.16, MH + 1.1, MW + 0.05, MH / 2]]) {
      staticRoot.add(box(w, 0.2, d, rimMat, x, 0.05, z));
    }
  }

  /* ============================================================
     RUANGAN: lantai + motif + panel lampu
     ============================================================ */
  for (const k in ROOMS) {
    const r = ROOMS[k];
    const w = r.x2 - r.x + 1, d = r.y2 - r.y + 1;
    const cx = r.x + w / 2, cz = r.y + d / 2;
    let floorHex;
    if (k === 'ws') floorHex = '#e6d8bd';
    else if (k === 'corr') floorHex = '#dccdaf';
    else if (k === 'cyber') floorHex = '#141b27';
    else if (k === 'server') floorHex = '#1a2231';
    else floorHex = shadeHex(r.fill, 0.92);
    const floorMat = mat(floorHex, { roughness: 0.86, metalness: k === 'cyber' || k === 'server' ? 0.25 : 0.02 });
    floorMat.userData.noCast = true;
    staticRoot.add(plane(w, d, floorMat, cx, 0.0, cz, -Math.PI / 2));

    if (k === 'ws') {
      const lineM = basic('#8a7a5c', 0.09, { depthWrite: false });
      for (let x = r.x + 1; x < r.x2; x += 2) staticRoot.add(plane(0.03, d, lineM, x, 0.025, cz, -Math.PI / 2));
      for (let y = r.y + 1; y < r.y2; y += 2) staticRoot.add(plane(w, 0.03, lineM, cx, 0.025, y, -Math.PI / 2));
    } else if (k === 'pantry') {
      const a = mat('#f1ddbe', { roughness: 0.88 }), b = mat('#e9d2ac', { roughness: 0.88 });
      for (let y = r.y; y <= r.y2; y++) for (let x = r.x; x <= r.x2; x++) {
        staticRoot.add(plane(0.985, 0.985, (x + y) % 2 ? a : b, x + 0.5, 0.022, y + 0.5, -Math.PI / 2));
      }
    } else if (k === 'toilet') {
      const lineM = basic('#6f9487', 0.16, { depthWrite: false });
      for (let x = r.x + 0.5; x < r.x2; x += 0.5) staticRoot.add(plane(0.02, d, lineM, x, 0.025, cz, -Math.PI / 2));
      for (let y = r.y + 0.5; y < r.y2; y += 0.5) staticRoot.add(plane(w, 0.02, lineM, cx, 0.025, y, -Math.PI / 2));
    } else if (k === 'meeting') {
      const lineM = basic('#4a6d99', 0.09, { depthWrite: false });
      for (let x = r.x + 1; x < r.x2; x += 2) staticRoot.add(plane(0.025, d, lineM, x, 0.025, cz, -Math.PI / 2));
    } else if (k === 'cyber') {
      staticRoot.add(plane(w - 0.5, d - 0.5, basic('#ffb300', 0.07, { depthWrite: false }), cx, 0.03, cz, -Math.PI / 2));
      const lineM = basic('#ffb300', 0.10, { depthWrite: false });
      for (let x = r.x + 1; x < r.x2; x += 1.5) staticRoot.add(plane(0.02, d - 0.4, lineM, x, 0.035, cz, -Math.PI / 2));
    } else if (k === 'server') {
      const lineM = basic('#3ddc84', 0.22, { depthWrite: false });
      for (let x = r.x + 1; x < r.x2; x += 1.0) staticRoot.add(plane(0.025, d - 0.4, lineM, x, 0.03, cz, -Math.PI / 2));
    } else if (k === 'entertain') {
      staticRoot.add(plane(w - 0.6, d - 0.6, basic('#ffc9e6', 0.07, { depthWrite: false }), cx, 0.03, cz, -Math.PI / 2));
    }

    // pendar cahaya lantai (denyut sangat halus)
    const lightCol = k === 'cyber' ? '#ffb300' : (k === 'server' ? '#3ddc84' : (k === 'lounge' ? '#ffd9a8' : (k === 'meeting' ? '#cfe4ff' : (k === 'entertain' ? '#ffc9e6' : '#fff1d6'))));
    const lw = Math.min(w - 3, 5), ld = Math.min(d - 3, 3);
    const lm = new THREE.MeshBasicMaterial({ color: col(lightCol), transparent: true, opacity: 0.09, depthWrite: false });
    const glow = plane(lw, ld, lm, cx, 0.045, cz, -Math.PI / 2);
    glow.userData.dynamic = true;
    staticRoot.add(glow);
    const gph = (r.x + r.y) * 0.9;
    animFurn.push({ update(t) {
      lm.opacity = 0.075 + 0.035 * Math.sin(t * 0.7 + gph);
      const s = 1 + 0.03 * Math.sin(t * 0.7 + gph);
      glow.scale.set(s, s, 1);
    } });
  }

  /* ============================================================
     DINDING (ekstrusi dari set `walls`)
     ============================================================ */
  const wallMat = mat('#cfc5b1', { roughness: 0.88 });
  const wallTopMat = mat('#e9e2d3', { roughness: 0.78 });
  const wallDarkMat = mat('#28323f', { roughness: 0.74 });

  function buildWallsFromSet(set, height, materialFn, capFn) {
    const has = (x, y) => set.has(x + ',' + y);
    const done = new Set();
    const cells = [...set].map(s => s.split(',').map(Number)).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    for (const [x, y] of cells) {
      if (done.has(x + ',' + y)) continue;
      let x2 = x;
      while (has(x2 + 1, y) && !done.has((x2 + 1) + ',' + y)) x2++;
      if (x2 > x) {
        for (let xx = x; xx <= x2; xx++) done.add(xx + ',' + y);
        const w = x2 - x + 1;
        staticRoot.add(box(w, height, 1, materialFn(x, y), x + w / 2, height / 2, y + 0.5));
        staticRoot.add(box(w, 0.05, 1.02, capFn(x, y), x + w / 2, height + 0.025, y + 0.5));
      } else {
        let y2 = y;
        while (has(x, y2 + 1) && !done.has(x + ',' + (y2 + 1))) y2++;
        for (let yy = y; yy <= y2; yy++) done.add(x + ',' + yy);
        const d = y2 - y + 1;
        staticRoot.add(box(1, height, d, materialFn(x, y), x + 0.5, height / 2, y + d / 2));
        staticRoot.add(box(1.02, 0.05, d, capFn(x, y), x + 0.5, height + 0.025, y + d / 2));
      }
    }
  }
  {
    const outerSet = new Set(), innerSet = new Set();
    for (const key of api.walls) {
      const [x, y] = key.split(',').map(Number);
      if (x === 0 || y === 0 || x === MW - 1 || y === MH - 1) outerSet.add(key);
      else innerSet.add(key);
    }
    buildWallsFromSet(outerSet, WALL_H, () => wallMat, () => wallTopMat);
    const innerMat = (x, y) => {
      const r = ROOMS[roomKeyAt(x, y)];
      return (r && r.dark) ? wallDarkMat : wallMat;
    };
    buildWallsFromSet(innerSet, SHOW_WALL_H, innerMat, (x, y) => (innerMat(x, y) === wallDarkMat ? mat('#3a4859', { roughness: 0.7 }) : wallTopMat));
  }

  /* ============================================================
     JENDELA di dinding luar (kiri & kanan)
     ============================================================ */
  {
    const frameMat = mat('#dde2ea', { roughness: 0.55 });
    const winCols = ['#9fd2f0', '#ecd4a0', '#b1e4c2', '#ecc2da'];
    const addWin = (side, y, w, h) => {
      const px = side === 'w' ? -0.03 : MW + 0.03;
      const gm = basic(winCols[Math.floor(y) % winCols.length], 0.95);
      staticRoot.add(box(0.08, h, w, frameMat, px, 0.78, y));
      staticRoot.add(plane(w - 0.2, h - 0.22, gm, px + (side === 'w' ? -0.05 : 0.05), 0.78, y, 0, side === 'w' ? -Math.PI / 2 : Math.PI / 2));
    };
    for (let y = 3; y <= 12; y += 2.5) { addWin('w', y, 1.5, 0.82); addWin('e', y, 1.5, 0.82); }
    for (let y = 19; y <= 27; y += 2.5) { addWin('w', y, 1.5, 0.82); addWin('e', y, 1.5, 0.82); }
  }

  /* ============================================================
     MATERIAL UMUM FURNITUR
     ============================================================ */
  const WOOD = '#b08050', WOOD_D = '#8a6138', WOOD_L = '#d3a878';
  const METAL_D = mat('#1a2230', { roughness: 0.5, metalness: 0.45 });
  const METAL_K = mat('#0d141d', { roughness: 0.38, metalness: 0.5 });
  const STEEL = mat('#9aa7b8', { roughness: 0.35, metalness: 0.65 });
  const WHITE = mat('#eef1f5', { roughness: 0.55 });
  const DARK = mat('#151d29', { roughness: 0.45, metalness: 0.25 });

  /* ---------- layar monitor per-role: kanvas ANIMASI (redraw bergiliran) ---------- */
  const screenMats = {};
  const screenAnims = [];
  let screenAcc = 0, screenIdx = 0;
  function screenMatFor(def) {
    if (!screenMats[def.id]) {
      const c = document.createElement('canvas'); c.width = 256; c.height = 160;
      const g = c.getContext('2d');
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      screenMats[def.id] = new THREE.MeshBasicMaterial({ map: tex });
      screenAnims.push({ g, tex, def, last: -1 });
    }
    return screenMats[def.id];
  }
  // dipanggil tiap frame: gambar ulang 1 layar per ~0.14 dtk (round-robin) → animasi hidup tanpa beban berat
  animFurn.push({
    update(t) {
      if (screenAnims.length && t - screenAcc > 0.13) {
        screenAcc = t;
        const s = screenAnims[screenIdx++ % screenAnims.length];
        drawScreenFrame(s.g, s.def, t);
        s.tex.needsUpdate = true;
      }
    }
  });

  /* ---------- papan besar (IN PROGRESS / SELESAI / ATTACK MAP) ----------
     Kanvas 768x256 (rasio 3:1) supaya teks besar & tidak gepeng; bidang 3D selalu
     memakai rasio yang sama (BOARD_RATIO) jadi tampilan = kanvas apa adanya. */
  const BOARD_W = 768, BOARD_H = 256, BOARD_RATIO = BOARD_W / BOARD_H;
  function makeBigBoard(kind) {
    const W = BOARD_W, H = BOARD_H;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    const FONT = '"Segoe UI",system-ui,sans-serif';
    const fit = (text, maxW) => {
      let s = String(text || '');
      if (g.measureText(s).width <= maxW) return s;
      while (s.length > 1 && g.measureText(s + '…').width > maxW) s = s.slice(0, -1);
      return s + '…';
    };
    const draw = (t = 0) => {
      g.fillStyle = '#0b0f18'; g.fillRect(0, 0, W, H);
      if (kind === 'progress') {
        g.fillStyle = '#0d1a14'; g.fillRect(6, 6, W - 12, H - 12);
        g.fillStyle = '#0a2416'; g.fillRect(14, 12, W - 28, 44);
        g.fillStyle = '#3ddc84'; g.beginPath(); g.arc(40, 34, 7, 0, 7); g.fill();
        g.fillStyle = 'rgba(61,220,132,.25)'; g.beginPath(); g.arc(40, 34, 9 + (t * 9 % 8), 0, 7); g.fill();
        g.fillStyle = '#a7f3c9'; g.font = `800 25px ${FONT}`; g.textBaseline = 'middle'; g.textAlign = 'left';
        g.fillText('IN PROGRESS', 58, 35);
        const liveWork = api.live ? api.live.sessions.filter(s => s.status === 'working') : [];
        // fallback mode SIM (tanpa server / hosting statis): tampilkan agen yang sedang bekerja
        const simWork = api.agents ? api.agents.filter(a => a.status === 'working' && a.task).map(a => ({ role: a.def.id, title: a.task, activity: a.def.name + ' · ' + a.def.role, progress: a.indeterminate ? undefined : a.progress })) : [];
        const work = liveWork.length ? liveWork : simWork;
        const rows = work.slice(0, 3);
        g.font = `700 15px ${FONT}`; g.textAlign = 'right';
        g.fillStyle = '#3ddc84'; g.fillText(`${work.length} jalan`, W - 22, 35);
        g.textAlign = 'left';
        if (rows.length) {
          rows.forEach((s, i) => {
            const ry = 70 + i * 60;
            const def = ROSTER.find(r => r.id === s.role);
            g.fillStyle = def ? def.color : '#64748b'; g.beginPath(); g.arc(40, ry + 18, 7, 0, 7); g.fill();
            g.fillStyle = '#e5f5eb'; g.font = `700 24px ${FONT}`;
            g.fillText(fit(s.title || 'task', W - 160), 60, ry + 14);
            g.fillStyle = '#7fa893'; g.font = `600 13.5px ${FONT}`;
            g.fillText(fit(s.activity || '', W - 160), 60, ry + 38);
            // progress bar berjalan + panah berdenyut
            const p = clamp(s.progress !== undefined ? s.progress : (0.25 + 0.2 * Math.sin(t * 1.3 + i)), 0, 1);
            g.fillStyle = 'rgba(61,220,132,.18)'; g.fillRect(60, ry + 48, W - 150, 3);
            g.fillStyle = '#3ddc84'; g.fillRect(60, ry + 48, (W - 150) * p, 3);
            g.globalAlpha = 0.55 + 0.45 * Math.sin(t * 4 + i);
            g.fillStyle = '#3ddc84'; g.font = `800 20px ${FONT}`; g.fillText('▶', W - 34, ry + 20);
            g.globalAlpha = 1;
          });
        } else {
          g.fillStyle = '#4b6b58'; g.font = `600 24px ${FONT}`;
          g.fillText('Tidak ada task berjalan', 40, 150);
        }
      } else if (kind === 'done') {
        g.fillStyle = '#171409'; g.fillRect(6, 6, W - 12, H - 12);
        g.fillStyle = '#2a2210'; g.fillRect(14, 12, W - 28, 44);
        g.fillStyle = '#fde68a'; g.font = `800 25px ${FONT}`; g.textBaseline = 'middle'; g.textAlign = 'left';
        g.fillText('✓ SELESAI', 30, 35);
        const done = api.completed ? Object.values(api.completed).sort((a, b) => b.ts - a.ts).slice(0, 3) : [];
        g.font = `700 15px ${FONT}`; g.textAlign = 'right';
        g.fillStyle = '#fde68a'; g.fillText(`${done.length} task`, W - 22, 35);
        g.textAlign = 'left';
        if (done.length) {
          done.forEach((s, i) => {
            const ry = 70 + i * 60;
            g.fillStyle = '#22c55e'; g.font = `800 24px ${FONT}`; g.fillText('✓', 34, ry + 26);
            g.fillStyle = '#e8e0c8'; g.font = `700 24px ${FONT}`;
            g.fillText(fit(s.title || 'task', W - 110), 64, ry + 26);
          });
        } else {
          g.fillStyle = '#6b6248'; g.font = `600 24px ${FONT}`;
          g.fillText('Belum ada task selesai', 40, 150);
        }
      } else {
        // attack map (rasio 3:1): grid + benua + lintasan serangan beranimasi
        g.fillStyle = '#060a12'; g.fillRect(0, 0, W, H);
        const gx0 = 18, gx1 = W - 18, gy0 = 48, gy1 = H - 12;
        g.strokeStyle = 'rgba(80,130,180,.22)'; g.lineWidth = 1;
        for (let i = 1; i < 10; i++) { const x = gx0 + i * (gx1 - gx0) / 10; g.beginPath(); g.moveTo(x, gy0); g.lineTo(x, gy1); g.stroke(); }
        for (let i = 1; i < 4; i++) { const y = gy0 + i * (gy1 - gy0) / 4; g.beginPath(); g.moveTo(gx0, y); g.lineTo(gx1, y); g.stroke(); }
        g.fillStyle = 'rgba(56,189,248,.16)';
        [[.08, .25, .14, .22], [.28, .18, .13, .28], [.46, .2, .11, .3], [.68, .3, .16, .26], [.82, .6, .1, .2]].forEach(([px, py, pw, ph]) => {
          g.beginPath(); g.ellipse(gx0 + px * (gx1 - gx0), gy0 + py * (gy1 - gy0), pw * (gx1 - gx0), ph * (gy1 - gy0), 0, 0, 7); g.fill();
        });
        const atk = api.attacks || { attacks: [], dest: {} };
        const dest = atk.dest || {};
        const dx = gx0 + (((dest.lon || 0) + 180) / 360) * (gx1 - gx0), dy = gy0 + ((90 - (dest.lat || 0)) / 180) * (gy1 - gy0);
        // radar sweep
        const sw = gx0 + ((t * 0.22) % 1) * (gx1 - gx0);
        const sg = g.createLinearGradient(sw - 46, 0, sw, 0);
        sg.addColorStop(0, 'rgba(56,189,248,0)'); sg.addColorStop(1, 'rgba(56,189,248,.16)');
        g.fillStyle = sg; g.fillRect(sw - 46, gy0, 46, gy1 - gy0);
        g.fillStyle = 'rgba(125,211,252,.5)'; g.fillRect(sw, gy0, 1.5, gy1 - gy0);
        (atk.attacks || []).slice(0, 8).forEach((a, i) => {
          const sx = gx0 + (((a.lon || 0) + 180) / 360) * (gx1 - gx0), sy = gy0 + ((90 - (a.lat || 0)) / 180) * (gy1 - gy0);
          const mx = (sx + dx) / 2, my = 34;
          g.strokeStyle = 'rgba(248,113,113,.32)'; g.lineWidth = 2;
          g.beginPath(); g.moveTo(sx, sy); g.quadraticCurveTo(mx, my, dx, dy); g.stroke();
          // paket merah melesat di sepanjang kurva
          const u = (t * 0.55 + i * 0.17) % 1, v = 1 - u;
          const px = v * v * sx + 2 * v * u * mx + u * u * dx;
          const py = v * v * sy + 2 * v * u * my + u * u * dy;
          g.fillStyle = 'rgba(248,113,113,.9)'; g.beginPath(); g.arc(px, py, 3.2, 0, 7); g.fill();
          const pulse = 0.5 + 0.5 * Math.sin(t * 3 + i * 1.7);
          g.fillStyle = '#f87171'; g.beginPath(); g.arc(sx, sy, 4 + pulse * 2, 0, 7); g.fill();
          g.fillStyle = 'rgba(248,113,113,.25)'; g.beginPath(); g.arc(sx, sy, 8 + pulse * 6, 0, 7); g.fill();
        });
        const dp = 0.5 + 0.5 * Math.sin(t * 3.4);
        g.fillStyle = 'rgba(34,197,94,.28)'; g.beginPath(); g.arc(dx, dy, 9 + dp * 7, 0, 7); g.fill();
        g.fillStyle = '#22c55e'; g.beginPath(); g.arc(dx, dy, 5.5, 0, 7); g.fill();
        g.fillStyle = '#7dd3fc'; g.font = `700 22px ${FONT}`; g.textBaseline = 'middle'; g.textAlign = 'left';
        g.fillText('🌐 LIVE ATTACK MAP', 20, 28);
        g.textAlign = 'right'; g.fillStyle = atk.status === 'live' ? '#3ddc84' : '#f59e0b'; g.font = `700 16px ${FONT}`;
        g.fillText(atk.status === 'live' ? ((atk.attacks || []).length + ' sumber') : (atk.status === 'demo' ? ((atk.attacks || []).length + ' sumber · demo') : 'offline'), W - 22, 28);
      }
    };
    draw(0);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    return { tex, redraw(t = 0) { draw(t); tex.needsUpdate = true; } };
  }

  /* ============================================================
     FURNITUR BUILDERS
     ============================================================ */

  /* --- meja kerja workspace (3x2) --- */
  function buildDesk(f) {
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    const topY = 0.72;
    // kaki + panel belakang
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      g.add(box(0.09, topY - 0.04, 0.09, mat(WOOD_D), sx * (w / 2 - 0.2), (topY - 0.04) / 2, sz * (d / 2 - 0.2)));
    }
    g.add(box(w - 0.5, 0.3, 0.04, mat(WOOD_D), 0, 0.52, -d / 2 + 0.2));
    // daun meja
    g.add(box(w - 0.1, 0.07, d - 0.1, mat(WOOD_L), 0, topY + 0.035, 0));
    g.add(box(w - 0.16, 0.04, d - 0.16, mat(WOOD), 0, topY - 0.02, 0));
    // laci bawah kanan
    g.add(box(0.55, 0.42, 0.5, mat(WOOD), w / 2 - 0.42, 0.25, 0.1));
    g.add(box(0.03, 0.05, 0.14, mat('#334155'), w / 2 - 0.42, 0.3, 0.36));
    g.add(box(0.03, 0.05, 0.14, mat('#334155'), w / 2 - 0.42, 0.16, 0.36));
    // monitor
    const ty = topY + 0.07;
    g.add(box(0.34, 0.025, 0.2, mat('#2b3648'), 0, ty + 0.012, -d / 2 + 0.5));
    g.add(box(0.07, 0.16, 0.05, mat('#2b3648'), 0, ty + 0.09, -d / 2 + 0.46));
    g.add(box(0.88, 0.46, 0.045, mat('#121a26', { roughness: 0.4, metalness: 0.2 }), 0, ty + 0.39, -d / 2 + 0.45));
    g.add(plane(0.81, 0.39, screenMatFor(ROSTER[f.o]), 0, ty + 0.39, -d / 2 + 0.474));
    // keyboard, mouse, mug, notebook, lampu
    g.add(box(0.5, 0.025, 0.15, mat('#334155'), 0, ty + 0.013, d / 2 - 0.4));
    g.add(box(0.09, 0.03, 0.13, mat('#475569'), w / 2 - 0.52, ty + 0.015, d / 2 - 0.38));
    g.add(cyl(0.05, 0.042, 0.1, 10, WHITE, -w / 2 + 0.42, ty + 0.05, d / 2 - 0.38));
    g.add(box(0.2, 0.02, 0.26, mat('#fde68a'), w / 2 - 0.42, ty + 0.012, -d / 2 + 0.42));
    g.add(cyl(0.07, 0.09, 0.025, 10, mat('#64748b'), -w / 2 + 0.42, ty + 0.013, -d / 2 + 0.4));
    g.add(cyl(0.012, 0.012, 0.26, 6, mat('#64748b'), -w / 2 + 0.42, ty + 0.15, -d / 2 + 0.4));
    g.add(cyl(0.05, 0.09, 0.1, 10, mat('#ffe7b0', { emissive: '#ffd27a', emissiveIntensity: 0.7, roughness: 0.6 }), -w / 2 + 0.42, ty + 0.31, -d / 2 + 0.4));
    return g;
  }

  /* --- meja cyber (dual monitor) --- */
  function buildCyberDesk(f) {
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      g.add(box(0.1, 0.68, 0.1, METAL_D, sx * (w / 2 - 0.22), 0.34, sz * (d / 2 - 0.22)));
    }
    g.add(box(w - 0.12, 0.07, d - 0.12, mat('#232c3d', { roughness: 0.45, metalness: 0.35 }), 0, 0.72, 0));
    g.add(box(w - 0.4, 0.03, 0.03, glowMat('#FFB300'), 0, 0.7, d / 2 - 0.08));
    const ty = 0.755;
    for (const sx of [-0.42, 0.42]) {
      g.add(box(0.66, 0.4, 0.045, mat('#101823'), sx, ty + 0.36, -d / 2 + 0.42));
      g.add(plane(0.6, 0.34, screenMatFor(ROSTER.find(r => r.id === 'cyber')), sx, ty + 0.36, -d / 2 + 0.444));
      g.add(box(0.06, 0.14, 0.05, mat('#334155'), sx, ty + 0.08, -d / 2 + 0.42));
    }
    g.add(box(0.5, 0.025, 0.15, mat('#334155'), 0, ty + 0.013, d / 2 - 0.38));
    g.add(box(0.09, 0.03, 0.13, mat('#475569'), w / 2 - 0.42, ty + 0.015, d / 2 - 0.36));
    // PC tower di bawah meja dengan LED
    g.add(box(0.28, 0.5, 0.44, METAL_K, w / 2 - 0.36, 0.25, 0.2));
    g.add(box(0.02, 0.3, 0.03, glowMat('#3ddc84'), w / 2 - 0.5, 0.28, 0.42));
    return g;
  }

  /* --- kursi kerja --- */
  function buildChair(f) {
    const g = new THREE.Group();
    g.position.set(f.x * TILE + TILE / 2, 0, f.y * TILE + TILE / 2);
    g.rotation.y = Math.PI / 2 - (f.face !== undefined ? f.face : 0);
    const frame = mat('#2b3648', { roughness: 0.5, metalness: 0.3 });
    const seat = mat('#4a5c75', { roughness: 0.88 });
    g.add(cyl(0.23, 0.23, 0.04, 14, frame, 0, 0.035, 0));
    g.add(cyl(0.035, 0.035, 0.3, 8, frame, 0, 0.2, 0));
    g.add(box(0.48, 0.08, 0.48, seat, 0, 0.4, 0));
    const back = box(0.46, 0.44, 0.07, seat, 0, 0.7, -0.24);
    back.rotation.x = -0.08; g.add(back);
    g.add(box(0.06, 0.2, 0.05, frame, 0, 0.5, -0.25));
    g.add(box(0.05, 0.04, 0.32, frame, -0.26, 0.58, 0));
    g.add(box(0.05, 0.04, 0.32, frame, 0.26, 0.58, 0));
    return g;
  }

  /* --- meja panjang (meeting / pantry / lounge) --- */
  function buildTable(f) {
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    const topM = mat(f.c || WOOD_L, { roughness: 0.62 });
    g.add(box(w - 0.2, 0.08, d - 0.2, topM, 0, 0.74, 0));
    g.add(box(w - 0.5, 0.1, d - 0.5, mat(shadeHex(f.c || WOOD_D, 0.8)), 0, 0.64, 0));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      g.add(box(0.12, 0.68, 0.12, mat(WOOD_D), sx * (w / 2 - 0.36), 0.34, sz * (d / 2 - 0.36)));
    }
    // item di meja: laptop, gelas, piring
    const n = Math.max(2, Math.round(w / 1.8));
    for (let i = 0; i < n; i++) {
      const px = -w / 2 + 0.9 + i * ((w - 1.8) / Math.max(1, n - 1));
      if (i % 2 === 0) {
        g.add(box(0.44, 0.025, 0.3, mat('#20293a'), px, 0.795, 0.25));
        g.add(box(0.42, 0.24, 0.025, mat('#2b3648'), px, 0.9, 0.1));
        g.add(plane(0.38, 0.2, glowMat('#7dd3fc', 0.85), px, 0.9, 0.115));
      } else {
        g.add(cyl(0.055, 0.045, 0.1, 8, WHITE, px, 0.83, -0.2));
        g.add(cyl(0.12, 0.12, 0.015, 12, WHITE, px, 0.785, 0.35));
      }
    }
    return g;
  }

  /* --- papan besar (IN PROGRESS / SELESAI): konsol + layar LED --- */
  function buildBigScreen(f, kind) {
    const g = new THREE.Group();
    const w = f.w * TILE;
    const cx = f.x * TILE + w / 2;
    const zBack = f.y * TILE + 0.95;
    const bw = w - 1.3;
    const standMat = mat('#10161f', { roughness: 0.5, metalness: 0.3 });
    const bezelMat = mat('#0a0e16', { roughness: 0.4, metalness: 0.3 });
    // konsol bawah
    g.add(box(bw, 0.46, 0.72, standMat, cx, 0.25, zBack));
    g.add(box(bw - 0.16, 0.04, 0.78, mat('#1d2838', { roughness: 0.5, metalness: 0.3 }), cx, 0.5, zBack));
    for (let i = 0; i < 5; i++) g.add(box(bw - 0.7, 0.025, 0.02, bezelMat, cx, 0.1 + i * 0.06, zBack + 0.37));
    for (const sx of [-1, 1]) g.add(box(0.26, 0.08, 0.86, bezelMat, cx + sx * (bw / 2 - 0.28), 0.04, zBack));
    // layar — tinggi mengikuti rasio kanvas papan (tidak gepeng)
    const sh = bw / BOARD_RATIO, sy = 0.56 + 0.05 + sh / 2;
    for (const sx of [-1, 1]) g.add(box(0.1, 0.16, 0.1, standMat, cx + sx * (bw / 2 - 0.6), 0.58, zBack + 0.02));
    g.add(box(bw + 0.1, sh + 0.1, 0.09, bezelMat, cx, sy, zBack + 0.02));
    const board = makeBigBoard(kind);
    const m = new THREE.MeshBasicMaterial({ map: board.tex });
    g.add(plane(bw, sh, m, cx, sy, zBack + 0.07));
    g.add(box(bw - 0.5, 0.02, 0.02, glowMat(kind === 'progress' ? '#3ddc84' : '#fbbf24', 0.9), cx, 0.565, zBack + 0.075));
    let acc = 0;
    animFurn.push({ update(t, dt) { acc += dt; if (acc > 0.45) { acc = 0; board.redraw(t); } } });
    return g;
  }

  /* --- attack map: meja hologram miring di tengah Cyber Lab (menghadap pintu/selatan) --- */
  function buildAttackMap(f) {
    const g = new THREE.Group();
    const w = f.w * TILE;
    const cx = f.x * TILE + w / 2;
    const cz = f.y * TILE + 1.05;
    g.position.set(cx, 0, cz);
    const board = makeBigBoard('attack');
    const m = new THREE.MeshBasicMaterial({ map: board.tex, transparent: true, opacity: 0.96, side: THREE.DoubleSide });
    const ph = w / BOARD_RATIO;
    const tilt = -Math.PI / 2 + 0.62;          // condong ke arah kamera
    const cy = 0.5 + Math.abs(Math.cos(tilt)) * ph / 2; // tepi bawah tepat di atas meja
    const planeMesh = plane(w, ph, m, 0, cy, -0.62, tilt);
    planeMesh.userData.dynamic = true;
    g.add(planeMesh);
    // bingkai tipis mengikuti kemiringan panel
    const frame = new THREE.Group();
    frame.position.set(0, cy, -0.62);
    frame.rotation.x = tilt;
    frame.userData.dynamic = true;
    frame.add(box(w + 0.08, 0.03, 0.03, glowMat('#38bdf8', 0.9), 0, ph / 2 + 0.025, 0));
    frame.add(box(w + 0.08, 0.03, 0.03, glowMat('#38bdf8', 0.9), 0, -ph / 2 - 0.025, 0));
    g.add(frame);
    // meja proyektor hologram (alas + garis LED)
    const topMat = mat('#0c131d', { roughness: 0.4, metalness: 0.4 });
    g.add(box(w * 0.96, 0.1, 0.62, topMat, 0, 0.45, 0.16));
    g.add(box(w * 0.9, 0.04, 0.06, glowMat('#38bdf8', 0.9), 0, 0.51, 0.44));
    for (const sx of [-1, 1]) g.add(box(0.14, 0.42, 0.46, mat('#141d2b', { roughness: 0.5, metalness: 0.3 }), sx * (w * 0.42), 0.21, 0.16));
    // proyektor kecil di tengah alas
    g.add(box(0.36, 0.1, 0.2, mat('#1d2838', { roughness: 0.4, metalness: 0.5 }), 0, 0.55, 0.3));
    g.add(box(0.2, 0.03, 0.03, glowMat('#7dd3fc', 0.9), 0, 0.6, 0.39));
    let acc = 0;
    animFurn.push({ update(t, dt) { acc += dt; if (acc > 0.3) { acc = 0; board.redraw(t); } } });
    return g;
  }

  /* --- rack server DC: 2 kolom x 5 kabinet, pintu ber-LED (texture) --- */
  // catatan: pintu kabinet di sisi +z (menghadap koridor/selatan)
  function buildRack(f) {
    const g = new THREE.Group();
    const cols = 2, rows = 5;
    const cw = 0.86, cd = 0.9, ch = 1.42;
    const xLeft = f.x * TILE + (f.w * TILE - cols * cw) / 2;
    const zStart = f.y * TILE + 1.05, zStep = 1.62;
    const capMat = mat('#2b3749', { roughness: 0.5, metalness: 0.4 });

    const c = document.createElement('canvas'); c.width = 256; c.height = 384;
    const cg = c.getContext('2d');
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const frontMat = new THREE.MeshBasicMaterial({ map: tex });
    drawRackFace(cg, f.x * 3 + f.y, 0);
    let acc = 0;
    animFurn.push({ update(t, dt) {
      acc += dt;
      if (acc > 0.22) { acc = 0; drawRackFace(cg, f.x * 3 + f.y, t); tex.needsUpdate = true; }
    } });

    for (let r = 0; r < rows; r++) for (let col = 0; col < cols; col++) {
      const x = xLeft + col * cw + cw / 2;
      const z = zStart + r * zStep;
      g.add(box(cw, ch, cd, METAL_D, x, 0.07 + ch / 2, z));                 // bodi kabinet
      g.add(box(cw - 0.08, 0.07, cd - 0.08, METAL_K, x, 0.035, z));         // plinth
      g.add(box(cw + 0.02, 0.04, cd + 0.02, capMat, x, 0.07 + ch + 0.02, z)); // atap
      // pintu menghadap +z (koridor di selatan) supaya LED terlihat dari sisi depan kamera default
      g.add(box(cw - 0.1, ch - 0.1, 0.03, METAL_K, x, 0.07 + ch / 2, z + cd / 2 + 0.004));
      g.add(plane(cw - 0.17, ch - 0.2, frontMat, x, 0.07 + ch / 2, z + cd / 2 + 0.022));
      g.add(box(cw - 0.22, 0.02, 0.02, glowMat('#38bdf8', 0.9), x, 0.07 + ch + 0.02, z + cd / 2 + 0.012));
      // engsel + handle
      g.add(box(0.025, ch - 0.24, 0.025, mat('#3a4859'), x - cw / 2 + 0.08, 0.07 + ch / 2, z + cd / 2 + 0.02));
      g.add(box(0.03, 0.14, 0.035, mat('#94a3b8', { roughness: 0.3, metalness: 0.7 }), x + cw / 2 - 0.08, 0.07 + ch / 2, z + cd / 2 + 0.03));
      // lampu status kecil di belakang (tetap terlihat saat kamera diputar)
      g.add(box(cw - 0.3, 0.025, 0.02, glowMat('#3ddc84', 0.8), x, 0.07 + ch - 0.08, z - cd / 2 - 0.012));
      // LED putih di atas kabinet
      g.add(box(cw - 0.36, 0.022, 0.02, glowMat('#e0f2fe', 0.9), x, 0.07 + ch + 0.012, z + cd / 2 + 0.01));
    }
    return g;
  }

  /* --- AC dinding (di dinding luar) / AC lantai ramping (dinding dalam) --- */
  function buildAC(f) {
    const g = new THREE.Group();
    const w = f.w * TILE;
    const cx = f.x * TILE + w / 2;
    if (f.y < 2) {
      // wall-mounted split di dinding luar utara
      g.position.set(cx, 1.06, f.y * TILE + 0.2);
      g.add(box(w - 0.25, 0.3, 0.22, WHITE, 0, 0, 0));
      g.add(box(w - 0.45, 0.05, 0.24, mat('#9fb3c8'), 0, -0.14, 0.01));
      g.add(box(0.06, 0.03, 0.02, glowMat('#38bdf8'), w / 2 - 0.34, -0.04, 0.115));
    } else {
      // standing floor AC ramping menempel dinding dalam
      g.position.set(cx, 0, f.y * TILE + 0.28);
      g.add(box(w - 0.4, 1.0, 0.34, WHITE, 0, 0.5, 0));
      g.add(box(w - 0.56, 0.62, 0.03, mat('#94a3b8'), 0, 0.56, 0.175));
      for (let i = 0; i < 5; i++) g.add(box(w - 0.66, 0.025, 0.02, mat('#334155'), 0, 0.36 + i * 0.09, 0.19));
      g.add(box(0.08, 0.03, 0.02, glowMat('#38bdf8'), 0, 0.92, 0.18));
    }
    return g;
  }

  /* --- AC portable berdiri --- */
  function buildACStand(f) {
    const g = new THREE.Group();
    g.position.set(f.x * TILE + f.w * TILE / 2, 0, f.y * TILE + f.h * TILE / 2);
    g.add(box(0.5, 0.82, 0.42, mat('#e2e8f0', { roughness: 0.5 }), 0, 0.47, 0));
    g.add(box(0.4, 0.26, 0.03, mat('#94a3b8'), 0, 0.72, 0.215));
    for (let i = 0; i < 4; i++) g.add(box(0.045, 0.2, 0.03, mat('#0f172a'), -0.14 + i * 0.093, 0.72, 0.235));
    g.add(box(0.05, 0.05, 0.02, glowMat('#38bdf8'), 0, 0.5, 0.22));
    for (const sx of [-0.18, 0.18]) for (const sz of [-0.14, 0.14]) g.add(cyl(0.05, 0.05, 0.05, 8, mat('#475569'), sx, 0.04, sz));
    return g;
  }

  /* --- tanaman hias: daun bergoyang tertiup angin --- */
  function buildPlant(f) {
    const g = new THREE.Group();
    g.position.set(f.x * TILE + TILE / 2, 0, f.y * TILE + TILE / 2);
    g.add(cyl(0.2, 0.15, 0.28, 10, mat('#a76f43'), 0, 0.14, 0));
    g.add(cyl(0.21, 0.21, 0.04, 10, mat('#c48a58'), 0, 0.28, 0));
    g.add(cyl(0.17, 0.17, 0.02, 10, mat('#3a2c1c'), 0, 0.3, 0));
    const leafA = mat('#2f9e5f', { roughness: 0.75 }), leafB = mat('#46c07c', { roughness: 0.75 });
    g.add(cyl(0.025, 0.035, 0.32, 6, mat('#5b6b3a'), 0, 0.45, 0));
    const crown = new THREE.Group(); crown.position.set(0, 0.6, 0);
    crown.userData.dynamic = true;
    crown.add(sph(0.21, leafA, 0, 0.02, 0, 10, 8));
    crown.add(sph(0.17, leafB, -0.17, -0.05, 0.1, 10, 8));
    crown.add(sph(0.17, leafA, 0.16, -0.04, -0.1, 10, 8));
    crown.add(sph(0.15, leafB, 0.04, 0.2, 0.04, 10, 8));
    g.add(crown);
    const ph = f.x * 0.7 + f.y * 1.3;
    animFurn.push({ update(t) {
      crown.rotation.z = Math.sin(t * 1.1 + ph) * 0.07 + Math.sin(t * 2.3 + ph) * 0.02;
      crown.rotation.x = Math.cos(t * 0.9 + ph) * 0.05;
      crown.scale.setScalar(1 + Math.sin(t * 1.4 + ph) * 0.025);
    } });
    return g;
  }

  /* --- dispenser: gelembung air naik + LED indikator --- */
  function buildDispenser(f) {
    const g = new THREE.Group();
    g.position.set(f.x * TILE + TILE / 2, 0, f.y * TILE + TILE / 2);
    g.add(box(0.42, 0.74, 0.42, WHITE, 0, 0.37, 0));
    g.add(box(0.34, 0.16, 0.03, mat('#94a3b8'), 0, 0.5, 0.215));
    g.add(box(0.06, 0.05, 0.04, mat('#ef4444'), -0.08, 0.52, 0.23));
    g.add(box(0.06, 0.05, 0.04, mat('#3b82f6'), 0.08, 0.52, 0.23));
    g.add(cyl(0.14, 0.14, 0.34, 12, mat('#7dd3fc', { roughness: 0.15, metalness: 0.1, emissive: '#2a7fa8', emissiveIntensity: 0.25 }), 0, 0.92, 0));
    g.add(cyl(0.06, 0.06, 0.04, 8, mat('#38bdf8'), 0, 1.1, 0));
    // gelembung
    const bubMat = new THREE.MeshBasicMaterial({ color: '#e0f7ff', transparent: true, opacity: 0.55, depthWrite: false });
    const bubbles = new THREE.Group(); bubbles.userData.dynamic = true; g.add(bubbles);
    for (let i = 0; i < 5; i++) {
      const b = sph(0.018, bubMat, 0, 0, 0, 6, 5);
      bubbles.add(b);
    }
    animFurn.push({ update(t) {
      bubbles.children.forEach((b, i) => {
        const ph = (t * 0.32 + i * 0.2) % 1;
        const a = i * 1.7 + t * 0.6;
        b.position.set(Math.cos(a) * 0.07, 0.77 + ph * 0.3, Math.sin(a) * 0.07);
        b.scale.setScalar(0.6 + Math.sin(ph * Math.PI) * 0.9);
      });
    } });
    return g;
  }

  function buildFridge(f) {
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    const bw = w - 0.45, bd = d - 0.45, bh = 1.15;
    g.add(box(bw, bh, bd, mat('#dbe5ee', { roughness: 0.35, metalness: 0.25 }), 0, bh / 2, 0));
    g.add(box(bw - 0.06, 0.03, bd - 0.06, mat('#aebfd0'), 0, 0.78, 0));
    // pintu (depan +z)
    g.add(box(bw - 0.14, 0.32, 0.03, mat('#e8eff5', { roughness: 0.3, metalness: 0.2 }), 0, 0.97, bd / 2 + 0.01));
    g.add(box(bw - 0.14, 0.66, 0.03, mat('#e8eff5', { roughness: 0.3, metalness: 0.2 }), 0, 0.43, bd / 2 + 0.01));
    g.add(box(0.04, 0.26, 0.05, mat('#7d93a9'), bw / 2 - 0.16, 0.96, bd / 2 + 0.04));
    g.add(box(0.04, 0.3, 0.05, mat('#7d93a9'), bw / 2 - 0.16, 0.45, bd / 2 + 0.04));
    g.add(box(bw - 0.3, 0.03, 0.02, mat('#8fa3b8'), 0, 0.1, bd / 2 + 0.02));
    return g;
  }

  function buildCounter(f) {
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    g.add(box(w - 0.3, 0.08, d - 0.14, mat('#6b5a45'), 0, 0.04, 0));
    g.add(box(w - 0.24, 0.78, d - 0.14, mat('#d9c8ad', { roughness: 0.72 }), 0, 0.47, 0));
    g.add(box(w - 0.1, 0.06, d - 0.04, mat('#f2e9d8', { roughness: 0.45 }), 0, 0.85, 0));
    // panel pintu kabinet di sisi timur (+x)
    for (let i = 0; i < 3; i++) {
      const z = -d / 2 + 1.1 + i * ((d - 2.2) / 2);
      g.add(box(0.025, 0.64, (d - 2.2) / 2 - 0.14, mat('#cbb894', { roughness: 0.7 }), (w - 0.24) / 2 + 0.012, 0.46, z));
      g.add(box(0.03, 0.03, 0.18, mat('#64748b'), (w - 0.24) / 2 + 0.03, 0.68, z));
    }
    return g;
  }

  /* --- appliance di atas counter (menghadap +x) --- */
  function buildCoffee(f) {
    const g = new THREE.Group();
    g.position.set(f.x * TILE + f.w * TILE - 0.55, 0.88, f.y * TILE + f.h * TILE / 2);
    g.add(box(0.34, 0.38, 0.44, mat('#2b3345', { roughness: 0.4, metalness: 0.5 }), 0, 0.19, 0));
    g.add(box(0.36, 0.04, 0.48, STEEL, 0, 0.4, 0));
    g.add(box(0.2, 0.04, 0.32, STEEL, 0.16, 0.09, 0));
    g.add(box(0.1, 0.08, 0.12, STEEL, 0.19, 0.24, 0.08));
    g.add(cyl(0.015, 0.015, 0.12, 6, STEEL, 0.2, 0.17, -0.12));
    g.add(box(0.02, 0.05, 0.07, glowMat('#38bdf8'), 0.175, 0.33, 0.13));
    g.add(cyl(0.035, 0.03, 0.06, 8, WHITE, 0.17, 0.07, 0.06));
    // uap (dinamis)
    const steam = new THREE.Group();
    const sm = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3, depthWrite: false });
    for (let i = 0; i < 3; i++) steam.add(sph(0.045, sm, 0, 0, 0, 6, 5));
    steam.position.set(0.19, 0.4, 0.06);
    steam.userData.dynamic = true;
    g.add(steam);
    animFurn.push({
      update(t) {
        steam.children.forEach((s, i) => {
          const ph = (t * 0.45 + i * 0.33) % 1;
          s.position.y = ph * 0.42;
          s.position.x = Math.sin(t * 2 + i * 2) * 0.04;
          s.scale.setScalar(0.6 + ph * 0.9);
        });
      }
    });
    return g;
  }

  function buildMicrowave(f) {
    const g = new THREE.Group();
    g.position.set(f.x * TILE + f.w * TILE - 0.5, 0.88, f.y * TILE + f.h * TILE / 2);
    g.add(box(0.34, 0.3, 0.5, mat('#dfe5ec', { roughness: 0.4, metalness: 0.3 }), 0, 0.15, 0));
    const winMat = new THREE.MeshBasicMaterial({ color: '#141b26' });
    g.add(box(0.02, 0.2, 0.3, winMat, 0.17, 0.15, -0.06));
    // piringan berputar di dalam (kelihatan dari kaca depan)
    const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.015, 12), mat('#f59e0b', { emissive: '#f59e0b', emissiveIntensity: 0.5 }));
    plate.rotation.z = Math.PI / 2; plate.position.set(0.185, 0.15, -0.06); plate.userData.dynamic = true;
    g.add(plate);
    g.add(box(0.02, 0.22, 0.03, mat('#8b98aa'), 0.175, 0.15, 0.15));
    const ledMat = new THREE.MeshBasicMaterial({ color: '#38bdf8' });
    g.add(box(0.015, 0.03, 0.04, ledMat, 0.172, 0.22, 0.2));
    animFurn.push({ update(t) {
      plate.rotation.y = t * 3;
      const on = Math.sin(t * 1.3) > -0.2;
      winMat.color.setHex(on ? '#4a2f08' : '#141b26');
      ledMat.color.setHex(Math.floor(t * 2.5) % 2 ? '#38bdf8' : '#0e3a55');
    } });
    return g;
  }

  function buildToaster(f) {
    const g = new THREE.Group();
    g.position.set(f.x * TILE + f.w * TILE - 0.5, 0.88, f.y * TILE + f.h * TILE / 2);
    g.add(box(0.24, 0.17, 0.34, mat('#c2410c', { roughness: 0.35, metalness: 0.4 }), 0, 0.085, 0));
    g.add(box(0.13, 0.02, 0.25, mat('#5a1f0a'), 0, 0.175, 0));
    const ledMat = new THREE.MeshBasicMaterial({ color: '#fbbf24' });
    g.add(box(0.02, 0.03, 0.05, ledMat, 0.13, 0.08, 0.12));
    // roti muncul-tenggelam + lampu berdenyut
    const bread = new THREE.Group(); bread.userData.dynamic = true; g.add(bread);
    bread.add(box(0.1, 0.14, 0.22, mat('#e7c07a', { roughness: 0.8 }), 0, 0.24, 0));
    animFurn.push({ update(t) {
      const up = Math.max(0, Math.sin(t * 0.55)) ** 2;
      bread.position.y = -0.05 + up * 0.1;
      ledMat.color.setHex(Math.floor(t * 2) % 2 ? '#fbbf24' : '#7c4a06');
    } });
    return g;
  }

  function buildSink(f) {
    const g = new THREE.Group();
    g.position.set(f.x * TILE + f.w * TILE - 0.5, 0.88, f.y * TILE + f.h * TILE / 2);
    g.add(box(0.5, 0.025, 0.62, mat('#cfd8e3', { roughness: 0.25, metalness: 0.6 }), 0, 0.012, 0));
    g.add(box(0.36, 0.03, 0.46, mat('#8fa3b8', { roughness: 0.2, metalness: 0.6 }), 0.02, 0.008, 0));
    g.add(cyl(0.018, 0.018, 0.24, 6, STEEL, -0.17, 0.13, 0));
    g.add(box(0.16, 0.025, 0.025, STEEL, -0.1, 0.24, 0));
    return g;
  }

  function buildVending(f) {
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    const bw = w - 0.4, bh = 1.26, bd = 0.82;
    g.add(box(bw, bh, bd, mat('#b94444', { roughness: 0.5 }), 0, bh / 2, 0));
    g.add(box(bw - 0.06, 0.04, bd - 0.06, mat('#8f3232'), 0, bh + 0.02, 0));
    // panel kaca depan (+z)
    g.add(box(bw - 0.3, 0.74, 0.03, mat('#0d1622', { roughness: 0.15, metalness: 0.4 }), -0.08, 0.8, bd / 2 + 0.005));
    const cans = ['#f43f5e', '#f59e0b', '#22c55e', '#38bdf8', '#e879f9', '#fbbf24'];
    for (let r = 0; r < 4; r++) for (let c = 0; c < 5; c++) {
      g.add(box(0.11, 0.13, 0.03, glowMat(cans[(r + c) % cans.length], 0.85), -0.08 - (bw - 0.62) / 2 + c * ((bw - 0.62) / 4), 0.56 + r * 0.16, bd / 2 + 0.024));
    }
    g.add(box(0.18, 0.5, 0.035, mat('#1f2937'), bw / 2 - 0.22, 0.84, bd / 2 + 0.012));
    const keyMat = new THREE.MeshBasicMaterial({ color: '#22d3ee' });
    g.add(box(0.07, 0.04, 0.02, keyMat, bw / 2 - 0.22, 0.98, bd / 2 + 0.032));
    g.add(box(0.04, 0.1, 0.02, mat('#0b0f16'), bw / 2 - 0.22, 0.86, bd / 2 + 0.032));
    g.add(box(0.5, 0.14, 0.03, mat('#1f2937'), -0.08, 0.22, bd / 2 + 0.005));
    // strip lampu atas berdenyut (seperti lampu display yang menyala)
    const stripMat = new THREE.MeshBasicMaterial({ color: '#fca5a5' });
    g.add(box(bw - 0.3, 0.1, 0.025, stripMat, 0, bh - 0.12, bd / 2 + 0.012));
    // kaleng jatuh sesekali dari rak
    const drop = box(0.1, 0.12, 0.03, glowMat('#38bdf8', 0.9), -0.08, 0.3, bd / 2 + 0.03);
    drop.userData.dynamic = true;
    g.add(drop);
    animFurn.push({ update(t) {
      stripMat.color.setHex(Math.sin(t * 2.4) > 0 ? '#fca5a5' : '#f87171');
      keyMat.color.setHex(Math.floor(t * 2) % 2 ? '#22d3ee' : '#0e4f5c');
      const cyc = (t * 0.16 + f.y * 0.3) % 1;
      drop.visible = cyc < 0.14;
      drop.position.y = 0.56 - (cyc / 0.14) * 0.32;
      drop.position.x = -0.08 + (Math.floor(t * 0.16) % 5 - 2) * ((bw - 0.62) / 4);
      drop.rotation.z = cyc * 6;
    } });
    return g;
  }

  function buildShelf(f) {
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    const h = 1.0;
    g.add(box(w - 0.22, h, d - 0.26, mat('#7a5a3a', { roughness: 0.75 }), 0, h / 2, 0));
    g.add(box(w - 0.36, h - 0.14, 0.02, mat('#4a3118'), 0, h / 2, d / 2 - 0.125));
    const cols = ['#f43f5e', '#f59e0b', '#22c55e', '#38bdf8'];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        g.add(box((w - 0.6) / 3 - 0.05, 0.16, 0.16, mat(cols[(i + j) % cols.length], { roughness: 0.6 }), -(w - 0.6) / 2 + j * ((w - 0.6) / 3), 0.2 + i * 0.28, d / 2 - 0.12));
      }
    }
    return g;
  }

  function buildBookshelf(f) {
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    const h = 1.05;
    g.add(box(w - 0.16, h, d - 0.2, mat('#6b4a2f'), 0, h / 2, 0));
    g.add(box(w - 0.3, h - 0.12, 0.02, mat('#4a3118'), 0, h / 2, d / 2 - 0.095));
    const cols = ['#f43f5e', '#f59e0b', '#22c55e', '#38bdf8', '#e879f9', '#fbbf24'];
    for (let s = 0; s < 3; s++) {
      for (let i = 0; i < 4; i++) {
        g.add(box(0.07, 0.2, 0.14, mat(cols[(s + i) % cols.length]), -(w - 0.5) / 2 + i * 0.11, 0.2 + s * 0.3, d / 2 - 0.1));
      }
    }
    return g;
  }

  /* --- lampu lantai: tudung bergoyang halus + cahaya berdenyut --- */
  function buildLamp(f) {
    const g = new THREE.Group();
    g.position.set(f.x * TILE + TILE / 2, 0, f.y * TILE + TILE / 2);
    g.add(cyl(0.15, 0.17, 0.035, 12, mat('#b45309'), 0, 0.02, 0));
    g.add(cyl(0.02, 0.02, 0.95, 6, mat('#94a3b8'), 0, 0.5, 0));
    const shadeMat = new THREE.MeshStandardMaterial({ color: '#ffe1ad', emissive: new THREE.Color('#ffcf8a'), emissiveIntensity: 0.9, roughness: 0.6 });
    const shade = cyl(0.13, 0.2, 0.22, 14, shadeMat, 0, 1.04, 0);
    shade.userData.dynamic = true;
    g.add(shade);
    // pendar cahaya lembut di lantai
    const halo = new THREE.Mesh(new THREE.CircleGeometry(0.7, 24), new THREE.MeshBasicMaterial({ color: '#ffd9a0', transparent: true, opacity: 0.1, depthWrite: false }));
    halo.rotation.x = -Math.PI / 2; halo.position.y = 0.028; halo.userData.dynamic = true;
    g.add(halo);
    animFurn.push({ update(t) {
      const s = 0.92 + 0.08 * Math.sin(t * 2.2);
      shadeMat.emissiveIntensity = s;
      halo.material.opacity = 0.07 + 0.05 * Math.sin(t * 2.2);
      const hs = 0.9 + 0.1 * Math.sin(t * 2.2);
      halo.scale.set(hs, hs, 1);
    } });
    return g;
  }

  function buildVanity(f) {
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    g.add(box(w - 0.24, 0.78, d - 0.34, mat('#d7e2ec', { roughness: 0.5 }), 0, 0.39, 0));
    g.add(box(w - 0.12, 0.06, d - 0.22, mat('#eef3f8', { roughness: 0.35 }), 0, 0.82, 0));
    for (const bx of [-w * 0.22, w * 0.22]) {
      g.add(cyl(0.15, 0.12, 0.04, 12, mat('#c9d6e2'), bx, 0.87, 0));
      g.add(cyl(0.018, 0.018, 0.16, 6, STEEL, bx, 0.94, -d / 2 + 0.24));
      g.add(box(0.03, 0.025, 0.12, STEEL, bx, 1.02, -d / 2 + 0.29));
    }
    // cermin + lampu di dinding utara
    g.add(box(w - 0.6, 0.66, 0.04, mat('#9fb3c8', { roughness: 0.1, metalness: 0.85 }), 0, 1.3, -d / 2 + 0.12));
    g.add(box(w - 0.5, 0.035, 0.06, glowMat('#eaf4ff', 0.95), 0, 1.66, -d / 2 + 0.14));
    return g;
  }

  function buildStall(f) {
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    const ph = 1.02;
    const pm = mat('#b9c6d4', { roughness: 0.62 });
    const pmD = mat('#8fa3b8', { roughness: 0.62 });
    g.add(box(0.06, ph, d - 0.08, pm, -w / 2 + 0.05, ph / 2, 0));
    g.add(box(0.06, ph, d - 0.08, pm, w / 2 - 0.05, ph / 2, 0));
    g.add(box(w, ph, 0.06, pm, 0, ph / 2, d / 2 - 0.05));
    // pintu setengah terbuka (sisi utara)
    g.add(box(0.05, ph - 0.06, 0.46, pmD, -w / 2 + 0.12, (ph - 0.06) / 2, -d / 2 + 0.3));
    // toilet bowl
    g.add(box(0.42, 0.4, 0.16, WHITE, 0, 0.42, d / 2 - 0.2));
    g.add(cyl(0.2, 0.15, 0.3, 14, WHITE, 0, 0.18, d / 2 - 0.52));
    g.add(cyl(0.21, 0.21, 0.05, 14, mat('#f8fafc', { roughness: 0.3 }), 0, 0.35, d / 2 - 0.52));
    g.add(box(0.36, 0.03, 0.3, mat('#e2e8f0', { roughness: 0.3 }), 0, 0.4, d / 2 - 0.2));
    // indikator terisi/kosong (dinamis)
    const ind = new THREE.Group();
    const on = sph(0.045, glowMat('#ef4444'), 0, 0, 0, 8, 6);
    const off = sph(0.045, glowMat('#22c55e'), 0, 0, 0, 8, 6);
    ind.add(on, off);
    ind.position.set(0, ph + 0.08, -d / 2 + 0.12);
    ind.userData.dynamic = true;
    g.add(ind);
    animFurn.push({
      update() {
        const occ = !!(api.slotOwner && api.slotOwner.toilet && api.slotOwner.toilet[f.slot]);
        on.visible = occ; off.visible = !occ;
      }
    });
    return g;
  }

  function buildUrinal(f) {
    const g = new THREE.Group();
    g.position.set(f.x * TILE + TILE / 2, 0, f.y * TILE + TILE / 2);
    // menempel dinding barat (x-)
    g.add(box(0.06, 0.62, 0.42, mat('#dbe4ee', { roughness: 0.4 }), -0.34, 0.74, 0));
    g.add(box(0.26, 0.44, 0.36, WHITE, -0.18, 0.7, 0));
    g.add(box(0.12, 0.2, 0.26, mat('#c3d3e2'), -0.06, 0.74, 0));
    g.add(box(0.07, 0.07, 0.07, STEEL, -0.3, 1.1, 0));
    return g;
  }

  /* --- TV dinding (orientasi otomatis: dinding utara → +z, selatan → -z) --- */
  let tvWallMat = null, tvWallTex = null, tvWallCtx = null, tvWallCanvas = null, tvWallLast = -1;
  function drawTVWallFrame(t) {
    const g = tvWallCtx, W = 512, H = 128;
    const F = '"Segoe UI",system-ui,sans-serif';
    g.fillStyle = '#0f2440'; g.fillRect(0, 0, W, H);
    // slide kiri: judul + baris yang berganti
    g.fillStyle = 'rgba(255,255,255,.94)'; g.fillRect(22, 16, 186, 96);
    g.fillStyle = '#3b82f6'; g.fillRect(36, 28, 84, 10);
    g.fillStyle = '#94a3b8';
    for (let i = 0; i < 3; i++) {
      const w = [128, 96, 112][i] * (0.7 + 0.3 * Math.sin(t * 1.2 + i));
      g.fillRect(36, 50 + i * 16, w, 6);
    }
    g.fillStyle = '#0f172a'; g.font = `800 11px ${F}`;
    g.fillText('SPRINT ' + (12 + Math.floor(t * 0.1) % 4), 150, 36);
    // grafik kanan: garis tren yang hidup + bar
    const bx0 = 228, bx1 = 496, by0 = 30, by1 = 92;
    g.strokeStyle = 'rgba(56,189,248,.18)'; g.lineWidth = 1;
    for (let i = 0; i <= 4; i++) { g.beginPath(); g.moveTo(bx0, by0 + i * (by1 - by0) / 4); g.lineTo(bx1, by0 + i * (by1 - by0) / 4); g.stroke(); }
    g.strokeStyle = '#38bdf8'; g.lineWidth = 3; g.beginPath();
    for (let i = 0; i <= 12; i++) {
      const x = bx0 + i * (bx1 - bx0) / 12;
      const y = by1 - 8 - (0.5 + 0.42 * Math.sin(t * 1.1 + i * 0.55)) * (by1 - by0 - 10);
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.stroke();
    // titik ujung berdenyut
    const lx = bx1, ly = by1 - 8 - (0.5 + 0.42 * Math.sin(t * 1.1 + 12 * 0.55)) * (by1 - by0 - 10);
    g.fillStyle = '#7dd3fc'; g.beginPath(); g.arc(lx, ly, 4 + Math.sin(t * 5) * 1.2, 0, 7); g.fill();
    g.fillStyle = 'rgba(34,197,94,.9)'; g.fillRect(bx0, by1 + 6, (bx1 - bx0) * ((t * 0.12) % 1), 4);
    g.fillStyle = '#22c55e'; g.font = `800 16px ${F}`; g.fillText('Q4 REVIEW · ' + (68 + Math.floor(6 * Math.sin(t * 0.5))) + '%', bx0, 120);
    g.fillStyle = '#93c5fd'; g.font = `600 11px ${F}`; g.fillText('live metrics', bx1 - 74, 22);
  }
  function buildTVWall(f) {
    if (!tvWallMat) {
      tvWallCanvas = document.createElement('canvas'); tvWallCanvas.width = 512; tvWallCanvas.height = 128;
      tvWallCtx = tvWallCanvas.getContext('2d');
      drawTVWallFrame(0);
      tvWallTex = new THREE.CanvasTexture(tvWallCanvas); tvWallTex.colorSpace = THREE.SRGBColorSpace; tvWallTex.anisotropy = 4;
      tvWallMat = new THREE.MeshBasicMaterial({ map: tvWallTex });
      animFurn.push({ update(t) {
        if (t - tvWallLast > 0.12) { tvWallLast = t; drawTVWallFrame(t); tvWallTex.needsUpdate = true; }
      } });
    }
    const g = new THREE.Group();
    const w = f.w * TILE;
    const cx = f.x * TILE + w / 2;
    const south = f.y > 20;
    const z = f.y * TILE + (south ? 0.95 : 0.05);
    const gy = 1.0;
    g.position.set(cx, 0, z);
    if (south) g.rotation.y = Math.PI;
    g.add(box(w, 0.58, 0.08, mat('#0b0f18'), 0, gy, 0));
    g.add(plane(w - 0.14, 0.48, tvWallMat, 0, gy, 0.045));
    g.add(box(w * 0.46, 0.05, 0.1, mat('#1f2937'), 0, gy - 0.38, 0.02));
    return g;
  }

  function buildProj(f) {
    const g = new THREE.Group();
    g.position.set(f.x * TILE + f.w * TILE / 2, 0, f.y * TILE + f.h * TILE / 2);
    g.add(box(0.56, 0.12, 0.4, WHITE, 0, 0.78, 0));
    const lens = new THREE.MeshBasicMaterial({ color: '#cfe4ff' });
    g.add(cyl(0.06, 0.06, 0.05, 8, lens, 0, 0.78, -0.23));
    g.add(box(0.08, 0.7, 0.08, mat('#64748b'), 0, 0.35, 0.1));
    g.add(box(0.4, 0.04, 0.3, mat('#64748b'), 0, 0.02, 0.1));
    // berkas cahaya tipis + kedip lensa
    const coneMat = new THREE.MeshBasicMaterial({ color: '#cfe4ff', transparent: true, opacity: 0.06, depthWrite: false, side: THREE.DoubleSide });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.75, 2.1, 14, 1, true), coneMat);
    cone.position.set(0, 1.5, -1.15); cone.rotation.x = Math.PI / 2.7; cone.userData.dynamic = true;
    g.add(cone);
    animFurn.push({ update(t) {
      coneMat.opacity = 0.045 + 0.025 * Math.sin(t * 1.6);
      lens.color.setHex(Math.sin(t * 2) > 0 ? '#e0f2fe' : '#93c5fd');
    } });
    return g;
  }

  function buildPodium(f) {
    const g = new THREE.Group();
    g.position.set(f.x * TILE + TILE / 2, 0, f.y * TILE + TILE / 2);
    g.add(box(0.46, 0.06, 0.4, mat(WOOD_D), 0, 0.03, 0));
    g.add(box(0.34, 0.72, 0.28, mat('#7a4a2b'), 0, 0.42, 0));
    const top = box(0.56, 0.05, 0.42, mat('#9a6a3d'), 0, 0.84, -0.02);
    top.rotation.x = 0.22; g.add(top);
    return g;
  }

  function buildWhiteboard(f) {
    const g = new THREE.Group();
    const w = f.w * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + f.h * TILE / 2);
    const bw = w - 0.25, bh = 0.82, by = 0.98;
    g.add(box(bw + 0.06, bh + 0.06, 0.05, mat('#b6c2d2'), 0, by, 0));
    // papan tulis = kanvas yang digambar ulang (coretan bergerak seperti sedang ditulis)
    const c = document.createElement('canvas'); c.width = 512; c.height = 160;
    const wg = c.getContext('2d');
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const drawWB = (t) => {
      wg.fillStyle = '#f8fafc'; wg.fillRect(0, 0, 512, 160);
      wg.lineCap = 'round'; wg.lineWidth = 5;
      const lines = [
        ['#ef4444', [[28, 42], [150, 38], [236, 46]]],
        ['#3b82f6', [[30, 82], [120, 76], [210, 84], [300, 78]]],
        ['#22c55e', [[30, 122], [170, 118], [260, 126]]],
      ];
      const prog = (t * 0.28) % 1.6; // 0..1.6 → gambar ulang berurutan lalu jeda
      lines.forEach(([col, pts], li) => {
        const p = clamp((prog - li * 0.35) * 1.6, 0, 1);
        if (p <= 0) return;
        wg.strokeStyle = col; wg.beginPath(); wg.moveTo(pts[0][0], pts[0][1]);
        const seg = (pts.length - 1) * p;
        for (let i = 1; i < pts.length; i++) {
          const k = clamp(seg - (i - 1), 0, 1);
          if (k <= 0) break;
          wg.lineTo(pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k + Math.sin(i + t * 2) * 3);
        }
        wg.stroke();
        if (p < 1) { wg.fillStyle = col; wg.beginPath(); wg.arc(pts[0][0] + (pts[1][0] - pts[0][0]) * Math.min(1, seg), pts[0][1], 5, 0, 7); wg.fill(); }
      });
      // sticky notes + sketsa
      wg.fillStyle = '#fde68a'; wg.fillRect(340, 30, 44, 40);
      wg.fillStyle = '#fbcfe8'; wg.fillRect(396, 44, 44, 40);
      wg.fillStyle = '#bfdbfe'; wg.fillRect(368, 88, 44, 40);
      wg.strokeStyle = '#1e293b'; wg.lineWidth = 3;
      const sk = clamp((prog - 1.05) * 3, 0, 1);
      if (sk > 0) {
        wg.beginPath(); wg.arc(448, 112, 20, 0, Math.PI * 2 * sk); wg.stroke();
        wg.beginPath(); wg.moveTo(448, 92); wg.lineTo(448 + 24 * sk, 78); wg.stroke();
      }
    };
    drawWB(0);
    const board = plane(bw, bh, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.4 }), 0, by, 0.028);
    board.userData.dynamic = true;
    g.add(board);
    // baki + spidol
    g.add(box(bw * 0.8, 0.04, 0.1, mat('#94a3b8'), 0, by - bh / 2 - 0.04, 0.07));
    g.add(box(0.14, 0.03, 0.03, mat('#ef4444'), -bw * 0.1, by - bh / 2 - 0.01, 0.07));
    g.add(box(0.14, 0.03, 0.03, mat('#3b82f6'), bw * 0.06, by - bh / 2 - 0.01, 0.07));
    // kaki
    for (const sx of [-1, 1]) {
      g.add(box(0.06, by - bh / 2, 0.06, mat('#94a3b8'), sx * (bw / 2 - 0.2), (by - bh / 2) / 2, 0));
      g.add(box(0.08, 0.05, 0.5, mat('#64748b'), sx * (bw / 2 - 0.2), 0.025, 0));
    }
    animFurn.push({ update(t) {
      if (t - (tex.userData.lastT || 0) > 0.16) { tex.userData.lastT = t; drawWB(t); tex.needsUpdate = true; }
    } });
    return g;
  }

  /* --- TV lounge: layar animasi + lampu berdenyut --- */
  function buildTV(f) {
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    g.add(box(1.3, 0.34, 0.42, mat('#2b2433', { roughness: 0.6 }), 0, 0.2, 0));
    g.add(box(0.9, 0.04, 0.1, mat('#64748b'), 0, 0.5, 0));
    g.add(box(0.1, 0.2, 0.1, mat('#64748b'), 0, 0.6, 0));
    g.add(box(1.5, 0.62, 0.06, mat('#0b0f18'), 0, 1.0, 0));
    const c = document.createElement('canvas'); c.width = 256; c.height = 128;
    const tg = c.getContext('2d');
    drawTVTex(tg, 0);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const screenMat = new THREE.MeshBasicMaterial({ map: tex });
    const scr = plane(1.4, 0.52, screenMat, 0, 1.0, 0.035);
    scr.userData.dynamic = true;
    g.add(scr);
    g.add(box(1.1, 0.04, 0.05, mat('#1f2937'), 0, 0.66, 0.04));
    // pendar cahaya TV di lantai (berubah warna mengikuti layar)
    const haloMat = new THREE.MeshBasicMaterial({ color: '#5f9ff0', transparent: true, opacity: 0.08, depthWrite: false });
    const halo = new THREE.Mesh(new THREE.CircleGeometry(1.4, 24), haloMat);
    halo.rotation.x = -Math.PI / 2; halo.position.set(0, 0.03, 0.9); halo.userData.dynamic = true;
    g.add(halo);
    let acc = 0;
    const tint = ['#5f9ff0', '#a78bfa', '#f472b6', '#fbbf24'];
    animFurn.push({ update(t, dt) {
      acc += dt;
      if (acc > 0.16) { acc = 0; drawTVTex(tg, t); tex.needsUpdate = true; }
      haloMat.color.set(tint[Math.floor(t * 0.4) % tint.length]);
      haloMat.opacity = 0.06 + 0.03 * Math.sin(t * 2.2);
    } });
    return g;
  }

  function buildBeanbag(f) {
    const g = new THREE.Group();
    g.position.set(f.x * TILE + TILE / 2, 0, f.y * TILE + TILE / 2);
    const s = sph(0.38, mat(f.c || '#8fae9b', { roughness: 0.92 }), 0, 0.24, 0, 14, 10);
    s.scale.set(1, 0.62, 1); g.add(s);
    return g;
  }

  function buildCouch(f) {
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    const c = f.c2 ? '#83705a' : '#a86b8e';
    const cd = f.c2 ? '#6d5b46' : '#8f5a7a';
    const cm = mat(c, { roughness: 0.92 }), cdm = mat(cd, { roughness: 0.92 });
    g.add(box(w - 0.2, 0.22, d - 0.3, cdm, 0, 0.15, 0.04));
    g.add(box(w / 2 - 0.16, 0.14, d - 0.5, cm, -w / 4 + 0.02, 0.36, 0.1));
    g.add(box(w / 2 - 0.16, 0.14, d - 0.5, cm, w / 4 - 0.02, 0.36, 0.1));
    g.add(box(w - 0.12, 0.5, 0.2, cdm, 0, 0.52, -d / 2 + 0.16));
    g.add(box(0.18, 0.44, d - 0.24, cdm, -w / 2 + 0.12, 0.38, 0.02));
    g.add(box(0.18, 0.44, d - 0.24, cdm, w / 2 - 0.12, 0.38, 0.02));
    // bantal
    for (const sx of [-1, 1]) {
      const p = box(0.34, 0.28, 0.1, mat('#f5e6ef', { roughness: 0.95 }), sx * (w / 2 - 0.55), 0.52, -d / 2 + 0.36);
      p.rotation.x = -0.25; g.add(p);
    }
    return g;
  }

  function buildCouch2(f) {
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    g.add(box(w - 0.24, 0.22, d - 0.3, mat('#6d5b46', { roughness: 0.92 }), 0, 0.15, 0));
    g.add(box(w - 0.36, 0.14, d - 0.5, mat('#83705a', { roughness: 0.92 }), 0, 0.36, 0.06));
    g.add(box(0.18, 0.44, d - 0.24, mat('#6d5b46', { roughness: 0.92 }), -w / 2 + 0.18, 0.38, 0));
    return g;
  }

  function buildFoosball(f) {
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    g.add(box(w - 0.16, 0.2, d - 0.24, mat('#7f5936', { roughness: 0.6 }), 0, 0.72, 0));
    g.add(box(w - 0.44, 0.03, d - 0.54, mat('#2f7d4f'), 0, 0.83, 0));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) g.add(box(0.12, 0.62, 0.12, mat('#6b4a2f'), sx * (w / 2 - 0.2), 0.31, sz * (d / 2 - 0.2)));
    // 4 batang + pemain yang ikut berputar saat batang diputar
    const rods = [];
    for (let i = 0; i < 4; i++) {
      const z = -d / 2 + 0.55 + i * ((d - 1.1) / 3);
      const rod = new THREE.Group(); rod.position.set(0, 0.86, z); rod.userData.dynamic = true;
      rod.add(box(w - 0.36, 0.025, 0.025, mat('#c9ced6'), 0, 0, 0));
      for (let p2 = 0; p2 < 3; p2++) rod.add(cyl(0.05, 0.05, 0.1, 8, mat(i % 2 ? '#f59e0b' : '#38bdf8'), -w / 2 + 0.62 + p2 * ((w - 1.24) / 2), 0, 0));
      g.add(rod); rods.push(rod);
    }
    // bola kecil memantul di lapangan
    const ball = sph(0.045, mat('#f8fafc', { roughness: 0.5 }), 0, 0.87, 0, 8, 6);
    ball.userData.dynamic = true; g.add(ball);
    animFurn.push({ update(t) {
      rods.forEach((r, i) => { r.rotation.x = Math.sin(t * (1.6 + i * 0.35) + i * 1.3) * (0.5 + (i % 2) * 0.3); });
      const bx = Math.sin(t * 1.1) * (w / 2 - 0.7), bz = Math.sin(t * 0.7 + 1) * (d / 2 - 0.7);
      ball.position.set(bx, 0.87 + Math.abs(Math.sin(t * 5)) * 0.02, bz);
    } });
    return g;
  }

  let arcadeMat = null, arcadeTex = null, arcadeCanvas = null;
  function buildArcade(f) {
    if (!arcadeMat) {
      arcadeCanvas = document.createElement('canvas'); arcadeCanvas.width = 96; arcadeCanvas.height = 72;
      arcadeTex = new THREE.CanvasTexture(arcadeCanvas); arcadeTex.colorSpace = THREE.SRGBColorSpace;
      arcadeMat = new THREE.MeshBasicMaterial({ map: arcadeTex });
      animFurn.push({ update(t) {
        // satu kanvas dipakai bersama semua mesin arcade; animasi cukup ~8 fps
        if (t - arcadeMat.userData.lastT > 0.12) {
          arcadeMat.userData.lastT = t;
          drawArcadeTex(arcadeCanvas.getContext('2d'), t + (f.x * 0.4));
          arcadeTex.needsUpdate = true;
        }
      } });
    }
    const g = new THREE.Group();
    const w = f.w * TILE, d = f.h * TILE;
    g.position.set(f.x * TILE + w / 2, 0, f.y * TILE + d / 2);
    const cab = mat('#2a2146', { roughness: 0.55 });
    const cabL = mat('#3a2d63', { roughness: 0.55 });
    g.add(box(w - 0.26, 0.7, d - 0.34, cab, 0, 0.35, 0.02));
    g.add(box(w - 0.2, 0.06, d - 0.28, cabL, 0, 0.72, 0.02));
    g.add(box(w - 0.24, 0.34, 0.18, cabL, 0, 0.92, -d / 2 + 0.28));
    g.add(plane(w - 0.42, 0.24, arcadeMat, 0, 0.93, -d / 2 + 0.375));
    // marquee berdenyut warna
    const marqueeMat = new THREE.MeshStandardMaterial({ color: '#f472b6', emissive: new THREE.Color('#f472b6'), emissiveIntensity: 0.5, roughness: 0.6 });
    g.add(box(w - 0.22, 0.07, 0.14, marqueeMat, 0, 1.12, -d / 2 + 0.26));
    // control deck miring
    const deck = box(w - 0.22, 0.05, 0.24, cab, 0, 0.8, -d / 2 + 0.46);
    deck.rotation.x = 0.3; g.add(deck);
    g.add(cyl(0.025, 0.025, 0.1, 6, mat('#f59e0b'), -0.1, 0.87, -d / 2 + 0.46));
    g.add(sph(0.035, mat('#f43f5e'), -0.1, 0.93, -d / 2 + 0.46, 8, 6));
    g.add(cyl(0.03, 0.03, 0.03, 8, mat('#22d3ee'), 0.1, 0.85, -d / 2 + 0.46));
    const ph = f.x * 1.1;
    const mcols = ['#f472b6', '#38bdf8', '#a78bfa', '#fbbf24'];
    animFurn.push({ update(t) {
      const k = 0.5 + 0.5 * Math.sin(t * 3.2 + ph);
      marqueeMat.emissiveIntensity = 0.35 + k * 0.75;
      marqueeMat.emissive.set(mcols[Math.floor(t * 0.8 + ph) % mcols.length]);
    } });
    return g;
  }

  function buildFan(f) {
    const g = new THREE.Group();
    g.position.set(f.x * TILE + TILE / 2, 0, f.y * TILE + TILE / 2);
    g.add(cyl(0.16, 0.18, 0.04, 12, mat('#cbd5e1'), 0, 0.02, 0));
    g.add(cyl(0.025, 0.025, 1.05, 6, mat('#94a3b8'), 0, 0.54, 0));
    const head = new THREE.Group(); head.position.set(0, 1.12, 0);
    head.userData.dynamic = true;
    g.add(head);
    head.add(new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.025, 8, 20), mat('#cbd5e1')));
    // cincin angin tipis di depan kipas
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.18, 0.24, 18), new THREE.MeshBasicMaterial({ color: '#bae6fd', transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
    ring.position.set(0, 0, 0.08);
    head.add(ring);
    const blades = new THREE.Group(); head.add(blades);
    for (let i = 0; i < 3; i++) {
      const holder = new THREE.Group(); holder.rotation.z = (i * Math.PI * 2) / 3;
      const b = sph(0.11, mat('#38bdf8', { roughness: 0.45 }), 0.12, 0, 0, 8, 6);
      b.scale.set(1.5, 0.36, 0.55); holder.add(b); blades.add(holder);
    }
    animFurn.push({ update(t) {
      blades.rotation.z = t * 9;
      head.rotation.y = Math.sin(t * 0.9) * 0.7;
      // efek "angin": cincin tipis berdenyut di depan kipas
      const s = 1 + 0.12 * Math.sin(t * 5);
      ring.scale.set(s, s, 1);
      ring.material.opacity = 0.14 + 0.12 * (0.5 + 0.5 * Math.sin(t * 5));
    } });
    return g;
  }

  function buildRibbon(f) {
    const g = new THREE.Group();
    const w = f.w * TILE;
    g.position.set(f.x * TILE + w / 2, 0.92, f.y * TILE + f.h * TILE / 2);
    const N = 22, pts = [];
    for (let i = 0; i < N; i++) pts.push(new THREE.Vector3((i / (N - 1) - 0.5) * w, 0, 0));
    const m1 = new THREE.LineBasicMaterial({ color: '#38bdf8', transparent: true, opacity: 0.6 });
    const m2 = new THREE.LineBasicMaterial({ color: '#f472b6', transparent: true, opacity: 0.5 });
    const l1 = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), m1);
    const l2 = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), m2);
    g.add(l1, l2);
    animFurn.push({
      update(t) {
        [l1, l2].forEach((ln, k) => {
          const arr = ln.geometry.attributes.position.array;
          for (let i = 0; i < N; i++) {
            const env = f.taper === 'l' ? (i / (N - 1)) : (1 - i / (N - 1));
            const ph = i * 0.55 + (f.rev ? t * 3.4 : -t * 3.4) + k;
            arr[i * 3 + 1] = Math.sin(ph) * 0.16 * env + (k ? 0.06 : 0);
          }
          ln.geometry.attributes.position.needsUpdate = true;
          ln.material.opacity = (k ? 0.42 : 0.55) + 0.18 * Math.sin(t * 2.2 + k * 1.4);
        });
      }
    });
    return g;
  }

  /* ---------- dispatch builder ---------- */
  for (const f of F) {
    let g = null;
    switch (f.t) {
      case 'desk': g = buildDesk(f); break;
      case 'cyberdesk': g = buildCyberDesk(f); break;
      case 'chair': g = buildChair(f); break;
      case 'table': g = buildTable(f); break;
      case 'bigscreen': g = buildBigScreen(f, 'progress'); break;
      case 'doneboard': g = buildBigScreen(f, 'done'); break;
      case 'attackmap': g = buildAttackMap(f); break;
      case 'rack': g = buildRack(f); break;
      case 'ac': g = buildAC(f); break;
      case 'acstand': g = buildACStand(f); break;
      case 'plant': g = buildPlant(f); break;
      case 'dispenser': g = buildDispenser(f); break;
      case 'fridge': g = buildFridge(f); break;
      case 'counter': g = buildCounter(f); break;
      case 'coffee': g = buildCoffee(f); break;
      case 'microwave': g = buildMicrowave(f); break;
      case 'toaster': g = buildToaster(f); break;
      case 'sink': g = buildSink(f); break;
      case 'vending': g = buildVending(f); break;
      case 'shelf': g = buildShelf(f); break;
      case 'bookshelf': g = buildBookshelf(f); break;
      case 'lamp': g = buildLamp(f); break;
      case 'vanity': g = buildVanity(f); break;
      case 'stall': g = buildStall(f); break;
      case 'urinal': g = buildUrinal(f); break;
      case 'tvwall': g = buildTVWall(f); break;
      case 'proj': g = buildProj(f); break;
      case 'podium': g = buildPodium(f); break;
      case 'whiteboard': g = buildWhiteboard(f); break;
      case 'tv': g = buildTV(f); break;
      case 'beanbag': g = buildBeanbag(f); break;
      case 'couch': g = buildCouch(f); break;
      case 'couch2': g = buildCouch2(f); break;
      case 'foosball': g = buildFoosball(f); break;
      case 'arcade': g = buildArcade(f); break;
      case 'fan': g = buildFan(f); break;
      case 'ribbon': g = buildRibbon(f); break;
      default: g = null;
    }
    if (g) staticRoot.add(g);
  }
  // kursi kerja di tiap meja workspace (tambahan 3D)
  if (api.DESKS) for (const d of api.DESKS) staticRoot.add(buildChair({ x: d.seat.x, y: d.seat.y, face: d.face }));

  /* ---------- papan nama ruangan (sprite, selalu menghadap kamera) ---------- */
  function makeLabelSprite(text, color, w = 3.0) {
    const c = document.createElement('canvas'); c.width = 512; c.height = 96;
    const g = c.getContext('2d');
    g.font = '800 40px "Segoe UI",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = 'rgba(8,12,20,.62)';
    const tw = g.measureText(text).width + 44;
    g.beginPath(); g.roundRect((512 - tw) / 2, 14, tw, 68, 20); g.fill();
    g.fillStyle = color || '#e8eef8';
    g.fillText(text, 256, 50);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false }));
    s.scale.set(w, w * 96 / 512, 1);
    return s;
  }
  for (const k in ROOMS) {
    const r = ROOMS[k];
    if (!r.label) continue;
    const w = r.x2 - r.x + 1;
    const sp = makeLabelSprite(r.label, r.dark ? '#ffd27a' : '#1c2942', Math.min(w * 0.42, 3.1));
    sp.position.set(r.x + w / 2, 0.08, r.y2 + 0.02);
    sp.renderOrder = 2;
    scene.add(sp);
  }

  /* ============================================================
     BAKE: gabungkan semua mesh statis per material → hemat draw call
     ============================================================ */
  function bakeStatic(root) {
    root.updateMatrixWorld(true);
    const buckets = new Map();
    const toRemove = [];
    root.traverse(o => {
      if (!o.isMesh || o.isSprite) return;
      let p = o, dyn = false;
      while (p && p !== root) { if (p.userData && p.userData.dynamic) { dyn = true; break; } p = p.parent; }
      if (dyn) return;
      const m = o.material;
      if (Array.isArray(m)) return;
      let b = buckets.get(m.uuid);
      if (!b) { b = { mat: m, geos: [] }; buckets.set(m.uuid, b); }
      const g = o.geometry.clone();
      g.applyMatrix4(o.matrixWorld);
      b.geos.push(g);
      toRemove.push(o);
    });
    for (const o of toRemove) if (o.parent) o.parent.remove(o);
    let merged = 0, total = 0;
    for (const { mat: m, geos } of buckets.values()) {
      total += geos.length;
      if (!geos.length) continue;
      let g;
      try { g = mergeGeometries(geos, false); } catch (e) { g = null; }
      if (!g) continue;
      geos.forEach(x => x.dispose());
      const out = new THREE.Mesh(g, m);
      const lit = !m.isMeshBasicMaterial && !m.transparent;
      out.castShadow = lit && !m.userData.noCast;
      out.receiveShadow = lit;
      root.add(out);
      merged++;
    }
    return { merged, total };
  }
  const bakeStats = bakeStatic(staticRoot);

  /* ============================================================
     AVATAR 3D — tiap bagian rigid di-merge dengan vertex color
     ============================================================ */
  const AVATAR_MAT = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.02 });
  const agentGroup = new THREE.Group();
  scene.add(agentGroup);
  const AVATAR_H = 1.42;

  function buildAvatar(def) {
    const root = new THREE.Group();
    const body = new THREE.Group(); root.add(body);
    const colr = def.color, shirtD = shadeHex(colr, 0.8);
    const skinC = def.skin, hairC = def.hair;
    const hs = def.hs;

    /* --- badan (torso, lanyard, leher) --- */
    const bp = [];
    pushPart(bp, gBox(0.52, 0.54, 0.3), colr, 0, 0.74, 0);
    pushPart(bp, gBox(0.54, 0.1, 0.32), shirtD, 0, 0.49, 0);
    // lanyard + badge
    pushPart(bp, gBox(0.06, 0.2, 0.02), '#f8fafc', 0.12, 0.84, 0.155, 0, 0, 0.18);
    pushPart(bp, gBox(0.09, 0.11, 0.025), '#f8fafc', 0.13, 0.7, 0.162);
    pushPart(bp, gBox(0.05, 0.03, 0.03), '#ef4444', 0.13, 0.72, 0.168);
    // leher
    pushPart(bp, gCyl(0.08, 0.09, 0.12, 10), shadeHex(skinC, 0.9), 0, 1.0, 0);
    const bodyMesh = new THREE.Mesh(mergeColored(bp), AVATAR_MAT);
    body.add(bodyMesh);

    /* --- kepala (grup sendiri, pivot di leher supaya bisa menoleh & mengangguk) --- */
    const head = new THREE.Group(); head.position.set(0, 1.0, 0); body.add(head);
    const hp = [];
    pushPart(hp, gSph(0.24, 16, 12), skinC, 0, 0.24, 0, 0, 0, 0, 1, 1.05, 0.98);
    // mata + alis
    pushPart(hp, gSph(0.032, 6, 5), '#1b2430', -0.085, 0.265, 0.214);
    pushPart(hp, gSph(0.032, 6, 5), '#1b2430', 0.085, 0.265, 0.214);
    // mulut kecil
    pushPart(hp, gBox(0.09, 0.022, 0.02), '#8c4a3f', 0, 0.16, 0.225);
    // rambut: topi bola dipotong & dimiringkan ke belakang supaya wajah kelihatan
    const capR = 0.258, capTilt = -0.46;
    pushPart(hp, gSph(capR, 14, 8, Math.PI * 0.58), hairC, 0, 0.255, -0.005, capTilt, 0, 0);
    if (hs === 'long') {
      pushPart(hp, gBox(0.44, 0.46, 0.16), hairC, 0, 0.0, -0.14);
    } else if (hs === 'bun') {
      pushPart(hp, gSph(0.11, 10, 8), hairC, 0, 0.42, -0.22);
    } else if (hs === 'curly') {
      for (const [dx, dy, dz] of [[0, 0.2, -0.02], [-0.14, 0.15, 0.02], [0.14, 0.15, 0.02], [0, 0.16, -0.15], [-0.12, 0.14, -0.11], [0.12, 0.14, -0.11]]) {
        pushPart(hp, gSph(0.105, 8, 6), hairC, dx, 0.24 + dy, dz);
      }
    } else if (hs === 'messy') {
      pushPart(hp, gSph(0.09, 8, 6), hairC, -0.08, 0.5, 0.03);
      pushPart(hp, gSph(0.085, 8, 6), hairC, 0.09, 0.48, -0.03);
    } else if (hs === 'cap') {
      pushPart(hp, gSph(0.262, 14, 8, Math.PI * 0.55), colr, 0, 0.265, -0.005, capTilt, 0, 0);
      pushPart(hp, gBox(0.34, 0.035, 0.2), '#1e293b', 0, 0.36, 0.2, -0.12, 0, 0);
    } else if (hs === 'bob') {
      pushPart(hp, gSph(0.13, 8, 6), hairC, -0.17, 0.1, 0.0);
      pushPart(hp, gSph(0.13, 8, 6), hairC, 0.17, 0.1, 0.0);
    } else if (hs === 'pony') {
      pushPart(hp, gSph(0.1, 8, 6), hairC, 0, 0.18, -0.27);
      pushPart(hp, gBox(0.1, 0.28, 0.1), hairC, 0, 0.0, -0.3);
    }
    const headMesh = new THREE.Mesh(mergeColored(hp), AVATAR_MAT);
    head.add(headMesh);
    // aksesori kecil biar tiap karakter beda: kacamata (coder/sage/kapten) & headset (cyber/devops)
    if (def.id === 'coder' || def.id === 'sage' || def.id === 'kapten') {
      const gp = [];
      const lens = '#1e293b';
      pushPart(gp, gBox(0.21, 0.018, 0.02), lens, 0, 0.275, 0.238);
      for (const sx of [-1, 1]) {
        pushPart(gp, gBox(0.11, 0.022, 0.02), lens, sx * 0.085, 0.31, 0.236);
        pushPart(gp, gBox(0.11, 0.022, 0.02), lens, sx * 0.085, 0.225, 0.236);
        pushPart(gp, gBox(0.022, 0.1, 0.02), lens, sx * 0.143, 0.267, 0.236);
        pushPart(gp, gBox(0.022, 0.1, 0.02), lens, sx * 0.032, 0.267, 0.236);
      }
      const gm = new THREE.Mesh(mergeColored(gp), AVATAR_MAT); gm.castShadow = true; head.add(gm);
    }
    if (def.id === 'cyber' || def.id === 'devops') {
      const hp2 = [];
      pushPart(hp2, gBox(0.035, 0.1, 0.08), '#1f2937', -0.245, 0.25, 0.02);
      pushPart(hp2, gBox(0.035, 0.1, 0.08), '#1f2937', 0.245, 0.25, 0.02);
      pushPart(hp2, gSph(0.045, 6, 5), '#38bdf8', 0.262, 0.2, 0.06);
      const hm = new THREE.Mesh(mergeColored(hp2), AVATAR_MAT); hm.castShadow = true; head.add(hm);
    }

    /* --- kaki (pivot di pinggul) --- */
    function makeLeg(sx) {
      const grp = new THREE.Group(); grp.position.set(sx * 0.11, 0.46, 0);
      const p = [];
      pushPart(p, gBox(0.17, 0.42, 0.19), '#232d3d', 0, -0.21, 0);
      pushPart(p, gBox(0.19, 0.09, 0.3), '#111827', 0, -0.43, 0.05);
      grp.add(new THREE.Mesh(mergeColored(p), AVATAR_MAT));
      return grp;
    }
    const legL = makeLeg(-1), legR = makeLeg(1);
    body.add(legL, legR);

    /* --- lengan (pivot di bahu) --- */
    function makeArm(sx) {
      const grp = new THREE.Group(); grp.position.set(sx * 0.32, 0.96, 0);
      const p = [];
      pushPart(p, gBox(0.15, 0.44, 0.17), colr, 0, -0.2, 0);
      pushPart(p, gSph(0.085, 8, 6), skinC, 0, -0.46, 0);
      grp.add(new THREE.Mesh(mergeColored(p), AVATAR_MAT));
      return grp;
    }
    const armL = makeArm(-1), armR = makeArm(1);
    body.add(armL, armR);

    root.traverse(o => { if (o.isMesh) o.castShadow = true; });

    // tag nama (CSS2D)
    const tag = document.createElement('div');
    tag.className = 'tag3d';
    tag.innerHTML = `<span class="tagdot" style="background:${colr}"></span><span class="tagname">${def.name.split(' ')[0]}</span>`;
    const tagObj = new CSS2DObject(tag);
    tagObj.position.set(0, AVATAR_H + 0.32, 0);
    root.add(tagObj);

    // bubble chat (CSS2D)
    const bub = document.createElement('div');
    bub.className = 'bub3d';
    const bubObj = new CSS2DObject(bub);
    bubObj.position.set(0, AVATAR_H + 0.7, 0);
    root.add(bubObj);

    // ring seleksi + aura + bayangan kontak
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.5, 28), new THREE.MeshBasicMaterial({ color: '#3b82f6', transparent: true, opacity: 0.9, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.03; ring.visible = false;
    root.add(ring);
    const aura = new THREE.Mesh(new THREE.CircleGeometry(0.42, 20), new THREE.MeshBasicMaterial({ color: col(colr), transparent: true, opacity: 0, depthWrite: false }));
    aura.rotation.x = -Math.PI / 2; aura.position.y = 0.022;
    root.add(aura);
    const blob = new THREE.Mesh(new THREE.CircleGeometry(0.3, 16), new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.24, depthWrite: false }));
    blob.rotation.x = -Math.PI / 2; blob.position.y = 0.018;
    root.add(blob);

    return { root, body, head, legL, legR, armL, armR, tag, tagObj, bub, bubObj, ring, aura, blob, def };
  }

  const avatars = agents.map((a, i) => {
    const av = buildAvatar(ROSTER[i]);
    agentGroup.add(av.root);
    return av;
  });

  /* ============================================================
     CONFETTI
     ============================================================ */
  const conf = [];
  const confGeo = new THREE.BoxGeometry(0.09, 0.09, 0.02);
  const confMats = new Map();
  function spawnConfetti(x, z, color) {
    let m = confMats.get(color);
    if (!m) { m = new THREE.MeshBasicMaterial({ color: col(color) }); confMats.set(color, m); }
    for (let i = 0; i < 20; i++) {
      const cm = new THREE.Mesh(confGeo, m);
      cm.position.set(x + (Math.random() - 0.5) * 0.5, 1.2 + Math.random() * 0.4, z + (Math.random() - 0.5) * 0.5);
      const a = Math.random() * Math.PI * 2, sp = 0.6 + Math.random() * 1.1;
      conf.push({ mesh: cm, vx: Math.cos(a) * sp, vy: 2.2 + Math.random() * 2.0, vz: Math.sin(a) * sp, life: 0.9 + Math.random() * 0.6, rot: Math.random() * 6 });
      scene.add(cm);
    }
  }

  /* ============================================================
     BURST EMOJI (sprite melayang dari karakter) — efek hidup tambahan
     ============================================================ */
  const fxEmoji = [];
  const fxNextEmoji = [];
  const emojiTexCache = new Map();
  function emojiTexture(ch) {
    let t = emojiTexCache.get(ch);
    if (!t) {
      const c = document.createElement('canvas'); c.width = 64; c.height = 64;
      const g = c.getContext('2d');
      g.font = '48px "Segoe UI Emoji","Apple Color Emoji",sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(ch, 32, 36);
      t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
      emojiTexCache.set(ch, t);
    }
    return t;
  }
  function spawnEmoji(x, y, z, ch) {
    const mat = new THREE.SpriteMaterial({ map: emojiTexture(ch), transparent: true, opacity: 0.95, depthWrite: false });
    const sp = new THREE.Sprite(mat);
    sp.position.set(x + (Math.random() - 0.5) * 0.3, y, z + (Math.random() - 0.5) * 0.3);
    sp.scale.setScalar(0.34);
    scene.add(sp);
    fxEmoji.push({ sp, vy: 0.42 + Math.random() * 0.2, vx: (Math.random() - 0.5) * 0.25, life: 1.5, max: 1.5 });
  }

  /* ============================================================
     RESIZE
     ============================================================ */
  function resize() {
    const r = wrap.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    renderer.setPixelRatio(Math.min(MAX_DPR, Math.max(MIN_DPR, window.devicePixelRatio || 1)));
    renderer.setSize(r.width, r.height, false);
    camera.aspect = r.width / r.height;
    camera.updateProjectionMatrix();
    labelRenderer.setSize(r.width, r.height);
  }
  window.addEventListener('resize', resize);
  if (typeof ResizeObserver !== 'undefined') { try { new ResizeObserver(resize).observe(wrap); } catch (_) {} }
  resize();

  /* ============================================================
     POV WORKER (follow-cam): kamera ikut ke mana pun worker jalan/kerja.
     - Default: kamera di belakang-bahu worker, menghadap searah hadap worker.
     - Drag kiri = putar bebas di sekitar worker (OrbitControls), wheel = maju/mundur.
     - Begitu tombol mouse DILEPAS, kamera meluncur halus kembali ke sudut POV worker.
     ============================================================ */
  let povYaw = 0; // yaw kamera yang dihaluskan (mengikuti arah hadap worker)
  const _povFwd = new THREE.Vector3(), _povSide = new THREE.Vector3(), _povDesired = new THREE.Vector3(), _povTarget = new THREE.Vector3();
  const wrapPi = (a) => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
  // hitung posisi kamera + titik pandang POV untuk worker i pada yaw tertentu
  function povPose(i, yaw, outPos, outTgt) {
    const pos = avatars[i].root.position;
    _povFwd.set(Math.sin(yaw), 0, Math.cos(yaw));
    _povSide.set(_povFwd.z, 0, -_povFwd.x); // kiri worker
    const back = 0.95 + povDist, lift = 1.42 + povDist * 0.24;
    outPos.copy(pos).addScaledVector(_povFwd, -back).addScaledVector(_povSide, 0.78 + povDist * 0.07);
    outPos.y = pos.y + lift;
    outTgt.copy(pos).addScaledVector(_povFwd, 1.9);
    outTgt.y = pos.y + 0.95;
  }
  function startPov(i) {
    if (!avatars[i]) return;
    if (autoRotate) setAutoRotate(false);
    povIndex = i; povFree = false; povDist = 3.2;
    povYaw = avatars[i].root.rotation.y;
    api.selectAgent(i);
    const toPos = new THREE.Vector3(), toTgt = new THREE.Vector3();
    povPose(i, povYaw, toPos, toTgt);
    // jangan sampai kamera POV berada di luar ruangan / di balik dinding (mis. worker duduk menghadap utara)
    if (toPos.z < 0.9 || toPos.x < 0.9 || toPos.x > MW - 0.9 || toPos.z > MH - 0.9) {
      const p = avatars[i].root.position;
      toPos.set(p.x + 1.6, p.y + 2.6, p.z + 3.6); toTgt.set(p.x, p.y + 0.95, p.z);
    }
    if (savedDamping === null) savedDamping = controls.enableDamping;
    controls.enableDamping = false;
    camAnim = {
      t: 0, dur: 0.9,
      fromPos: camera.position.clone(), toPos,
      fromTgt: controls.target.clone(), toTgt,
    };
    controls.minDistance = 1.2;
    controls.maxDistance = 14;
    controls.maxPolarAngle = 1.52;
  }
  function stopPov() {
    if (povIndex === null) return;
    povIndex = null; povFree = false;
    controls.minDistance = 4;
    controls.maxDistance = 120;
    controls.maxPolarAngle = 1.4;
  }
  function togglePov(i) { if (povIndex === i) stopPov(); else startPov(i); }
  // dipanggil frame: kalau POV aktif & user tidak sedang menahan mouse, kamera mengikuti worker
  function updatePov(rawDt) {
    if (povIndex === null || !avatars[povIndex]) return;
    const av = avatars[povIndex];
    const pos = av.root.position;
    if (povFree) {
      // user sedang menahan mouse untuk rotate → biarkan kamera bebas, cukup ikut bergeser bersama worker
      const dx = pos.x - povLastX, dz = pos.z - povLastZ;
      camera.position.x += dx; camera.position.z += dz;
      controls.target.x += dx; controls.target.z += dz;
      povLastX = pos.x; povLastZ = pos.z;
      return;
    }
    // arah hadap worker (avatar default +z lokal) dihaluskan supaya tidak "patah" saat belok
    povYaw += wrapPi(av.root.rotation.y - povYaw) * (1 - Math.pow(0.015, rawDt));
    povPose(povIndex, povYaw, _povDesired, _povTarget);
    // kalau kamera POV bakal keluar gedung (worker menghadap dinding luar), pakai sudut pengganti yang aman
    if (_povDesired.z < 0.9 || _povDesired.x < 0.9 || _povDesired.x > MW - 0.9 || _povDesired.z > MH - 0.9) {
      _povDesired.set(pos.x + 1.6, pos.y + 2.6, pos.z + 3.6); _povTarget.set(pos.x, pos.y + 0.95, pos.z);
    }
    const k = 1 - Math.pow(0.0025, rawDt); // kembali ke POV dengan halus (≈0.2 dtk)
    camera.position.lerp(_povDesired, k);
    controls.target.lerp(_povTarget, k);
    povLastX = pos.x; povLastZ = pos.z;
  }

  /* ---------- kamera: fly-to view / fokus agent ---------- */
  function flyTo(name) {
    const v = VIEWS[name]; if (!v) return;
    stopPov();
    if (savedDamping === null) savedDamping = controls.enableDamping;
    controls.enableDamping = false;
    camAnim = {
      t: 0, dur: 0.9,
      fromPos: camera.position.clone(), toPos: new THREE.Vector3(...v.pos),
      fromTgt: controls.target.clone(), toTgt: new THREE.Vector3(...v.target),
    };
  }
  controls.addEventListener('start', () => {
    stopCamAnim();
    autoPaused = true; // user sedang mengontrol kamera → auto-rotate jeda
    if (povIndex !== null) { povFree = true; povLastX = avatars[povIndex].root.position.x; povLastZ = avatars[povIndex].root.position.z; }
  });
  controls.addEventListener('end', () => {
    autoPaused = false;
    // mouse dilepas → kamera kembali ke sudut POV worker
    if (povIndex !== null) povFree = false;
  });
  function focusAgent(i) {
    const av = avatars[i]; if (!av) return;
    stopPov();
    const p = av.root.position;
    if (savedDamping === null) savedDamping = controls.enableDamping;
    controls.enableDamping = false;
    const offset = camera.position.clone().sub(controls.target);
    offset.setLength(clamp(offset.length(), 10, 17));
    camAnim = {
      t: 0, dur: 0.8,
      fromPos: camera.position.clone(), toPos: p.clone().add(offset).add(new THREE.Vector3(0, 2.0, 0)),
      fromTgt: controls.target.clone(), toTgt: new THREE.Vector3(p.x, 0.8, p.z),
    };
  }
  // pindahkan titik poros (pivot) ke titik tertentu tanpa menggeser kamera —
  // setelah ini rotate & zoom berputar persis di titik itu.
  function setPivot(x, z) {
    if (povIndex !== null) return; // saat POV, poros selalu worker
    if (savedDamping === null) savedDamping = controls.enableDamping;
    controls.enableDamping = false;
    const from = controls.target.clone();
    const to = new THREE.Vector3(clamp(x, -2, MW + 2), from.y, clamp(z, -2, MH + 2));
    camAnim = {
      t: 0, dur: 0.35,
      fromPos: camera.position.clone(), toPos: camera.position.clone(),
      fromTgt: from, toTgt: to,
    };
    pivotMarker.position.set(to.x, 0.07, to.z);
    pivotMarker.visible = true;
    pivotFx = 1.6;
  }

  /* ---------- input: klik avatar = pilih & fokus · double-click lantai = pindah titik poros ---------- */
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hitPt = new THREE.Vector3();
  let downX = 0, downY = 0, downT = 0, lastClickT = 0, lastClickX = 0, lastClickY = 0;
  canvas.addEventListener('pointerdown', e => { downX = e.clientX; downY = e.clientY; downT = performance.now(); });
  canvas.addEventListener('pointerup', e => {
    if (e.button !== 0) return;
    if (performance.now() < suppressClickUntil) return;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6 || performance.now() - downT > 450) return;
    const nowT = performance.now();
    const r = canvas.getBoundingClientRect();
    ndc.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    ndc.y = -((e.clientY - r.top) / r.height) * 2 + 1;
    ray.setFromCamera(ndc, camera);
    let best = null, bestD = 0.62;
    avatars.forEach((av, i) => {
      if (povIndex === i) return; // worker sendiri disembunyikan saat POV
      const p = av.root.position;
      const d = ray.ray.distanceToPoint(new THREE.Vector3(p.x, 0.85, p.z));
      if (d < bestD) { bestD = d; best = i; }
    });
    if (povIndex !== null) {
      // saat POV: klik worker lain = pindah POV ke worker itu; klik area kosong = tetap POV
      if (best !== null) { startPov(best); return; }
      // double-click di lantai saat POV = keluar POV + pindah titik poros
      if (nowT - lastClickT < 320 && Math.hypot(e.clientX - lastClickX, e.clientY - lastClickY) < 8) {
        if (ray.ray.intersectPlane(floorPlane, hitPt)) {
          stopPov();
          setPivot(hitPt.x, hitPt.z);
          lastClickT = 0; lastClickX = e.clientX; lastClickY = e.clientY;
          return;
        }
      }
      lastClickT = nowT; lastClickX = e.clientX; lastClickY = e.clientY;
      return;
    }
    // klik = pilih worker (kamera otomatis masuk POV worker itu dan mengikutinya);
    // double-click di lantai = pindah titik poros (kembali ke mode orbit bebas)
    if (nowT - lastClickT < 320 && Math.hypot(e.clientX - lastClickX, e.clientY - lastClickY) < 8) {
      if (ray.ray.intersectPlane(floorPlane, hitPt)) {
        stopPov();
        setPivot(hitPt.x, hitPt.z);
        lastClickT = 0;
        return;
      }
    }
    lastClickT = nowT; lastClickX = e.clientX; lastClickY = e.clientY;
    if (best !== null) startPov(best);
    else { api.selectAgent(null); }
  });

  /* ============================================================
     FRAME
     ============================================================ */
  let lastRaw = performance.now();
  let clock = 0;
  let showLabels = false;

  function frame(apiNow, dtRaw) {
    const dt = Math.min(0.05, dtRaw || 0.016);
    const nowMs = performance.now();
    const rawDt = Math.min(0.5, Math.max(0.001, (nowMs - lastRaw) / 1000));
    lastRaw = nowMs;
    clock += dt;

    if (camAnim) {
      camAnim.t += rawDt / camAnim.dur;
      const k = clamp(camAnim.t, 0, 1);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      camera.position.lerpVectors(camAnim.fromPos, camAnim.toPos, e);
      controls.target.lerpVectors(camAnim.fromTgt, camAnim.toTgt, e);
      camera.lookAt(controls.target);
      if (k >= 1) {
        camAnim = null;
        if (savedDamping !== null) { controls.enableDamping = savedDamping; savedDamping = null; }
      }
    } else if (autoRotate && !autoPaused && povIndex === null) {
      // putar otomatis mengelilingi target (poros) — kamera mengorbit horizontal
      const off = camera.position.clone().sub(controls.target);
      off.applyAxisAngle(new THREE.Vector3(0, 1, 0), AUTO_ROT_SPEED * rawDt);
      camera.position.copy(controls.target).add(off);
      camera.lookAt(controls.target);
    } else if (povIndex !== null) {
      updatePov(rawDt);
    }
    controls.update();

    // penanda titik poros: memudar setelah beberapa detik
    if (pivotFx > 0) {
      pivotFx -= dt;
      const op = clamp(pivotFx / 0.6, 0, 1) * (0.55 + 0.35 * Math.sin(clock * 6));
      pivotMarker.material.opacity = Math.max(0, op);
      pivotMarker.scale.setScalar(1 + 0.12 * Math.sin(clock * 4));
      if (pivotFx <= 0) pivotMarker.visible = false;
    }

    for (const f of animFurn) if (f.update) f.update(clock, dt);

    const sel = selectedIndex();
    // burst emoji sesekali dari karakter yang sedang bekerja/santai (tiap ~7–12 dtk per karakter)
    if (fxEmoji.length < 14) {
      agents.forEach((a, i) => {
        if (a.status !== 'working' && a.status !== 'meeting' && a.status !== 'relax') return;
        if (clock < (fxNextEmoji[i] ?? 0)) return;
        fxNextEmoji[i] = clock + 7 + (i * 1.37 % 6);
        const set = a.status === 'working' ? ['✨', '💻', '⚡', '📝', '🔧'] : ['☕', '🎵', '💤', '📱', '😄'];
        spawnEmoji(avatars[i].root.position.x, 1.62, avatars[i].root.position.z, set[(Math.floor(clock) + i) % set.length]);
      });
    }
    agents.forEach((a, i) => {
      const av = avatars[i];
      const seat = (a.goTo && a.goTo.render && !a.path) ? a.goTo.render : null;
      const wx = (seat ? seat.x : a.x) + 0.5;
      const wz = (seat ? seat.y : a.y) + 0.5;
      // hadap karakter dihaluskan (tidak "patah" saat belok 90° di grid)
      const targetYaw = Math.PI / 2 - a.face;
      av.yaw = av.yaw === undefined ? targetYaw : av.yaw + wrapPi(targetYaw - av.yaw) * (1 - Math.pow(0.0009, dt));
      const moving = !!a.walkCycle && !!a.path;
      const ph = i * 1.7; // fase unik per karakter supaya animasi tidak serempak
      const stride = moving ? Math.sin(a.walkT * 11) : 0;
      const bob = moving ? Math.abs(stride) * 0.06 : 0;
      av.root.position.set(wx, bob, wz);
      av.root.rotation.y = av.yaw;

      const working = a.status === 'working' || a.status === 'meeting';
      const sitting = !moving && (working || a.status === 'relax' || a.status === 'break' || a.status === 'idle' || a.status === 'toilet' || a.status === 'wash');
      // status 'walking' tapi path kosong / baru selesai → tetap dianggap berdiri (bukan duduk)
      const kBody = 1 - Math.pow(0.001, dt);
      const kLimb = 1 - Math.pow(0.0005, dt);
      // napas halus (badan naik-turun tipis) + condong saat jalan
      const breathe = sitting ? Math.sin(clock * 1.6 + ph) * 0.012 : 0;
      av.body.position.y = lerp(av.body.position.y, (sitting ? -0.05 : 0) + breathe, kBody);
      av.body.rotation.z = lerp(av.body.rotation.z, moving ? stride * 0.055 : 0, kBody);
      av.body.rotation.x = lerp(av.body.rotation.x, moving ? 0.06 : 0, kBody);

      // kaki
      const sw = stride * 0.72;
      const legL = sitting ? -1.42 : sw, legR = sitting ? -1.42 : -sw;
      av.legL.rotation.x = lerp(av.legL.rotation.x, legL, kLimb);
      av.legR.rotation.x = lerp(av.legR.rotation.x, legR, kLimb);

      // lengan + kepala per aktivitas
      let aL = 0, aR = 0, aLz = 0, aRz = 0, headX = 0, headY = 0, headZ = 0;
      const kind = a.actKind || 'type';
      if (moving) {
        aL = -sw * 0.85; aR = sw * 0.85; aLz = 0.08; aRz = -0.08;
        headX = Math.abs(Math.sin(a.walkT * 11)) * 0.05; headY = Math.sin(a.walkT * 5.5) * 0.06;
      } else if (working) {
        if (kind === 'type' || kind === 'web') {
          // ngetik cepat bergantian, sesekali berhenti mikir & menoleh
          const burst = 0.6 + 0.4 * Math.sin(clock * 0.7 + ph);
          const tk = a.walkT * 17 + ph;
          aL = -0.95 + Math.sin(tk) * 0.2 * burst;
          aR = -0.95 - Math.sin(tk + 0.6) * 0.2 * burst;
          aLz = 0.12; aRz = -0.12;
          headX = 0.12 + Math.sin(clock * 1.3 + ph) * 0.04;
          headY = Math.sin(clock * 0.45 + ph * 2) * 0.22;
        } else if (kind === 'read') {
          aL = -1.15; aR = -1.15; aLz = 0.18; aRz = -0.18;
          headX = 0.3 + Math.sin(clock * 0.9 + ph) * 0.05;
          headY = Math.sin(clock * 0.35 + ph) * 0.12;
        } else if (kind === 'deleg') {
          // menunjuk / memberi arahan: tangan kanan melambai, kepala menoleh ke kiri-kanan
          aL = -0.35; aR = -1.55 + Math.sin(clock * 2.4 + ph) * 0.28; aRz = -0.25;
          headX = 0.05; headY = Math.sin(clock * 0.8 + ph) * 0.4;
        } else {
          aL = -1.25 + Math.sin(clock * 1.8 + ph) * 0.1; aR = -0.45 + Math.sin(clock * 1.4 + ph) * 0.15;
          headX = 0.14; headY = Math.sin(clock * 0.6 + ph) * 0.25;
        }
      } else if (a.status === 'break') {
        // ngopi: tangan kanan mengangkat cangkir ke mulut tiap beberapa detik
        const sip = Math.max(0, Math.sin(clock * 0.9 + ph));
        aL = -0.25; aR = -0.9 - sip * 0.75; aRz = -0.18 - sip * 0.22;
        headX = 0.04 - sip * 0.16; headY = Math.sin(clock * 0.5 + ph) * 0.2;
      } else if (a.status === 'relax' && a.atDesk && a.atDesk()) {
        // main HP di meja: kedua tangan di depan, kepala menunduk, jempol bergerak
        aL = -0.85 + Math.sin(clock * 3 + ph) * 0.06; aR = -0.85 - Math.sin(clock * 3 + ph) * 0.06;
        aLz = 0.2; aRz = -0.2;
        headX = 0.32 + Math.sin(clock * 0.8 + ph) * 0.04; headY = Math.sin(clock * 0.5 + ph) * 0.1;
      } else if (a.status === 'relax' || a.status === 'idle') {
        // santai / ngobrol / main: goyangan kecil + menoleh sekitar
        aL = -0.15 + Math.sin(clock * 1.1 + ph) * 0.15; aR = -0.15 - Math.sin(clock * 1.1 + ph) * 0.15;
        aLz = 0.06; aRz = -0.06;
        headY = Math.sin(clock * 0.55 + ph * 1.3) * 0.42;
        headX = Math.sin(clock * 0.9 + ph) * 0.06;
        av.body.position.y += Math.abs(Math.sin(clock * 2.2 + ph)) * 0.01;
      } else if (a.status === 'done') {
        // selebrasi kecil: kedua tangan naik turun
        aL = -1.4 + Math.sin(clock * 6 + ph) * 0.3; aR = -1.4 - Math.sin(clock * 6 + ph) * 0.3;
        aLz = 0.3; aRz = -0.3;
      }
      av.armL.rotation.x = lerp(av.armL.rotation.x, aL, 1 - Math.pow(0.0001, dt));
      av.armR.rotation.x = lerp(av.armR.rotation.x, aR, 1 - Math.pow(0.0001, dt));
      av.armL.rotation.z = lerp(av.armL.rotation.z, aLz, 1 - Math.pow(0.0002, dt));
      av.armR.rotation.z = lerp(av.armR.rotation.z, aRz, 1 - Math.pow(0.0002, dt));
      if (av.head) {
        av.head.rotation.x = lerp(av.head.rotation.x, headX, 1 - Math.pow(0.0006, dt));
        av.head.rotation.y = lerp(av.head.rotation.y, headY, 1 - Math.pow(0.0006, dt));
        av.head.rotation.z = lerp(av.head.rotation.z, headZ, 1 - Math.pow(0.0006, dt));
      }

      av.ring.visible = sel === i;
      if (sel === i) {
        av.ring.rotation.z = clock * 1.2;
        const rs = 1 + 0.06 * Math.sin(clock * 5);
        av.ring.scale.set(rs, rs, 1);
      }
      // aura bernapas saat bekerja
      const auraTarget = working ? (0.26 + 0.1 * Math.sin(clock * 3 + ph)) : (a.status === 'done' ? 0.5 : 0);
      av.aura.material.opacity = lerp(av.aura.material.opacity, auraTarget, 1 - Math.pow(0.01, dt));
      const as = 0.9 + 0.12 * Math.sin(clock * 2.4 + ph);
      av.aura.scale.set(as, as, 1);
      // bayangan kontak mengecil saat badan terangkat (jalan)
      const bs = 1 - bob * 2.2;
      av.blob.scale.set(bs, bs, 1);
      av.blob.material.opacity = 0.24 - bob * 0.8;

      const b = a.bubble;
      if (b && b.until > apiNow) {
        if (av.bub.textContent !== b.text) av.bub.textContent = b.text;
        av.bub.style.display = 'block';
      } else av.bub.style.display = 'none';

      const camDist = camera.position.distanceTo(av.root.position);
      // saat jadi POV worker: tag/bubble worker sendiri disembunyikan supaya tidak menutupi pandangan
      const ownPov = povIndex === i && !povFree;
      av.tagObj.visible = (showLabels || sel === i || camDist < 30) && !ownPov;
      av.bubObj.visible = camDist < 70 && !ownPov;
    });

    for (let i = conf.length - 1; i >= 0; i--) {
      const p = conf[i]; p.life -= dt;
      if (p.life <= 0) { scene.remove(p.mesh); conf.splice(i, 1); continue; }
      p.vy -= 5.5 * dt;
      p.mesh.position.x += p.vx * dt; p.mesh.position.y += p.vy * dt; p.mesh.position.z += p.vz * dt;
      p.mesh.rotation.x += p.rot * dt; p.mesh.rotation.y += p.rot * dt;
      p.mesh.scale.setScalar(clamp(p.life * 1.5, 0.1, 1));
    }

    for (let i = fxEmoji.length - 1; i >= 0; i--) {
      const p = fxEmoji[i]; p.life -= dt;
      if (p.life <= 0) { scene.remove(p.sp); p.sp.material.dispose(); fxEmoji.splice(i, 1); continue; }
      p.sp.position.y += p.vy * dt; p.sp.position.x += p.vx * dt;
      const k = p.life / p.max;
      const pop = k > 0.85 ? (1 - k) / 0.15 : 1; // muncul membesar cepat lalu memudar
      p.sp.scale.setScalar(0.34 * (0.5 + 0.5 * pop));
      p.sp.material.opacity = Math.min(1, k * 1.8) * 0.95;
    }

    renderer.render(scene, camera);
    labelRenderer.render(scene, camera);
  }

  return {
    frame, resize, flyTo, focusAgent, spawnConfetti, setPivot, setPanMode,
    startPov, stopPov, togglePov, setAutoRotate,
    get autoRotate() { return autoRotate; },
    get povIndex() { return povIndex; },
    get showLabels() { return showLabels; },
    set showLabels(v) { showLabels = !!v; },
    get panMode() { return panMode; },
    get camera() { return camera; },
    get controls() { return controls; },
    get scene() { return scene; },
    get renderer() { return renderer; },
    get stats() { return bakeStats; },
    dispose() { renderer.dispose(); labelRenderer.domElement.remove(); },
  };
}

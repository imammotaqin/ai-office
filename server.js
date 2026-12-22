// AIIMUT OFFICE — zero-dependency Node server + OpenCode live watcher
//
//   GET  /api/health   -> { ok: true }
//   GET  /api/live     -> aktivitas SEMUA session OpenCode (real-time, event-driven)
//   GET  /api/tasks    -> antrian task injeksi
//   POST /api/task     -> { agent, task, duration }
//   GET  /api/agents   -> roster
//   POST /api/snapshot -> simpan screenshot canvas (dev)
//
// Watcher: fs.watch pada opencode.db/-wal (debounce 120ms) + fallback 1.2s.
// Sumber: session_v2 (session & subagent) + session_message (tool running/streaming).

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = process.env.PORT || 4747;
const PUB = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/* ---------------- roster: 12 posisi ---------------- */

const ROSTER = [
  { id: 'kapten', name: 'Head IT',               role: 'Orchestrator / Bos',        emoji: '👑', color: '#ECEFF1' },
  { id: 'coder',  name: 'Programmer',            role: 'Backend Developer',         emoji: '🧑‍💻', color: '#448AFF' },
  { id: 'cyber',  name: 'Cyber Security Analyst',role: 'Keamanan & Audit',          emoji: '🛡️', color: '#FFB300' },
  { id: 'writer', name: 'Technical Writer',      role: 'Dokumentasi & Laporan',     emoji: '📝', color: '#26C6DA' },
  { id: 'bugsy',  name: 'QA Engineer',           role: 'Quality Assurance',         emoji: '🐞', color: '#FF5252' },
  { id: 'pixel',  name: 'UI/UX Designer',        role: 'Product Designer',          emoji: '🎨', color: '#F06292' },
  { id: 'muse',   name: 'Animator',              role: '3D / Motion',               emoji: '🎬', color: '#E040FB' },
  { id: 'cutter', name: 'Video Editor',          role: 'Post-Production',           emoji: '✂️', color: '#7C4DFF' },
  { id: 'viral',  name: 'Content Creator',       role: 'Konten Kreatif',            emoji: '📱', color: '#FF9100' },
  { id: 'echo',   name: 'Social Media',          role: 'Social Media Officer',      emoji: '📣', color: '#00BFA5' },
  { id: 'devops', name: 'DevOps Engineer',       role: 'Otomasi & Deploy',          emoji: '⚙️', color: '#78909C' },
  { id: 'sage',   name: 'Researcher',            role: 'Riset & Analisis',          emoji: '🔍', color: '#66BB6A' },
];

const ROLE_KEYS = {
  kapten: ['kantor', 'office', 'orkestra', 'koordinasi', 'planning', 'management'],
  coder:  ['kode', 'coding', 'program', 'api', 'app', 'dashboard', 'web', 'scrap', 'bot', 'script', 'agent', 'frontend', 'backend'],
  cyber:  ['security', 'keamanan', 'siber', 'vulnerab', 'cve', 'pentest', 'exploit', 'malware', 'advisory', 'threat', 'hacking'],
  writer: ['laporan', 'report', 'dokumentasi', 'documentation', 'sop', 'panduan', 'technical writer', 'manual', 'artikel'],
  bugsy:  ['test', 'qa', 'regresi', 'verifikasi', 'bug', 'testing'],
  pixel:  ['desain', 'design', 'thumbnail', 'banner', 'logo', 'ui/ux', 'mockup', 'figma', 'wireframe'],
  muse:   ['animasi', 'animate', 'keyframe', 'blender', 'manim', 'motion', '3d'],
  cutter: ['video', 'edit', 'render', 'subtitle', 'reels', 'shorts', 'capcut', 'vlog', 'footage', 'podcast'],
  viral:  ['tiktok', 'youtube', 'upload', 'posting', 'instagram', 'facebook', 'konten', 'viral', 'shorts'],
  echo:   ['komentar', 'engagement', 'dm', 'caption', 'follower', 'sosmed', 'social'],
  devops: ['deploy', 'otomasi', 'automation', 'ci/cd', 'docker', 'cron', 'pipeline', 'zernio', 'github actions'],
  sage:   ['riset', 'research', 'analisis', 'analysis', 'tren', 'enrichment', 'intel', 'data'],
};

// tipe request → tim yang bekerja sesuai scope (urutan = prioritas match)
const REQUEST_TYPES = [
  { re: /kantor ai|aiimut|virtual lokal|office/i, primary: 'kapten',
    team: [['coder', 'Bangun fitur kantor 🧑‍💻'], ['bugsy', 'Test visual kantor 🐞']] },
  { re: /animasi|animat|kartun|manim|remotion|motion.*video|video animasi/i, primary: 'muse',
    team: [['cutter', 'Edit & finalisasi video ✂️'], ['viral', 'Analisa tren + judul/tag/deskripsi 📱'], ['bugsy', 'QC hasil akhir 🔎'], ['pixel', 'Thumbnail & cover 🎨']] },
  { re: /video|editing|subtitle|reels|shorts|capcut|color.?grad|footage/i, primary: 'cutter',
    team: [['muse', 'Buat aset animasi 🎬'], ['viral', 'Judul, tag & deskripsi 📱'], ['bugsy', 'QC hasil akhir 🔎']] },
  { re: /tiktok|youtube|instagram|posting|upload|caption|crosspost|thread/i, primary: 'viral',
    team: [['echo', 'Jadwalkan & pantau engagement 📣'], ['pixel', 'Desain thumbnail 🎨'], ['bugsy', 'QC sebelum posting 🔎']] },
  { re: /laporan|report|analisa|analysis|keamanan|security|advisory|cve|pentest|audit/i, primary: 'cyber',
    team: [['writer', 'Menulis & rangkum data 📝'], ['sage', 'Kumpulkan & verifikasi data 🔍']] },
  { re: /dokumentasi|dokumen|sop|panduan|manual|technical writing|artikel|tutorial/i, primary: 'writer',
    team: [['sage', 'Riset materi 🔍'], ['cyber', 'Review akurasi teknis 🛡️']] },
  { re: /desain|design|thumbnail|banner|logo|ui\/ux|mockup|figma|wireframe/i, primary: 'pixel',
    team: [['viral', 'Konteks konten 📱'], ['muse', 'Aset motion 🎬']] },
  { re: /deploy|otomasi|automation|docker|ci\/cd|pipeline|cron/i, primary: 'devops',
    team: [['coder', 'Review script 🧑‍💻'], ['bugsy', 'Test pasca-deploy 🐞']] },
  { re: /test|qa|regresi|verifikasi|bug/i, primary: 'bugsy',
    team: [['coder', 'Siapkan fix 🧑‍💻'], ['writer', 'Catat temuan 📝']] },
  { re: /riset|research|tren|enrichment|intel|analisis data/i, primary: 'sage',
    team: [['writer', 'Ringkas temuan 📝'], ['cyber', 'Cek keamanan data 🛡️']] },
  { re: /kode|coding|ngoding|program|refactor|api|app|web|dashboard|bot|script|tools/i, primary: 'coder',
    team: [['bugsy', 'Test suite 🐞'], ['devops', 'Siapkan pipeline ⚙️']] },
];

function detectTeam(text) {
  text = (text || '').toLowerCase();
  if (!text) return null;
  for (const t of REQUEST_TYPES) if (t.re.test(text)) return { primary: t.primary, team: t.team };
  return null;
}

const TOOL_ACT = {
  edit: 'Menulis file', write: 'Menulis file', multiedit: 'Menulis file', patch: 'Menulis file',
  bash: 'Menjalankan perintah', shell: 'Menjalankan perintah', execute: 'Menjalankan perintah',
  read: 'Membaca kode', grep: 'Mencari kode', glob: 'Mencari file', ls: 'Melihat file', list: 'Melihat file',
  webfetch: 'Riset web', websearch: 'Cari di web', browser: 'Browsing',
  task: 'Kirim subagent', agent: 'Kirim subagent', todowrite: 'Susun rencana', todoread: 'Cek rencana',
  question: 'Nunggu jawaban lo', skill: 'Pakai skill', form: 'Isi form', report: 'Susun laporan',
};
function toolActivity(name) {
  if (!name) return null;
  const k = String(name).toLowerCase();
  return TOOL_ACT[k] || ('Pakai ' + k);
}

// katalog skill dipetakan ke 12 posisi karyawan.
// Skor berbasis kata kunci peran (kata awal lebih kuat) lebih akurat daripada regex request generik.
function roleScores(name) {
  const scores = {};
  for (const [role, keys] of Object.entries(ROLE_KEYS)) {
    let n = 0;
    for (const k of keys) {
      if (name.startsWith(k)) n += 4;
      else if (name.includes(k)) n += Math.min(3, k.length / 2);
    }
    if (n) scores[role] = n;
  }
  return scores;
}
function scanSkills() {
  const byRole = {};
  try {
    const dir = path.join(os.homedir(), '.config', 'opencode', 'skills');
    const dirs = fs.readdirSync(dir).filter(f => fs.existsSync(path.join(dir, f, 'SKILL.md')));
    for (const d of dirs) {
      const name = d.toLowerCase();
      const scores = roleScores(name);
      let r = null, best = 0;
      for (const [role, n] of Object.entries(scores)) if (n > best) { best = n; r = role; }
      if (!r) for (const t of REQUEST_TYPES) if (t.re.test(name)) { r = t.primary; break; }
      if (r) (byRole[r] = byRole[r] || []).push(d);
    }
  } catch (e) { /* dir tidak ada */ }
  return byRole;
}
const SKILL_BY_ROLE = scanSkills();
function toolDetail(input) {
  if (!input || typeof input !== 'object') return '';
  const v = input.command || input.filePath || input.file_path || input.path || input.pattern
    || input.query || input.url || input.description || input.prompt || input.task || '';
  return String(v).replace(/\s+/g, ' ').slice(0, 72);
}

/* ---------------- sqlite + watcher ---------------- */

let sqlite = null;
let live = { ts: 0, sessions: [], mode: 'off' };
const DB_DIR = path.join(os.homedir(), '.local', 'share', 'opencode');

let dbWatchSet = false;
let dbWarned = false;
function openDb() {
  if (sqlite) return;
  try {
    const { DatabaseSync } = require('node:sqlite');
    sqlite = new DatabaseSync(path.join(DB_DIR, 'opencode.db'), { readOnly: true });
    live.mode = 'on';
    dbWarned = false;
    console.log('  👀 Live watcher aktif: ' + path.join(DB_DIR, 'opencode.db'));
    const nSkills = Object.values(SKILL_BY_ROLE).reduce((a, b) => a + b.length, 0);
    console.log('  🧩 Skill terpetakan: ' + nSkills + ' skill → ' + Object.keys(SKILL_BY_ROLE).length + ' posisi karyawan');
    setupDbWatch();
    setTimeout(refreshLive, 60); // tunda agar semua deklarasi modul siap
  } catch (e) {
    if (!dbWarned) {
      dbWarned = true;
      console.log('  ⚠️  OpenCode DB belum tersedia — kantor tetap jalan, menunggu OpenCode… (' + e.message + ')');
    }
  }
}
openDb();

function assignRoles(sessions) {
  const scored = sessions.map((s) => {
    const hay = (s.title + ' ' + s.userText).toLowerCase();
    let team = null;
    const scores = {};
    if (s.team) {
      team = s.team;
      scores[s.team.primary] = 99;
    } else {
      const det = detectTeam(hay);
      if (det) { team = det; scores[det.primary] = 99; }
      else {
        for (const [role, keys] of Object.entries(ROLE_KEYS)) {
          let n = 0;
          for (const k of keys) if (hay.includes(k)) n++;
          if (n > 0) scores[role] = n;
        }
      }
    }
    return { ...s, scores, team };
  });
  const pairs = [];
  scored.forEach((s, i) => {
    for (const [role, n] of Object.entries(s.scores)) pairs.push({ i, role, n });
  });
  pairs.sort((a, b) => b.n - a.n);
  const roleOf = {}, taken = new Set();
  for (const p of pairs) {
    if (roleOf[p.i] !== undefined || taken.has(p.role)) continue;
    roleOf[p.i] = p.role; taken.add(p.role);
  }
  const rest = ROSTER.map((r) => r.id).filter((r) => !taken.has(r));
  let ri = 0;
  scored.forEach((s, i) => {
    if (roleOf[i] === undefined && ri < rest.length) roleOf[i] = rest[ri++];
  });
  return scored
    .map((s, i) => ({
      sessionId: s.id, sid: s.sid, role: roleOf[i] || null, title: s.title, userText: s.userText,
      status: s.status, activity: s.activity, detail: s.detail, tool: s.tool,
      isSub: s.isSub, parentId: s.parentId, agent: s.agent,
      updatedMs: s.updatedMs, idleMs: s.idleMs, team: s.team || null,
    }))
    .filter((s) => s.role);
}

function deriveStatus({ last, parsed, updatedMs, idleMs, lastWriteMs }) {
  const now = Date.now();
  const isAssistant = last && last.type === 'assistant';
  const streamOpen = isAssistant && parsed && parsed.time && !parsed.time.completed
    && now - (parsed.time.created || 0) < 90000;
  const userJust = last && last.type === 'user' && (now - last.time_created) < 240000;
  if (last && last.type === 'idle' && idleMs != null && idleMs < 30e3) return 'done';
  if (isAssistant && (parsed && parsed._runningTool || streamOpen || lastWriteMs < 180000)) return 'working';
  if (userJust) return 'working';
  if (updatedMs < 30 * 60e3) return 'idle';
  return 'away';
}

function deriveActivity(status, parsed, lastWriteMs) {
  if (status === 'away' || (status === 'idle' && !parsed)) return { activity: 'Idle', detail: '' };
  if (!parsed) return { activity: 'Siap menerima tugas', detail: '' };
  const content = parsed.content || [];
  const lastPart = content[content.length - 1];
  const running = content.find((p) => p.type === 'tool' && p.state && p.state.status === 'running');
  if (running) return { activity: toolActivity(running.name), detail: toolDetail(running.state.input) };
  if (lastPart && lastPart.type === 'tool' && lastPart.state) {
    const done = lastPart.state.status === 'completed' || lastPart.state.status === 'error';
    if (done && lastWriteMs != null && lastWriteMs < 9000)
      return { activity: toolActivity(lastPart.name) + (lastPart.state.status === 'error' ? ' ✗' : ' ✓'), detail: toolDetail(lastPart.state.input) };
  }
  if (lastPart && lastPart.type === 'text') return { activity: 'Menulis jawaban', detail: (lastPart.text || '').replace(/\s+/g, ' ').slice(0, 72) };
  // reasoning = orang lagi menyusun strategi → tampilkan di whiteboard, bukan cuma "Berpikir" generik
  if (lastPart && lastPart.type === 'reasoning') return { activity: 'Susun strategi', detail: (lastPart.text || '').replace(/\s+/g, ' ').slice(0, 72) };
  return { activity: 'Susun strategi', detail: '' };
}

/* ---------------- polish judul session ----------------
   Judul session OpenCode ditulis apa adanya oleh user, kadang terdengar
   "main-main". Office menampilkan versi bahasa produksi. Data OpenCode
   TIDAK diubah — hanya teks yang dikirim ke kantor. */
const TITLE_POLISH = [
  [/\bvideo\s+animasi\s+ringan\b/gi, 'pipeline produksi video animasi'],
  [/\banimasi\s+ringan\b/gi, 'animasi skala produksi'],
  [/\bcoba[\s-]coba\b/gi, 'prototipe terukur'],
  [/\biseng\b/gi, 'eksplorasi terarah'],
  [/\bmain[\s-]main\b/gi, 'produksi serius'],
  [/\bsantai\b/gi, 'terjadwal'],
  [/\bringan\b/gi, 'skala produksi'],
];
function polishTitle(t) {
  let s = String(t || '');
  for (const [re, to] of TITLE_POLISH) s = s.replace(re, to);
  return s.replace(/\s{2,}/g, ' ').trim();
}

/* ---------------- feed aktivitas nyata dari pesan OpenCode ---------------- */
function summarizeTool(input) {
  if (!input || typeof input !== 'object') return '';
  const cand = input.command || input.filePath || input.path || input.pattern ||
    input.query || input.url || input.description || input.prompt || input.task ||
    input.title || input.message || '';
  return String(cand).replace(/\s+/g, ' ').trim().slice(0, 140);
}
function parseSteps(data) {
  let j;
  try { j = JSON.parse(data); } catch (e) { return []; }
  const out = [];
  for (const p of (j.content || [])) {
    if (p.type === 'text' && p.text && p.text.trim()) {
      out.push({ kind: 'text', text: p.text.replace(/\s+/g, ' ').trim().slice(0, 240) });
    } else if (p.type === 'tool' && p.name) {
      out.push({ kind: 'tool', tool: p.name, arg: summarizeTool(p.state && p.state.input) });
    }
  }
  return out;
}
function parseUser(data) {
  let j;
  try { j = JSON.parse(data); } catch (e) { return []; }
  const t = (j.text || '').replace(/\s+/g, ' ').trim();
  if (!t || /^You are a subagent/i.test(t)) return [];
  return [{ kind: 'user', text: t.slice(0, 240) }];
}
let feedItems = [], feedSeen = new Set(), feedAt = 0;
function buildFeed(sessions) {
  if (!sqlite) return feedItems;
  const now = Date.now();
  if (now - feedAt < 1500) return feedItems;
  feedAt = now;
  try {
    const byId = new Map(sessions.map((s) => [s.sessionId, s]));
    const since = now - 24 * 3600e3;
    const rows = sqlite.prepare(
      "SELECT session_id, seq, type, time_created, data FROM session_message WHERE type IN ('assistant','user') AND time_created >= ? ORDER BY seq DESC LIMIT 300"
    ).all(since);
    const fresh = [];
    for (const r of rows) {
      const s = byId.get(r.session_id);
      if (!s) continue;
      const key = r.session_id + ':' + r.seq;
      if (feedSeen.has(key)) continue;
      feedSeen.add(key);
      let i = 0;
      const steps = r.type === 'user' ? parseUser(r.data) : parseSteps(r.data);
      for (const st of steps) {
        fresh.push({
          ts: r.time_created + i, sessionId: s.sessionId, sid: s.sid,
          title: s.title, role: s.role, kind: st.kind,
          text: st.text || null, tool: st.tool || null, arg: st.arg || null,
        });
        i++;
      }
    }
    if (fresh.length) {
      feedItems = feedItems.concat(fresh).sort((a, b) => a.ts - b.ts);
      if (feedItems.length > 400) feedItems = feedItems.slice(-400);
    }
  } catch (e) { /* abaikan */ }
  return feedItems;
}

function refreshLive() {
  if (!sqlite) return;
  try {
    const now = Date.now();
    const sessions = sqlite.prepare(`
      SELECT id, title, time_updated, time_idle, parent_id, agent
      FROM session_v2
      ORDER BY time_updated DESC LIMIT 16
    `).all();
    const out = [];
    for (const s of sessions) {
      if (now - s.time_updated > 24 * 3600e3) break;
      const last = sqlite.prepare('SELECT type, time_created, time_updated, data FROM session_message WHERE session_id = ? ORDER BY seq DESC LIMIT 1').get(s.id);
      const lu = sqlite.prepare("SELECT data FROM session_message WHERE session_id = ? AND type = 'user' ORDER BY seq DESC LIMIT 1").get(s.id);
      let userText = '';
      if (lu) { try { userText = JSON.parse(lu.data).text || ''; } catch (e) {} }
      let parsed = null;
      if (last && last.type === 'assistant') { try { parsed = JSON.parse(last.data); } catch (e) {} }
      const lastWriteMs = last ? now - (last.time_updated || last.time_created) : null;
      const updatedMs = now - s.time_updated;
      const idleMs = s.time_idle ? now - s.time_idle : null;
      const status = deriveStatus({ last, parsed, updatedMs, idleMs, lastWriteMs });
      const { activity, detail } = deriveActivity(status, parsed, lastWriteMs);
      const runningTool = parsed && parsed.content ? (parsed.content.find((p) => p.type === 'tool' && p.state && p.state.status === 'running') || {}).name : null;
      const title = polishTitle(s.title || '(tanpa judul)');
      const utxt = polishTitle(userText.slice(0, 140));
      out.push({
        id: s.id, sid: s.id.replace(/^ses_/, '').slice(0, 8),
        title, userText: utxt,
        status, activity, detail, tool: runningTool || null, isSub: !!s.parent_id,
        parentId: s.parent_id || null, updatedMs, idleMs, agent: s.agent || null,
        team: detectTeam(title + ' ' + utxt),
      });
    }
    live = { ts: now, sessions: assignRoles(out), mode: 'on' };
    live.feed = buildFeed(live.sessions);
  } catch (e) {
    console.error('  live refresh fail:', e.message);
  }
}

// event-driven: setiap commit WAL memicu refresh (debounce 120ms)
let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refreshLive, 120);
}
function setupDbWatch() {
  if (dbWatchSet) return;
  try {
    fs.watch(DB_DIR, (evt, fname) => {
      const n = fname ? String(fname) : '';
      if (n.includes('opencode.db')) scheduleRefresh();
    });
    dbWatchSet = true;
    console.log('  ⚡ Event-driven watch aktif (opencode.db-wal)');
  } catch (e) {
    console.log('  ⚠️  fs.watch gagal, pakai polling: ' + e.message);
  }
}
// kalau OpenCode belum dibuka saat boot, server tetap hidup & coba sambung ulang tiap 5 dtk
setInterval(() => { if (!sqlite) openDb(); else if (!dbWatchSet) setupDbWatch(); }, 5000);
setInterval(refreshLive, 800);
refreshLive();

/* ---------------- cyber attack map: sumber publik nyata ----------------
   IPsum level-3 (daftar IP abuse) + ipwho.is (geolokasi).
   Tanpa API key. Cache 5 menit supaya tidak membanjiri sumber. */
const ATTACKS = {
  ts: 0, status: 'memuat', source: '',
  dest: { lat: -6.2088, lon: 106.8456, city: 'Jakarta' },
  attacks: [],
};
let attackBusy = false;

async function getText(url, ms = 8000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { 'User-Agent': 'AIIMUT-OFFICE/1.0' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}

async function locate(ip) {
  // beberapa sumber cadangan: ipwho.is -> freeipapi -> ip-api (http)
  const sources = [
    async () => {
      const j = JSON.parse(await getText('https://ipwho.is/' + ip, 6000));
      if (j.success && j.latitude != null) return { country: j.country, city: j.city, lat: j.latitude, lon: j.longitude };
    },
    async () => {
      const j = JSON.parse(await getText('https://freeipapi.com/api/json/' + ip, 6000));
      if (j.latitude != null) return { country: j.countryName, city: j.cityName, lat: j.latitude, lon: j.longitude };
    },
    async () => {
      const j = JSON.parse(await getText('http://ip-api.com/json/' + ip + '?fields=status,country,city,lat,lon', 6000));
      if (j.status === 'success') return { country: j.country, city: j.city, lat: j.lat, lon: j.lon };
    },
  ];
  for (const s of sources) {
    try { const r = await s(); if (r) return r; } catch (_) {}
  }
  return null;
}

async function refreshAttacks() {
  if (attackBusy) return;
  attackBusy = true;
  try {
    if (!ATTACKS.ts) {
      try {
        const me = JSON.parse(await getText('https://ipwho.is/', 6000));
        if (me.success && me.latitude != null) {
          ATTACKS.dest = { lat: me.latitude, lon: me.longitude, city: me.city || me.country || 'Lokal' };
        }
      } catch (_) {}
    }
    const txt = await getText('https://raw.githubusercontent.com/stamparm/ipsum/master/levels/3.txt', 10000);
    const ips = txt.split(/\r?\n/).map((s) => s.trim())
      .filter((s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s)).slice(0, 240);
    if (!ips.length) throw new Error('feed IP kosong');
    const offset = (Math.floor(Date.now() / 300000) % Math.max(1, ips.length - 8));
    const out = [];
    for (const ip of ips.slice(offset, offset + 8)) {
      const g = await locate(ip);
      if (g) out.push({ ip, country: g.country || '', city: g.city || '', lat: g.lat, lon: g.lon });
      await new Promise((r) => setTimeout(r, 220));
    }
    if (out.length) {
      ATTACKS.attacks = out;
      ATTACKS.source = 'IPsum level-3 · geolokasi publik';
      ATTACKS.status = 'live';
    } else if (ATTACKS.attacks.length) {
      ATTACKS.status = 'live (cache)'; // sumber sibuk → tetap tampilkan data terakhir
    } else {
      throw new Error('geolokasi gagal');
    }
    ATTACKS.ts = Date.now();
  } catch (e) {
    if (ATTACKS.attacks.length) {
      ATTACKS.status = 'live (cache)';
      ATTACKS.ts = Date.now();
    } else {
      ATTACKS.status = 'sumber tidak tersedia: ' + e.message;
      if (!ATTACKS.ts) ATTACKS.ts = Date.now();
    }
  } finally {
    attackBusy = false;
  }
}
setTimeout(refreshAttacks, 1500);
setInterval(refreshAttacks, 300000);

/* ---------------- task injection ---------------- */

let nextId = 1;
const queue = [];

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 2e6) { reject(new Error('body too large')); req.destroy(); }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

/* ---------------- history aktivitas (persisten lintas refresh & restart) ---------------- */
const HISTORY_FILE = path.join(__dirname, 'logs', 'office-history.json');
let HISTORY = { log: [], completed: [] };
try {
  const raw = fs.readFileSync(HISTORY_FILE, 'utf8');
  const j = JSON.parse(raw);
  if (Array.isArray(j.log)) HISTORY.log = j.log.slice(-300);
  if (Array.isArray(j.completed)) HISTORY.completed = j.completed.slice(-100);
} catch (_) {}
let histTimer = null;
function saveHistory() {
  clearTimeout(histTimer);
  histTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(HISTORY_FILE), { recursive: true });
      fs.writeFileSync(HISTORY_FILE, JSON.stringify(HISTORY));
    } catch (e) { console.error('  history save gagal:', e.message); }
  }, 400);
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    return res.end();
  }

  if (p === '/api/health') return json(res, 200, { ok: true, uptime: process.uptime(), live: live.mode });
  if (p === '/api/agents') return json(res, 200, { agents: ROSTER });
  if (p === '/api/live') {
    const since = Number(u.searchParams.get('feedSince') || 0);
    const all = live.feed || [];
    const feed = since > 0 ? all.filter((f) => f.ts > since) : all.slice(-150);
    return json(res, 200, Object.assign({}, live, { feed }));
  }
  if (p === '/api/attacks') return json(res, 200, { ...ATTACKS, ageMs: Date.now() - ATTACKS.ts });
  if (p === '/api/history') return json(res, 200, HISTORY);
  if (p === '/api/log' && req.method === 'POST') {
    try {
      const b = JSON.parse(await readBody(req) || '{}');
      if (!b.text) return json(res, 400, { ok: false });
      const entry = {
        text: String(b.text).slice(0, 300),
        color: String(b.color || '#8ea0bd').slice(0, 32),
        detail: String(b.detail || '').slice(0, 300),
        ts: Number(b.ts) || Date.now(),
      };
      HISTORY.log.push(entry);
      if (HISTORY.log.length > 300) HISTORY.log.splice(0, HISTORY.log.length - 300);
      saveHistory();
      return json(res, 200, { ok: true });
    } catch (e) { return json(res, 400, { ok: false, error: 'JSON tidak valid' }); }
  }
  if (p === '/api/completed' && req.method === 'POST') {
    try {
      const b = JSON.parse(await readBody(req) || '{}');
      if (!b.sessionId) return json(res, 400, { ok: false });
      const item = {
        sessionId: String(b.sessionId).slice(0, 120),
        title: String(b.title || 'task').slice(0, 200),
        sid: String(b.sid || '').slice(0, 16),
        role: String(b.role || '').slice(0, 40),
        status: String(b.status || 'done').slice(0, 20),
        ts: Number(b.ts) || Date.now(),
      };
      const i = HISTORY.completed.findIndex((c) => c.sessionId === item.sessionId);
      if (i >= 0) HISTORY.completed[i] = item;
      else HISTORY.completed.push(item);
      if (HISTORY.completed.length > 100) HISTORY.completed.splice(0, HISTORY.completed.length - 100);
      saveHistory();
      return json(res, 200, { ok: true });
    } catch (e) { return json(res, 400, { ok: false, error: 'JSON tidak valid' }); }
  }
  if (p === '/api/skills') return json(res, 200, { byRole: SKILL_BY_ROLE });
  if (p === '/api/tasks' && req.method === 'GET') return json(res, 200, { tasks: queue });

  if (p === '/api/task' && req.method === 'POST') {
    try {
      const raw = await readBody(req);
      const b = JSON.parse(raw || '{}');
      const agent = String(b.agent || '').toLowerCase();
      const task = String(b.task || '').trim();
      const duration = Math.max(5, Math.min(3600, Number(b.duration) || 60));
      if (!task) return json(res, 400, { ok: false, error: 'field "task" wajib diisi' });
      if (agent && !ROSTER.some((r) => r.id === agent)) {
        return json(res, 400, { ok: false, error: 'agent tidak dikenal: ' + agent, agents: ROSTER.map((r) => r.id) });
      }
      const item = { id: nextId++, agent: agent || null, task, duration, ts: Date.now() };
      queue.push(item);
      if (queue.length > 100) queue.splice(0, queue.length - 100);
      return json(res, 200, { ok: true, queued: item });
    } catch (e) {
      return json(res, 400, { ok: false, error: 'JSON tidak valid' });
    }
  }

  if (p === '/api/snapshot' && req.method === 'POST') {
    try {
      const raw = await readBody(req);
      const b = JSON.parse(raw || '{}');
      const m = /^data:image\/png;base64,(.+)$/.exec(b.data || '');
      if (!m) return json(res, 400, { ok: false, error: 'field "data" harus PNG dataURL' });
      const dir = path.join(__dirname, 'snapshots');
      fs.mkdirSync(dir, { recursive: true });
      const name = (b.name || 'office.png').replace(/[^a-zA-Z0-9._-]/g, '');
      fs.writeFileSync(path.join(dir, name), Buffer.from(m[1], 'base64'));
      return json(res, 200, { ok: true, saved: 'snapshots/' + name });
    } catch (e) {
      return json(res, 400, { ok: false, error: 'gagal simpan snapshot' });
    }
  }

  let file = p === '/' ? '/index.html' : p;
  file = path.normalize(file).replace(/^(\.\.[\/\\])+/, '');
  const full = path.join(PUB, file);
  if (!full.startsWith(PUB)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(full, (err, buf) => {
    if (err) {
      fs.readFile(path.join(PUB, 'index.html'), (e2, b2) => {
        if (e2) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
        res.end(b2);
      });
      return;
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // HTML tidak boleh di-cache supaya perubahan UI (mis. model status) langsung kepakai
      'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache'
    });
    res.end(buf);
  });
});

server.listen(PORT, () => {
  console.log('');
  console.log('  🏢 AIIMUT OFFICE berjalan di  http://localhost:' + PORT);
  console.log('  👀 Live session OpenCode: GET /api/live (' + live.mode + ')');
  console.log('  📮 Injeksi task:          POST /api/task');
  console.log('     body: {"agent":"coder","task":"Fix bug login","duration":60}');
  console.log('');
});

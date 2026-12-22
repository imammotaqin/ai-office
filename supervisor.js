// AIIMUT OFFICE — supervisor crash-respawn + persistent availability
// - Menjaga node server.js tetap hidup
// - Respawn rekursif setelah exit (tahan crash berkali-kali)
// - Anti-duplikat: jika port sudah dipakai (server lain jalan), tunggu & pantau
//   alih-alih spawn server kedua (mencegah EADDRINUSE loop)
// - Log ke logs/office.log

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const DIR = __dirname;
const SERVER = path.join(DIR, 'server.js');
const LOG = path.join(DIR, 'logs', 'office.log');
const PID_FILE = path.join(DIR, '.supervisor.pid');
const PORT = Number(process.env.PORT || 4747);

const RESTART_DELAY = 1000;    // respawn normal
const HARD_FAIL_DELAY = 15000; // jika server mati dalam <2s (kemungkinan error konfigurasi)
const PORT_POLL = 3000;        // interval cek port saat menunggu

function log(msg) {
  try {
    fs.mkdirSync(path.join(DIR, 'logs'), { recursive: true });
    fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${msg}\n`);
  } catch (e) { /* ignore */ }
  console.log(msg);
}

// ---- cek apakah PID benar-benar supervisor kita (bukan PID yang di-reuse proses lain) ----
function isLiveSupervisor(pid) {
  if (!pid || pid === process.pid) return false;
  try { process.kill(pid, 0); } catch { return false; }
  if (process.platform === 'win32') {
    let out;
    try {
      out = execFileSync('powershell.exe', [
        '-NoProfile', '-Command',
        `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { "$($p.Name)|$($p.CommandLine)" }`,
      ], { encoding: 'utf8', timeout: 8000, windowsHide: true }).trim();
    } catch {
      // Tidak bisa memverifikasi → anggap hidup supaya tidak spawn duplikat.
      return true;
    }
    if (!out) return false; // proses sudah tidak ada
    const [name, cmd = ''] = out.split('|');
    return /^node(\.exe)?$/i.test(name.trim()) && /supervisor\.js/i.test(cmd);
  }
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('supervisor.js');
  } catch { return false; }
}

// ---- anti-duplikat supervisor: kalau ada supervisor hidup, keluar ----
if (fs.existsSync(PID_FILE)) {
  const existing = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
  if (isLiveSupervisor(existing)) {
    log('Supervisor lain sudah berjalan (PID ' + existing + '). Keluar.');
    process.exit(0);
  }
  if (existing) log('PID file stale (' + existing + ' bukan supervisor) → ditimpa.');
}
fs.writeFileSync(PID_FILE, String(process.pid));

// ---- cek apakah port sudah listen (server lain mungkin sudah jalan) ----
function portInUse() {
  return new Promise((resolve) => {
    const sock = net.connect({ port: PORT, host: '127.0.0.1' });
    let done = false;
    const finish = (v) => { if (!done) { done = true; try { sock.destroy(); } catch {} resolve(v); } };
    sock.setTimeout(1200);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

let child = null;
let lastStart = 0;
let waiting = false;

async function ensureServer() {
  if (child && !child.killed) return;

  // Jika port sudah dipakai (server sudah jalan, mungkin orphan), jangan spawn.
  if (await portInUse()) {
    if (!waiting) {
      waiting = true;
      log('Port ' + PORT + ' sudah listen — server sudah berjalan. Memantau tanpa spawn.');
    }
    setTimeout(() => { waiting = false; ensureServer(); }, PORT_POLL);
    return;
  }

  // Jangan klaim port sehat kalau server yang kita spawn sendiri mati.
  waiting = false;
  lastStart = Date.now();
  child = spawn('node', [SERVER], { stdio: ['ignore', 'pipe', 'pipe'], cwd: DIR });

  child.stdout.on('data', (d) => {
    const m = d.toString().trim();
    if (m) log('SERVER: ' + m);
  });
  child.stderr.on('data', (d) => {
    const m = d.toString().trim();
    if (m) log('SERVER ERR: ' + m);
  });

  child.on('exit', (code, sig) => {
    const upMs = Date.now() - lastStart;
    const delay = upMs < 2000 ? HARD_FAIL_DELAY : RESTART_DELAY;
    log(`Server exit (code=${code} sig=${sig}) setelah ${upMs}ms. Cek ulang dalam ${(delay / 1000).toFixed(0)}s.`);
    child = null;
    setTimeout(ensureServer, delay);
  });

  log('Server spawned (PID ' + child.pid + ')');
}

log('Supervisor dimulai — mengawasi node server.js. PID ' + process.pid);
ensureServer();

// Jaring pengaman: kalau server mati diam-diam (mis. dibunuh taskkill /T) dan
// port ikut kosong, supervisor ini yang menghidupkannya lagi tanpa menunggu event exit.
setInterval(async () => {
  if (child && !child.killed) return;
  if (await portInUse()) return;
  log('Health check: port ' + PORT + ' kosong & tidak ada child → spawn ulang.');
  ensureServer();
}, 10000);

process.on('SIGINT', () => { log('SIGINT diterima, keluar.'); process.exit(0); });
process.on('SIGTERM', () => { log('SIGTERM diterima, keluar.'); process.exit(0); });

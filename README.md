# 🏢 AI Office

Visualisasi kantor AI agents — tampilan kamera atas (top-down), jalan di localhost, zero-dependency (Node.js murni, tanpa `npm install`).

![ai-office](https://img.shields.io/badge/port-4747-blue)

## Isi kantor

| Ruangan | Isi |
|---|---|
| **Workspace** | 9 meja + komputer (layar monitor animasi per role), kursi, dispenser |
| **Meeting Room** | Meja panjang 9 kursi, whiteboard, meeting otomatis tiap ~2–3 menit |
| **Pantry** | Kulkas, mesin kopi (berasap ☕), meja makan, vending machine |
| **Toilet** | 2 stall |
| **Server Room** | 2 rak server dengan unit ber-LED kedip (running), display glow, paket data bergerak |
| **Lounge** | Sofa + TV |

## Tim (12 karakter, nama = posisi, warna berbeda)

| Posisi | Peran | Warna |
|---|---|---|
| 👑 Head IT | Orchestrator / Bos | Putih |
| 🧑‍💻 Programmer | Backend Developer | Biru |
| 🛡️ Cyber Security Analyst | Keamanan & Audit | Amber |
| 📝 Technical Writer | Dokumentasi & Laporan | Cyan |
| 🐞 QA Engineer | Quality Assurance | Merah |
| 🎨 UI/UX Designer | Product Designer | Pink |
| 🎬 Animator | 3D / Motion | Magenta |
| ✂️ Video Editor | Post-Production | Ungu |
| 📱 Content Creator | Konten Kreatif (TikTok/YouTube) | Oranye |
| 📣 Social Media | Social Media Officer | Teal |
| ⚙️ DevOps Engineer | Otomasi & Deploy | Abu |
| 🔍 Researcher | Riset & Analisis | Hijau |

### Cara tim bekerja (otonom, Head IT = pengawal)

- **👑 Head IT tidak "istirahat"** selama ada task aktif — dia tampil sibuk `Koordinasi: n task aktif`, menyuruh, mengawal, dan memvalidasi/approve hasil (validasi di akhir + stand-up sync berkala).
- **🔍 Researcher bisa dipinjam tim**: saat ada request "carikan / riset sesuatu", Researcher otomatis dikirim riset lalu melapor ke tim.
- **📝 Technical Writer bisa dipinjam tim**: menulis notulen saat meeting (kickoff/retro), menulis hasil riset, dan membuat/merangkum laporan.

## 🔴 Mode LIVE — terhubung ke OpenCode asli

Server memantau `~/.local/share/opencode/opencode.db` (SQLite, read-only) setiap 2,5 detik:

- **Setiap session tab OpenCode** yang aktif dalam 24 jam terakhir tampil sebagai karakter, dipetakan ke posisi berdasarkan kata kunci judul/prompt-nya (mis. "video" → Video Editor, "security" → QA Engineer, "posting instagram" → Content Creator).
- Status **nyata**: tool yang sedang `running` di session (shell, edit, read, webfetch…) ditampilkan sebagai aktivitas — "Menjalankan perintah", "Menulis file", "Riset web", dst. Prompt terakhir lo jadi label task-nya.
- Session selesai → karakter rayakan dengan confetti ✅. Session idle → siaga/pantry. Lama tidak aktif → AFK di lounge 💤.
- Badge header menunjukkan `LIVE · n session` (hijau) atau `SIM` (abu, kalau OpenCode tidak ditemukan → simulasi penuh).

Setiap agent: **berpikir → bekerja (ngetik + progress bar) → selesai (confetti 🎉) → istirahat pantry / ke toilet / santai lounge / meeting**, lalu lanjut task berikutnya. Nama job muncul di panel kanan + log aktivitas real-time.

## Cara jalanin

```powershell
node server.js
```

Buka **http://localhost:4747** — tampilan **3D** (gedung kantor bisa diputar).

> UI dikirim dengan `Cache-Control: no-store`, jadi setelah edit `public/index.html` cukup refresh biasa — nggak akan kejebak halaman lama. Penanda versi model status ada di `document.documentElement.dataset.ui` (`status-v2`).

## 🌐 Online di GitHub Pages (mode demo)

Versi statis dari `public/` bisa di-host gratis di GitHub Pages lewat workflow `.github/workflows/pages.yml`:

- **https://imammotaqin.github.io/ai-office/** — tampilan 3D + 2D (`legacy-2d.html`), otomatis masuk **mode SIM** (badge `SIM`) karena tidak ada backend `/api`.
- Yang jalan di hosting statis: gedung 3D, 12 karakter simulasi, animasi layar/papan, peta serangan **demo** (IP contoh RFC 5737), log aktivitas, POV, auto-rotate, 2D view.
- Yang **tidak** jalan di hosting statis (butuh server lokal): mode LIVE OpenCode (`/api/live`), injeksi task (`POST /api/task`), riwayat log/completed dari server, data serangan live. Semua `fetch('/api/...')` di-skip saat `OFFLINE` (`*.github.io` atau `?offline=1`).
- Deploy ulang: `git push` ke `main` (atau jalankan workflow manual di tab Actions). Di Settings → Pages, Source = **GitHub Actions**.
- Uji lokal mode statis: `?offline=1` di URL (mis. `http://localhost:4747/?offline=1`) — memaksa SIM + data demo tanpa memanggil API.

Ganti port: `$env:PORT=8080; node server.js`

## 🧊 Tampilan 3D (Three.js)

- Render 3D ada di `public/office3d.js` (ES module) + library lokal di `public/vendor/` (three.js r169, OrbitControls, CSS2DRenderer, RoomEnvironment) — tetap zero-dependency, jalan offline.
- **Kontrol kamera:** drag kiri = putar (rotate) · scroll = zoom ke arah kursor · klik kanan / Shift+drag / dua jari = geser ruangan (pan) · tombol panah keyboard = geser · tombol **✥ Geser** = mode drag-kiri untuk geser (buat trackpad) · **double-click di lantai** = pindah titik poros (pivot) ke titik itu, lalu rotate & zoom berputar di situ.
- **Tombol view:** `Isometric`, `Atas` (top-down), `Depan`, `Samping`, `⟳ Auto-rotate` (putar otomatis mengelilingi titik poros; jeda saat kamu drag, lanjut lagi setelah dilepas), `Nama` (tampilkan semua label nama), `✥ Geser` (mode drag-kiri untuk geser), `2D` (buka tampilan lama `public/legacy-2d.html`).
- **POV worker (follow-cam):** **klik karakter di 3D** atau klik baris di panel Tim (atau tombol **POV** / double-click baris) → kamera masuk ke sudut pandang worker itu (di belakang-bahunya, searah hadapnya) dan **otomatis mengikuti** ke mana pun dia jalan/kerja, termasuk saat dia berbalik arah. Saat POV: drag kiri = putar bebas di sekitar worker, scroll = maju/mundur; **begitu tombol mouse dilepas, kamera meluncur kembali ke sudut POV worker**. Klik worker lain saat POV = pindah POV. Keluar: tombol `✕ Keluar`, `Esc`, klik `Auto-rotate`, atau pilih view lain.
- **Klik di tempat kosong** = batal pilih (tetap di mode bebas). Double-click di lantai = pindah titik poros (pivot); kalau sedang POV, otomatis keluar POV dulu.
- **Cyber Lab:** dua papan LED (IN PROGRESS & SELESAI) di dinding utara dengan rasio kanvas 3:1 (tidak gepeng), dan meja hologram LIVE ATTACK MAP di tengah-barat ruang — tidak saling menutupi.
- Isi gedung dibangun dari data yang sama dengan 2D: `ROOMS` (ruangan), `walls` (dinding), `F` (furnitur), `DESKS` (meja kerja + kursi), `agents` (12 karyawan) — termasuk layar monitor per-role, big screen "IN PROGRESS", done board, attack map, server rack ber-LED, rak, pantry, toilet, meeting room, lounge, entertainment.
- **Animasi & efek hidup:** karakter bernapas, mengayun tangan/kaki saat jalan (arah hadap dihaluskan, tidak patah saat belok), menoleh & mengangguk sesuai aktivitas (mengetik, membaca, memberi arahan, ngopi, main HP, selebrasi), plus aksesori pembeda (kacamata, headset). Layar tiap monitor menggambar ulang UI animasinya (kode mengetik, radar cyber, timeline editor, feed konten, notifikasi, pipeline, chart), papan IN PROGRESS/SELESAI/ATTACK MAP beranimasi (progress bar, panah berdenyut, lintasan serangan + radar sweep), TV lounge & TV meeting room memutar konten bergerak, arcade (labirin + pacman), foosball (batang berputar + bola), kipas (bilah + cincin angin), whiteboard menggambar sendiri, coffee machine beruap, microwave berputar, toaster memunculkan roti, vending machine berkedip + kaleng jatuh, tanaman bergoyang, dispenser bergelembung, lampu berdenyut, pintu bilik toilet indikator hijau/merah. Sesekali muncul burst emoji dari karakter (✨💻☕🎵), bubble chat pop-in dengan ekor, tag nama berdenyut.
- Semua logika simulasi & LIVE OpenCode tetap di `index.html`; `office3d.js` hanya menggambar + animasi karakter/objek. Fallback 2D lama ada di `/legacy-2d.html` — tombol **⬅ Kembali ke 3D** di header halaman 2D membawa balik ke `/`.

## Suruh agent kerja (API)

```powershell
curl -X POST http://localhost:4747/api/task -H "Content-Type: application/json" -d "{\"agent\":\"coder\",\"task\":\"Deploy ke production\",\"duration\":60}"
```

- `agent` — id posisi (`kapten,coder,bugsy,pixel,muse,cutter,viral,echo,sage`). Kosongkan → diterima agent yang lagi tidak di toilet. Task injeksi "menyanding" 1 siklus (pin) lalu kendali kembali ke mode LIVE.
- `task` — teks tugas, muncul di bubble/panel/log.
- `duration` — detik pengerjaan (default 60).

Endpoint lain: `GET /api/live` (aktivitas session OpenCode), `GET /api/agents`, `GET /api/tasks`, `GET /api/health`.

## Fitur

- **LIVE**: karakter mengikuti session tab OpenCode asli — tool yang lagi jalan tampil sebagai aktivitas, prompt lo jadi label task
- Pathfinding BFS di grid tile, karakter jalan lewat pintu antar ruangan
- Animasi: jalan (kaki ayun), duduk, ngetik (tangan + layar monitor flicker), uap kopi, confetti selesai task
- Bubble chat sesuai konteks (quip per role, obrolan meeting)
- Meeting otomatis: agent yang free dipanggil ke meeting room
- Klik karakter → highlight + log detail
- Panel kanan: status + progress semua agent, log aktivitas
- Angka status di header dihitung dari **satu fungsi kategori** (`statusCat`) yang sama dengan pill status tiap karyawan, jadi `Bekerja/Bantu tim/Meeting/Jalan/Istirahat/Cuci muka/Toilet/Siaga/Selesai` selalu cocok dengan daftar dan totalnya = jumlah karyawan. Bantu tim menang atas Bekerja, tapi status fisik (jalan/toilet/cuci muka/meeting) menang atas keduanya.
- Poll `/api/tasks` tiap 2 detik → task injeksi eksternal otomatis dieksekusi (kalau lagi di toilet, task masuk antrian)

## Inspirasi

- [btw-hash/agent-dashboard](https://github.com/btw-hash/agent-dashboard) — pixel art office + WebSocket
- [Awrsha/ai-office](https://github.com/Awrsha/ai-office) — isometric 3D office
- [cernadasjuan/agents-office](https://github.com/cernadasjuan/agents-office) — 3D stick figures dari sesi Claude Code
- [ninenox/pix-agent-office](https://github.com/ninenox/pix-agent-office) — pixel art + config team.json

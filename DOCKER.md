# 🐳 Deployment Docker yang Aman — AiKei-Discord

Image ini dirancang untuk memperkecil blast radius: non-root, root FS read-only,
capabilities di-drop, `no-new-privileges`, tmpfs `noexec`, batas PID/CPU/memori,
dan rahasia hanya lewat `--env-file` (tidak pernah di-bake ke image).

> ⚠️ **Batasan jujur:** container adalah batas isolasi operasional, BUKAN sandbox
> multi-tenant yang sempurna untuk eksekusi kode pihak tidak tepercaya. Tool
> `run_code` (Python OS + vm2 JS) dan `navigate_web`/Playwright dibatasi ke
> **Bot Owner / Admin Server**. Untuk komunitas publik dengan user tak dikenal,
> tambahkan isolasi kuat (gVisor/Firecracker/VM terpisah), egress allowlist, dan
> jangan aktifkan Python/Chromium di image. Lihat bagian "Sisa risiko".

---

## 1. Siapkan env

```bash
cp .env.example .env
# isi DISCORD_TOKEN, GEMINI_API_KEYS, OPENAI_*, DB_*, ADMIN_IDS, dll.
chmod 600 .env
```

`.env` di-`.dockerignore` dan TIDAK disalin ke image; ia disuntik saat runtime.

Path direktori di `.env.example` (`TMP_DIR`, `WORKSPACE_DIR`, `SANDBOX_DIR`,
`PLAYWRIGHT_BROWSERS_PATH`) memakai `/home/container/...`, dan image memakai path
yang sama — jadi env-file tidak akan mengarahkan direktori tulis ke tempat yang
salah. Jika Anda mengubahnya, sesuaikan mount `tmpfs`/volume.

---

## 2. Build

```bash
docker build -t aikei-discord:hardened .
```

Opsional — sertakan interpreter Python untuk tool `run_code` (default: TIDAK ada
Python3, sehingga jalur eksekusi OS-level Python absen; tool JS/vm2 tetap ada
namun gate Admin/Owner):

```bash
docker build --build-arg WITH_PYTHON=true -t aikei-discord:hardened .
```

Chromium/Playwright **tidak** disertakan. `navigate_web` akan mengembalikan error
ramah pada pemanggil tepercaya jika browser tidak ada; semua tool lain
(voice, agent, MCP, `web_search`, `fetch_url`, `http_request`, `download_file`,
`file_operation`) tidak membutuhkan Chromium.

Cek cepat modul native voice di dalam image (opsional):

```bash
docker run --rm --env-file .env aikei-discord:hardened \
  node -e "require('@discordjs/opus'); require('@snazzah/davey'); console.log('voice native ok')"
```

---

## 3a. Jalankan dengan `docker run`

```bash
docker run -d \
  --name aikei-discord \
  --restart unless-stopped \
  --user 1000:1000 \
  --env-file .env \
  -v "$(pwd)/.env:/home/container/.env:ro" \
  -e NODE_ENV=production -e TZ=UTC \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,mode=1777,size=64m \
  --tmpfs /home/container/tmp:rw,noexec,nosuid,uid=1000,gid=1000,size=128m \
  --tmpfs /home/container/sandbox:rw,noexec,nosuid,uid=1000,gid=1000,size=64m \
  --tmpfs /home/container/workspace:rw,noexec,nosuid,uid=1000,gid=1000,size=128m \
  --tmpfs /home/container/.cache:rw,nosuid,uid=1000,gid=1000,size=64m \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --pids-limit 256 \
  --memory 1g --cpus 2.0 \
  --log-driver json-file --log-opt max-size=10m --log-opt max-file=3 \
  --stop-timeout 20 \
  --add-host=host.docker.internal:host-gateway \
  aikei-discord:hardened
```

Image sudah memakai `tini` sebagai `ENTRYPOINT` (reap zombie + propagasi SIGTERM)
dan `USER node`, sehingga `--init`/`--user` tidak wajib di baris perintah —
keduanya ditulis untuk eksplisit. Bot tidak mengekspos port apa pun (koneksi
keluar saja: Discord gateway + voice UDP, API, MySQL, MCP).

Cek log / status:

```bash
docker logs -f aikei-discord
docker ps --filter name=aikei-discord
```

---

## 3b. Atau dengan Docker Compose

`docker-compose.yml` sudah berisi semua flag di atas:

```bash
docker compose up -d --build
docker compose logs -f
```

---

## 4. Database & MCP

- **MySQL di host:** set `DB_HOST=host.docker.internal` (pemetaan `host-gateway`
  sudah diaktifkan di compose/`--add-host`). Pastikan MySQL mendengarkan pada
  antarmuka yang dapat dijangkau dan firewall mengizinkan; untuk DB remote,
  aktifkan TLS dengan `DB_SSL=true`.
- **MySQL di container lain:** taruh di jaringan Docker yang sama dan set
  `DB_HOST=<nama-service>`.
- **MCP stdio:** server `filesystem` pada `mcp_servers.json` **nonaktif default**.
  Mengaktifkan server stdio berarti menjalankan kode pihak ketiga sebagai user
  `node` di dalam container; env subprocess sudah di-allowlist (rahasia inti
  tidak diwariskan). MCP remote (HTTP/SSE) berjalan lewat jaringan keluar.

---

## 5. Apa yang TIDAK ditangani oleh `docker run` saja

Flag di atas membatasi hak istimewa, sistem file, proses, dan sumber daya — tetapi
**bukan** allowlist domain/egress jaringan. Untuk produksi publik:

- Batasi egress dengan firewall host / egress proxy / jaringan terisolasi
  (izinkan hanya Discord, endpoint Gemini/OpenAI-compatible, DB, dan MCP yang dipakai).
- Untuk eksekusi kode yang benar-benar tidak tepercaya, gunakan sandbox terpisah
  ber-isolasi kuat (gVisor/Firecracker/microVM), bukan sekadar container bot.
- Rate-limit tool bersifat kuota per jam non-atomik; gerbang izin Admin/Owner
  adalah kontrol utama.
- Pantau log, lakukan backup DB, dan perbarui image/dependensi secara berkala.

> Verifikasi di lingkungan pembuatan: berkas ditulis sesuai standar Docker
> (multi-stage, `tini`, Debian bookworm-slim). Image belum di-`build`/dijalankan di
> lingkungan penulis karena tidak ada daemon Docker; jalankan
> `docker build` lalu perintah smoke di bagian atas untuk konfirmasi runtime native.

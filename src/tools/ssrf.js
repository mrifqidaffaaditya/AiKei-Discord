import dns from 'dns/promises'
import dnsCb from 'dns'
import http from 'http'
import https from 'https'
import { isIP, isIPv4, isIPv6 } from 'is-ip'

/**
 * Kebijakan nama host yang diblokir tanpa perlu DNS: localhost/loopback dan
 * domain lokal (.local/.internal). Diekstrak agar dipakai ulang oleh isSafeUrl
 * maupun validator redirect yang sinkron. Perilaku sama dengan cek lama.
 */
function isBlockedHostname(hostname) {
  const h = String(hostname || '').toLowerCase()
  if (h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1') {
    return true
  }
  if (h.endsWith('.local') || h.endsWith('.internal')) {
    return true
  }
  return false
}

/**
 * Validasi apakah URL aman untuk diakses (mencegah SSRF)
 */
export async function isSafeUrl(urlString) {
  try {
    const parsed = new URL(urlString)
    const hostname = parsed.hostname.toLowerCase()

    // Blokir localhost, loopback, dan domain lokal secara eksplisit
    if (isBlockedHostname(hostname)) {
      return false
    }

    let ip = hostname
    if (!isIP(hostname)) {
      try {
        const result = await dns.lookup(hostname)
        ip = result.address
      } catch (err) {
        // Jika DNS tidak bisa diresolve, anggap tidak aman
        return false
      }
    }

    return isSafeIp(ip)
  } catch (err) {
    return false
  }
}

/**
 * Cek apakah IP tergolong IP private/localhost/cloud metadata
 */
function normalizeIp(ip) {
  return String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
}

// Ambil IPv4 yang tersemat di alamat IPv6:
// mapped ::ffff:a.b.c.d / ::ffff:HHHH:HHHH, atau compatible ::a.b.c.d.
function embeddedIPv4(ipv6) {
  const s = normalizeIp(ipv6)

  const dotted = s.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/)
  if (dotted) return dotted[1]

  const hexMapped = s.match(/(?:^|:)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16)
    const lo = parseInt(hexMapped[2], 16)
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`
  }

  return null
}

export function isSafeIp(ip) {
  if (!ip) return false
  const clean = normalizeIp(ip)

  // IPv4-mapped / IPv4-compatible IPv6: validasi sebagai IPv4 yang tersemat.
  if (isIPv6(clean)) {
    const hasMappedPrefix = clean.includes('::ffff:')
    const hasDottedTail = /\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean)
    if (hasMappedPrefix || hasDottedTail) {
      const embedded = embeddedIPv4(clean)
      if (embedded) return isSafeIp(embedded)
    }
  }

  // IPv4 check
  if (isIPv4(clean)) {
    const parts = clean.split('.').map(Number)
    if (parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false
    if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return false
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return false // CGNAT 100.64.0.0/10
    if (parts[0] === 169 && parts[1] === 254) return false // Link-local + cloud metadata 169.254.0.0/16
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return false
    if (parts[0] === 192 && parts[1] === 168) return false
    if (parts[0] >= 224) return false // Multicast 224/4 + reserved/broadcast 240/4
    return true
  }

  // IPv6 check
  if (isIPv6(clean)) {
    if (clean === '::1' || clean === '::') return false
    if (clean.startsWith('fe80:')) return false // Link-local
    if (clean.startsWith('fc00:') || clean.startsWith('fd00:')) return false // Unique local
    return true
  }

  return false
}

/**
 * Custom DNS lookup untuk agent HTTP(S).
 *
 * Resolve nama host menggunakan resolver asli, lalu validasi SETIAP alamat
 * hasil resolusi dengan isSafeIp sebelum socket dibuka. Alamat yang divalidasi
 * adalah alamat yang dikembalikan ke net.connect (tidak ada resolusi DNS kedua),
 * sehingga menutup celah DNS rebinding / TOCTOU antara isSafeUrl dan koneksi
 * axios, dan memastikan setiap hop redirect yang membuka koneksi baru
 * divalidasi pada IP tujuan akhirnya.
 *
 * Mengikuti kontrak dns.lookup(hostname, [options], callback) milik Node.
 * Catatan: untuk host berupa IP literal, net biasanya mem-bypass lookup dan
 * terhubung langsung; pemblokiran IP literal privat ditangani oleh pra-cekal
 * isSafeUrl di tiap tool dan oleh validateRedirect pada redirect. Fungsi ini
 * tetap memvalidasi literal jika dipanggil langsung (mis. jalur http2).
 */
export function safeLookup(hostname, options, callback) {
  // Dukung signature lama: lookup(hostname, callback) dan lookup(hostname, family, callback).
  if (typeof options === 'function') {
    callback = options
    options = {}
  } else if (typeof options === 'number') {
    options = { family: options }
  } else if (!options || typeof options !== 'object') {
    options = {}
  }

  if (typeof callback !== 'function') {
    throw new TypeError('safeLookup: callback harus berupa fungsi')
  }

  // IP literal: tidak ada DNS — validasi langsung.
  if (isIP(hostname)) {
    if (!isSafeIp(hostname)) {
      const err = new Error(`SSRF diblokir: alamat ${hostname} bersifat privat/loopback/metadata.`)
      err.code = 'ERR_SSRF_BLOCKED'
      return callback(err)
    }
    const family = isIPv6(hostname) ? 6 : 4
    if (options.all) return callback(null, [{ address: hostname, family }])
    return callback(null, hostname, family)
  }

  const onResolved = (err, address, family) => {
    if (err) return callback(err)

    // Mode all:true — address adalah array {address, family}.
    if (options.all) {
      const list = Array.isArray(address) ? address : [address]
      for (const entry of list) {
        const addr = entry && typeof entry === 'object' ? entry.address : entry
        if (!isSafeIp(addr)) {
          const blocked = new Error(
            `SSRF diblokir: host "${hostname}" resolve ke alamat privat/terblokir (${addr}).`
          )
          blocked.code = 'ERR_SSRF_BLOCKED'
          return callback(blocked)
        }
      }
      return callback(null, address)
    }

    // Mode tunggal — address adalah string IP.
    if (!isSafeIp(address)) {
      const blocked = new Error(
        `SSRF diblokir: host "${hostname}" resolve ke alamat privat/terblokir (${address}).`
      )
      blocked.code = 'ERR_SSRF_BLOCKED'
      return callback(blocked)
    }
    return callback(null, address, family)
  }

  // Delegasikan resolusi ke resolver asli dengan opsi yang sama (hints, family,
  // verbatim, all, dan urutan tetap seperti perilaku default dns.lookup), lalu
  // validasi hasilnya sebelum diteruskan ke callback koneksi.
  return dnsCb.lookup(hostname, options, onResolved)
}

/**
 * Ambil URL absolut tujuan hop redirect berikutnya dari objek options
 * axios / follow-redirects. follow-redirects menaruh URL hasil resolve di
 * options.href (dipakai juga secara internal oleh axios: new URL(redirectOptions.href)).
 */
function nextRedirectUrl(options) {
  if (options && typeof options === 'object') {
    if (typeof options.href === 'string' && options.href) return options.href
    try {
      const protocol = options.protocol || 'http:'
      const host = options.hostname || options.host
      if (host) {
        const port = options.port ? `:${options.port}` : ''
        const urlPath = options.path || '/'
        return `${protocol}//${host}${port}${urlPath}`
      }
    } catch {
      /* jatuh ke null di bawah */
    }
  }
  return null
}

/**
 * Validator sinkron untuk axios `beforeRedirect`. Melempar error
 * (ERR_SSRF_BLOCKED) untuk membatalkan redirect ke tujuan tidak aman.
 *
 * PENTING: follow-redirects memanggil beforeRedirect secara sinkron dan TIDAK
 * menunggu promise yang dikembalikan (follow-redirects/index.js:
 * `beforeRedirect(this._options, responseDetails, requestDetails)` tanpa await).
 * Membuat fungsi ini async / me-return promise yang reject TIDAK akan
 * membatalkan redirect — karena itu fungsi ini sengaja sinkron. Validasi IP
 * berbasis DNS untuk target hostname tetap dilakukan oleh safeLookup pada
 * agent tepat saat socket hop tujuan dibuka, sehingga redirect ke hostname
 * internal dan DNS rebinding tetap tertutup. Fungsi ini menutup skema
 * berbahaya, nama host lokal (.local/.internal/localhost), dan IP literal
 * privat pada setiap hop redirect.
 */
export function validateRedirect(options, responseDetails) {
  const rawUrl = nextRedirectUrl(options)

  const makeError = (reason) => {
    const err = new Error(
      `SSRF diblokir: redirect ke tujuan tidak aman (${reason})` +
      (rawUrl ? `: ${rawUrl}` : '')
    )
    err.code = 'ERR_SSRF_BLOCKED'
    return err
  }

  // Fail-closed: tanpa URL tujuan yang jelas, jangan lanjutkan redirect.
  if (!rawUrl) {
    throw makeError('URL tujuan redirect tidak dapat ditentukan')
  }

  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw makeError('URL tidak valid')
  }

  // Hanya izinkan http/https (blokir file:, gopher:, ftp:, data:, dll).
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw makeError(`skema ${parsed.protocol || 'tidak ada'} tidak diizinkan`)
  }

  const hostname = parsed.hostname.toLowerCase()

  // Kebijakan nama host yang sama dengan isSafeUrl (localhost/loopback/.local/.internal).
  if (isBlockedHostname(hostname)) {
    throw makeError('host lokal/privat')
  }

  // IP literal (termasuk IPv4-mapped/compatible IPv6) — validasi langsung tanpa DNS.
  const bareHost = hostname.replace(/^\[|\]$/g, '')
  if (isIP(bareHost) && !isSafeIp(bareHost)) {
    throw makeError(`IP privat/terblokir ${bareHost}`)
  }

  // Hostname non-literal: resolusi + validasi IP terjadi di safeLookup (agent)
  // saat koneksi hop ini benar-benar dibuka.
}

/**
 * Agent HTTP/HTTPS dengan lookup aman. Pakai sebagai httpAgent/httpsAgent axios
 * agar setiap koneksi (termasuk setiap hop redirect) divalidasi pada IP tujuan
 * akhirnya. Agent memakai default keepAlive=false seperti agent global axios.
 */
export const safeHttpAgent = new http.Agent({ lookup: safeLookup })
export const safeHttpsAgent = new https.Agent({ lookup: safeLookup })

/**
 * Fragmen konfigurasi axios siap pakai. Sebar ke setiap pemanggilan axios:
 *
 *   axios.get(url, { ...safeAxiosOptions, timeout, headers, ... })
 *   axios({ ...safeAxiosOptions, method, url, data, ... })
 *   axios.post(url, body, { ...safeAxiosOptions, headers, timeout })
 *
 * Terdiri dari agent aman (validasi IP saat koneksi) dan validator redirect.
 */
export const safeAxiosOptions = {
  httpAgent: safeHttpAgent,
  httpsAgent: safeHttpsAgent,
  beforeRedirect: validateRedirect
}

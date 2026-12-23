import dns from 'dns/promises'
import { isIP, isIPv4, isIPv6 } from 'is-ip'

/**
 * Validasi apakah URL aman untuk diakses (mencegah SSRF)
 */
export async function isSafeUrl(urlString) {
  try {
    const parsed = new URL(urlString)
    const hostname = parsed.hostname.toLowerCase()

    // Blokir localhost dan loopback secara eksplisit
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1') {
      return false
    }
    if (hostname.endsWith('.local') || hostname.endsWith('.internal')) {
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

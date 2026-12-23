import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import path from 'path'
import fs from 'fs'

/**
 * Kunci lingkungan dasar yang aman diwariskan ke proses MCP anak.
 * Berisi path/konfigurasi sistem yang non-rahasia; tidak pernah berisi token,
 * password, API key, atau daftar admin milik bot.
 */
const BASE_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'NODE_PATH',
  'TMPDIR',
  'TMP',
  'TEMP',
  'PLAYWRIGHT_BROWSERS_PATH',
  'CHROME_EXECUTABLE_PATH',
  'PLAYWRIGHT_REMOTE_URL'
]

/**
 * Rahasia inti bot yang TIDAK BOLEH diteruskan melalui daftar `forwardEnv`
 * generik. Variabel ini hanya sampai ke proses anak jika pemilik server
 * secara eksplisit memetakannya melalui objek `env` milik server tersebut
 * di mcp_servers.json, misalnya:
 *   "env": { "DISCORD_TOKEN": "${DISCORD_TOKEN}" }
 * GITHUB_TOKEN tidak termasuk dalam set ini karena adalah token ekosistem
 * MCP pihak ketiga yang dapat di-forward eksplisit via `forwardEnv`.
 */
const PROTECTED_ENV_KEYS = new Set([
  'DISCORD_TOKEN',
  'DB_PASSWORD',
  'OPENAI_API_KEY',
  'ADMIN_IDS'
])

/**
 * Membuat dan menghubungkan client MCP baru
 */
export async function createMcpClient(serverConfig) {
  const client = new Client(
    {
      name: 'discord-kei-bot-client',
      version: '2.0.0'
    },
    {
      capabilities: {
        tools: {}
      }
    }
  )

  let transport

  if (serverConfig.type === 'stdio') {
    // Resolve environment variable placeholder di argumen
    const resolvedArgs = (serverConfig.args || []).map(arg => {
      let resolved = arg.replace(/\${([^}]+)}/g, (match, varName) => process.env[varName] || '')
      if (resolved.startsWith('./') || resolved === '.' || resolved.startsWith('../')) {
        resolved = path.resolve(resolved)
      }
      return resolved
    })

    // Bangun environment anak dari allowlist dasar, BUKAN menurunkan seluruh
    // process.env. Rahasia bot (DISCORD_TOKEN, DB_PASSWORD, OPENAI_API_KEY,
    // ADMIN_IDS, GITHUB_TOKEN, dll.) tidak ikut secara default.
    const mcpEnv = {}
    for (const key of BASE_ENV_KEYS) {
      if (process.env[key] !== undefined) {
        mcpEnv[key] = process.env[key]
      }
    }

    // Pastikan HOME di-set untuk ekspansi path di Python
    if (!mcpEnv.HOME) {
      mcpEnv.HOME = process.env.HOME || '/home/container'
    }

    // Deteksi otomatis versi Python yang ada di sistem dan tambahkan ke PYTHONPATH
    const homeDir = mcpEnv.HOME
    const pythonPaths = []
    try {
      const libPath = path.join(homeDir, '.local/lib')
      if (fs.existsSync(libPath)) {
        const dirs = fs.readdirSync(libPath)
        for (const dir of dirs) {
          if (dir.startsWith('python')) {
            const sitePackages = path.join(libPath, dir, 'site-packages')
            if (fs.existsSync(sitePackages)) {
              pythonPaths.push(sitePackages)
            }
          }
        }
      }
    } catch (err) {
      // Abaikan jika direktori tidak terbaca
    }

    // Fallback path standard
    pythonPaths.push(path.join(homeDir, '.local/lib/python3.12/site-packages'))
    pythonPaths.push(path.join(homeDir, '.local/lib/python3.11/site-packages'))
    pythonPaths.push(path.join(homeDir, '.local/lib/python3.10/site-packages'))

    const newPythonPath = pythonPaths.join(':')
    if (mcpEnv.PYTHONPATH) {
      mcpEnv.PYTHONPATH = `${newPythonPath}:${mcpEnv.PYTHONPATH}`
    } else {
      mcpEnv.PYTHONPATH = newPythonPath
    }

    // Environment eksplisit milik server ini (dari mcp_servers.json).
    // Ini adalah jalur opt-in utama: pemilik dapat memetakan variabel apa pun,
    // termasuk rahasia seperti GITHUB_TOKEN, secara sadar per server. Nilai
    // "${VAR}" dibaca dari process.env induk hanya untuk placeholder yang
    // disebut secara eksplisit di entri env server ini.
    const serverEnv = serverConfig.env
    if (serverEnv && typeof serverEnv === 'object' && !Array.isArray(serverEnv)) {
      for (const [key, val] of Object.entries(serverEnv)) {
        mcpEnv[key] = typeof val === 'string'
          ? val.replace(/\${([^}]+)}/g, (match, varName) => process.env[varName] || '')
          : String(val)
      }
    }

    // Jalur opt-in tambahan: daftar nama variabel induk yang boleh diteruskan
    // apa adanya, contoh: "forwardEnv": ["GITHUB_TOKEN"]. Rahasia inti bot
    // (DISCORD_TOKEN, DB_PASSWORD, OPENAI_API_KEY, ADMIN_IDS) tidak dapat
    // diteruskan lewat daftar generik ini; gunakan pemetaan `env` eksplisit
    // per server untuk variabel tersebut.
    if (Array.isArray(serverConfig.forwardEnv)) {
      for (const varName of serverConfig.forwardEnv) {
        if (typeof varName !== 'string' || !varName) continue
        if (PROTECTED_ENV_KEYS.has(varName)) {
          console.warn(`[MCP][${serverConfig.name}] forwardEnv: "${varName}" diblokir; gunakan pemetaan env eksplisit untuk server ini.`)
          continue
        }
        if (mcpEnv[varName] === undefined && process.env[varName] !== undefined) {
          mcpEnv[varName] = process.env[varName]
        }
      }
    }

    let command = serverConfig.command
    if (command.startsWith('~/')) {
      const home = process.env.HOME || '/home/container'
      command = command.replace('~', home)
    }

    console.log(`[MCP][${serverConfig.name}] Spawning: "${command}" with args: ${JSON.stringify(resolvedArgs)}`)
    // Jangan pernah mencetak nilai environment; cukup jumlah kunci yang diizinkan.
    console.log(`[MCP][${serverConfig.name}] Environment anak dibangun dari allowlist (${Object.keys(mcpEnv).length} variabel).`)

    transport = new StdioClientTransport({
      command,
      args: resolvedArgs,
      env: mcpEnv
    })
  } else if (serverConfig.type === 'sse') {
    const headers = {}
    if (serverConfig.headers) {
      for (const [key, val] of Object.entries(serverConfig.headers)) {
        headers[key] = typeof val === 'string' ? val.replace(/\${([^}]+)}/g, (match, varName) => process.env[varName] || '') : String(val)
      }
    }

    transport = new SSEClientTransport(new URL(serverConfig.url), {
      eventSourceInitDict: {
        headers
      }
    })
  } else {
    throw new Error(`Tipe koneksi MCP "${serverConfig.type}" tidak didukung.`)
  }

  await client.connect(transport)
  return client
}

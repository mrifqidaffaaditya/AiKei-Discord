import OpenAI from 'openai'
import { CONFIG } from '../config.js'
import fs from 'fs'
import path from 'path'

const clientAi = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
  baseURL: process.env.OPENAI_BASE_URL,
})

/**
 * Memvalidasi bentuk konfigurasi server MCP sebelum disimpan/dipakai.
 * Hanya pemeriksaan tipe & bentuk data — tidak mengeksekusi perintah apa pun.
 * Melempar Error dengan pesan jelas jika konfigurasi jelas salah bentuk.
 *
 * Catatan: ini adalah penjaga bentuk data, bukan batas keamanan utama.
 * Pemilik bot tetap dapat menulis env/forwardEnv eksplisit di mcp_servers.json.
 */
export function validateServerConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('Konfigurasi server MCP harus berupa objek JSON.')
  }

  // name: string tidak kosong
  if (typeof config.name !== 'string' || !config.name.trim()) {
    throw new Error("Field 'name' wajib berupa string tidak kosong.")
  }

  // type: jika ada, harus salah satu tipe yang didukung
  if (config.type !== undefined && config.type !== 'stdio' && config.type !== 'sse') {
    throw new Error(`Field 'type' tidak didukung: "${config.type}". Gunakan "stdio" atau "sse".`)
  }

  // enabled: jika ada, harus boolean (tolak string "true", angka, null, dll.)
  if (config.enabled !== undefined && typeof config.enabled !== 'boolean') {
    throw new Error("Field 'enabled' harus berupa boolean (true/false).")
  }

  // env: jika ada, harus objek peta kunci-nilai (bukan array/primitif)
  if (config.env !== undefined && config.env !== null) {
    if (typeof config.env !== 'object' || Array.isArray(config.env)) {
      throw new Error("Field 'env' harus berupa objek peta kunci-nilai.")
    }
  }

  // forwardEnv: jika ada, harus array berisi nama variabel string tidak kosong
  if (config.forwardEnv !== undefined && config.forwardEnv !== null) {
    const fwd = config.forwardEnv
    if (!Array.isArray(fwd) || fwd.some(v => typeof v !== 'string' || !v.trim())) {
      throw new Error("Field 'forwardEnv' harus berupa array berisi nama variabel string.")
    }
  }

  if (config.type === 'sse') {
    // Server SSE membutuhkan url string; command/args tidak dipakai.
    if (typeof config.url !== 'string' || !config.url.trim()) {
      throw new Error("Server bertipe 'sse' wajib memiliki field 'url' berupa string.")
    }
    if (config.headers !== undefined && config.headers !== null) {
      if (typeof config.headers !== 'object' || Array.isArray(config.headers)) {
        throw new Error("Field 'headers' harus berupa objek peta kunci-nilai.")
      }
    }
  } else {
    // stdio (default): command string tidak kosong; args array of string.
    if (typeof config.command !== 'string' || !config.command.trim()) {
      throw new Error("Server bertipe 'stdio' wajib memiliki field 'command' berupa string tidak kosong.")
    }
    if (config.args !== undefined && config.args !== null) {
      if (!Array.isArray(config.args) || config.args.some(a => typeof a !== 'string')) {
        throw new Error("Field 'args' harus berupa array berisi string.")
      }
    }
  }

  return true
}

/**
 * Menganalisis string input instalasi MCP dan menyusun konfigurasi JSON
 */
export async function parseMcpInstallation(inputString) {
  try {
    const prompt = `Analisis input berikut untuk membuat konfigurasi model context protocol (MCP) server stdio/sse.
Input: "${inputString}"

Berikan output JSON murni (tanpa format markdown atau \`\`\`json) dengan format:
{
  "name": "nama_server_unik_pendek_huruf_kecil",
  "type": "stdio", 
  "command": "npx",
  "args": ["-y", "@modelcontextprotocol/server-name", "argumen_tambahan_jika_ada"],
  "enabled": true,
  "description": "Deskripsi kegunaan MCP server ini dalam Bahasa Indonesia"
}

Jika input adalah URL github modelcontextprotocol/servers, tebak package name npm-nya (biasanya @modelcontextprotocol/server-[nama-direktori]).
Jika berupa sse, ubah type ke "sse" dan sesuaikan struktur url.`

    const res = await clientAi.chat.completions.create({
      model: CONFIG.ai.model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.2
    })

    let jsonStr = res.choices[0].message.content.trim()
    if (jsonStr.startsWith('```json')) jsonStr = jsonStr.slice(7)
    if (jsonStr.startsWith('```')) jsonStr = jsonStr.slice(3)
    if (jsonStr.endsWith('```')) jsonStr = jsonStr.slice(0, -3)

    const parsed = JSON.parse(jsonStr.trim())
    validateServerConfig(parsed)
    return parsed
  } catch (error) {
    console.error('[mcp-installer] Gagal menganalisis input:', error.message)
    throw new Error(`Gagal memparsing input instalasi MCP: ${error.message}`)
  }
}

/**
 * Menyimpan konfigurasi server baru ke mcp_servers.json
 */
export async function addMcpServerConfig(serverConfig) {
  // Tolak konfigurasi salah bentuk sebelum menyentuh file konfigurasi.
  validateServerConfig(serverConfig)

  const filePath = path.resolve('mcp_servers.json')
  let data = { servers: [] }

  if (fs.existsSync(filePath)) {
    try {
      const content = fs.readFileSync(filePath, 'utf-8')
      data = JSON.parse(content)
    } catch (e) {
      console.warn('[mcp-installer] Gagal membaca mcp_servers.json, membuat ulang...', e.message)
    }
  }

  if (!data.servers) data.servers = []

  // Ganti jika sudah ada server dengan nama yang sama
  data.servers = data.servers.filter(s => s.name !== serverConfig.name)
  data.servers.push(serverConfig)

  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8')
  return true
}

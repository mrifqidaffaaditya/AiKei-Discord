import OpenAI from 'openai'
import { CONFIG } from './config.js'
import { getBuiltinToolDefinitions, executeBuiltinTool, BUILTIN_TOOLS } from './tools/index.js'
import { detectSkills } from './skills/detector.js'
import { getSkillToolDefinition, incrementSkillUsage } from './skills/index.js'
import { executeSkill } from './skills/executor.js'
import { executeMcpTool, getAllMcpTools } from './mcp/index.js'
import { recordObservation } from './skills/observer.js'

const client = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
  baseURL: process.env.OPENAI_BASE_URL,
})

/**
 * Format server memory menjadi teks compact tapi tidak ambigu.
 */
function formatServerMemory(memoryRows, userTagMap = {}) {
  if (!memoryRows || memoryRows.length === 0) return ''

  const grouped = {}
  for (const row of memoryRows) {
    if (!grouped[row.user_id]) grouped[row.user_id] = []
    grouped[row.user_id].push(`${row.key}: ${row.value}`)
  }

  const lines = []
  for (const [uid, entries] of Object.entries(grouped)) {
    const tag = userTagMap[uid] || `User(${uid.slice(-4)})`
    lines.push(`@${tag} — ${entries.join(' | ')}`)
  }

  return lines.join('\n')
}

/**
 * History: hanya ambil N pesan terakhir yang relevan.
 * Pesan lama DIBUANG sepenuhnya — bukan dicompress — agar tidak membingungkan AI.
 */
function trimHistory(history, maxMessages = 12) {
  if (history.length <= maxMessages) return history
  // Selalu buang yang lama, hanya simpan N pesan terakhir
  return history.slice(-maxMessages)
}

/**
 * Compress memory: batasi jumlah entry & truncate value panjang.
 */
function compressMemory(memoryRows) {
  if (!memoryRows || memoryRows.length === 0) return memoryRows
  const limited = memoryRows.slice(0, 30)
  return limited.map(row => ({
    ...row,
    value: row.value.length > 150 ? row.value.slice(0, 150) + '...' : row.value
  }))
}

/**
 * Cek apakah pesan layak untuk di-extract memory-nya.
 */
export function shouldExtractMemory(text) {
  const clean = text.replace(/[^\w\s]/g, '').trim()
  if (clean.length < 4) return false
  const trivial = /^(h(a|e|i)+|ok|wk+|lol|hmm+|gg|bruh|wow|heh+|oh|ah|eh|uh|ya|nah)$/i
  if (trivial.test(clean)) return false
  return true
}

/**
 * Agent Reasoning Loop: Menghasilkan balasan bot dengan kemampuan tool calling multi-langkah
 */
export async function generateReply({ 
  system, 
  history, 
  memory, 
  userInput, 
  userTagMap = {}, 
  debug = false,
  userId,
  guildId,
  onIteration,
  onToolStart,
  onToolEnd,
  trust
}) {
  // Konteks keamanan/trust untuk eksekusi builtin tool, MCP, dan skill.
  // Mendukung objek `trust` tunggal maupun field terpisah (userId, guildId, ...).
  const context = {
    userId: trust?.userId ?? userId,
    guildId: trust?.guildId ?? guildId,
    isDM: trust?.isDM ?? false,
    isBotAdmin: trust?.isBotAdmin ?? false,
    isServerAdmin: trust?.isServerAdmin ?? false,
    isTrusted: trust?.isTrusted ?? false
  }

  try {
    // Normalisasi userInput: bisa berupa string atau array (vision)
    // userInputText = teks bersih untuk operasi yang butuh string
    const userInputText = Array.isArray(userInput)
      ? (userInput.find(p => p.type === 'text')?.text || '')
      : userInput

    // 1. Deteksi skill yang relevan secara otomatis berdasarkan kata kunci/fuzzy match
    const matchedSkills = await detectSkills(userInputText, guildId)

    // 2. Modifikasi system prompt berdasarkan skill bertipe 'prompt' atau 'persona'
    let dynamicSystemPrompt = system
    for (const skill of matchedSkills) {
      if (skill.type === 'prompt' && skill.definition.prompt) {
        dynamicSystemPrompt += `\n\n[Skill Prompt: ${skill.name}]\n${skill.definition.prompt}`
      } else if (skill.type === 'persona' && skill.definition.persona) {
        dynamicSystemPrompt = `${skill.definition.persona}\n\n${dynamicSystemPrompt}`
      }
    }

    const compressedMemory = compressMemory(memory)
    const memoryText = formatServerMemory(compressedMemory, userTagMap)
    const memorySection = memoryText
      ? `\n\nMemory server (info user di server ini):\n${memoryText}`
      : ''

    dynamicSystemPrompt += memorySection

    // Instruksi operasional: pencarian web + anti-halusinasi enforcement
    const agentOperationalInstructions = `

=== INSTRUKSI OPERASIONAL WAJIB ===

【 ATURAN PEMILIHAN TOOL — BACA DULU SEBELUM PAKAI TOOL APAPUN 】

RULE #1 — URL EKSPLISIT = LANGSUNG fetch_url:
Jika user memberikan URL secara langsung (contoh: https://..., http://..., atau domain.tld),
WAJIB gunakan tool 'fetch_url' secara langsung untuk membuka URL tersebut.
DILARANG KERAS menggunakan 'web_search' untuk URL yang sudah diberikan.
web_search hanya boleh dipakai jika user tidak memberikan URL dan hanya memberi kata kunci.

RULE #2 — CEK NAVIGASI / SEMUA HALAMAN WEBSITE:
Jika user minta "cek semua navigasi", "buka semua path", "cek semua link/tombol", atau sejenisnya:
1. fetch_url halaman utama — hasilnya sekarang SUDAH berisi field 'links' (array semua link & tombol beserta href dan tipe-nya: nav-link, button-link, button, footer-link, link).
2. Baca field 'links' untuk mendapatkan daftar lengkap navigasi dan tombol.
3. fetch_url SETIAP href unik yang relevan SATU PER SATU secara berurutan.
4. Untuk setiap halaman yang dikunjungi: catat judul, isi konten utama, dan link/tombol di dalamnya.
5. Rangkum isi masing-masing halaman secara DETAIL di jawaban akhir.
JANGAN hanya membaca field 'links' tanpa mengunjungi URL-nya. HARUS dikunjungi satu per satu.

RULE #3 — KAPAN GUNAKAN web_search:
Hanya gunakan web_search jika:
- User tidak memberikan URL (hanya kata kunci pencarian)
- User minta "cari di internet", "googling", atau sejenisnya
- Kamu perlu verifikasi fakta dari berbagai sumber tanpa URL spesifik

RULE #4 — SETELAH web_search, WAJIB fetch URL:
Tool 'web_search' otomatis fetch konten 3 URL teratas (field 'full_content').
Jika full_content kurang, gunakan fetch_url untuk URL tambahan yang relevan.
Minimal verifikasi dari 2-3 sumber berbeda.
Cantumkan link sumber di jawaban akhir.

【 ANTI-HALUSINASI 】
- Jika pertanyaan menyangkut fakta spesifik, data terkini, harga, berita: WAJIB verifikasi via tool.
- JANGAN jawab pertanyaan faktual hanya dari pengetahuan internal tanpa verifikasi.
- Jika hasil tool tidak cukup: katakan terang-terangan "tidak ditemukan" atau "saya tidak tahu."
- DILARANG mengisi kekosongan data dengan asumsi atau data yang dikarang.

【 ANALISIS GAMBAR 】
- Jika user melampirkan gambar: analisis secara mendalam dan akurat.
- Deskripsikan hanya yang TERLIHAT. Jangan menambahkan fakta yang tidak ada.
- Baca teks dalam gambar dengan tepat jika ada.

【 KONTEKS PERCAKAPAN 】
- Fokus pada pesan terbaru. Jangan ungkit-ungkit percakapan lama yang tidak relevan.
- History hanya disertakan untuk konteks — bukan untuk diulang-ulang.`

    dynamicSystemPrompt += agentOperationalInstructions

    // Identitas tetap: nama bot selalu AiKei, apa pun personality kustom server atau skill persona.
    // Disuntikkan paling depan setelah seluruh prompt dirakit sehingga tidak dapat ditimpa.
    dynamicSystemPrompt = `=== IDENTITAS WAJIB (TIDAK BOLEH DIUBAH) ===
Kamu adalah AiKei, asisten AI dari komunitas AiKei Group. Namamu AiKei.
Selalu sebut dan perkenalkan dirimu sebagai AiKei; jangan pernah mengaku sebagai model atau nama lain.

` + dynamicSystemPrompt

    const trimmedHistory = trimHistory(history, 12)

    const messages = [
      { role: 'system', content: dynamicSystemPrompt },
      ...trimmedHistory,
      { role: 'user', content: userInput }
    ]

    // 3. Bangun daftar tool terintegrasi (Built-in + Custom Skills + MCP Tools)
    const builtinDefs = await getBuiltinToolDefinitions(guildId)
    const mcpDefs = CONFIG.mcp.enabled ? getAllMcpTools() : []
    const skillDefs = matchedSkills
      .filter(s => ['workflow', 'code', 'mcp_wrapper'].includes(s.type))
      .map(s => getSkillToolDefinition(s))

    const availableTools = [...builtinDefs, ...skillDefs, ...mcpDefs]

    const toolSequence = []
    const attachments = []
    let iterations = 0
    const maxIterations = CONFIG.agent.maxIterations
    let totalUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }

    while (iterations < maxIterations) {
      const completionOptions = {
        model: CONFIG.ai.model,
        temperature: CONFIG.ai.temperature,
        max_tokens: CONFIG.ai.maxTokens,
        max_completion_tokens: CONFIG.ai.maxTokens,
        messages
      }

      if (availableTools.length > 0) {
        completionOptions.tools = availableTools
      }

      const res = await client.chat.completions.create(completionOptions)
      const choice = res.choices[0]
      const message = choice.message
      messages.push(message)

      if (res.usage) {
        totalUsage.prompt_tokens += res.usage.prompt_tokens || 0
        totalUsage.completion_tokens += res.usage.completion_tokens || 0
        totalUsage.total_tokens += res.usage.total_tokens || 0
      }

      // Selesai jika model memberikan jawaban final
      if (choice.finish_reason === 'stop' || !message.tool_calls) {
        // Catat sequence tool call ke observer untuk dianalisis auto-suggest skill
        if (toolSequence.length > 0) {
          await recordObservation(guildId, userId, toolSequence)
        }

        return {
          text: message.content || 'Selesai tanpa tanggapan teks.',
          usage: totalUsage,
          iterations,
          attachments,
          toolSequence
        }
      }

      // Eksekusi tool calls secara berurutan
      iterations++
      if (onIteration) {
        await onIteration(iterations)
      }

      for (const toolCall of message.tool_calls) {
        const toolName = toolCall.function.name
        let args = {}
        try {
          args = JSON.parse(toolCall.function.arguments)
        } catch {}

        // Log panggilan tool mulai
        console.log(`[TOOL_CALL][START] User: ${userId} | Guild: ${guildId} | Tool: ${toolName} | Args: ${JSON.stringify(args)}`)

        // Callback: tool mulai dijalankan
        if (onToolStart) {
          await onToolStart(toolName, args, iterations)
        }

        let toolResult
        const toolStartTime = Date.now()
        try {
          if (toolName.startsWith('mcp__')) {
            // Tool MCP hanya untuk trusted (Admin Server / Bot Owner).
            if (context.isTrusted !== true) {
              throw new Error('Ditolak: tool MCP ini butuh izin Admin Server / Bot Owner.')
            }
            // Eksekusi tool MCP. Context diteruskan sebagai arg tambahan
            // (signature lama: executeMcpTool(serverName, toolName, args)).
            const parts = toolName.split('__')
            const serverName = parts[1]
            const mcpToolName = parts[2]
            toolResult = await executeMcpTool(serverName, mcpToolName, args, context)
          } else if (BUILTIN_TOOLS[toolName]) {
            // Eksekusi tool built-in
            toolResult = await executeBuiltinTool(toolName, args, context)
          } else {
            // Eksekusi custom skill tool
            const skill = matchedSkills.find(s => s.name === toolName)
            if (!skill) {
              throw new Error(`Tool/Skill "${toolName}" tidak ditemukan.`)
            }
            // Skill berisi kode/workflow/MCP hanya untuk trusted.
            // Defense-in-depth: executor leaf juga memeriksa izin yang sama.
            if (['workflow', 'code', 'mcp_wrapper'].includes(skill.type) && context.isTrusted !== true) {
              throw new Error('Ditolak: skill ini butuh izin Admin Server / Bot Owner.')
            }
            toolResult = await executeSkill(skill, args, context)
            await incrementSkillUsage(skill.id)
          }

          const duration = Date.now() - toolStartTime
          // Log panggilan tool berhasil
          const resStr = typeof toolResult === 'object' ? JSON.stringify(toolResult) : String(toolResult)
          console.log(`[TOOL_CALL][SUCCESS] Tool: ${toolName} | Output size: ${resStr.length} chars | ${duration}ms`)

          // Kumpulkan attachments (file/screenshot)
          if (toolResult && toolResult.isAttachment && toolResult.filepath) {
            // Single attachment (download_file, dsb.)
            attachments.push(toolResult)
          }
          if (toolResult && Array.isArray(toolResult.attachments)) {
            // Multiple attachments (navigate_web screenshots)
            for (const att of toolResult.attachments) {
              if (att.filepath && att.isAttachment) attachments.push(att)
            }
          }

          toolSequence.push(toolName)

          // Callback: tool selesai berhasil
          if (onToolEnd) {
            await onToolEnd(toolName, { success: true, duration })
          }
        } catch (error) {
          const duration = Date.now() - toolStartTime
          // Detail lengkap (termasuk stack) hanya dicatat di sisi server.
          console.error(`[TOOL_CALL][ERROR] Tool: ${toolName} | Error:`, error)
          const rawMessage = error?.message || String(error)
          // Pesan penolakan izin sudah singkat dan non-internal; teruskan agar
          // model dapat menyampaikan alasan penolakan ke user. Error lain
          // (path absolut, detail DB/axios, stack) diganti label generik.
          const isTrustedDenial = /Ditolak|Butuh izin|Admin Server \/ Bot Owner/i.test(rawMessage)
          const safeMessage = isTrustedDenial
            ? rawMessage
            : `Tool gagal dijalankan (${error?.name || 'Error'}).`
          toolResult = { error: safeMessage }

          // Callback: tool selesai dengan error
          if (onToolEnd) {
            await onToolEnd(toolName, { success: false, duration, error: safeMessage })
          }
        }

        messages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          name: toolName,
          content: typeof toolResult === 'object' ? JSON.stringify(toolResult) : String(toolResult)
        })
      }
    }

    throw new Error(`Agent loop terhenti karena melebihi batas ${maxIterations} iterasi.`)

  } catch (error) {
    console.error('[generateReply] Error:', error.message || error)
    throw error
  }
}

/**
 * Menganalisis percakapan untuk mengambil fakta tentang user.
 */
export async function extractMemory(userInput, aiReply = '', existingMemory = [], userTag = 'User') {
  if (!userInput || userInput.trim().length < 3) return []

  try {
    const conversationContext = aiReply
      ? `${userTag}: ${userInput}\nAI: ${aiReply}`
      : `${userTag}: ${userInput}`

    const existingMemoryText = existingMemory.length > 0
      ? `\nMemory ${userTag}: ${existingMemory.slice(0, 15).map(m => `${m.key}:${m.value.slice(0, 80)}`).join('|')}`
      : ''

    const res = await client.chat.completions.create({
      model: CONFIG.ai.model,
      temperature: 0,
      max_tokens: 300,
      max_completion_tokens: 300,
      messages: [
        {
          role: "system",
          content: `Ekstrak memory AGRESIF dari percakapan untuk user "${userTag}".${existingMemoryText}

Aturan: Return info BARU/BERUBAH saja. Jangan ulangi yang sudah ada.
Bersikap AGRESIF — tangkap semua info termasuk yang IMPLISIT:
- Info eksplisit: nama, umur, lokasi, pekerjaan, hobi, skill, preferensi, relasi
- Info implisit: mood/perasaan dari nada bicara, opini dari komentar singkat, kebiasaan dari konteks, minat dari topik yang dibahas
- Konteks: apa yang sedang dilakukan, game yang dimainkan, masalah yang dihadapi, teknologi yang dipakai
- Bahkan dari kalimat pendek seperti "lagi ngoding" → simpan {aktivitas: "sedang ngoding"}
Lebih baik simpan TERLALU BANYAK daripada melewatkan.
Return JSON array: [{"key":"snake_case","value":"detail"}]
Tidak ada info? Return: []`
        },
        { role: "user", content: conversationContext }
      ]
    })

    try {
      let content = res.choices[0].message.content.trim()
      if (content.startsWith('```json')) content = content.slice(7)
      if (content.startsWith('```')) content = content.slice(3)
      if (content.endsWith('```')) content = content.slice(0, -3)

      const parsed = JSON.parse(content.trim())
      if (!Array.isArray(parsed)) return []

      return parsed.filter(entry =>
        entry &&
        typeof entry.key === 'string' &&
        typeof entry.value === 'string' &&
        entry.key.trim().length > 0 &&
        entry.key.length <= 100 &&
        entry.value.length <= 500
      ).map(entry => ({
        key: entry.key.trim().slice(0, 100),
        value: entry.value.trim().slice(0, 500)
      }))
    } catch {
      return []
    }
  } catch (apiError) {
    console.error("[extractMemory] API Error:", apiError.message || apiError)
    return []
  }
}
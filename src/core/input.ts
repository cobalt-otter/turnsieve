import { InputError, limits } from './model.js'
import type { Run, Source, Warnings } from './model.js'
import { object, str, warn } from './usage.js'
import type { Obj } from './usage.js'

export type Row = { line: number, item: Obj }
export function readRows(data: Uint8Array) {
  if (data.length > limits.bytes) throw new InputError('File exceeds 32 MiB.')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const rows: Row[] = []
  const sources = new Set<Source>()
  const sessions = new Set<string>()
  const warnings: Warnings = {}
  let lines = 0
  for (let start = 0; start < data.length;) {
    if (++lines > limits.lines) throw new InputError('File exceeds 120,000 lines.')
    const newline = data.indexOf(10, start)
    const end = newline === -1 ? data.length : newline
    // Exclude only the CR belonging to a CRLF delimiter, before the byte limit.
    const crlf = newline !== -1 && end > start && data[end - 1] === 13
    const row = data.subarray(start, crlf ? end - 1 : end)
    start = end + 1
    try {
      if (row.length > limits.lineBytes) throw new Error()
      const raw = decoder.decode(row).trim()
      if (!raw) continue
      const item: unknown = JSON.parse(raw)
      if (!object(item) || !str(item.type)) throw new Error()
      if (['event_msg', 'response_item', 'session_meta', 'turn_context'].includes(str(item.type))) {
        if (!object(item.payload) ||
          (['event_msg', 'response_item'].includes(str(item.type)) && !str(item.payload.type))) throw new Error()
        sources.add('codex')
        if (item.type === 'session_meta' && str(item.payload.id)) sessions.add(str(item.payload.id))
      }
      if (item.type === 'user' || item.type === 'assistant') {
        if (!object(item.message) || (item.isApiErrorMessage !== true &&
          typeof item.message.content !== 'string' && !Array.isArray(item.message.content))) {
          throw new Error()
        }
        sources.add('claude')
        if (str(item.sessionId) && !item.isSidechain) sessions.add(str(item.sessionId))
      }
      rows.push({ line: lines, item })
    } catch {
      warnings.malformed = (warnings.malformed ?? 0) + 1
    }
  }
  if (sources.size > 1 || sessions.size > 1) throw new InputError('Mixed sessions. Use one run per file.')
  const [source] = sources
  if (!source) throw new InputError('No supported records. Use a Codex rollout or Claude Code JSONL export.')
  return { lines, warnings, source, rows }
}

/** Walk only the newest main-line leaf. Keep intermediary nodes to bridge progress records. */
export function mainBranch(rows: Row[], run: Run): Row[] {
  const byId = new Map<string, Row>()
  let tip: Row | undefined
  const visible = rows.filter(row => {
    const item = row.item
    if (item.isSidechain === true) {
      warn(run, 'branch')
      return false
    }
    const uuid = str(item.uuid)
    if (uuid && byId.has(uuid)) {
      warn(run, 'duplicate')
      return false
    }
    if (uuid) byId.set(uuid, row)
    if (item.type === 'user' || item.type === 'assistant') tip = row
    return true
  })
  // Flat transcripts commonly omit both fields or use only null roots.
  if (!tip || !visible.some(row => row.item.parentUuid != null)) return visible
  if (!str(tip.item.uuid).trim()) {
    warn(run, 'ancestry')
    return visible
  }
  const live = new Set<Row>()
  let node: Row | undefined = tip
  while (node) {
    if (live.has(node)) { warn(run, 'ancestry'); break }
    live.add(node)
    const parent = node.item.parentUuid
    if (parent === null) break
    if (typeof parent !== 'string' || !parent.trim()) { warn(run, 'ancestry'); break }
    node = byId.get(parent)
    if (!node) warn(run, 'ancestry')
  }
  return visible.filter(row => {
    if (live.has(row) || !str(row.item.uuid) || !['user', 'assistant'].includes(str(row.item.type))) return true
    warn(run, 'branch')
    return false
  })
}

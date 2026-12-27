import { elapsed, isFailure, isCall } from '../core/index.js'
import type { Count, Run, TraceEvent } from '../core/index.js'

export type Recording = { title: string, run: Run, demo?: boolean, bytes?: number }
export const provider = (run: Run) => run.source === 'codex' ? 'Codex CLI' : 'Claude Code'
export const number = (n: Count) => n === null ? '—' : n.toLocaleString('en-US')
export const small = (n: Count) => n === null ? '—' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M'
  : n >= 1e4 ? (n / 1000).toFixed(1) + 'k' : number(n)
export const pct = (a: Count, b: Count) => a !== null && b ? Math.round(a / b * 100) + '%' : '—'
export const pad = (n: number) => String(n).padStart(2, '0')
export function duration(n: Count): string {
  if (n === null) return '—'
  if (n < 1000) return n + 'ms'
  if (n < 60000) return +(n / 1000).toFixed(2) + 's'
  const s = Math.floor(n / 1000)
  return (s >= 3600 ? Math.floor(s / 3600) + 'h ' : '') + Math.floor(s / 60) % 60 + 'm ' + pad(s % 60) + 's'
}
export function clock(n: Count) {
  if (n === null) return '—'
  const s = Math.floor(n / 1000)
  return (s >= 3600 ? pad(Math.floor(s / 3600)) + ':' : '') + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60)
}
export const offset = (run: Run, event: TraceEvent) => clock(elapsed(run.start, event.at))
export const stamp = (at: Count) => at === null ? 'Time unavailable' : new Date(at).toISOString().replace('T', ' ').replace(/\.\d+Z/, ' UTC')
export const name = (e: TraceEvent) => e.kind === 'tool' ? e.tool :
  ({ assistant: 'Assistant', user: 'User', error: 'Error', orphan: 'Unpaired result' })[e.kind]
export function brief(e: TraceEvent): string {
  if (isCall(e) && e.text.startsWith('{')) {
    try {
      const args = JSON.parse(e.text)
      for (const key of ['cmd', 'command', 'file_path', 'path_to_file', 'pattern', 'query', 'path']) {
        if (typeof args[key] === 'string') return args[key]
      }
    } catch { /* Truncated input is still valid display text. */ }
  }
  return e.text.slice(0, 300)
}
export const tone = (e: TraceEvent) => isFailure(e) ? 'error' : isCall(e) ? e.category : e.kind
export const stateText = { ok: 'Success', error: 'Failed', open: 'No result', unknown: 'Unknown' }
export const totalsLabel = {
  elapsedMs: 'Duration', toolMs: 'Tool time', totalTokens: 'Total tokens', inputTokens: 'Input tokens',
  outputTokens: 'Output tokens', cacheReadTokens: 'Cache reads', cacheWriteTokens: 'Cache writes',
  calls: 'Tool calls', openCalls: 'Missing results', unknownOutcomes: 'Unknown outcomes', errors: 'Errors',
  retries: 'Retries', recoveries: 'Recoveries', loopSignals: 'Loop signals', messages: 'Messages',
  skippedRecords: 'Skipped records', warnings: 'Warnings',
}

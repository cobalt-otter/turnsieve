export const limits = {
  bytes: 32 * 1024 * 1024, lineBytes: 1024 * 1024, lines: 120_000,
  events: 50_000, text: 16_384, totalText: 8_388_608,
} as const

export class InputError extends Error {}
export type Source = 'codex' | 'claude'
export type Count = number | null
export interface Usage {
  total: Count
  input: Count
  output: Count
  cacheRead: Count
  cacheWrite: Count
}
export const emptyUsage = (): Usage => ({
  total: null, input: null, output: null, cacheRead: null, cacheWrite: null,
})

interface RecordBase {
  line: number
  at: Count
}
export interface Sample extends RecordBase {
  tokens: Usage
}
export interface Message extends RecordBase {
  kind: 'user' | 'assistant' | 'error' | 'orphan'
  text: string
}
export type State = 'ok' | 'error' | 'open' | 'unknown'
export type Category = 'Shell' | 'Read' | 'Search' | 'Edit' | 'Other'
export interface Call extends RecordBase {
  kind: 'tool'
  tool: string
  category: Category
  text: string
  result?: string
  resultLine?: number
  end: Count
  duration: Count
  state: State
  /** Zero-based indices into Run.events */
  retryOf?: number
  recoveredBy?: number
  loop?: [number, number]
}
export type TraceEvent = Message | Call

export const diagnostics = {
  malformed: 'Malformed, oversized or invalid records skipped',
  duplicate: 'Duplicate or mirrored records ignored',
  branch: 'Records outside the latest main branch ignored',
  ancestry: 'Missing or inconsistent parent links',
  untimed: 'Records without a usable timestamp',
  reversed: 'Timestamps out of order',
  clipped: 'Long text fields shortened for inspection',
  orphan: 'Results without matching calls',
  open: 'Calls without results',
  unknown: 'Results without a reliable outcome',
  conflict: 'Conflicting outcomes for a tool call',
  signature: 'Tool calls without a complete name or input for retry detection',
  order: 'Tool results appearing before their calls',
  snapshot: 'Inconsistent or mixed token counters. Using the latest cumulative snapshot',
  partial: 'Incomplete or inconsistent token usage',
  unsupported: 'Unrecognized top-level records',
} as const
export type Warning = keyof typeof diagnostics
export type Warnings = Partial<Record<Warning, number>>

export interface Run {
  source: Source
  model: string | null
  lines: number
  events: TraceEvent[]
  samples: Sample[]
  usage: Usage
  basis: 'cumulative' | 'per-event' | 'per-message' | 'unavailable'
  warnings: Warnings
  start: Count
  end: Count
}

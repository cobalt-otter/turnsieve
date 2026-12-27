import type { Call, Category, Count, Run, TraceEvent } from './model.js'
import { warn } from './usage.js'

export function category(name: string): Category {
  switch (name.toLowerCase()) {
    case 'exec_command': case 'shell': case 'shell_command': case 'bash': case 'write_stdin': return 'Shell'
    case 'read': case 'read_file': case 'list_dir': return 'Read'
    case 'glob': case 'grep': case 'grep_files': case 'websearch': case 'web_search': return 'Search'
    case 'edit': case 'write': case 'multiedit': case 'apply_patch': case 'notebookedit': return 'Edit'
    default: return 'Other'
  }
}

export function elapsed(from: Count, to: Count): Count {
  if (from === null || to === null || from > to || !Number.isSafeInteger(to - from)) return null
  return to - from
}

export const isFailure = (e: TraceEvent) => e.kind === 'error' || (e.kind === 'tool' && e.state === 'error')
export const isCall = (e: TraceEvent): e is Call => e.kind === 'tool'

/** Compare short, complete inputs only. Do not infer a retry from parallel calls. */
export function annotate(run: Run, signatures: Map<Call, string>, resultOrder: Map<Call, number>) {
  const recent: { event: Call, i: number }[] = []
  run.events.forEach((event, i) => {
    if (event.kind === 'user') recent.length = 0
    if (!isCall(event)) return
    if (event.resultLine !== undefined && event.resultLine < event.line) {
      warn(run, 'order')
      signatures.delete(event)
    } else event.duration = elapsed(event.at, event.end)
    if (event.state === 'open') warn(run, 'open')
    if (event.state === 'unknown') warn(run, 'unknown')
    const key = signatures.get(event)
    if (key) {
      const matches = recent.filter(r => signatures.get(r.event) === key
        && (r.event.resultLine ?? Infinity) < event.line)
      // Parallel starts can finish in reverse order. Only completed matches
      // supply evidence, and the last result determines the previous outcome.
      const last = matches.reduce<typeof matches[number] | undefined>((latest, r) =>
        !latest || resultOrder.get(latest.event)! < resultOrder.get(r.event)! ? r : latest, undefined)
      if (last?.event.state === 'error') {
        event.retryOf = last.i
        if (event.state === 'ok') last.event.recoveredBy ??= i
      }
      if (matches.length >= 2) event.loop = [matches.at(-2)!.i, matches.at(-1)!.i]
    }
    recent.push({ event, i })
    if (recent.length > 10) recent.shift()
  })
}

export function toolTime(run: Run) {
  const spans = run.events.filter(isCall).filter(e => e.duration !== null).sort((a, b) => a.at! - b.at!)
  let covered = 0, boundary = -Infinity
  for (const call of spans) {
    covered += Math.max(0, call.end! - Math.max(boundary, call.at!))
    boundary = Math.max(boundary, call.end!)
  }
  return spans.length ? covered : null
}

export function metrics(run: Run) {
  const tools = run.events.filter(isCall)
  return {
    elapsedMs: elapsed(run.start, run.end),
    toolMs: toolTime(run),
    totalTokens: run.usage.total,
    inputTokens: run.usage.input,
    outputTokens: run.usage.output,
    cacheReadTokens: run.usage.cacheRead,
    cacheWriteTokens: run.usage.cacheWrite,
    calls: tools.length,
    openCalls: tools.filter(e => e.state === 'open').length,
    unknownOutcomes: tools.filter(e => e.state === 'unknown').length,
    errors: run.events.filter(isFailure).length,
    retries: tools.filter(e => e.retryOf !== undefined).length,
    recoveries: tools.filter(e => e.recoveredBy !== undefined).length,
    loopSignals: tools.filter(e => e.loop).length,
    messages: run.events.filter(e => e.kind === 'assistant' || e.kind === 'user').length,
    skippedRecords: (run.warnings.malformed ?? 0) + (run.warnings.unsupported ?? 0),
    warnings: Object.values(run.warnings).reduce((sum, n) => sum + n, 0),
  }
}

export type Metrics = ReturnType<typeof metrics>
export type Metric = keyof Metrics

/** Explicit public schema. Neither dynamic keys nor string values cross this boundary. */
export const publicFields = Object.freeze([
  'elapsedMs', 'toolMs', 'totalTokens', 'inputTokens', 'outputTokens', 'cacheReadTokens',
  'cacheWriteTokens', 'calls', 'openCalls', 'unknownOutcomes', 'errors', 'retries',
  'recoveries', 'loopSignals', 'messages', 'skippedRecords', 'warnings',
] as const satisfies readonly Metric[])

export type PublicMetrics = Record<typeof publicFields[number], Count>
export function safeReport(run: Run) {
  const raw = metrics(run)
  const totals = {} as PublicMetrics
  for (const field of publicFields) {
    const n = raw[field]
    totals[field] = typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null
  }
  return { version: 1, totals } as const
}

export function diff(before: Run, after: Run) {
  const a = safeReport(before).totals, b = safeReport(after).totals
  const change = {} as PublicMetrics
  for (const key of publicFields) {
    const x = a[key], y = b[key]
    change[key] = x === null || y === null ? null : y - x
  }
  return { version: 1, before: a, after: b, change } as const
}

export function serializeReport(run: Run) {
  return JSON.stringify(safeReport(run), null, 2) + '\n'
}

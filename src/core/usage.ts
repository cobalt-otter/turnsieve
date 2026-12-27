import { emptyUsage } from './model.js'
import type { Count, Run, Sample, Usage } from './model.js'

export type Obj = Record<string, unknown>
export const object = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x)
export const str = (x: unknown): string => typeof x === 'string' ? x : ''
const count = (x: unknown): Count => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : null
const keys = Object.keys(emptyUsage()) as (keyof Usage)[]

export function warn(run: Run, key: keyof Run['warnings']) {
  run.warnings[key] = (run.warnings[key] ?? 0) + 1
}

function claudeUsage(row: Obj, run: Run): Usage {
  const base = count(row.input_tokens)
  const output = count(row.output_tokens)
  const cacheRead = count(row.cache_read_input_tokens)
  const cacheWrite = count(row.cache_creation_input_tokens)
  const input = base === null ? null : count(base + (cacheRead ?? 0) + (cacheWrite ?? 0))
  const total = input !== null && output !== null ? count(input + output) : null
  if (total === null || cacheRead === null || cacheWrite === null) warn(run, 'partial')
  return { total, input, output, cacheRead, cacheWrite }
}

type CodexReading = { tokens: Usage, reasoning: Count }

function codexUsage(row: Obj, run: Run): CodexReading {
  // Missing components are optional. A supplied but invalid component invalidates
  // the reading, even if an otherwise plausible explicit total accompanies it.
  let invalid = false
  function read(key: string) {
    const value = count(row[key])
    if (value === null && Object.hasOwn(row, key)) invalid = true
    return value
  }
  const input = read('input_tokens')
  const output = read('output_tokens')
  const cacheRead = read('cached_input_tokens')
  const cacheWrite = read('cache_write_input_tokens')
  const reasoning = read('reasoning_output_tokens')
  const sum = input !== null && output !== null ? count(input + output) : null
  const total = read('total_tokens') ?? sum

  // Cache reads and writes are input subsets. Reasoning belongs to output.
  // Together they still bound the total when a parent counter is absent.
  const cache = (cacheRead ?? 0) + (cacheWrite ?? 0)
  const minimum = (input ?? cache) + (output ?? reasoning ?? 0)
  if (invalid || total === null || !Number.isSafeInteger(minimum) || minimum > total
    || (input !== null && cache > input)
    || (output !== null && reasoning !== null && reasoning > output)
    || (input !== null && output !== null && sum !== total)) {
    warn(run, 'partial')
    return { tokens: emptyUsage(), reasoning: null }
  }
  return { tokens: { total, input, output, cacheRead, cacheWrite }, reasoning }
}

// A snapshot partitions tokens into five disjoint categories. Each bit identifies
// one category, so 32 slots suffice for lower bounds on every subtotal. Keeping
// these bounds separate from Usage means a gap never becomes a reported zero.
const READ = 1, WRITE = 2, OTHER_INPUT = 4, REASONING = 8, OTHER_OUTPUT = 16
const INPUT = READ | WRITE | OTHER_INPUT
const OUTPUT = REASONING | OTHER_OUTPUT
const ALL = INPUT | OUTPUT
const categories = [READ, WRITE, OTHER_INPUT, REASONING, OTHER_OUTPUT]

// Every reading partitions the five categories into groups with known counts.
// Each group must fit inside the cumulative allocation. For a snapshot these
// lower bounds sum to its entire total, so each is also an equality.
function requireReading(min: Float64Array, { tokens, reasoning }: CodexReading) {
  if (tokens.total === null) return
  let remaining = ALL
  for (const [bit, value] of [[READ, tokens.cacheRead], [WRITE, tokens.cacheWrite], [REASONING, reasoning]] as const) {
    if (value === null) continue
    min[bit] = Math.max(min[bit], value)
    remaining &= ~bit
  }
  const cache = (tokens.cacheRead ?? 0) + (tokens.cacheWrite ?? 0)
  const input = tokens.input ?? (tokens.output === null ? null : tokens.total - tokens.output)
  if (input === null) {
    min[remaining] = Math.max(min[remaining], tokens.total - cache - (reasoning ?? 0))
  } else {
    const incoming = remaining & INPUT, outgoing = remaining & OUTPUT
    min[incoming] = Math.max(min[incoming], input - cache)
    min[outgoing] = Math.max(min[outgoing], tokens.total - input - (reasoning ?? 0))
  }
}

// Two lower bounds can force an overlap. If 80 of 110 tokens are input
// and 60 are outside the read cache, at least 30 are non-read input.
// For disjoint parts A and B of S, use both min(S) >= min(A) + min(B)
// and min(A) >= min(S) - max(B). Subtract first to stay within safe integers.
function propagate(min: Float64Array, total: number) {
  if (min[ALL] > total) return false
  min[ALL] = total
  // Bound work on untrusted data. The backward check below verifies a
  // concrete allocation even if propagation has not reached a fixed point.
  for (let round = 0; round < categories.length; round++) {
    let changed = false
    for (let set = 1; set <= ALL; set++) {
      for (let a = (set - 1) & set; a; a = (a - 1) & set) {
        const b = set ^ a
        if (min[a] > total - min[b]) return false
        const combined = min[a] + min[b]
        if (combined > min[set]) {
          min[set] = combined
          changed = true
        }
        const mandatory = min[set] - (total - min[ALL ^ b])
        if (mandatory > min[a]) {
          min[a] = mandatory
          changed = true
        }
      }
    }
    if (!changed) break
  }
  return true
}

// Construct a witness for the whole run, without enumerating token counts.
// Start with the latest allocation. At every earlier snapshot the counts can
// only shrink. For each category keep just enough to satisfy every subtotal
// after accounting for the other categories that are still available.
// A pass requires exact totals throughout, never just compatible pairs.
function hasAllocation(history: Float64Array[]) {
  const available = new Float64Array(ALL + 1).fill(Number.MAX_SAFE_INTEGER)
  for (let i = history.length - 1; i >= 0; i--) {
    const min = history[i]
    let total = 0
    for (const bit of categories) {
      let required = min[bit]
      for (let set = 1; set <= ALL; set++) {
        if (!(set & bit) || min[set] <= required) continue
        let rest = min[set]
        for (const other of categories) {
          if (other !== bit && (set & other)) rest -= available[other]
          if (rest <= required) break
        }
        required = Math.max(required, rest)
      }
      if (required > available[bit]) return false
      available[bit] = required
      total += required
    }
    if (total !== min[ALL]) return false
  }
  return true
}

function rateLimitOnly(payload: Obj) {
  if (payload.info != null || !object(payload.rate_limits)) return false
  return [payload.rate_limits.primary, payload.rate_limits.secondary].some(window =>
    object(window) && typeof window.used_percent === 'number' &&
    Number.isFinite(window.used_percent) && window.used_percent >= 0)
}

/** Use one counter family per run. Never add last usage to a snapshot. */
export class Meter {
  private history: Float64Array[] = []
  private previous?: Usage
  private previousValid = true
  private individual: Sample[] = []
  private messages = new Map<string | number, { usage: Obj, line: number, at: Count } | null>()

  constructor(private run: Run) {}

  codex(payload: Obj, line: number, at: Count) {
    const info = payload.info
    if (!object(info)) {
      if (!rateLimitOnly(payload)) warn(this.run, 'partial')
      return
    }
    const read = (key: string) => {
      if (!Object.hasOwn(info, key)) return null
      const value = info[key]
      return codexUsage(object(value) ? value : {}, this.run)
    }
    const snapshot = read('total_token_usage')
    const last = read('last_token_usage')
    if (snapshot && (snapshot.tokens.total !== null || !last)) {
      this.snapshot(snapshot, last, line, at)
    } else if (last) {
      this.individual.push({ tokens: last.tokens, line, at })
    } else warn(this.run, 'partial')
  }

  private snapshot(current: CodexReading, last: CodexReading | null, line: number, at: Count) {
    // Last usage can repeat on a later record. It must fit inside this
    // cumulative reading, but need not equal the change since the prior row.
    const prior = this.history.at(-1)
    const next = prior?.slice() ?? new Float64Array(ALL + 1)
    if (last) requireReading(next, last)
    requireReading(next, current)
    const valid = current.tokens.total !== null && propagate(next, current.tokens.total)
    if (valid) {
      // Equal totals imply identical cumulative allocations. Keep the
      // stronger bounds without retaining one copy per repeated reading.
      if (prior?.[ALL] === next[ALL]) this.history.pop()
      this.history.push(next)
    } else if (current.tokens.total !== null) warn(this.run, 'snapshot')

    if (valid && this.previousValid) {
      const delta = emptyUsage()
      for (const key of keys) {
        const now = current.tokens[key], before = this.previous ? this.previous[key] : 0
        if (now !== null && before !== null) delta[key] = now - before
      }
      if (delta.total !== null && delta.total > 0) this.run.samples.push({ tokens: delta, line, at })
    }
    this.previous = current.tokens
    this.previousValid = valid
  }

  claude(message: Obj, line: number, at: Count) {
    const id = str(message.id) || line
    // Reconcile split responses before diagnosing incomplete usage. A trailing
    // text-only block does not supersede the last supplied measurement.
    if (!this.messages.has(id)) this.messages.set(id, null)
    if (message.usage != null) this.messages.set(id, {
      usage: object(message.usage) ? message.usage : {}, line, at,
    })
  }

  finish() {
    const run = this.run
    if (this.previous) {
      run.basis = 'cumulative'
      if (this.individual.length) warn(run, 'snapshot')
      if (!hasAllocation(this.history)) {
        warn(run, 'snapshot')
        run.samples = []
      }
      run.usage = this.previous
      return
    }
    for (const reading of this.messages.values()) {
      if (!reading) { warn(run, 'partial'); continue }
      const { usage, line, at } = reading
      this.individual.push({ tokens: claudeUsage(usage, run), line, at })
    }
    run.samples = this.individual.sort((a, b) => a.line - b.line)
    if (!run.samples.length) return
    run.basis = run.source === 'claude' ? 'per-message' : 'per-event'
    for (const k of keys) {
      let sum = 0
      let missing = false
      for (const sample of run.samples) {
        const value = sample.tokens[k]
        if (value === null) missing = true
        else sum += value
      }
      if (!missing) {
        run.usage[k] = count(sum)
        if (run.usage[k] === null) warn(run, 'partial')
      }
    }
  }
}

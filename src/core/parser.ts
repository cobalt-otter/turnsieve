import { annotate, category } from './analysis.js'
import { mainBranch, readRows } from './input.js'
import type { Row } from './input.js'
import { emptyUsage, InputError, limits } from './model.js'
import type { Call, Count, Message, Run, State } from './model.js'
import { Meter, object, str, warn } from './usage.js'
import type { Obj } from './usage.js'

function timestamp(raw: unknown): Count {
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && Math.abs(raw) <= 8.64e15) return raw
  if (typeof raw !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(raw)) return null
  const date = raw.slice(0, 10)
  const day = Date.parse(date)
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date) return null
  const t = Date.parse(raw)
  return Number.isFinite(t) ? t : null
}

const hiddenMarkers = new Set(['analysis', 'reasoning', 'thinking', 'redacted_thinking', 'encrypted_content'])
function visible(record: Obj) {
  return ![record.type, record.channel, record.phase].some(value => hiddenMarkers.has(str(value).trim().toLowerCase()))
}

function blocks(content: unknown): Obj[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content) ? content.filter(object).filter(visible) : []
}

function visibleText(content: unknown): string {
  return blocks(content).filter(b => ['text', 'input_text', 'output_text'].includes(str(b.type)))
    .map(b => str(b.text)).join('\n')
}

// Walk typed content containers only. Ordinary file contents are opaque text.
function hasHiddenBlock(content: unknown) {
  const pending = [content]
  while (pending.length) {
    const part = pending.pop()
    if (Array.isArray(part)) {
      for (const child of part) if (child && typeof child === 'object') pending.push(child)
    } else if (object(part)) {
      if (!visible(part)) return true
      for (const child of [part.content, part.output, part.input, part.command, part.cmd]) {
        if (child && typeof child === 'object') pending.push(child)
      }
    }
  }
  return false
}

// An earlier or later mirror may flatten a private block into ordinary text.
// Once marked, accept text only from public siblings in the marked result.
// Explicit outcome metadata remains useful even when text has to be withheld.
function toolVisibility(rows: Row[], codex: boolean) {
  const hiddenInputs = new Set<string>()
  const restricted = new Set<string>()
  const siblings = new WeakMap<Obj, string>()
  function inspectResult(id: string, row: Obj, content: unknown, hidden: boolean) {
    if (hidden) restricted.add(id)
    else if (hasHiddenBlock(content)) {
      restricted.add(id)
      const publicParts = blocks(content).filter(part => !hasHiddenBlock(part))
      siblings.set(row, visibleText(publicParts))
    }
  }
  for (const { item } of rows) {
    const body = codex ? item.payload : item.message
    if (!object(body)) continue
    const hidden = !visible(item) || !visible(body)
    if (codex) {
      const id = str(body.call_id)
      if (body.type === 'function_call') {
        const args = typeof body.arguments === 'string' ? container(body.arguments) : body.arguments
        if (hidden || hasHiddenBlock(args)) hiddenInputs.add(id)
      } else if (body.type === 'exec_command_begin' || body.type === 'custom_tool_call') {
        if (hidden || hasHiddenBlock(body.command) || hasHiddenBlock(body.input)) hiddenInputs.add(id)
      } else if (body.type === 'function_call_output' || body.type === 'custom_tool_call_output') {
        inspectResult(id, body, body.output, hidden)
      } else if (body.type === 'exec_command_end' && (hidden ||
        [body.stdout, body.stderr, body.aggregated_output, body.output].some(hasHiddenBlock))) {
        restricted.add(id)
      }
    } else if (Array.isArray(body.content)) {
      for (const block of body.content) {
        if (!object(block)) continue
        if (block.type === 'tool_result') {
          inspectResult(str(block.tool_use_id), block, block.content, hidden || !visible(block))
        } else if (block.type === 'tool_use' && (hidden || !visible(block) || hasHiddenBlock(block.input))) {
          hiddenInputs.add(str(block.id))
        }
      }
    }
  }
  return {
    hiddenInputs,
    resultText(id: string, row: Obj, text: string) {
      if (hiddenInputs.has(id)) return ''
      return restricted.has(id) ? siblings.get(row) ?? '' : text
    },
  }
}

function messageKey(p: Obj) {
  if (p.type === 'message') return JSON.stringify([str(p.role), visibleText(p.content)])
  if (p.type === 'agent_message' || p.type === 'user_message') {
    return JSON.stringify([p.type === 'agent_message' ? 'assistant' : 'user', str(p.message)])
  }
}

function visibleRecords(rows: Row[], run: Run) {
  // Keep links for branch resolution, even through a hidden intermediate node.
  const codex = run.source === 'codex'
  const branch = codex ? rows : mainBranch(rows, run)
  const hiddenCalls = new Set<string>()
  const hiddenMessages = new Set<string>()
  const records = branch.filter(({ item }) => {
    const body = codex ? item.payload : item.message
    if (codex && object(body) && body.type === 'message' && Array.isArray(body.content)
      && (body.role === 'assistant' || body.role === 'user')) {
      // A mirror can flatten a mixed list of public and private text blocks.
      const parts = body.content.filter(object).filter(b => str(b.text))
      const hidden = parts.filter(b => !visible(b))
      if (hidden.length) {
        for (const block of hidden) hiddenMessages.add(JSON.stringify([body.role, block.text]))
        hiddenMessages.add(JSON.stringify([body.role, parts.map(b => b.text).join('\n')]))
      }
    }
    if (visible(item) && (!object(body) || visible(body))) return true
    // An unmarked mirror can precede a marked record. Keep these keys private
    // to parsing, and suppress the matching copies in either direction.
    if (codex && object(body)) {
      const key = messageKey(body)
      if (key) hiddenMessages.add(key)
      const id = str(body.call_id)
      if (id) hiddenCalls.add(id)
    }
    return false
  })
  if (!hiddenCalls.size && !hiddenMessages.size) return records
  return records.filter(({ item }) => {
    const p = item.payload
    return !object(p) || (!hiddenCalls.has(str(p.call_id)) && !hiddenMessages.has(messageKey(p) ?? ''))
  })
}

function container(raw: string): Obj | unknown[] | undefined {
  const first = raw.trimStart()[0]
  if (first !== '{' && first !== '[') return
  try {
    const parsed: unknown = JSON.parse(raw)
    if (object(parsed) || Array.isArray(parsed)) return parsed
  } catch { /* Plain text or a partial JSON snippet. */ }
}

function asObject(raw: string): Obj | undefined {
  const value = container(raw)
  if (object(value)) return value
}

function argumentsText(value: unknown, custom: boolean): string {
  const data = typeof value === 'string' && !custom ? asObject(value) ?? value : value
  if (typeof data === 'string') return data
  if (!object(data) && !Array.isArray(data)) return ''
  try {
    return JSON.stringify(data)
  } catch { return '[input too deeply nested]' }
}

function canMatch(tool: string, text: string, custom: boolean) {
  if (!tool.trim() || !text.trim() || text === '[input too deeply nested]') return false
  if (custom) return true
  const args = asObject(text)
  if (!args) return false
  // Empty objects can be valid for no-argument tools, but never identify a command.
  if (!['exec_command', 'bash', 'shell', 'shell_command'].includes(tool.toLowerCase())) return true
  const command = args.cmd ?? args.command
  return typeof command === 'string' ? !!command.trim()
    : Array.isArray(command) && !!str(command[0]).trim() && command.every(part => typeof part === 'string')
}

type Outcome = Exclude<State, 'open'> | 'conflict'

function combine(a: Outcome, b: Outcome): Outcome {
  if (a === 'unknown') return b
  if (b === 'unknown' || a === b) return a
  return 'conflict'
}

function exitStatus(code: unknown): Outcome {
  if (!Number.isSafeInteger(code)) return 'unknown'
  return code === 0 ? 'ok' : 'error'
}

function outcome(row: Obj, text: string): Outcome {
  // Flags on the result itself outrank any file or command output it carries.
  const failure = row.is_error === true || row.success === false || row.status === 'failed'
  const success = row.is_error === false || row.success === true || row.status === 'completed'
  const flags = combine(failure ? 'error' : 'unknown', success ? 'ok' : 'unknown')
  const metadataExit = object(row.metadata) ? exitStatus(row.metadata.exit_code) : 'unknown'
  const explicit = combine(flags, combine(exitStatus(row.exit_code), metadataExit))
  if (explicit !== 'unknown' || row.type === 'tool_result') return explicit

  // Older Codex results may encode the exit status inside a text envelope.
  const payload = asObject(text)
  const metadata = object(payload?.metadata) ? payload.metadata : undefined
  const embedded = combine(exitStatus(metadata?.exit_code), exitStatus(payload?.exit_code))
  if (embedded !== 'unknown') return embedded
  const match = /^(?:Exit code: |Process exited with code )(-?\d+)\s*$/m.exec(text.slice(0, 350).split(/^Output:/m)[0])
  if (match) return Number(match[1]) === 0 ? 'ok' : 'error'
  if (/^(?:apply_patch verification failed:|failed to apply patch|exec_command failed:)/i.test(text)) return 'error'
  if (/^Success\. Updated the following files:/i.test(text)) return 'ok'
  return 'unknown'
}

export function parse(data: Uint8Array | string): Run {
  const { rows, lines, warnings, source } = readRows(typeof data === 'string' ? new TextEncoder().encode(data) : data)
  const run: Run = { source, lines, warnings, model: null, events: [], samples: [],
    usage: emptyUsage(), basis: 'unavailable', start: null, end: null }
  const meter = new Meter(run)
  const { hiddenInputs, resultText } = toolVisibility(rows, source === 'codex')
  const signatures = new Map<Call, string>()
  const calls = new Map<string, Call>()
  const seen = new Map<string, Set<string>>()
  const pending = new Map<string | number, { at: Count, text: string, line: number, state: Outcome }>()
  let remaining: number = limits.totalText
  let line = 0, at: Count = null, previous: Count = null

  function clip(text: string, max: number = limits.text) {
    const n = Math.min(max, remaining, text.length)
    remaining -= n
    if (n === text.length) return text
    warn(run, 'clipped')
    return text.slice(0, n) + '… [truncated]'
  }
  function checkLimit() {
    if (run.events.length >= limits.events) throw new InputError('File exceeds 50,000 visible events.')
  }
  function message(kind: Message['kind'], text: string, id = '') {
    if (!text) return
    if (id) {
      // An ID can be large and shared by thousands of blocks. Store it only once.
      const parts = seen.get(id) ?? new Set<string>()
      const key = kind + ':' + text
      if (parts.has(key)) { warn(run, 'duplicate'); return }
      parts.add(key)
      seen.set(id, parts)
    }
    checkLimit()
    run.events.push({ kind, text: clip(text), line, at })
  }
  function call(id: string, tool: string, input: unknown, custom = false) {
    if (id && calls.has(id)) { warn(run, 'duplicate'); return }
    checkLimit()
    const text = hiddenInputs.has(id) ? '' : argumentsText(input, custom)
    const event: Call = { kind: 'tool', tool: clip(tool || 'Unnamed tool', 160), category: category(tool),
      text: clip(text), line, at, state: 'open', end: null, duration: null }
    if (id) calls.set(id, event)
    if (tool === event.tool && text === event.text && canMatch(tool, text, custom)) {
      signatures.set(event, JSON.stringify([custom, tool, text]))
    } else warn(run, 'signature')
    run.events.push(event)
  }
  function result(id: string, raw: string, row: Obj) {
    const text = resultText(id, row, raw)
    const key = id || pending.size
    const saved = pending.get(key)
    const state = outcome(row, text)
    if (saved) {
      warn(run, 'duplicate')
      saved.state = combine(saved.state, state)
      if (!saved.text) saved.text = clip(text)
      return
    }
    pending.set(key, { at, text: clip(text), line, state })
  }
  function stamp(raw: unknown) {
    at = timestamp(raw)
    if (at === null) { warn(run, 'untimed'); return }
    if (previous !== null && previous > at) warn(run, 'reversed')
    previous = at
    run.start = Math.min(run.start ?? at, at)
    run.end = Math.max(run.end ?? at, at)
  }

  const records = visibleRecords(rows, run)
  if (source === 'codex') {
    // event_msg mirrors frequently precede the canonical response_item.
    const mirrors = new Set<string>(), canonical = new Set<string>()
    for (const { item } of records) {
      const p = item.payload
      if (item.type !== 'response_item' || !object(p)) continue
      const key = messageKey(p)
      if (key) mirrors.add(key)
      const id = str(p.call_id)
      if (id && (p.type === 'function_call' || p.type === 'custom_tool_call')) canonical.add(id)
    }
    for (const row of records) {
      line = row.line
      const { item } = row
      const p = item.payload
      if (item.type === 'compacted') continue
      if (!object(p)) { warn(run, 'unsupported'); continue }
      const id = str(p.call_id)
      if (item.type === 'session_meta' || item.type === 'turn_context') {
        if (str(p.model)) run.model = str(p.model).slice(0, 160)
        if (item.type === 'session_meta') stamp(item.timestamp ?? p.timestamp)
      } else if (item.type === 'response_item') {
        if (p.type === 'message' && (p.role === 'assistant' || p.role === 'user')) {
          stamp(item.timestamp)
          message(p.role, visibleText(p.content), str(p.id))
        } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
          stamp(item.timestamp)
          const custom = p.type === 'custom_tool_call'
          call(id, str(p.name), custom ? p.input : p.arguments, custom)
        } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
          stamp(item.timestamp)
          result(id, visibleText(p.output), p)
        }
      } else if (item.type === 'event_msg') {
        if (p.type === 'token_count') {
          if (object(p.info)) stamp(item.timestamp)
          meter.codex(p, line, at)
        } else if (p.type === 'user_message' || p.type === 'agent_message') {
          const role = p.type === 'user_message' ? 'user' : 'assistant'
          if (!mirrors.has(messageKey(p)!)) {
            stamp(item.timestamp)
            message(role, str(p.message))
          }
        } else if (p.type === 'exec_command_begin' && !canonical.has(id)) {
          stamp(item.timestamp)
          call(id, 'exec_command', p.command == null ? undefined : { command: p.command })
        } else if (p.type === 'exec_command_end') {
          stamp(item.timestamp)
          result(id, str(p.aggregated_output) || [str(p.stdout), str(p.stderr)].filter(Boolean).join('\n'), p)
        } else if (p.type === 'error' || p.type === 'stream_error') {
          stamp(item.timestamp)
          message('error', str(p.message) || 'Run error')
        } else if (p.type === 'task_started' || p.type === 'task_complete' || p.type === 'turn_aborted') {
          stamp(item.timestamp)
        }
      } else warn(run, 'unsupported')
    }
  } else {
    for (const row of records) {
      line = row.line
      const { item } = row
      const m = item.message
      if (item.type !== 'user' && item.type !== 'assistant') {
        if (!['summary', 'file-history-snapshot', 'progress', 'system', 'queue-operation',
          'last-prompt', 'permission-mode', 'custom-title', 'agent-name', 'ai-title'].includes(str(item.type))) {
          warn(run, 'unsupported')
        }
        continue
      }
      if (!object(m) || item.isMeta === true) continue
      stamp(item.timestamp)
      const assistant = item.type === 'assistant'
      if (assistant) {
        if (str(m.model)) run.model = str(m.model).slice(0, 160)
        meter.claude(m, line, at)
      }
      const apiError = item.isApiErrorMessage === true
      // The response ID reconciles usage. The transcript UUID, handled by
      // mainBranch, identifies a repeated record of an API failure.
      if (apiError) message('error', visibleText(m.content).trim() || 'API error')
      for (const block of blocks(m.content)) {
        if (block.type === 'text' && !apiError) {
          message(item.type, str(block.text), str(m.id))
        } else if (assistant && block.type === 'tool_use') {
          call(str(block.id), str(block.name), block.input)
        } else if (!assistant && block.type === 'tool_result') {
          result(str(block.tool_use_id), visibleText(block.content), block)
        }
      }
    }
  }

  // Map insertion order preserves the first result's position within a line
  // as well as across lines. Duplicate outcome metadata does not move it.
  const resultOrder = new Map<Call, number>()
  for (const [id, output] of pending) {
    const event = typeof id === 'string' ? calls.get(id) : undefined
    if (!event) {
      checkLimit()
      warn(run, 'orphan')
      run.events.push({ kind: 'orphan', text: output.text, line: output.line, at: output.at })
      continue
    }
    if (output.state === 'conflict') warn(run, 'conflict')
    resultOrder.set(event, resultOrder.size)
    event.state = output.state === 'conflict' ? 'unknown' : output.state
    event.end = output.at
    event.result = output.text
    event.resultLine = output.line
  }
  run.events.sort((a, b) => a.line - b.line)
  meter.finish()
  annotate(run, signatures, resultOrder)
  if (!run.events.length && run.basis === 'unavailable') throw new InputError('No visible messages, tools or usage found.')
  return run
}

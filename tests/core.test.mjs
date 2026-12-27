import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse, metrics, diff, InputError, limits } from '../dist/core/index.js'

const from = rows => parse(rows.map(line => JSON.stringify(line)).join('\r\n'))
const codex = (payload, timestamp = 1000, type = 'response_item') => ({ type, payload, timestamp })
const token = info => codex({ type: 'token_count', info }, 1100, 'event_msg')
const usage = { input_tokens: 30, output_tokens: 10, cached_input_tokens: 20, reasoning_output_tokens: 4, total_tokens: 40 }
const msg = (text, uuid, parentUuid, extra = {}) => ({ type: 'user', uuid, parentUuid,
  message: { role: 'user', content: text }, timestamp: 0, ...extra })
const model = (content, usage, id = 'sample') => ({ type: 'assistant', timestamp: 0, message: { content, usage, id } })
const call = (id, time, args = { cmd: 'test' }) => codex({ type: 'function_call', name: 'shell',
  arguments: JSON.stringify(args), call_id: id }, time)
const end = (id, time, code = 0) => codex({ type: 'function_call_output', output: 'Exit code: ' + code + '\nOutput:\ntext',
  call_id: id }, time)

test('Codex snapshots, repeated counters and reasoning subsets count once', () => {
  const first = token({ total_token_usage: usage, last_token_usage: usage })
  const last = token({ total_token_usage: { ...usage, total_tokens: 42, output_tokens: 12 }, last_token_usage: usage })
  const run = from([first, first, last])
  assert.deepEqual(run.usage, { total: 42, input: 30, output: 12, cacheRead: 20, cacheWrite: null })
  assert.deepEqual(run.samples.map(x => x.tokens.total), [40, 2])
  assert.equal(run.basis, 'cumulative')
})
test('Codex last-only fallback, reset and mixed counters remain distinct', () => {
  const a = token({ last_token_usage: usage })
  assert.equal(from([a, a]).usage.total, 80)
  const reset = from([a, token({ total_token_usage: usage }), token({ total_token_usage: { total_tokens: 12 } })])
  assert.equal(reset.usage.total, 12)
  assert.equal(reset.warnings.snapshot, 2)
})
test('Claude split response counts the latest usage once, includes cache reads and writes', () => {
  const counts = { input_tokens: 1, output_tokens: 3, cache_read_input_tokens: 20, cache_creation_input_tokens: 8 }
  const run = from([model('a', counts), model('b', { ...counts, output_tokens: 6 }), model('b', counts, 'new')])
  assert.deepEqual(run.usage, { input: 58, output: 9, cacheRead: 40, cacheWrite: 16, total: 67 })
  assert.equal(run.events.length, 3)
  assert.equal(run.samples.length, 2)
})
test('missing, negative and overflowing token data is never fabricated', () => {
  const run = from([model('a', { input_tokens: -5, output_tokens: 2 })])
  assert.equal(run.usage.total, null)
  assert.equal(run.usage.input, null)
  assert.equal(run.usage.output, 2)
  assert.equal(run.usage.cacheRead, null)
  assert.ok(run.warnings.partial)
  assert.equal(from([msg('a')]).usage.total, null)
  const huge = token({ last_token_usage: { total_tokens: Number.MAX_SAFE_INTEGER } })
  assert.equal(from([huge, huge]).usage.total, null)
})
test('parent graph follows latest main leaf through progress records, ignoring sidechains and repeated UUIDs', () => {
  const run = from([msg('root', 'r', null), msg('old', 'x', 'r'), msg('dup', 'x', 'r'),
    { type: 'progress', uuid: 'p', parentUuid: 'r' }, msg('new', 'b', 'p'), msg('side', 's', 'b', { isSidechain: true })])
  assert.deepEqual(run.events.map(e => e.text), ['root', 'new'])
  assert.equal(run.warnings.branch, 2)
  assert.equal(run.warnings.duplicate, 1)
  const cycle = from([msg('a', 'a', 'b'), msg('b', 'b', 'a')])
  assert.equal(cycle.warnings.ancestry, 1)
})
test('response_item messages and calls take precedence over mirrors', () => {
  const run = from([codex({ type: 'agent_message', message: 'kept' }, 100, 'event_msg'),
    codex({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'kept' }] }),
    codex({ type: 'exec_command_begin', call_id: 'id' }, 1000, 'event_msg'), call('id', 1000),
    codex({ type: 'exec_command_end', call_id: 'id', stdout: 'text', exit_code: 1 }, 1100, 'event_msg'),
    end('id', 1100, 1)])
  assert.deepEqual(run.events.map(x => x.text), ['kept', '{"cmd":"test"}'])
  assert.equal(metrics(run).errors, 1)
})
test('claude and codex reasoning, analysis messages, images and system content never enter visible text', () => {
  const hidden = 'HIDDEN_VALUE'
  const c = from([codex({ type: 'reasoning', summary: hidden, encrypted_content: hidden }),
    codex({ type: 'message', role: 'assistant', channel: 'analysis', content: hidden }),
    codex({ type: 'message', role: 'developer', content: hidden }), call('a', 1)])
  const a = from([model([{ type: 'thinking', thinking: hidden }, { type: 'redacted_thinking', data: hidden },
    { type: 'image', source: hidden }, { type: 'text', text: 'visible' }])])
  assert.doesNotMatch(JSON.stringify([c, a]), /HIDDEN_VALUE/)
})
test('out of sequence parallel calls, retries after failures, recovery and union of time', () => {
  const run = from([call('a', 0), call('b', 2), end('b', 4), end('a', 6, 1), call('c', 10), end('c', 15, 1),
    call('d', 16), end('d', 19), end('d', 19)])
  assert.equal(run.events[0].duration, 6)
  assert.equal(run.events[1].retryOf, undefined)
  assert.equal(run.events[3].retryOf, 2)
  assert.equal(run.events[2].recoveredBy, 3)
  assert.deepEqual(run.events[3].loop, [1, 2])
  assert.equal(metrics(run).toolMs, 14)
  assert.equal(metrics(run).errors, 2)
})
test('clipped inputs cannot generate false retries', () => {
  const x = 'x'.repeat(20000)
  const run = from([call('a', 0, { x }), end('a', 1, 1), call('b', 2, { x: x + 'B' })])
  assert.equal(metrics(run).retries, 0)
  assert.equal(run.warnings.clipped, 2)
})
test('unknown results, missing pairs, missing and reversed clocks preserve uncertainty', () => {
  const run = from([end('orphan', 1), call('x', null), call('y', 50), end('y', 20), call('z', 51),
    codex({ type: 'function_call_output', call_id: 'z', output: '0 errors (error.log)' }, 60)])
  assert.equal(run.events[0].kind, 'orphan')
  assert.equal(run.events[1].state, 'open')
  assert.equal(run.events[2].duration, null)
  assert.equal(run.events[3].state, 'unknown')
  assert.deepEqual(run.warnings, { untimed: 1, reversed: 1, orphan: 1, open: 1, unknown: 1 })
})
test('streaming-like line scan survives invalid UTF-8, BOM, CRLF, malformed rows and a large line', () => {
  const good = JSON.stringify(msg('valid'))
  const data = Buffer.concat([Buffer.from('\ufeff' + good + '\r\n'), Buffer.from([0xff, 10]),
    Buffer.from('null\n"bad"\n{' + ' '.repeat(limits.lineBytes) + '\n\n')])
  const run = parse(data)
  assert.equal(run.warnings.malformed, 4)
  assert.equal(run.events[0].line, 1)
  assert.throws(() => parse(new Uint8Array(limits.bytes + 1)), InputError)
  assert.throws(() => parse('\n'.repeat(limits.lines + 1)), InputError)
  assert.throws(() => parse('not a transcript'), InputError)
  assert.throws(() => from([msg('foo'), call('a', 1)]), InputError)
})
test('demo diff is directional, deterministic, no implied zero for unknown metrics', () => {
  const [a, b] = ['claude', 'codex'].map(name => parse(readFileSync('fixtures/' + name + '-checkout.jsonl')))
  const { before, after, change } = diff(a, b)
  assert.equal(before.warnings + after.warnings, 0)
  assert.equal(before.recoveries, 2)
  assert.equal(before.loopSignals, 1)
  assert.equal(change.errors, -2)
  assert.equal(change.totalTokens, -63045)
  assert.equal(change.cacheWriteTokens, null)
})
test('bad calendar dates are unknown, date offsets and fractional seconds use UTC', () => {
  const run = from([
    call('a', '2026-02-31T13:00:00+02:00'),
    call('b', '2026-02-28T13:00:00.125000+02:00'),
    end('b', '2026-02-28T11:00:01.000Z'),
  ])
  assert.equal(run.events[0].at, null)
  assert.equal(run.events[1].duration, 875)
})
test('incomplete snapshots can fall back without mistaking invalid data for zero', () => {
  const run = from([token({ total_token_usage: {}, last_token_usage: usage })])
  assert.equal(run.usage.total, 40)
  assert.equal(run.warnings.partial, 1)
})
test('Claude flat records with null parents and no actual links all remain visible', () => {
  assert.equal(from([msg('a', 'id1', null), msg('b', 'id2', null)]).events.length, 2)
})
test('identifiers containing arbitrary text cannot pair an ID-less result', () => {
  const run = from([call('\0missing-2-0', 2), end('', 3)])
  assert.equal(run.events[0].state, 'open')
  assert.equal(run.events[1].kind, 'orphan')
})
test('explicit custom tool results can be text arrays and hide other content blocks', () => {
  const run = from([codex({ type: 'custom_tool_call', name: 'apply_patch', call_id: 'x', input: 'patch' }),
    codex({ type: 'custom_tool_call_output', call_id: 'x', output: [
      { type: 'input_text', text: 'Success. Updated the following files:' },
      { type: 'text', channel: 'analysis', text: 'hidden' }, { type: 'encrypted_content', encrypted_content: 'hidden' },
    ] })])
  assert.equal(run.events[0].state, 'ok')
  assert.doesNotMatch(JSON.stringify(run), /hidden/)
})
test('dense multi-block messages keep one shared large ID, enforce the event limit and hide IDs', () => {
  const run = from([model(Array.from({ length: 2000 }, (_, i) => ({ type: 'text', text: 'part' + i })), usage, 'x'.repeat(120000))])
  assert.equal(run.events.length, 2000)
  assert.ok(JSON.stringify(run).length < 200000)
  assert.throws(() => from(Array.from({ length: limits.events + 1 }, () => msg('a'))), /50,000/)
})

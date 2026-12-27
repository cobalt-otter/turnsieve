import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { limits, metrics, parse, safeReport } from '../dist/core/index.js'

const directory = mkdtempSync(join(tmpdir(), 'turnsieve-cases-'))
after(() => rmSync(directory, { recursive: true }))
const lines = rows => rows.map(r => JSON.stringify(r)).join('\n')
const inspect = rows => parse(lines(rows))
function check(rows, option, limit, strict = false) {
  const path = join(directory, 'synthetic.jsonl')
  writeFileSync(path, lines(rows))
  const result = spawnSync(process.execPath,
    ['dist/cli.js', 'check', path, option, String(limit), '--json', ...(strict ? ['--strict'] : [])],
    { encoding: 'utf8' })
  const report = JSON.parse(result.stdout)
  assert.equal(report.exitCode, result.status)
  return report
}
const event = (payload, timestamp = 0) => ({ type: 'event_msg', timestamp, payload })
const item = (payload, timestamp = 0) => ({ type: 'response_item', timestamp, payload })
const token = (usage, key = 'total_token_usage') => event({ type: 'token_count', info: { [key]: usage } })
const assistant = (id, n, parentUuid, content = id) => ({
  type: 'assistant', timestamp: 0, uuid: id, parentUuid,
  message: { id, content, usage: { input_tokens: n, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
})
const start = (id, args = '{"cmd":"check"}') => item({ type: 'function_call', call_id: id, name: 'exec_command', arguments: args })
const end = (id, code) => item({ type: 'function_call_output', call_id: id, output: 'Exit code: ' + code + '\nOutput:\nresult ' + id })

test('Codex contradictions block budgets with and without strict mode, including partial bounds and overflow', () => {
  const invalid = [
    { total_tokens: 10, input_tokens: 100 },
    { total_tokens: 10, output_tokens: 11 },
    { total_tokens: 10, input_tokens: -1, output_tokens: 3 },
    { total_tokens: 10, output_tokens: null },
    { total_tokens: 10, input_tokens: '1' },
    { total_tokens: 10, input_tokens: 1, output_tokens: 3 },
    { total_tokens: 10, cached_input_tokens: 6, output_tokens: 5 },
    { total_tokens: 10, input_tokens: 5, reasoning_output_tokens: 6 },
    { total_tokens: 10, output_tokens: 6, reasoning_output_tokens: 7 },
    { total_tokens: 10, cached_input_tokens: 6, cache_write_input_tokens: 5 },
    { total_tokens: 10, input_tokens: 8, cached_input_tokens: 6, cache_write_input_tokens: 3 },
    { total_tokens: 10, cache_write_input_tokens: -3 },
    { total_tokens: 10, cached_input_tokens: 0.1 },
    { total_tokens: 10, reasoning_output_tokens: -1 },
    { total_tokens: Number.MAX_SAFE_INTEGER, input_tokens: Number.MAX_SAFE_INTEGER, output_tokens: 1 },
    { total_tokens: 10, cached_input_tokens: Number.MAX_SAFE_INTEGER + 1 },
  ]
  for (const usage of invalid) {
    for (const key of ['total_token_usage', 'last_token_usage']) {
      const run = inspect([token(usage, key)])
      assert.ok(run.warnings.partial, JSON.stringify(usage))
    }
  }
  for (const usage of [invalid[0], invalid[2], invalid[14]]) {
    const rows = [token(usage)]
    assert.equal(check(rows, '--max-tokens', 10, true).exitCode, 2)
    assert.equal(check(rows, '--max-tokens', 10).checks[0].status, 'unknown')
  }
  assert.equal(check([token({ total_tokens: 0 })], '--max-tokens', 0, true).exitCode, 0)
  assert.equal(check([token({ total_tokens: 10, input_tokens: 3 })], '--max-tokens', 10, true).exitCode, 0)
})

test('Codex optional cache writes stay inside reported input, including snapshots, last-only and zero', () => {
  const usage = { input_tokens: 100, cached_input_tokens: 50, cache_write_input_tokens: 20,
    output_tokens: 3, reasoning_output_tokens: 1, total_tokens: 103 }
  const snapshot = inspect([token(usage), token(usage)])
  assert.deepEqual(snapshot.warnings, {})
  assert.deepEqual(snapshot.usage, { total: 103, input: 100, output: 3, cacheRead: 50, cacheWrite: 20 })
  assert.equal(snapshot.samples.length, 1)
  const last = token(usage, 'last_token_usage')
  const totals = safeReport(inspect([last, last])).totals
  assert.equal(totals.cacheWriteTokens, 40)
  assert.equal(totals.totalTokens, 206)
  assert.equal(inspect([token({ total_tokens: 9 })]).usage.cacheWrite, null)
  assert.equal(inspect([token({ ...usage, cache_write_input_tokens: 0 })]).usage.cacheWrite, 0)
  const badLast = event({ type: 'token_count', info: { total_token_usage: usage, last_token_usage: { ...usage, output_tokens: -1 } } })
  assert.equal(check([badLast], '--max-tokens', 103).exitCode, 2)
})

test('Claude linked ancestry needs an explicit null root, including intermediate progress nodes', () => {
  for (const bad of [undefined, 42, '', ' ', false, 'dangling']) {
    const rows = [assistant('a', 90, null), assistant('b', 4, bad), assistant('c', 1, 'b')]
    assert.ok(inspect(rows).warnings.ancestry)
    assert.equal(check(rows, '--max-tokens', 10).exitCode, 2)
  }
  const progress = [assistant('a', 90, null), { type: 'progress', uuid: 'b' }, assistant('c', 1, 'b')]
  assert.ok(inspect(progress).warnings.ancestry)
  const branch = [assistant('a', 90, null), assistant('b', 4, 'a'), assistant('c', 1, 'a')]
  assert.equal(inspect(branch).usage.total, 91)
  assert.equal(check(branch, '--max-tokens', 10).exitCode, 1)
  assert.equal(check(branch, '--max-tokens', 91).exitCode, 0)
})

test('Claude validates only the latest supplied usage for a split message ID', () => {
  const first = { type: 'assistant', timestamp: 0, message: { id: 'a', usage: { input_tokens: 1 }, content: 'start' } }
  const final = assistant('a', 30, null, 'next')
  const tail = { type: 'assistant', timestamp: 2, message: { id: 'a', content: 'end' } }
  const rows = [first, final, tail]
  assert.equal(inspect(rows).usage.total, 30)
  assert.equal(check(rows, '--max-tokens', 50, true).exitCode, 0)
  assert.equal(check([final, first], '--max-tokens', 50).exitCode, 2)
})

test('analysis-marked fields never enter parsed records or the public projection', () => {
  const cases = JSON.parse(readFileSync('tests/visibility.json', 'utf8'))
  for (const rows of Object.values(cases)) {
    const run = inspect(rows)
    assert.doesNotMatch(JSON.stringify(run), /HIDDEN_/)
    assert.deepEqual(run.events.map(e => e.text), ['visible answer'])
    assert.ok(Object.values(safeReport(run).totals).every(x => x === null || Number.isSafeInteger(x)))
  }
})

test('one flagged Claude API error is counted even without visible text or with multiple text fragments', () => {
  const cases = [[], '', null, undefined, [{ type: 'thinking', thinking: 'HIDDEN' }],
    [{ type: 'text', text: 'failed' }, { type: 'text', text: 'again' }]]
  for (const content of cases) {
    const flagged = { ...assistant('x', 5, null), isApiErrorMessage: true }
    flagged.message.content = content
    const run = inspect([flagged])
    assert.equal(metrics(run).errors, 1)
    assert.doesNotMatch(JSON.stringify(run), /HIDDEN/)
    assert.equal(check([flagged], '--max-errors', 0, true).exitCode, 1)
  }
})

test('explicit result fields outrank file contents, including JSON and exit headers', () => {
  const read = assistant('a', 5, null, [{ type: 'tool_use', name: 'Read', id: 'x', input: { file_path: 'example' } }])
  for (const content of ['{"exit_code":2}', '{"metadata":{"exit_code":3}}', 'Exit code: 2']) {
    const result = { type: 'user', timestamp: 1, message: { content: [{ type: 'tool_result', tool_use_id: 'x', is_error: false, content }] } }
    assert.equal(check([read, result], '--max-errors', 0, true).exitCode, 0)
  }
  const result = item({ type: 'function_call_output', call_id: 'x', metadata: { exit_code: 0 }, output: '{"exit_code":2}' })
  assert.equal(check([start('x'), result], '--max-errors', 0, true).exitCode, 0)
})

test('contradictory outcomes are sticky regardless of mirror order and affect only relevant checks', () => {
  const failed = event({ type: 'exec_command_end', call_id: 'a', exit_code: 1, status: 'failed', stdout: 'failed' })
  const success = end('a', 0)
  for (const results of [[failed, success], [success, failed, success],
    [event({ type: 'exec_command_end', call_id: 'a', exit_code: 0, status: 'failed' })]]) {
    const rows = [start('a'), ...results]
    const run = inspect(rows)
    assert.ok(run.warnings.conflict)
    assert.equal(run.events[0].state, 'unknown')
    for (const option of ['--max-errors', '--max-retries']) assert.equal(check(rows, option, 0).exitCode, 2)
    assert.equal(check(rows, '--max-calls', 1).exitCode, 0)
  }
  assert.equal(check([start('a'), end('a', 1), failed], '--max-errors', 0).exitCode, 1)
})

test('missing retry signatures never collapse into an empty command', () => {
  for (const create of [
    id => start(id, null), id => start(id, '  '), id => start(id, '{}'),
    id => event({ type: 'exec_command_begin', call_id: id }),
    id => event({ type: 'exec_command_begin', call_id: id, command: [] }),
    id => item({ type: 'function_call', call_id: id, arguments: '{}' }),
  ]) {
    const rows = [create('a'), end('a', 1), create('b'), end('b', 0)]
    const run = inspect(rows)
    assert.equal(metrics(run).retries, 0)
    assert.equal(run.warnings.signature, 2)
    assert.equal(check(rows, '--max-retries', 0).exitCode, 2)
    assert.equal(check(rows, '--max-retries', 0, true).exitCode, 2)
    assert.equal(check(rows, '--max-errors', 1).exitCode, 0)
  }
  const noop = id => item({ type: 'function_call', name: 'ping', call_id: id, arguments: '{}' })
  assert.equal(check([noop('a'), end('a', 1), noop('b'), end('b', 0)], '--max-retries', 0).exitCode, 1)
})

test('distinct ID-less calls are not treated as command mirrors', () => {
  const rows = [start(undefined), event({ type: 'exec_command_begin', command: ['other'] })]
  assert.equal(metrics(inspect(rows)).calls, 2)
  assert.equal(check(rows, '--max-calls', 1).exitCode, 1)
})

test('latest completed match follows result order across overlapping calls', () => {
  const run = inspect([start('a'), start('b'), end('b', 0), end('a', 1), start('c'), end('c', 0)])
  assert.equal(run.events[2].retryOf, 0)
  assert.equal(run.events[0].recoveredBy, 2)
  assert.deepEqual(run.events[2].loop, [0, 1])
})

test('one MiB line limit excludes both LF and CRLF delimiters', () => {
  const exact = JSON.stringify(token({ total_tokens: 1 })).padEnd(limits.lineBytes)
  for (const delimiter of ['\n', '\r\n']) {
    const run = parse(exact + delimiter + exact + ' ' + delimiter)
    assert.equal(run.usage.total, 1)
    assert.equal(run.warnings.malformed, 1)
    assert.equal(run.lines, 2)
  }
})

test('hidden Codex records cannot reappear through unmarked message and command mirrors', () => {
  const rows = [
    item({ type: 'message', role: 'user', content: 'visible' }),
    item({ type: 'message', role: 'assistant', channel: 'analysis', content: 'HIDDEN_MESSAGE' }),
    event({ type: 'agent_message', message: 'HIDDEN_MESSAGE' }),
    event({ type: 'agent_message', message: 'HIDDEN_BLOCK' }),
    item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', phase: 'analysis', text: 'HIDDEN_BLOCK' }] }),
    event({ type: 'agent_message', phase: 'analysis', message: 'HIDDEN_MIRROR' }),
    item({ type: 'message', role: 'assistant', content: 'HIDDEN_MIRROR' }),
    event({ type: 'exec_command_begin', command: ['HIDDEN_COMMAND'], call_id: 'private', channel: 'analysis' }),
    start('private', '{"cmd":"HIDDEN_COMMAND"}'),
    end('private', 0),
    { ...end('private', 0), phase: 'analysis' },
  ]
  assert.deepEqual(inspect(rows).events.map(e => e.text), ['visible'])
})

const review = JSON.parse(readFileSync('tests/synthetic-review.json', 'utf8'))

test('marked Codex result blocks never fall back to unmarked mirrors in either order', () => {
  for (const name of ['hidden-block-end-first', 'hidden-block-end-last']) {
    const run = inspect(review[name])
    assert.doesNotMatch(JSON.stringify(run), /HIDDEN_/)
    assert.equal(run.events[0].tool, 'exec_command')
    assert.equal(metrics(run).calls, 1)
  }
})

test('private result text is withheld across result types while public siblings remain inspectable', () => {
  for (const type of ['function_call_output', 'custom_tool_call_output']) {
    for (const marker of [{ channel: 'analysis' }, { phase: 'Analysis' }, { type: 'thinking' }, { type: 'redacted_thinking' }]) {
      const canonical = item({ type, call_id: 'x', output: [
        { type: 'output_text', text: 'public result' }, { type: 'text', text: 'HIDDEN_RESULT', ...marker },
      ] })
      const mirrors = [
        event({ type: 'exec_command_end', call_id: 'x', exit_code: 0, aggregated_output: 'public result\nHIDDEN_RESULT' }),
        event({ type: 'exec_command_end', call_id: 'x', stderr: 'HIDDEN_RESULT' }),
        item({ type, call_id: 'x', output: 'HIDDEN_RESULT' }),
        item({ type, call_id: 'x', output: [{ type: 'input_text', text: 'HIDDEN_RESULT' }] }),
      ]
      for (const rows of [[...mirrors, canonical], [canonical, ...mirrors]]) {
        const run = inspect([start('x'), ...rows, start('y'), end('y', 0)])
        assert.doesNotMatch(JSON.stringify(run), /HIDDEN_/)
        assert.equal(run.events[0].result, 'public result')
        assert.match(run.events[1].result, /result y/)
      }
    }
  }
})

test('hidden Claude result blocks do not leak from an earlier or later result with the same ID', () => {
  const call = assistant('id', 1, null, [{ type: 'tool_use', id: 'tool', name: 'Read', input: { file_path: 'x' } }])
  const result = content => ({ type: 'tool_result', tool_use_id: 'tool', is_error: false, content })
  const secret = result([{ type: 'text', phase: 'analysis', text: 'HIDDEN_RESULT' }])
  const plain = result('HIDDEN_RESULT')
  for (const content of [[secret, plain], [plain, secret], [plain, { ...secret, channel: 'analysis' }]]) {
    const run = inspect([call, { type: 'user', timestamp: 1, message: { content } }])
    assert.doesNotMatch(JSON.stringify(run), /HIDDEN_/)
    assert.equal(metrics(run).calls, 1)
  }
})

test('contradictory last vs cumulative usage, invalid deltas, gaps and invalid info fail closed', () => {
  const examples = ['last-larger', 'last-input-larger', 'bad-deltas', 'decreasing-gap', 'invalid-info', 'missing-info']
  for (const name of examples) {
    const rows = review[name]
    assert.equal(check(rows, '--max-tokens', 1000, true).exitCode, 2, name)
    assert.equal(check(rows, '--max-tokens', 1000).checks[0].status, 'unknown', name)
    assert.equal(check(rows, '--max-calls', 0).exitCode, 0, name)
  }
  assert.equal(inspect(review['bad-deltas']).samples.length, 1)
})

test('malformed optional usage is diagnosed. Explicit rate-limit updates contribute no token sample', () => {
  const first = token({ total_tokens: 5 })
  for (const invalid of [null, false, 123, [], 'invalid', {}, { total_tokens: 'unknown' }]) {
    for (const field of ['last_token_usage', 'total_token_usage']) {
      const other = field === 'last_token_usage' ? 'total_token_usage' : 'last_token_usage'
      const info = { [field]: invalid, [other]: { total_tokens: 5 } }
      assert.ok(inspect([event({ type: 'token_count', info })]).warnings.partial, field + JSON.stringify(invalid))
    }
    assert.ok(inspect([first, event({ type: 'token_count', info: invalid })]).warnings.partial)
  }
  const update = { type: 'token_count', info: null, rate_limits: { primary: { used_percent: 25 } } }
  const run = inspect([first, event(update)])
  assert.deepEqual(run.warnings, {})
  assert.equal(run.samples.length, 1)
  assert.equal(run.usage.total, 5)
  for (const invalid of [{ ...update, info: 'bad' }, { ...update, rate_limits: {} }, { ...update, rate_limits: 'x' }]) {
    assert.ok(inspect([first, event(invalid)]).warnings.partial)
  }
})

test('last and cumulative usage must fit the same component and subset budgets', () => {
  const pair = (snapshot, last) => event({ type: 'token_count', info: {
    total_token_usage: snapshot, last_token_usage: last,
  } })
  const snapshot = { total_tokens: 20, input_tokens: 14, output_tokens: 6, cached_input_tokens: 8,
    cache_write_input_tokens: 4, reasoning_output_tokens: 3 }
  for (const last of [
    { total_tokens: 15, cached_input_tokens: 9 },
    { total_tokens: 6, cache_write_input_tokens: 5 },
    { total_tokens: 5, reasoning_output_tokens: 4 },
    { total_tokens: 7, output_tokens: 7 },
    { total_tokens: 10, input_tokens: 10, cached_input_tokens: 1, cache_write_input_tokens: 0 },
    { total_tokens: 17, output_tokens: 1 },
  ]) assert.ok(metrics(inspect([pair(snapshot, last)])).warnings, JSON.stringify(last))
  const sample = pair(snapshot, { total_tokens: 5, input_tokens: 4, cached_input_tokens: 2 })
  const run = inspect([sample, sample])
  assert.deepEqual(run.warnings, {})
  assert.equal(run.usage.total, 20)
  assert.equal(run.samples.length, 1)
})

test('sparse cumulative readings bound components across gaps without attributing old increments to a later bin', () => {
  const base = { total_tokens: 100, input_tokens: 80, cached_input_tokens: 55, cache_write_input_tokens: 8, reasoning_output_tokens: 4 }
  const gap = token({ total_tokens: 104 })
  for (const bad of [
    { total_tokens: 105, cached_input_tokens: 54 },
    { total_tokens: 105, cached_input_tokens: 61 },
    { total_tokens: 105, input_tokens: 82, cached_input_tokens: 58 },
    { total_tokens: 105, input_tokens: 82, cached_input_tokens: 57, cache_write_input_tokens: 9 },
    { total_tokens: 105, cache_write_input_tokens: 7 },
    { total_tokens: 105, reasoning_output_tokens: 3 },
    { total_tokens: 105, input_tokens: 85, reasoning_output_tokens: 5 },
    { total_tokens: 105, output_tokens: 19 },
  ]) {
    const run = inspect([token(base), gap, token(bad)])
    assert.ok(run.warnings.snapshot, JSON.stringify(bad))
    assert.equal(run.samples.length, 2)
  }
  const last = { ...base, total_tokens: 105, input_tokens: 85, cached_input_tokens: 60 }
  const run = inspect([token(base), gap, token(last)])
  assert.deepEqual(run.warnings, {})
  assert.equal(run.samples[2].tokens.total, 1)
  assert.equal(run.samples[2].tokens.cacheRead, null)
  assert.equal(run.usage.cacheRead, 60)
})

test('a later breakdown cannot reclassify earlier input or output across gaps', () => {
  const run = inspect([
    token({ total_tokens: 1, cached_input_tokens: 0, cache_write_input_tokens: 0, reasoning_output_tokens: 0 }),
    token({ total_tokens: 2, output_tokens: 1, reasoning_output_tokens: 1 }),
    token({ total_tokens: 3, input_tokens: 1, cached_input_tokens: 0, cache_write_input_tokens: 1, reasoning_output_tokens: 1 }),
  ])
  // At the second reading the original token must be non-cache input.
  // The third claims that all input is now a cache write.
  assert.ok(run.warnings.snapshot)
})

test('Claude parallel retry evidence follows block order within a line, including reversed start order', () => {
  for (const [name, expected] of [['same-line-failure', 1], ['same-line-success', 0]]) {
    for (const reverseStarts of [true, false]) {
      const rows = structuredClone(review[name])
      if (reverseStarts) rows[0].message.content.reverse()
      const run = inspect(rows)
      assert.equal(metrics(run).retries, expected, name)
      assert.equal(metrics(run).recoveries, expected)
      assert.equal(run.events[2].retryOf, expected ? (reverseStarts ? 0 : 1) : undefined)
      assert.equal(check(rows, '--max-retries', 0, true).exitCode, expected)
    }
  }
})

test('structured function arguments require an object while custom input is free-form text', () => {
  for (const name of ['null-args', 'truncated-args']) {
    const rows = review[name]
    assert.equal(check(rows, '--max-retries', 0, true).exitCode, 2)
    assert.equal(check(rows, '--max-retries', 0).exitCode, 2)
    assert.equal(metrics(inspect(rows)).recoveries, 0)
  }
  const pair = (type, args) => {
    const call = id => item({ type, call_id: id, name: 'read_file',
      ...(type === 'custom_tool_call' ? { input: args } : { arguments: args }) })
    return [call('a'), end('a', 1), call('b'), end('b', 0)]
  }
  for (const args of ['[]', '1', 'false', '"string"', 'bad', null, [], true]) {
    const run = inspect(pair('function_call', args))
    assert.equal(run.warnings.signature, 2)
    assert.equal(metrics(run).retries, 0)
  }
  for (const args of ['{}', {}, '{"path":"test"}']) {
    assert.equal(metrics(inspect(pair('function_call', args))).retries, 1)
  }
  for (const input of ['null', '{"path":', '*** Begin Patch']) {
    const run = inspect(pair('custom_tool_call', input))
    assert.equal(metrics(run).retries, 1)
    assert.deepEqual(run.warnings, {})
  }
})

test('a result preceding its own call cannot establish a retry, recovery or duration', () => {
  const rows = review['result-before-call']
  const run = inspect(rows)
  assert.equal(run.events[0].duration, null)
  assert.equal(metrics(run).retries, 0)
  assert.equal(metrics(run).recoveries, 0)
  assert.equal(check(rows, '--max-retries', 0).exitCode, 2)
  assert.equal(check(rows, '--max-retries', 0, true).exitCode, 2)
  assert.equal(check(rows, '--max-errors', 1).exitCode, 0)
})

test('flagged API errors are per transcript record even when the generated text and usage ID repeat', () => {
  const rows = review['empty-api-errors']
  const run = inspect(rows)
  assert.equal(run.usage.total, 1)
  assert.equal(metrics(run).errors, 2)
  assert.equal(check(rows, '--max-errors', 1).exitCode, 1)
  const duplicates = rows.map(r => ({ ...r, uuid: 'same' }))
  assert.equal(metrics(inspect(duplicates)).errors, 1)
})

test('explicit command and argument blocks cannot leak through command mirrors', () => {
  const hidden = { type: 'input_text', channel: 'analysis', text: 'HIDDEN_INPUT' }
  for (const marked of [
    event({ type: 'exec_command_begin', call_id: 'x', command: [hidden] }),
    item({ type: 'function_call', call_id: 'x', name: 'example', arguments: { content: [hidden] } }),
    item({ type: 'function_call', call_id: 'x', name: 'example', arguments: JSON.stringify([hidden]) }),
    item({ type: 'custom_tool_call', call_id: 'x', name: 'example', input: [hidden] }),
  ]) {
    const mirror = start('x', '{"cmd":"HIDDEN_INPUT"}')
    for (const calls of [[marked, mirror], [mirror, marked]]) {
      const run = inspect([...calls, end('x', 0)])
      assert.doesNotMatch(JSON.stringify(run), /HIDDEN_/)
      assert.ok(run.warnings.signature)
    }
  }
})

test('nested private result wrappers and unmarked duplicates do not expose text', () => {
  const wrapped = { type: 'output_text', text: 'HIDDEN_RESULT',
    content: [{ type: 'thinking', thinking: 'HIDDEN_RESULT' }] }
  const run = inspect([start('x'), item({ type: 'function_call_output', call_id: 'x', output: [wrapped] }),
    event({ type: 'exec_command_end', call_id: 'x', stderr: 'HIDDEN_RESULT', exit_code: 0 })])
  assert.doesNotMatch(JSON.stringify(run), /HIDDEN_/)
})

// Independent check for sparse counters. Enumerate the possible allocations of
// one or two tokens, then hide each combination of the five optional fields.
function observations(total) {
  const observations = new Map()
  function assign(remaining, buckets) {
    if (buckets.length < 4) {
      for (let n = 0; n <= remaining; n++) assign(remaining - n, [...buckets, n])
      return
    }
    const [read, write, fresh, reasoning] = buckets
    const components = {
      input_tokens: read + write + fresh, output_tokens: reasoning + remaining,
      cached_input_tokens: read, cache_write_input_tokens: write, reasoning_output_tokens: reasoning,
    }
    let variants = [{ total_tokens: total }]
    for (const [key, value] of Object.entries(components)) {
      variants = variants.concat(variants.map(variant => ({ ...variant, [key]: value })))
    }
    for (const row of variants) {
      const key = JSON.stringify(row)
      if (!observations.has(key)) observations.set(key, { row, options: [] })
      observations.get(key).options.push([...buckets, remaining])
    }
  }
  assign(total, [])
  return [...observations.values()]
}

test('sparse token validation agrees with every one-token and two-token allocation pair', () => {
  const smaller = observations(1), larger = observations(2)
  for (const last of smaller) {
    for (const snapshot of larger) {
      const possible = last.options.some(before => snapshot.options.some(after =>
        before.every((value, i) => value <= after[i])))
      const info = { total_token_usage: snapshot.row, last_token_usage: last.row }
      const run = inspect([event({ type: 'token_count', info })])
      assert.equal(!run.warnings.snapshot, possible, JSON.stringify(info))
    }
  }
})

const sparse = JSON.parse(readFileSync('tests/sparse-review.json', 'utf8'))
test('joint evidence from prior snapshots and overlapping last usage blocks impossible changes in CI', () => {
  for (const [name, limit] of [['reclassified-cache', 180], ['sparse-middle', 160], ['gap-last-nonreason', 20]]) {
    const rows = sparse[name]
    assert.equal(check(rows, '--max-tokens', limit).exitCode, 2, name)
    assert.equal(check(rows, '--max-tokens', limit, true).exitCode, 2, name)
    assert.ok(inspect(rows).warnings.snapshot)
    assert.equal(check(rows, '--max-calls', 0).exitCode, 0)
  }
})

test('unchanged totals and the exact feasible overlap boundary remain valid', () => {
  for (const [name, limit] of [['unchanged-cache', 180], ['sparse-control', 160], ['cache-sparse', 100]]) {
    const rows = sparse[name]
    assert.deepEqual(inspect(rows).warnings, {})
    assert.equal(check(rows, '--max-tokens', limit, true).exitCode, 0)
    assert.equal(check(rows, '--max-tokens', limit - 1).exitCode, 1)
  }
  const run = inspect(sparse['cache-sparse'])
  assert.deepEqual(run.usage, { input: null, output: 20, cacheRead: 75, cacheWrite: null, total: 100 })
  assert.deepEqual(run.samples[0].tokens, run.usage)
  const unknown = inspect([token({ total_tokens: 5 }), token({ total_tokens: 5 }), token({ total_tokens: 100 })])
  assert.deepEqual(unknown.warnings, {})
  assert.deepEqual(unknown.usage, { input: null, output: null, cacheRead: null, cacheWrite: null, total: 100 })
})

test('overlap checks distinguish one token at the boundary, including safe-integer limits', () => {
  for (const scale of [1, Math.floor(Number.MAX_SAFE_INTEGER / 160)]) {
    for (const key of ['cached_input_tokens', 'cache_write_input_tokens']) {
      for (const shift of [0, 1]) {
        const rows = [
          token({ total_tokens: 100 * scale, input_tokens: 80 * scale }),
          event({ type: 'token_count', info: {
            total_token_usage: { total_tokens: 110 * scale },
            last_token_usage: { total_tokens: 60 * scale, [key]: 0 },
          } }),
          token({ total_tokens: 160 * scale, input_tokens: 80 * scale, [key]: 50 * scale + shift }),
        ]
        assert.equal(Boolean(inspect(rows).warnings.snapshot), shift === 1, key + ' ' + scale + ' ' + shift)
      }
    }
  }
})

test('sparse sequences agree with independent enumeration of nondecreasing allocations and repeatable last usage', () => {
  const all = [0, 1, 2, 3, 4].map(n => observations(n).filter(x => Object.keys(x.row).length <= 3))
  let seed = 340410, accepted = 0, rejected = 0
  const pick = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed / 2 ** 32 * n)
  }
  const draw = n => all[n][pick(all[n].length)]
  const fits = (a, b) => a.every((v, i) => v <= b[i])
  for (let i = 0; i < 12500; i++) {
    let options = [[0, 0, 0, 0, 0]], total = 0
    const rows = []
    for (let j = 0; j < 3; j++) {
      total = Math.min(4, Math.max(1, total + pick(3)))
      const now = draw(total)
      const last = pick(2) ? draw(pick(total + 1)) : null
      options = now.options.filter(a => options.some(b => fits(b, a)) && (!last || last.options.some(b => fits(b, a))))
      rows.push(event({ type: 'token_count', info: { total_token_usage: now.row, last_token_usage: last?.row } }, j))
      if (!options.length) break
    }
    if (options.length) accepted++
    else rejected++
    assert.equal(!inspect(rows).warnings.snapshot, !!options.length, lines(rows))
  }
  assert.ok(accepted > 100 && rejected > 100, JSON.stringify({ accepted, rejected }))
})

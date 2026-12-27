import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { parse, safeReport, serializeReport, diff } from '../dist/core/index.js'

const dir = mkdtempSync(join(tmpdir(), 'turnsieve-'))
after(() => rmSync(dir, { recursive: true }))
const secret = 'SENTINEL_S3cr3t'
const filename = join(dir, secret + '.jsonl')
const raw = [
  { type: 'session_meta', timestamp: 1000, payload: { id: secret, cwd: '/Users/' + secret, model: secret } },
  { type: 'response_item', timestamp: 1100, payload: { type: 'message', role: 'user', content: secret } },
  { type: 'response_item', timestamp: 1300, payload: { type: 'function_call', call_id: secret, name: secret,
    arguments: JSON.stringify({ token: secret, command: '<script>alert(1)</script>' }) } },
  { type: 'response_item', timestamp: 1400, payload: { type: 'function_call_output', call_id: secret,
    output: 'Exit code: 1\nOutput:\n' + secret } },
  { type: 'event_msg', timestamp: 1500, payload: { type: 'token_count', info: { total_token_usage: {
    input_tokens: 20, output_tokens: 10, cached_input_tokens: 0, total_tokens: 30, [secret]: secret } } } },
].map(x => JSON.stringify(x)).join('\n')
writeFileSync(filename, raw)
const exact = {
  version: 1, totals: { elapsedMs: 500, toolMs: 100, totalTokens: 30, inputTokens: 20, outputTokens: 10,
    cacheReadTokens: 0, cacheWriteTokens: null, calls: 1, openCalls: 0, unknownOutcomes: 0, errors: 1,
    retries: 0, recoveries: 0, loopSignals: 0, messages: 1, skippedRecords: 0, warnings: 0 },
}
function cli(...args) {
  const out = spawnSync(process.execPath, ['dist/cli.js', ...args], { encoding: 'utf8' })
  assert.doesNotMatch(out.stdout + out.stderr, /SENTINEL|Users|script|token:|alert|\.jsonl/)
  return out
}
test('exact safe document is an independent allowlist even with hostile unknown properties', () => {
  const run = parse(raw)
  assert.match(JSON.stringify(run), /SENTINEL/)
  run[secret] = secret
  run.usage[secret] = secret
  run.toJSON = () => secret
  assert.deepEqual(safeReport(run), exact)
  assert.equal(serializeReport(run), JSON.stringify(exact, null, 2) + '\n')
  assert.doesNotMatch(JSON.stringify(diff(run, run)), /SENTINEL/)
  run.usage.total = secret
  assert.equal(safeReport(run).totals.totalTokens, null)
})
test('CLI summary matches browser serializer byte for byte and all output routes are safe', () => {
  assert.equal(cli('summary', filename, '--json').stdout, serializeReport(parse(raw)))
  assert.equal(cli('summary', filename).status, 0)
  assert.equal(cli('diff', filename, filename).status, 0)
  assert.deepEqual(JSON.parse(cli('diff', filename, filename, '--json').stdout), diff(parse(raw), parse(raw)))
  const invalid = cli('summary', filename + secret, '--json')
  assert.equal(invalid.status, 2)
  assert.equal(JSON.parse(invalid.stdout).exitCode, 2)
})
test('budget comparisons have inclusive limits and structured machine exits', () => {
  const ok = cli('check', filename, '--max-tokens', '30', '--max-errors', '1', '--max-duration-ms', '500', '--json')
  assert.equal(ok.status, 0)
  assert.equal(JSON.parse(ok.stdout).checks.length, 3)
  const over = cli('check', filename, '--max-calls', '0', '--json')
  assert.equal(over.status, 1)
  assert.deepEqual(JSON.parse(over.stdout).checks, [{ metric: 'calls', actual: 1, limit: 0, status: 'over' }])
  for (const args of [[], ['--max-calls', '-1'], ['--max-calls', '1.5'], ['--max-errors', '2', '--max-errors', '2']]) {
    assert.equal(cli('check', filename, ...args).status, 2)
  }
})
test('missing data, partial data and skipped lines cannot silently pass CI', () => {
  const path = join(dir, 'partial')
  writeFileSync(path, raw.slice(0, raw.lastIndexOf('\n')))
  const out = cli('check', path, '--max-tokens', '300', '--json')
  assert.equal(out.status, 2)
  assert.equal(JSON.parse(out.stdout).checks[0].status, 'unknown')
  writeFileSync(path, raw + '\n' + secret)
  assert.equal(cli('check', path, '--max-calls', '3').status, 2)
  assert.equal(cli('summary', path, '--strict').status, 2)
})
test('published JSON schema and exact field set cannot drift apart', () => {
  const schema = JSON.parse(readFileSync('docs/report.v1.schema.json', 'utf8'))
  const totals = schema.properties.totals
  assert.deepEqual(Object.keys(schema.properties), Object.keys(exact))
  assert.deepEqual(totals.required, Object.keys(exact.totals))
  assert.deepEqual(Object.keys(totals.properties), totals.required)
  assert.equal(totals.additionalProperties, false)
  assert.equal(schema.additionalProperties, false)
})

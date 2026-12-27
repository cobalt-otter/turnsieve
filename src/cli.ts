#!/usr/bin/env node
import { openSync, fstatSync, closeSync, readSync, constants } from 'node:fs'
import { InputError, limits, parse, diff, safeReport, publicFields } from './core/index.js'
import type { Metric, Run, Count } from './core/index.js'

const help = `TurnSieve 0.1.0 · inspect exported coding runs locally

  turnsieve summary FILE [--json] [--strict]
  turnsieve diff BEFORE AFTER [--json] [--strict]
  turnsieve check FILE [--max-tokens N] [--max-duration-ms N]
                  [--max-calls N] [--max-errors N] [--max-retries N]
                  [--json] [--strict]

Use a regular Codex rollout or Claude Code JSONL file, up to 32 MiB.
Limits are inclusive. Check requires a limit or --strict (reject any warning).
Exit 0 success, 1 budget exceeded, 2 invalid input or insufficient data.
All output excludes transcript text, file names, model names and identifiers.
`

const options = new Map<string, Metric>([
  ['--max-tokens', 'totalTokens'], ['--max-duration-ms', 'elapsedMs'],
  ['--max-calls', 'calls'], ['--max-errors', 'errors'], ['--max-retries', 'retries'],
])

function load(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    const { size } = stat
    if (!stat.isFile()) throw new InputError('Expected a regular file.')
    if (size > limits.bytes) throw new InputError('File exceeds 32 MiB.')
    const bytes = Buffer.alloc(size + 1)
    let offset = 0
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!n) break
      offset += n
    }
    if (offset !== size) throw new InputError('File changed during read.')
    return parse(bytes.subarray(0, size))
  } finally { closeSync(fd) }
}

function reliable(run: Run, metric: Metric) {
  const w = run.warnings
  if (w.malformed || w.unsupported || w.ancestry) return false
  if (metric === 'totalTokens') return !w.partial && !w.snapshot
  if (metric === 'elapsedMs') return !w.untimed && !w.reversed && run.start !== run.end
  if (metric === 'errors' || metric === 'retries') {
    if (w.orphan || w.open || w.unknown || w.conflict) return false
    return metric !== 'retries' || (!w.signature && !w.clipped && !w.order)
  }
  return !w.orphan
}

const format = (n: Count, plus = false) => n === null ? 'n/a' : (plus && n > 0 ? '+' : '') + n
function table(title: string, lines: string[]) {
  console.log([title, ...lines].join('\n'))
}

function main(args: string[], json: boolean) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) { console.log(help); return 0 }
  if (args.length === 1 && args[0] === '--version') { console.log('0.1.0'); return 0 }
  const [cmd, ...rest] = args
  const paths: string[] = []
  const budgets = new Map<Metric, number>()
  const strict = rest.includes('--strict')
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (arg === '--json' || arg === '--strict') continue
    if (!arg.startsWith('-')) { paths.push(arg); continue }
    const metric = options.get(arg)
    if (cmd !== 'check' || !metric || budgets.has(metric)) throw new InputError('Invalid option. See --help.')
    const raw = rest[++i]
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new InputError('Expected a nonnegative integer limit.')
    budgets.set(metric, Number(raw))
  }
  if (!['summary', 'diff', 'check'].includes(cmd) || paths.length !== (cmd === 'diff' ? 2 : 1)
    || (cmd === 'check' && !budgets.size && !strict)) throw new InputError('Invalid arguments. See --help.')
  const run = load(paths[0])
  const report = safeReport(run)
  if (strict && report.totals.warnings) throw new InputError('Warnings found in strict mode.')
  if (cmd === 'diff') {
    const pair = diff(run, load(paths[1]))
    if (strict && pair.after.warnings) throw new InputError('Warnings found in strict mode.')
    if (json) console.log(JSON.stringify(pair, null, 2))
    else table('Metric                     Before            After           Change',
      publicFields.map(k => k.padEnd(16) + [format(pair.before[k]), format(pair.after[k]), format(pair.change[k], true)]
        .map(s => s.padStart(17)).join('')))
  } else if (cmd === 'check') {
    const checks = [...budgets].map(([metric, limit]) => {
      const actual = report.totals[metric]
      const status = actual === null || !reliable(run, metric) ? 'unknown' : actual > limit ? 'over' : 'pass'
      return { metric, actual, limit, status }
    })
    const code = checks.some(c => c.status === 'unknown') ? 2 : checks.some(c => c.status === 'over') ? 1 : 0
    if (json) console.log(JSON.stringify({ ...report, checks, exitCode: code }, null, 2))
    else table(code === 2 ? 'Insufficient data' : code === 1 ? 'Budget exceeded' : 'Passed',
      checks.map(c => `${c.metric}   ${format(c.actual)} / ${c.limit}   ${c.status}`))
    return code
  } else if (json) console.log(JSON.stringify(report, null, 2))
  else table('TurnSieve  ·  run summary', publicFields.map(k => k.padEnd(22) + format(report.totals[k])))
  return 0
}

const args = process.argv.slice(2)
const json = args.includes('--json')
try {
  process.exitCode = main(args, json)
} catch (error) {
  const reason = error instanceof InputError ? error.message : 'Could not read this input.'
  if (json) console.log(JSON.stringify({ version: 1, exitCode: 2, error: reason }))
  else console.error('TurnSieve  ·  ' + reason)
  process.exitCode = 2
}

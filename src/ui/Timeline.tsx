import { useMemo, useState } from 'react'
import { Activity, AlertCircle, Boxes, ChartNoAxesColumn, Clock3, RotateCcw, SquareTerminal } from 'lucide-react'
import { elapsed, isCall, isFailure, metrics } from '../core/index.js'
import type { Category, Run } from '../core/index.js'
import { clock, duration, name, number, pct } from './format'

const lanes: Category[] = ['Shell', 'Read', 'Search', 'Edit', 'Other']
const bins = 72
const clamp = (n: number, max: number) => Math.min(max, Math.max(0, n))
type Bin = {
  fresh: number, cached: number, output: number, total: number,
  measured: boolean, missingCache: boolean, errors: number[], events: number[],
}

function tokenLabel(bin: Bin) {
  if (!bin.measured) return 'No token measurement'
  const cache = bin.missingCache
    ? bin.cached ? 'at least ' + number(bin.cached) + ' cached' : 'cache unknown'
    : number(bin.cached) + ' cached'
  return number(bin.total) + ' tokens · ' + cache
}

function series(run: Run) {
  const span = elapsed(run.start, run.end)
  const ratio = (at: number | null, line: number) => span && at !== null ?
    clamp((at - run.start!) / span, 1) : (line - 1) / Math.max(1, run.lines - 1)
  const bucket = (x: number) => clamp(Math.floor(x * bins), bins - 1)
  const columns: Bin[] = Array.from({ length: bins }, () => ({
    fresh: 0, cached: 0, output: 0, total: 0, measured: false, missingCache: false, errors: [], events: [],
  }))
  let incomplete = false
  let peak = 0
  for (const sample of run.samples) {
    if (span && sample.at === null) continue
    const bin = columns[bucket(ratio(sample.at, sample.line))]
    const { input, output, cacheRead, total } = sample.tokens
    if (total === null) continue
    const generated = Math.min(output ?? 0, total)
    const cached = Math.min(cacheRead ?? 0, input ?? total, total - generated)
    bin.measured = true
    bin.missingCache ||= cacheRead === null
    incomplete ||= output === null || cacheRead === null
    bin.total += total
    bin.fresh += total - cached - generated
    bin.cached += cached
    bin.output += generated
    peak = Math.max(peak, bin.total)
  }
  const points: { x: number, i: number }[] = []
  const bars: { x: number, w: number, lane: number, i: number }[] = []
  const occupied = new Set<number>()
  run.events.forEach((e, i) => {
    if (span && e.at === null) return
    const x = ratio(e.at, e.line)
    points.push({ x, i })
    const column = columns[bucket(x)]
    column.events.push(i)
    if (isFailure(e)) column.errors.push(i)
    if (isCall(e)) {
      const lane = lanes.indexOf(e.category)
      const w = Math.max(0, ratio(e.end ?? e.at, e.resultLine ?? e.line) - x)
      // Bound DOM work for dense traces. Keep longer intervals and one short mark per pixel group.
      const cell = lane * 1000 + Math.round(800 * x)
      if (!occupied.has(cell) || (w > 0.005 && bars.length < 4500)) {
        occupied.add(cell)
        bars.push({ x, w, lane, i })
      }
    }
  })
  points.sort((a, b) => a.x - b.x)
  function nearest(x: number) {
    let lo = 0, hi = points.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (points[mid].x < x) lo = mid + 1
      else hi = mid
    }
    if (lo && (lo === points.length || x - points[lo - 1].x < points[lo].x - x)) lo--
    return points[lo]?.i
  }
  return { columns, span, ratio, peak, bars, bucket, nearest, incomplete }
}

type Props = { run: Run, selected: number, onSelect: (i: number) => void }
export function Timeline({ run, selected, onSelect }: Props) {
  const data = useMemo(() => series(run), [run])
  const totals = useMemo(() => metrics(run), [run])
  const [tools, setTools] = useState(!data.peak)
  const [hover, setHover] = useState<number>()
  const [hoverCall, setHoverCall] = useState<number>()
  const event = run.events[selected]
  const { span, columns, peak } = data
  const pos = event && (!span || event.at !== null) ? data.ratio(event.at, event.line) : undefined
  const tick = (x: number) => span ? span < 10000 ? duration(Math.round(x * span)) : clock(Math.round(x * span))
    : 'L' + (1 + Math.round(x * (run.lines - 1)))
  const col = hover !== undefined ? columns[data.bucket(hover)] : undefined
  const focus = hover === undefined ? undefined : hoverCall ?? data.nearest(hover)
  const stats = [
    { label: 'Duration', icon: Clock3, value: duration(totals.elapsedMs), info: duration(totals.toolMs) + ' in tools' },
    { label: 'Total tokens', icon: Boxes, value: number(totals.totalTokens), info: totals.inputTokens === null
      ? number(totals.cacheReadTokens) + ' cache reads' : pct(totals.cacheReadTokens, totals.inputTokens) + ' cache read' },
    { label: 'Tool calls', icon: SquareTerminal, value: number(totals.calls), info: new Set(run.events.filter(isCall).map(e => e.tool)).size + ' distinct tools' },
    { label: 'Retries', icon: RotateCcw, value: number(totals.retries), info: totals.loopSignals + (totals.loopSignals === 1 ? ' loop signal' : ' loop signals') },
    { label: 'Errors', icon: AlertCircle, value: number(totals.errors), info: totals.recoveries + ' recovered' },
  ]
  return <section className="panel overview" aria-label="Run overview">
    <div className="metrics">{stats.map(({ label, icon: Icon, value, info }) => <div key={label}>
      <span><Icon size={15} />{label}</span><strong>{value}</strong><small>{info}</small>
    </div>)}</div>
    <div className="timeline">
      <header>
        <h2><Activity size={17} />Run timeline</h2>
        <div className="legend">
          {tools ? lanes.map(l => <span key={l}><i data-tone={l} />{l}</span>) : <>
            <span><i className="cached" />Cache read</span><span><i className="fresh" />{data.incomplete ? 'Other tokens' : 'Other input'}</span>
            <span><i className="output" />Output</span>
          </>}
          <span><i className="diamond" />Error</span>
        </div>
        <div className="segmented">
          <button aria-pressed={!tools} onClick={() => setTools(false)}><ChartNoAxesColumn size={14} />Tokens</button>
          <button aria-pressed={tools} onClick={() => setTools(true)}><SquareTerminal size={14} />Tools</button>
        </div>
      </header>
      <div className="plot-frame">
        <div className="plot" role="slider" aria-label="Explore events on timeline"
          aria-valuemin={1} aria-valuemax={Math.max(run.events.length, 1)} aria-valuenow={selected + 1}
          aria-valuetext={event ? name(event) + ' · line ' + event.line : 'No events'}
          tabIndex={0}
          onPointerMove={e => {
            const box = e.currentTarget.getBoundingClientRect()
            setHover(clamp((e.clientX - box.left) / box.width, 1))
            const id = (e.target as HTMLElement).dataset.call
            setHoverCall(id === undefined ? undefined : Number(id))
          }}
          onPointerLeave={() => setHover(undefined)}
          onClick={e => {
            const box = e.currentTarget.getBoundingClientRect()
            const id = (e.target as HTMLElement).dataset.call
            const i = id === undefined ? data.nearest((e.clientX - box.left) / box.width) : Number(id)
            if (i !== undefined) onSelect(i)
          }}
          onKeyDown={e => {
            const next = ({ ArrowRight: selected + 1, ArrowLeft: selected - 1, ArrowUp: selected + 1,
              ArrowDown: selected - 1, Home: 0, End: run.events.length - 1 } as Record<string, number>)[e.key]
            if (next !== undefined && run.events.length) { e.preventDefault(); onSelect(clamp(next, run.events.length - 1)) }
          }}>
          {Array.from({ length: 9 }, (_, i) => <span className="tick" key={i} style={{ left: i * 12.5 + '%' }}><b>{tick(i / 8)}</b></span>)}
          {tools ? <>
            {lanes.map((l, i) => <div className="lane" key={l} style={{ top: i * 20 + '%' }} />)}
            {data.bars.map(({ x, w, lane, i }, j) => <i key={j} data-call={i} className="span"
              data-tone={lanes[lane]} style={{ left: x * 100 + '%', width: w * 100 + '%', top: lane * 20 + 4 + '%' }}
              />)}
            {!data.bars.length && <p className="plot-empty">No tool spans to display</p>}
          </> : peak ? <div className="histogram">
            {columns.map((bin, i) => <div key={i} className="bar" style={{ height: bin.total * 100 / peak + '%' }}>
              <i className="output" style={{ flex: bin.output }} />
              <i className="fresh" style={{ flex: bin.fresh }} />
              <i className="cached" style={{ flex: bin.cached }} />
            </div>)}
          </div> : <p className="plot-empty">No timed token measurements</p>}
          {pos !== undefined && <div className="cursor" style={{ left: pos * 100 + '%' }} />}
          {hover !== undefined && <div className="guide" style={{ left: hover * 100 + '%' }} />}
        </div>
        {columns.map((b, i) => b.errors.length > 0 && <button key={i} className="pin"
          style={{ left: (i + 0.5) * 100 / bins + '%' }}
          onClick={() => onSelect(b.errors[(b.errors.indexOf(selected) + 1) % b.errors.length])}
          title={'Inspect error · ' + tick((i + 0.5) / bins)} aria-label={'Jump to error near ' + tick((i + 0.5) / bins)}><i /></button>)}
        {col && hover !== undefined && <div className="tooltip" style={{ left: clamp(hover * 100, 100) + '%',
          transform: hover > 0.53 ? 'translateX(-104%)' : 'translateX(4%)' }}>
          <b>{tick(data.bucket(hover) / bins)} – {tick((data.bucket(hover) + 1) / bins)}</b>
          {!tools && <span>{tokenLabel(col)}</span>}
          <span>{col.events.length} events · {col.errors.length} errors</span>
          {focus !== undefined && <small>Jump to #{focus + 1} · {name(run.events[focus])}</small>}
        </div>}
      </div>
    </div>
  </section>
}

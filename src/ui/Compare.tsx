import { ArrowLeftRight, ArrowUpRight } from 'lucide-react'
import { useMemo } from 'react'
import { diff, publicFields } from '../core/index.js'
import type { Count, Metric } from '../core/index.js'
import { RunPicker, SourceIcon } from './common'
import { duration, number, provider, totalsLabel } from './format'
import type { Recording } from './format'

function format(key: Metric, value: Count, delta = false) {
  if (value === null) return '—'
  const abs = Math.abs(value)
  const text = key.endsWith('Ms') ? duration(abs) : number(abs)
  return (value < 0 ? '−' : value && delta ? '+' : '') + text
}

export function Compare({ runs, a, b, setPair, open }: {
  runs: Recording[], a: number, b: number, setPair: (a: number, b: number) => void, open: (index: number) => void
}) {
  const pair = useMemo(() => diff(runs[a].run, runs[b].run), [runs, a, b])
  return <section className="compare">
    <div className="title"><h1>Compare runs</h1>
      <button className="btn" onClick={() => setPair(b, a)}><ArrowLeftRight />Swap runs</button></div>
    <div className="duo">{[a, b].map((idx, i) => {
      const { run, demo } = runs[idx]
      return <section className="panel compare-run" key={i}>
        <header><span>{i === 0 ? 'A' : 'B'}</span><RunPicker runs={runs} index={idx} label={i ? 'Run B' : 'Run A'}
          onPick={j => i ? setPair(a, j) : setPair(j, b)} />
          <button className="icon ml-auto" aria-label={'Explore run ' + (i ? 'B' : 'A')} onClick={() => open(idx)}><ArrowUpRight /></button>
        </header>
        <div className="meta"><span><SourceIcon run={run} />{provider(run)}</span>
          {run.model && <b dir="auto">{run.model}</b>}{demo && <em>Demo</em>}</div>
      </section>
    })}</div>
    {a === b && <p className="orange">These selections are the same run.</p>}
    <div className="panel comparison">
      <header><h2>Run metrics</h2><span>A</span><span>B</span><span>Change · B − A</span></header>
      {publicFields.map(key => {
        const x = pair.before[key], y = pair.after[key], d = pair.change[key]
        const peak = Math.max(x ?? 0, y ?? 0, 1)
        return <div key={key}>
          <span>{totalsLabel[key]}</span>
          {[x, y].map((v, i) => <span key={i}>{format(key, v)}
            {v !== null && <i style={{ width: 100 * v / peak + '%' }} />}</span>)}
          <span className={d ? d > 0 ? 'orange' : 'teal' : ''}>{format(key, d, true)}</span>
        </div>
      })}
    </div>
    <p className="fine">A dash means unavailable. Counts follow each provider’s usage conventions. Check warnings in Insights before comparing.</p>
  </section>
}

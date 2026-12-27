import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowRight, ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, CircleCheck,
  CircleDashed, Clock3, CornerDownRight, ListTree, PanelRight, RotateCcw, Search, Sparkles, X } from 'lucide-react'
import type { Call, Run, TraceEvent } from '../core/index.js'
import { isCall, isFailure, metrics } from '../core/index.js'
import { brief, duration, name, number, offset, stamp, stateText, tone } from './format'
import { EventIcon, Warnings } from './common'
import { Timeline } from './Timeline'

const filters = {
  All: () => true,
  Tools: isCall,
  Messages: (e: TraceEvent) => e.kind === 'user' || e.kind === 'assistant',
  Errors: isFailure,
  Retries: (e: TraceEvent) => isCall(e) && e.retryOf !== undefined,
  Loops: (e: TraceEvent) => isCall(e) && !!e.loop,
  Incomplete: (e: TraceEvent) => e.kind === 'orphan' || (isCall(e) && ['open', 'unknown'].includes(e.state)),
}
type Filter = keyof typeof filters
type Jump = (index: number) => void
const pageSize = 100

function Status({ event }: { event: Call }) {
  const Icon = event.state === 'ok' ? CircleCheck : event.state === 'error' ? AlertCircle : CircleDashed
  return <span className={'state ' + event.state} title={stateText[event.state]}>
    <Icon size={14} /><span>{stateText[event.state]}</span>
  </span>
}

function Related({ run, index, go, label }: { run: Run, index: number, go: Jump, label: string }) {
  return <button className="related" onClick={() => go(index)}>
    <CornerDownRight size={14} /><span>{label}</span><b>#{index + 1} · {offset(run, run.events[index])}</b><ArrowRight size={14} />
  </button>
}

function Details({ index, run, go }: { index: number, run: Run, go: Jump }) {
  const e = run.events[index]
  if (!e) return <p className="empty">No visible events. See Insights for usage.</p>
  const tool = isCall(e)
  const recovery = tool ? e.recoveredBy : undefined
  const retry = recovery ?? run.events.findIndex(r => isCall(r) && r.retryOf === index)
  const sample = run.samples.find(s => s.line === e.line)
  let input = e.text
  if (tool && input.startsWith('{') && input.length < 8000) {
    try {
      const args = JSON.parse(input)
      const pretty = JSON.stringify(args, null, 2)
      if (pretty.length < 32000) input = pretty
    } catch { /* Keep the original text. */ }
  }
  return <>
    <div className="detail-title">
      <EventIcon event={e} /><h3 dir="auto">{name(e)}</h3>{tool && <Status event={e} />}
      <span className="ml-auto">#{index + 1}</span>
    </div>
    <div className="metadata">
      <span title={stamp(e.at)}><Clock3 size={13} />{offset(run, e)}</span>
      {tool && <span>{duration(e.duration)}</span>}
      <span>Line {e.line}{tool && e.resultLine && ' → ' + e.resultLine}</span>
    </div>
    {tool && e.retryOf !== undefined && <Related run={run} index={e.retryOf} go={go} label="Retry of failed call" />}
    {retry >= 0 && <Related run={run} index={retry} go={go}
      label={recovery !== undefined ? 'Recovered on retry' : 'Retried here'} />}
    {tool && e.loop && e.loop.map(i => <Related key={i} run={run} index={i} go={go} label="Matching call" />)}
    <h4>{tool ? 'Tool input' : e.kind === 'orphan' ? 'Unmatched result' : 'Message'}</h4>
    <pre dir="auto">{input || 'No visible text'}</pre>
    {tool && <><h4>Tool result</h4><pre className={e.state === 'error' ? 'failed' : ''} dir="auto">
      {e.result === undefined ? 'No result recorded' : e.result || 'No visible text'}</pre></>}
    {sample && <p className="fine">Usage on this record · {number(sample.tokens.total)} tokens</p>}
    <p className="fine">{stamp(e.at)}</p>
  </>
}

function Insights({ run, go }: { run: Run, go: Jump }) {
  const groups = new Map<string, { n: number, total: number, timed: number, max: number, index: number }>()
  const signals: { i: number, text: string }[] = []
  run.events.forEach((e, i) => {
    if (isCall(e)) {
      const g = groups.get(e.tool) ?? { n: 0, total: 0, timed: 0, max: -1, index: i }
      g.n++
      if (e.duration !== null) {
        g.total += e.duration
        g.timed++
        if (e.duration > g.max) { g.max = e.duration; g.index = i }
      }
      groups.set(e.tool, g)
      if (e.loop) signals.push({ i, text: 'Possible loop · 3 matching calls' })
      if (e.retryOf !== undefined) signals.push({ i, text: e.state === 'ok' ? 'Recovered on retry' : 'Retried after failure' })
    }
    if (isFailure(e)) signals.push({ i, text: 'Error · ' + name(e) })
  })
  const ordered = [...groups.entries()].sort((a, b) => b[1].total - a[1].total)
  const top = run.samples.filter(s => s.tokens.total !== null).sort((a, b) => b.tokens.total! - a.tokens.total!)[0]
  let nearest = top && run.events.findIndex(e => e.line >= top.line)
  if (nearest === -1) nearest = run.events.length - 1
  return <>
    <Warnings run={run} />
    <h3>Token breakdown</h3>
    <dl className="usage">{([
      ['Input', run.usage.input], ['Cache reads within input', run.usage.cacheRead],
      ['Cache writes within input', run.usage.cacheWrite], ['Output', run.usage.output],
    ] as const).map(([key, n]) => <div key={key}><dt>{key}</dt><dd>{number(n)}</dd></div>)}</dl>
    <p className="fine">Accounting · {run.basis} · {number(run.samples.length)} measurements</p>
    {top && nearest >= 0 && run.events.length > 0 && <Related run={run} index={nearest} go={go}
      label={'Peak ' + number(top.tokens.total) + ' tokens at L' + top.line + ' · nearby'} />}
    {!!ordered.length && <>
      <h3>Time by tool</h3><p className="fine">Summed spans can overlap. Select a tool for its longest call.</p>
      {ordered.slice(0, 20).map(([key, g]) =>
        <button className="tool-group" key={key} onClick={() => go(g.index)}>
          <span>{key}</span><small>×{g.n}</small>
          <i style={{ width: 100 * g.total / (ordered[0][1].total || 1) + '%' }} />
          <b>{g.timed ? duration(g.total) : '—'}</b><ArrowUpRight size={13} />
        </button>)}
    </>}
    <h3>Retry and error evidence</h3>
    {!signals.length && <p className="fine">No matching signals.</p>}
    {signals.slice(0, 50).map((s, j) => <Related key={j} run={run} go={go} index={s.i} label={s.text} />)}
    {(signals.length > 50 || ordered.length > 20) && <p className="fine">Showing the first 50 signals and 20 tools. Filter Events for more.</p>}
  </>
}

export function Explorer({ run }: { run: Run }) {
  const totals = useMemo(() => metrics(run), [run])
  const [selected, setSelected] = useState(() => Math.max(0, run.events.findIndex(isFailure)))
  const [tab, setTab] = useState<'inspect' | 'insights'>(run.events.length ? 'inspect' : 'insights')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('All')
  const [page, setPage] = useState(Math.floor(selected / pageSize))
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const detail = useRef<HTMLDivElement>(null)
  const inspector = useRef<HTMLElement>(null)
  const [anchor, setAnchor] = useState(0)
  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    return run.events.flatMap((e, i) => filters[filter](e) && (!q || name(e).toLowerCase().includes(q) ||
      e.text.toLowerCase().includes(q) || (isCall(e) && e.result?.toLowerCase().includes(q))) ? [i] : [])
  }, [filter, query, run])
  function select(i: number, reveal = false) {
    setSelected(i)
    setTab('inspect')
    const row = results.indexOf(i)
    if (row === -1) { setQuery(''); setFilter('All') }
    setPage(Math.floor((row === -1 ? i : row) / pageSize))
    setAnchor(v => v + 1)
    if (reveal && window.matchMedia('(max-width: 840px)').matches) {
      inspector.current?.scrollIntoView({ block: 'start' })
    }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey ||
        e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
      if (e.key === '/') { e.preventDefault(); search.current?.focus() }
      if ((e.key === 'j' || e.key === 'k') && results.length) {
        const row = results.indexOf(selected)
        select(results[Math.max(0, Math.min(results.length - 1, row + (e.key === 'j' ? 1 : -1)))])
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  useEffect(() => {
    const container = list.current
    const row = container?.querySelector<HTMLElement>('[aria-current="true"]')
    if (container && row && (row.offsetTop < container.scrollTop ||
      row.offsetTop + row.clientHeight > container.scrollTop + container.clientHeight)) {
      container.scrollTop = row.offsetTop - container.clientHeight / 3
    }
  }, [anchor])
  useEffect(() => { if (detail.current) detail.current.scrollTop = 0 }, [anchor, tab])
  function reset() { setPage(0); if (list.current) list.current.scrollTop = 0 }
  const pages = Math.ceil(results.length / pageSize)
  const labels = Object.keys(filters) as Filter[]
  const index = results.indexOf(selected)
  return <>
    <Timeline run={run} selected={selected} onSelect={i => select(i)} />
    <div className="workspace">
      <section className="panel events" aria-label="Event log">
        <header><h2><ListTree size={17} />Events <b className="count">{number(results.length)}</b></h2>
          <div className="search">
            <Search size={15} /><input ref={search} aria-label="Search messages, tools and results" value={query} placeholder="Search events"
              spellCheck={false} autoComplete="off" maxLength={250} onChange={e => { setQuery(e.target.value); reset() }}
              onKeyDown={e => {
                if (e.key === 'Escape') { setQuery(''); reset(); search.current?.blur() }
                if (e.key === 'Enter' && results.length) select(results[(index + 1) % results.length])
              }} />
            {query ? <button className="icon" aria-label="Clear search" onClick={() => { setQuery(''); reset() }}><X /></button> : <kbd>/</kbd>}
          </div>
          <label className="filter">{filter === 'All' ? 'All events' : filter}<ChevronDown size={14} />
            <select aria-label="Filter events" value={filter} onChange={e => { setFilter(e.target.value as Filter); reset() }}>
              {labels.map(f => <option key={f} value={f}>{f === 'All' ? 'All events' : f}</option>)}
            </select>
          </label>
        </header>
        <div className="list-head event-grid"><span>Time</span><span>Event</span><span>Summary</span><span>Status</span><span>Duration</span></div>
        <div className="rows" ref={list}>
          {results.slice(page * pageSize, (page + 1) * pageSize).map(i => {
            const e = run.events[i]
            return <button key={i} className="event-grid row" data-tone={tone(e)} aria-current={selected === i}
              onClick={() => select(i, true)}>
              <span className="mono">{offset(run, e)}</span>
              <span className="event-name"><EventIcon event={e} /><span dir="auto">{name(e)}</span></span>
              <span className={'summary ' + (isCall(e) ? 'code' : '')} dir="auto">{brief(e) || 'No visible text'}</span>
              <span className="status-cell">{isCall(e) ? <>
                <Status event={e} />{e.retryOf !== undefined && <RotateCcw size={12} className="orange" aria-label="Retry" />}
              </> : isFailure(e) ? <AlertCircle className="red" size={14} /> : '—'}</span>
              <span className="mono">{isCall(e) ? duration(e.duration) : '—'}</span>
            </button>
          })}
          {!results.length && <div className="empty">No matching events
            <button className="btn" onClick={() => { setQuery(''); setFilter('All'); reset() }}>Clear filters</button></div>}
        </div>
        {pages > 1 && <div className="pager">
          <button className="icon" aria-label="Previous page" disabled={!page} onClick={() => { reset(); setPage(page - 1) }}><ChevronLeft /></button>
          Page {page + 1} of {pages}
          <button className="icon" aria-label="Next page" disabled={page + 1 === pages} onClick={() => { reset(); setPage(page + 1) }}><ChevronRight /></button>
        </div>}
      </section>
      <aside className="panel inspector" ref={inspector} aria-label="Event details and insights">
        <header>
          <button aria-pressed={tab === 'inspect'} onClick={() => setTab('inspect')}><PanelRight size={16} />Inspector</button>
          <button aria-pressed={tab === 'insights'} onClick={() => setTab('insights')}><Sparkles size={16} />Insights
            {!!totals.warnings && <b className="count">{totals.warnings}</b>}</button>
          <div className="ml-auto">
            <button className="icon" disabled={index < 1} aria-label="Previous event" onClick={() => select(results[index - 1])}><ChevronLeft /></button>
            <button className="icon" disabled={index + 1 >= results.length} aria-label="Next event" onClick={() => select(results[index + 1])}><ChevronRight /></button>
          </div>
        </header>
        <div className="details" ref={detail} tabIndex={0}>
          {tab === 'inspect' ? <Details run={run} index={selected} go={select} /> : <Insights run={run} go={select} />}
          <button className="btn back" onClick={() => list.current?.parentElement?.scrollIntoView()}>Back to events</button>
        </div>
      </aside>
    </div>
  </>
}

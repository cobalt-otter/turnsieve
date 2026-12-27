import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { AlertTriangle, Bot, Braces, ChevronDown, CircleAlert, FileText, MessageSquare, PencilLine,
  ScanSearch, Terminal, UserRound, X } from 'lucide-react'
import { diagnostics, isCall } from '../core/index.js'
import type { Run, TraceEvent, Warning } from '../core/index.js'
import { name, provider, tone } from './format'
import type { Recording } from './format'

export function RunPicker({ runs, index, onPick, label, title }: {
  runs: Recording[], index: number, onPick: (i: number) => void, label: string, title?: boolean
}) {
  return <label className={'picker ' + (title ? 'large' : '')}>
    <span dir="auto">{runs[index].title}</span><ChevronDown size={title ? 21 : 16} />
    <select aria-label={label} value={index} onChange={e => onPick(Number(e.target.value))}>
      {runs.map((r, i) => <option key={i} value={i}>{i + 1} · {r.title} ({provider(r.run)}{r.demo ? ' demo' : ''})</option>)}
    </select>
  </label>
}

export function SourceIcon({ run }: { run: Run }) {
  return run.source === 'codex' ? <Terminal size={16} className="teal" /> :
    <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
      {Array.from({ length: 12 }, (_, i) => <path key={i} d="M10 1v9" stroke="#ec9068"
        strokeWidth="2.2" transform={'rotate(' + i * 30 + ' 10 10)'} />)}
    </svg>
}

export function EventIcon({ event }: { event: TraceEvent }) {
  const Icon = isCall(event) ? ({ Shell: Terminal, Edit: PencilLine, Read: FileText, Search: ScanSearch, Other: Braces })[event.category]
    : ({ user: UserRound, assistant: Bot, error: CircleAlert, orphan: MessageSquare })[event.kind]
  return <span className="event-icon" data-tone={tone(event)} title={name(event)}><Icon size={15} /></span>
}

export function Dialog({ title, onClose, children }: { title: string, onClose: () => void, children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog aria-labelledby="dialog-title" ref={ref} onCancel={e => { e.preventDefault(); onClose() }}
    onClick={e => { if (e.target === e.currentTarget) onClose() }}>
    <section className="modal">
      <header><h2 id="dialog-title">{title}</h2><button aria-label="Close" className="icon" onClick={onClose}><X /></button></header>
      {children}
    </section>
  </dialog>
}

export function Warnings({ run }: { run: Run }) {
  return <div className="warnings">{(Object.keys(run.warnings) as Warning[]).map(key =>
    <p key={key}><AlertTriangle size={14} />{diagnostics[key]} <b>{run.warnings[key]}</b></p>)}</div>
}

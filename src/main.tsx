import LogWorker from './worker.ts?worker&inline'
import mark from './mark.svg?inline'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AlertTriangle, ArrowLeftRight, Check, CircleHelp, Copy, Download, FileUp, FolderOpen,
  Layers3, LockKeyhole, ShieldCheck, Trash2, Upload } from 'lucide-react'
import claude from '../fixtures/claude-checkout.jsonl?raw'
import codex from '../fixtures/codex-checkout.jsonl?raw'
import { limits, parse, serializeReport } from './core/index.js'
import type { Run } from './core/index.js'
import type { ImportResult } from './worker'
import { RunPicker, Dialog, SourceIcon, Warnings } from './ui/common'
import { provider, stamp } from './ui/format'
import type { Recording } from './ui/format'
import { Explorer } from './ui/Explorer'
import { Compare } from './ui/Compare'
import './style.css'

const examples: Recording[] = [
  { demo: true, title: 'Fix checkout race condition', run: parse(claude) },
  { demo: true, title: 'Guard duplicate orders', run: parse(codex) },
]

function Share({ run }: { run: Run }) {
  const [copy, setCopy] = useState('Copy JSON')
  const text = serializeReport(run)
  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'turnsieve-report.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <>
    <p>Review the exact JSON before copying or downloading. Only aggregate counts and durations are included.</p>
    <div className="notice"><ShieldCheck size={17} />No file paths, timestamps, prompts, outputs, tool names, models or IDs.</div>
    <pre tabIndex={0} data-testid="report">{text}</pre>
    <p className="fine">Numbers can still identify a distinctive run. Nothing is sent automatically.</p>
    <div className="actions">
      <button className="btn" onClick={async () => {
        try { await navigator.clipboard.writeText(text); setCopy('Copied') }
        catch { setCopy('Select text to copy') }
      }}>{copy === 'Copied' ? <Check /> : <Copy />}{copy}</button>
      <button className="primary btn" onClick={download}><Download />Download JSON</button>
    </div>
  </>
}

function Help() {
  return <div className="help">
    <h3>Open a recording</h3>
    <p>Drop a previously exported Codex CLI rollout or Claude Code conversation anywhere. Use one JSONL file per run. Select the title to switch recordings.</p>
    <h3>Explore a run</h3>
    <p>Click a timeline position to select the nearest event. The chart groups token changes into 72 equal intervals. Other input includes cache writes. When the breakdown is incomplete, Other tokens also includes unclassified usage. Red diamonds mark errors. With no time range, the axis uses line numbers.</p>
    <p>Switch to Tools to see call spans by category. Select Insights to find slow calls or possible loops. Retries require matching input after a failed call within ten tool starts. Three matching inputs suggest a possible loop.</p>
    <p><kbd>/</kbd> Search messages, inputs and results. <kbd>Enter</kbd> Next match. <kbd>J</kbd> <kbd>K</kbd> Next or previous event. <kbd>Esc</kbd> Close a dialog or clear search.</p>
    <h3>Local by design</h3>
    <p>The app keeps recordings in this tab’s memory. Reload to clear them. Keep your screen private. Safe report previews aggregate JSON only. Inspect warnings before sharing.</p>
  </div>
}

async function read(file: File): Promise<ImportResult> {
  let worker: Worker | undefined
  let timer: number | undefined
  try {
    if (file.size > limits.bytes) return { error: 'File exceeds 32 MiB.' }
    const bytes = await file.arrayBuffer()
    const parser = new LogWorker()
    worker = parser
    return await new Promise<ImportResult>(resolve => {
      const fail = () => resolve({ error: 'The local parser could not start or ran out of memory.' })
      parser.onmessage = (e: MessageEvent<ImportResult>) => resolve(e.data)
      parser.onerror = fail
      parser.onmessageerror = fail
      timer = window.setTimeout(fail, 60_000)
      parser.postMessage(bytes, [bytes])
    })
  } catch {
    return { error: 'Could not read the file or start the local parser.' }
  } finally {
    window.clearTimeout(timer)
    worker?.terminate()
  }
}

type Modal = 'Safe report' | 'Import runs' | 'Explorer guide' | 'Recording notes'
function App() {
  const [runs, setRuns] = useState(examples)
  const [[current, other], setPair] = useState([0, 1])
  const [compare, setCompare] = useState(false)
  const [modal, setModal] = useState<Modal | null>(null)
  const [drag, setDrag] = useState(false)
  const [busy, setBusy] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  const input = useRef<HTMLInputElement>(null)
  const lock = useRef(false)
  const { run, demo } = runs[current]

  function open(index: number) {
    setCompare(false)
    setPair([index, other === index ? current : other])
    setModal(null)
  }
  async function importFiles(files: FileList | null) {
    if (!files?.length || lock.current) return
    lock.current = true
    setModal('Import runs')
    setErrors([])
    const incoming = Array.from(files)
    const additions: Recording[] = []
    const issues: string[] = []
    let size = runs.reduce((s, r) => s + (r.bytes ?? 0), 0)
    try {
      for (const [i, file] of incoming.entries()) {
        if (runs.length + additions.length >= 10 || i >= 8) {
          issues.push('Up to 8 local runs per tab. Clear recordings to import more.')
          break
        }
        setBusy('Reading ' + (i + 1) + ' of ' + incoming.length + '…')
        if (file.size > limits.bytes || file.size + size > 2 * limits.bytes) {
          issues.push(file.name + ' — Limit of 32 MiB per file, 64 MiB per tab.')
          continue
        }
        const result = await read(file)
        if ('error' in result) issues.push(file.name + ' — ' + result.error)
        else {
          additions.push({ title: file.name, run: result.run, bytes: file.size })
          size += file.size
        }
      }
    } catch {
      issues.push('Import failed. Try a smaller JSONL file in a modern browser.')
    } finally {
      lock.current = false
      setBusy('')
    }
    setErrors(issues)
    if (additions.length) {
      setRuns([...runs, ...additions])
      setPair([runs.length, additions.length > 1 ? runs.length + 1 : current])
      setCompare(false)
    }
    setModal(issues.length ? 'Import runs' : null)
  }
  function startImport() { setErrors([]); setModal('Import runs') }
  useEffect(() => {
    function over(e: DragEvent) {
      e.preventDefault()
      if (e.dataTransfer?.types.includes('Files')) setDrag(true)
    }
    function leave(e: DragEvent) { if (!e.relatedTarget) setDrag(false) }
    function drop(e: DragEvent) {
      e.preventDefault()
      setDrag(false)
      if (e.dataTransfer) void importFiles(e.dataTransfer.files)
    }
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  })
  return <>
    <nav><div className="wrap">
      <button className="brand" aria-label="TurnSieve demo" onClick={() => open(0)}><img src={mark} alt="" />TurnSieve</button>
      <div className="tabs">
        <button aria-pressed={!compare} onClick={() => setCompare(false)}><Layers3 size={16} />Explorer</button>
        <button aria-pressed={compare} onClick={() => setCompare(true)}><ArrowLeftRight size={16} />Compare</button>
      </div>
      <div className="tools">
        {runs.length === examples.length && <a className="project-source" href="https://github.com/cobalt-otter/turnsieve" target="_blank" rel="noopener noreferrer">GitHub ↗</a>}
        <button className="local" onClick={() => setModal('Explorer guide')}><i />Local only</button>
        <button className="icon" aria-label="Help and shortcuts" onClick={() => setModal('Explorer guide')}><CircleHelp /></button>
        <button className="btn primary" onClick={startImport}><Upload />Import runs</button>
      </div>
    </div></nav>
    <main className="wrap">
      {compare ? <Compare runs={runs} a={current} b={other} setPair={(a, b) => setPair([a, b])} open={open} /> : <>
        <div className="title">
          <div className="title-info">
            <h1><RunPicker runs={runs} label="Current run" title index={current} onPick={open} />{demo && <em>Demo</em>}</h1>
            <div className="meta">
              <span><SourceIcon run={run} />{provider(run)}</span>
              {run.model && <b dir="auto">{run.model}</b>}
              <time>{stamp(run.start)}</time>
              {Object.keys(run.warnings).length > 0 && <button className="orange" onClick={() => setModal('Recording notes')}>
                <AlertTriangle size={13} />Notes</button>}
            </div>
          </div>
          <button className="btn safe" onClick={() => setModal('Safe report')}><ShieldCheck />Safe report</button>
        </div>
        <Explorer key={current} run={run} />
      </>}
      <footer><span><LockKeyhole size={13} />Recordings stay in this tab</span>
        <button onClick={startImport}><FolderOpen size={14} />Manage runs</button>
        <button onClick={() => setModal('Explorer guide')}>Shortcuts <kbd>/</kbd></button></footer>
    </main>
    <input hidden multiple type="file" accept=".jsonl,.ndjson,.json,.txt" ref={input} aria-label="Choose JSONL files"
      onChange={e => { void importFiles(e.currentTarget.files); e.currentTarget.value = '' }} />
    {drag && !modal && <div className="drop"><FileUp size={38} />Drop JSONL files to inspect locally</div>}
    {modal && <Dialog title={modal} onClose={() => { if (!busy) setModal(null) }} key={modal}>
      {modal === 'Safe report' ? <Share run={run} /> : modal === 'Explorer guide' ? <Help /> :
        modal === 'Recording notes' ? <Warnings run={run} /> : <>
          <p>Use exported Codex CLI rollouts or Claude Code transcripts. Files are processed in this tab and cleared on reload.</p>
          <button className={'upload ' + (drag ? 'active' : '')} disabled={!!busy} onClick={() => input.current?.click()}>
            <FileUp size={30} /><strong>{busy || 'Drop JSONL files or choose files'}</strong><small>32 MiB per file · 8 runs · 64 MiB total</small>
          </button>
          {errors.length > 0 && <div role="alert">{errors.map((e, i) => <p className="red" key={i} dir="auto">{e}</p>)}</div>}
          <div className="actions">
            <button className="btn" disabled={!!busy} onClick={() => open(0)}>Explore demo</button>
            {runs.length > 2 && <button className="btn" disabled={!!busy}
              onClick={() => { setRuns(examples); setPair([0, 1]); setCompare(false); setErrors([]); setModal(null) }}>
              <Trash2 />Clear {runs.length - 2} local runs</button>}
          </div>
        </>}
    </Dialog>}
  </>
}

createRoot(document.getElementById('root')!).render(<App />)

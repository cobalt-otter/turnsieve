import { InputError, limits, parse } from './core/index.js'
import type { Run } from './core/index.js'

export type ImportResult = { run: Run } | { error: string }
self.onmessage = (message: MessageEvent<ArrayBuffer>) => {
  let result: ImportResult
  try {
    if (message.data.byteLength > limits.bytes) throw new InputError('File exceeds 32 MiB.')
    result = { run: parse(new Uint8Array(message.data)) }
  } catch (err) {
    result = { error: err instanceof InputError ? err.message : 'Could not read this file.' }
  }
  self.postMessage(result)
}

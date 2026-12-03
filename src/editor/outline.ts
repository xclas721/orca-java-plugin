// The shown document's symbols (`textDocument/documentSymbol`), for the breadcrumbs and the outline
// view. Fetched through the worker, cached per model version, refetched after edits settle.

import * as monaco from './monaco'
import type { Range } from '../protocol'

/** `lombok`: a member Lombok generates, added by the worker (src/worker/lombokOutline.ts); it has no code of its own. */
export type DocumentSymbol = { name: string; detail?: string; kind: number; range: Range; selectionRange: Range; children?: DocumentSymbol[]; lombok?: true }

const REFRESH_DELAY_MS = 600

const contains = (range: Range, line: number, character: number) =>
  (range.start.line < line || (range.start.line === line && range.start.character <= character)) &&
  (range.end.line > line || (range.end.line === line && range.end.character >= character))

/** Indexes of the innermost symbol containing the position, outermost first. */
export function pathAt(symbols: DocumentSymbol[], position: { lineNumber: number; column: number }): number[] {
  const line = position.lineNumber - 1
  const character = position.column - 1
  const path: number[] = []
  let level: DocumentSymbol[] | undefined = symbols
  while (level?.length) {
    const index: number = level.findIndex((s) => !s.lombok && contains(s.range, line, character))
    if (index < 0) break
    path.push(index)
    level = level[index].children
  }
  return path
}

export function createSymbolSource(editor: monaco.editor.IStandaloneCodeEditor, request: (method: string, params: unknown) => Promise<any>) {
  let cache: { model: monaco.editor.ITextModel; version: number; symbols: Promise<DocumentSymbol[]> } | null = null
  const listeners = new Set<() => void>()
  let timer: ReturnType<typeof setTimeout> | undefined

  function get(): Promise<DocumentSymbol[]> {
    const model = editor.getModel()
    if (!model) return Promise.resolve([])
    const version = model.getAlternativeVersionId()
    if (cache && cache.model === model && cache.version === version) return cache.symbols
    const symbols = request('textDocument/documentSymbol', { textDocument: { uri: model.uri.toString(true) } })
      .then((result) => (Array.isArray(result) && result.length && 'selectionRange' in result[0] ? (result as DocumentSymbol[]) : []))
      .catch(() => [] as DocumentSymbol[])
    cache = { model, version, symbols }
    return symbols
  }

  const changed = () => {
    for (const listener of listeners) listener()
  }
  editor.onDidChangeModelContent(() => {
    clearTimeout(timer)
    timer = setTimeout(changed, REFRESH_DELAY_MS)
  })
  editor.onDidChangeModel(() => {
    clearTimeout(timer)
    changed()
  })

  return {
    get,
    /** Called when the symbols may have changed (an edit settled, or another model is shown). */
    onDidChange(listener: () => void): void {
      listeners.add(listener)
    },
  }
}

export type SymbolSource = ReturnType<typeof createSymbolSource>

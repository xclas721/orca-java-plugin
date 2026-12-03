// LSP WorkspaceEdit helpers: flatten `changes` / `documentChanges` into ordered file operations,
// and apply text edits to a string the way an editor would.

import type { Range } from '../protocol'

export type TextEdit = { range: Range; newText: string }

export type FileOp =
  | { kind: 'edit'; uri: string; edits: TextEdit[] }
  | { kind: 'create'; uri: string; overwrite: boolean; ignoreIfExists: boolean }
  | { kind: 'rename'; oldUri: string; newUri: string; overwrite: boolean; ignoreIfExists: boolean }
  | { kind: 'delete'; uri: string; recursive: boolean; ignoreIfNotExists: boolean }

/** The operations of a WorkspaceEdit, in the order they have to be applied. */
export function fileOps(edit: any): FileOp[] {
  const ops: FileOp[] = []
  if (!edit || typeof edit !== 'object') return ops
  if (Array.isArray(edit.documentChanges)) {
    for (const change of edit.documentChanges) {
      if (change?.textDocument?.uri) {
        ops.push({ kind: 'edit', uri: change.textDocument.uri, edits: (change.edits ?? []).map(plainEdit) })
      } else if (change?.kind === 'create') {
        ops.push({ kind: 'create', uri: change.uri, overwrite: !!change.options?.overwrite, ignoreIfExists: !!change.options?.ignoreIfExists })
      } else if (change?.kind === 'rename') {
        ops.push({ kind: 'rename', oldUri: change.oldUri, newUri: change.newUri, overwrite: !!change.options?.overwrite, ignoreIfExists: !!change.options?.ignoreIfExists })
      } else if (change?.kind === 'delete') {
        ops.push({ kind: 'delete', uri: change.uri, recursive: !!change.options?.recursive, ignoreIfNotExists: !!change.options?.ignoreIfNotExists })
      }
    }
  } else if (edit.changes && typeof edit.changes === 'object') {
    for (const [uri, edits] of Object.entries(edit.changes)) ops.push({ kind: 'edit', uri, edits: ((edits as any[]) ?? []).map(plainEdit) })
  }
  return ops
}

/** AnnotatedTextEdit / SnippetTextEdit carry extra fields; keep the range and the text. */
function plainEdit(edit: any): TextEdit {
  return { range: edit.range, newText: String(edit.newText ?? edit.snippet?.value ?? '') }
}

/** Offsets of the start of each line; LSP lines end at \r\n, \n or \r. */
function lineStarts(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c === 13) {
      if (text.charCodeAt(i + 1) === 10) i++
      starts.push(i + 1)
    } else if (c === 10) {
      starts.push(i + 1)
    }
  }
  return starts
}

function offsetAt(text: string, starts: number[], line: number, character: number): number {
  if (line >= starts.length) return text.length
  if (line < 0) return 0
  const start = starts[line]
  // A character past the end of the line means the end of the line, never into the line break.
  let end = line + 1 < starts.length ? starts[line + 1] : text.length
  if (end > start && text.charCodeAt(end - 1) === 10) end--
  if (end > start && text.charCodeAt(end - 1) === 13) end--
  return Math.min(start + Math.max(0, character), end)
}

/** Applies non-overlapping LSP text edits; edits at the same position keep their given order. */
export function applyTextEdits(text: string, edits: TextEdit[]): string {
  if (!edits.length) return text
  const starts = lineStarts(text)
  const resolved = edits.map((edit, index) => ({
    start: offsetAt(text, starts, edit.range.start.line, edit.range.start.character),
    end: offsetAt(text, starts, edit.range.end.line, edit.range.end.character),
    newText: edit.newText,
    index,
  }))
  resolved.sort((a, b) => a.start - b.start || a.end - b.end || a.index - b.index)
  let out = ''
  let at = 0
  for (const edit of resolved) {
    if (edit.start < at) throw new Error('overlapping text edits')
    out += text.slice(at, edit.start) + edit.newText
    at = Math.max(at, edit.end)
  }
  return out + text.slice(at)
}

/** Applies a didChange `contentChanges` list (full text or ranged, in order) to a mirror. */
export function applyContentChanges(text: string, changes: any[]): string {
  for (const change of changes ?? []) {
    text = change?.range ? applyTextEdits(text, [{ range: change.range, newText: String(change.text ?? '') }]) : String(change?.text ?? '')
  }
  return text
}

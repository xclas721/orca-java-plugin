// Breadcrumbs above the editor: file › class › method at the cursor. Clicking a part lists its
// siblings in a quick pick and jumps to the one chosen.

import * as monaco from './monaco'
import { IQuickInputService } from '@monaco/platform/quickinput/common/quickInput.js'
import { StandaloneServices } from '@monaco/editor/standalone/browser/standaloneServices.js'
import { pathAt, type DocumentSymbol, type SymbolSource } from './outline'
import { iconLabel, symbolIcon } from './symbols'
import { messages, t } from '../i18n'

const M = messages({
  goTo: { en: 'Go to…', zh: '跳到…' },
})

const CURSOR_DELAY_MS = 120

export function createBreadcrumbs(editor: monaco.editor.IStandaloneCodeEditor, source: SymbolSource, fileName: () => string) {
  const bar = document.getElementById('crumbs')!
  let timer: ReturnType<typeof setTimeout> | undefined
  let seq = 0

  const part = (label: string, icon: string[], onClick: () => void) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'crumb'
    const glyph = document.createElement('span')
    glyph.className = icon.join(' ')
    const text = document.createElement('span')
    text.textContent = label
    button.append(glyph, text)
    button.onclick = onClick
    return button
  }
  const separator = () => {
    const span = document.createElement('span')
    span.className = 'crumb-sep codicon codicon-chevron-right'
    return span
  }

  function pick(siblings: DocumentSymbol[], current: number): void {
    if (!editor.hasTextFocus()) editor.focus()
    const quick = StandaloneServices.get(IQuickInputService)
    const items = siblings.map((s, i) => ({ label: iconLabel(s.kind, s.name), description: s.detail || undefined, index: i }))
    const picker = quick.createQuickPick()
    picker.items = items
    picker.matchOnDescription = true
    picker.placeholder = t(M.goTo)
    if (current >= 0) picker.activeItems = [items[current]]
    picker.onDidAccept(() => {
      const chosen = picker.selectedItems[0] ?? picker.activeItems[0]
      picker.hide()
      if (!chosen) return
      const r = siblings[chosen.index].selectionRange
      const range = new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1)
      editor.setSelection(new monaco.Selection(range.startLineNumber, range.startColumn, range.startLineNumber, range.startColumn))
      editor.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Smooth)
      editor.focus()
    })
    picker.onDidHide(() => picker.dispose())
    picker.show()
  }

  async function update(): Promise<void> {
    const mine = ++seq
    const symbols = await source.get()
    const position = editor.getPosition()
    if (mine !== seq) return
    const path = position ? pathAt(symbols, position) : []
    const parts: HTMLElement[] = [part(fileName(), ['codicon', 'codicon-file-code'], () => symbols.length && pick(symbols, path[0] ?? -1))]
    let level = symbols
    for (const index of path) {
      const symbol = level[index]
      const siblings = level
      parts.push(separator(), part(symbol.name, symbolIcon(symbol.kind), () => pick(siblings, index)))
      level = symbol.children ?? []
    }
    bar.replaceChildren(...parts)
  }

  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(() => void update(), CURSOR_DELAY_MS)
  }
  editor.onDidChangeCursorPosition(schedule)
  source.onDidChange(schedule)
  schedule()

  return {
    /** Development: the breadcrumb text. */
    text: () => bar.innerText.replace(/\s+/g, ' ').trim(),
  }
}

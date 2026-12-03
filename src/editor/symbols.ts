// Shift+Alt+T (or Shift twice): search types and members across the project (`workspace/symbol`).
// Monaco's standalone editor has no such picker, so this builds one on
// its quick input and hands the chosen location to the tab's opener (other files open as Orca tabs).

import * as monaco from './monaco'
import { IQuickInputService } from '@monaco/platform/quickinput/common/quickInput.js'
import { StandaloneServices } from '@monaco/editor/standalone/browser/standaloneServices.js'
import type { Range } from '../protocol'
import { messages, t } from '../i18n'

const M = messages({
  library: { en: 'library', zh: '函式庫' },
  searchPlaceholder: {
    en: 'Search the project for classes, methods and fields (CamelCase works: HM finds HashMap)',
    zh: '搜尋專案裡的類別、方法、欄位（支援 CamelCase，例如 HM 找 HashMap）',
  },
  searchFailed: { en: 'Search failed: {0}', zh: '搜尋失敗：{0}' },
  goToSymbol: { en: 'Go to Symbol in Workspace…', zh: '前往工作區中的符號…' },
})

type SymbolInformation = { name: string; kind: number; containerName?: string; location: { uri: string; range?: Range } }

/** LSP SymbolKind -> codicon name. */
const KIND_ICONS = [
  '', 'file', 'module', 'namespace', 'package', 'class', 'method', 'property', 'field', 'constructor', 'enum', 'interface',
  'function', 'variable', 'constant', 'string', 'number', 'boolean', 'array', 'object', 'key', 'null', 'enum-member',
  'struct', 'event', 'operator', 'type-parameter',
]

const iconId = (kind: number) => `symbol-${KIND_ICONS[kind] || 'misc'}`
/** Classes for a codicon element of its own (tree rows, breadcrumbs). */
export const symbolIcon = (kind: number) => ['codicon', `codicon-${iconId(kind)}`]
/**
 * A quick pick label with the symbol's icon. Not `iconClasses`: Monaco puts those on the whole label,
 * whose text then renders in the icon font and disappears.
 */
export const iconLabel = (kind: number, text: string) => `$(${iconId(kind)}) ${text}`

export type SymbolSearchHost = {
  request: (method: string, params: unknown) => Promise<any>
  /** `name` helps find the spot in library sources, whose symbols come without positions. */
  open: (uri: string, range: Range | null, name?: string) => void
  /** Project folder, to show paths relative to it. */
  root: string
}

const SEARCH_DELAY_MS = 150
const MAX_ITEMS = 200

/** Where a symbol lives, for the picker's second column. */
function where(location: SymbolInformation['location'], root: string): string {
  if (location.uri.startsWith('jdt:')) return t(M.library)
  let file: string
  try {
    file = decodeURIComponent(new URL(location.uri).pathname).replace(/^\/([a-zA-Z]:)/, '$1')
  } catch {
    return location.uri
  }
  const base = root.replace(/\\/g, '/').replace(/\/$/, '')
  return file.toLowerCase().startsWith(base.toLowerCase() + '/') ? file.slice(base.length + 1) : file
}

const INTERNAL = /^(sun|com\.sun|jdk|org\.graalvm)\./

/** The project's own code first, then libraries, JDK internals last; exact names before prefixes. */
function rank(symbols: SymbolInformation[], query: string): SymbolInformation[] {
  const lower = query.toLowerCase()
  const score = (s: SymbolInformation) => {
    const library = s.location.uri.startsWith('jdt:')
    const internal = library && INTERNAL.test(`${s.containerName ?? ''}.`)
    const name = s.name.toLowerCase()
    const match = name === lower ? 0 : name.startsWith(lower) ? 1 : 2
    // Top-level types before nested ones of the same name (java.util.ArrayList before Arrays.ArrayList).
    const nested = /(^|\.)[A-Z][^.]*$/.test(s.containerName ?? '') ? 0.5 : 0
    return (internal ? 6 : library ? 3 : 0) + match + nested
  }
  return symbols.map((s, i) => ({ s, i, k: score(s) })).sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.s)
}

export function showWorkspaceSymbols(host: SymbolSearchHost, initial = ''): void {
  const quick = StandaloneServices.get(IQuickInputService)
  const picker = quick.createQuickPick()
  picker.placeholder = t(M.searchPlaceholder)
  picker.matchOnDescription = true
  picker.sortByLabel = false
  picker.value = initial

  let seq = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const search = (query: string) => {
    clearTimeout(timer)
    const mine = ++seq
    if (!query.trim()) {
      picker.items = []
      picker.busy = false
      return
    }
    picker.busy = true
    timer = setTimeout(async () => {
      try {
        const found = ((await host.request('workspace/symbol', { query: query.trim() })) ?? []) as SymbolInformation[]
        if (mine !== seq) return
        picker.items = rank(found, query.trim()).slice(0, MAX_ITEMS).map((symbol) => {
          const description = [symbol.containerName, where(symbol.location, host.root)].filter(Boolean).join('  ·  ')
          return {
            label: iconLabel(symbol.kind, symbol.name),
            description,
            // The server already matched (CamelCase, prefixes); don't let the picker filter again.
            alwaysShow: true,
            ariaLabel: `${symbol.name} ${description}`,
            symbol,
          }
        })
      } catch (error) {
        if (mine === seq) picker.items = [{ label: t(M.searchFailed, (error as Error)?.message ?? error), alwaysShow: true }]
      } finally {
        if (mine === seq) picker.busy = false
      }
    }, SEARCH_DELAY_MS)
  }

  picker.onDidChangeValue((value: string) => search(value))
  picker.onDidAccept(() => {
    const item = picker.selectedItems[0] ?? picker.activeItems[0]
    const symbol: SymbolInformation | undefined = item?.symbol
    picker.hide()
    if (symbol) host.open(symbol.location.uri, symbol.location.range ?? null, symbol.name)
  })
  picker.onDidHide(() => {
    clearTimeout(timer)
    seq++
    picker.dispose()
  })
  picker.show()
  if (initial) search(initial)
}

const DOUBLE_SHIFT_MS = 300

export function registerWorkspaceSymbols(editor: monaco.editor.IStandaloneCodeEditor, host: SymbolSearchHost): void {
  const run = () => {
    // Start from the selected text.
    const selection = editor.getSelection()
    const selected = selection && !selection.isEmpty() ? editor.getModel()?.getValueInRange(selection) ?? '' : ''
    showWorkspaceSymbols(host, selected.includes('\n') ? '' : selected.trim())
  }
  // Not Ctrl+T: Orca takes it (new terminal tab) before the editor sees it, as it does all its tab
  // shortcuts. Shift+Alt+T, or Shift pressed twice.
  editor.addAction({
    id: 'orca-java.workspaceSymbol',
    label: t(M.goToSymbol),
    keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyT],
    run,
  })
  let lastShiftUp = 0
  let clean = false
  editor.onKeyDown((e) => {
    clean = e.keyCode === monaco.KeyCode.Shift && !e.ctrlKey && !e.altKey && !e.metaKey
    if (!clean) lastShiftUp = 0
  })
  editor.onKeyUp((e) => {
    if (e.keyCode !== monaco.KeyCode.Shift || !clean) return
    const now = Date.now()
    if (now - lastShiftUp <= DOUBLE_SHIFT_MS) {
      lastShiftUp = 0
      run()
    } else lastShiftUp = now
  })
}

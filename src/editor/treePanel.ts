// The tree panel under the editor, which Monaco's standalone editor has no equivalent of:
//  - call hierarchy (Shift+Alt+H) and type hierarchy, children loaded from JDT LS on expand;
//  - the outline of the file on screen, following the cursor;
//  - the project's problems, from the diagnostics the worker keeps for every file;
//  - the project itself: modules, source folders, packages, and the libraries with their versions.
// Its state is plain JSON so it can follow navigation into another tab (Orca may replace this tab
// with the one it opens).

import * as monaco from './monaco'
import type { Range } from '../protocol'
import { pathAt, type DocumentSymbol, type SymbolSource } from './outline'
import { symbolIcon } from './symbols'
import { messages, t, type Message } from '../i18n'

const M = messages({
  incoming: { en: 'Incoming calls', zh: '呼叫者' },
  outgoing: { en: 'Outgoing calls', zh: '呼叫了' },
  supertypes: { en: 'Supertypes', zh: '超類型' },
  subtypes: { en: 'Subtypes', zh: '子類型' },
  outline: { en: 'Outline', zh: '大綱' },
  problems: { en: 'Problems', zh: '問題' },
  project: { en: 'Project', zh: '專案' },
  projectTitle: { en: 'Project · {0}', zh: '專案 · {0}' },
  libraries: { en: 'Libraries ({0})', zh: '函式庫（{0}）' },
  testScope: { en: 'test', zh: '測試' },
  jdkTooOld: { en: '⚠ no JDK {0} found: install one, or add it under More project JDKs', zh: '⚠ 找不到 JDK {0}：請安裝，或加到 More project JDKs' },
  testFolder: { en: 'tests', zh: '測試' },
  noProjects: { en: 'The language server has not imported a project yet', zh: '語言伺服器還沒匯入專案' },
  projectTruncated: { en: 'Only the first 20000 files are listed', zh: '只列出前 20000 個檔案' },
  libraryTip: { en: 'Click: copy its coordinates, or find out which dependency brings it in', zh: '按一下：複製它的座標，或查是哪個相依套件帶進來的' },
  incomingTitle: { en: 'Calls to {0}', zh: '誰呼叫了 {0}' },
  outgoingTitle: { en: 'Calls from {0}', zh: '{0} 呼叫了哪些方法' },
  supertypesTitle: { en: 'Supertypes of {0}', zh: '{0} 的超類型' },
  subtypesTitle: { en: 'Subtypes of {0}', zh: '{0} 的子類型' },
  outlineTitle: { en: 'Outline · {0}', zh: '大綱 · {0}' },
  problemsTitle: { en: 'Project problems · ⊗ {0}  ⚠ {1}', zh: '專案問題 · ⊗ {0}  ⚠ {1}' },
  noSymbols: { en: 'No symbols in this file', zh: '這個檔案沒有符號' },
  line: { en: 'Line {0}', zh: '第 {0} 行' },
  lineWithCode: { en: 'Line {0} · {1}', zh: '第 {0} 行 · {1}' },
  problemsTruncated: { en: 'Only the first 2000 problems are listed', zh: '只列出前 2000 個問題' },
  noProblems: { en: 'No problems in the project', zh: '專案裡沒有問題' },
  noChangedProblems: { en: 'No problems on lines changed since the last commit', zh: '上次 commit 之後改過的行沒有問題' },
  changedOnly: { en: 'Changed lines only', zh: '只看改過的行' },
  changedOnlyTitle: { en: 'Only problems on lines that differ from the last git commit (what the latest edits brought in)', zh: '只列出和上次 git commit 不同的行上的問題（這次修改帶進來的）' },
  loading: { en: 'Loading…', zh: '載入中…' },
  failed: { en: 'Failed: {0}', zh: '失敗：{0}' },
  none: { en: '(none)', zh: '（沒有）' },
  notOnMethod: { en: 'The cursor is not on a method', zh: '游標不在方法上' },
  notOnType: { en: 'The cursor is not on a type', zh: '游標不在類型上' },
  showCallHierarchy: { en: 'Show Call Hierarchy', zh: '顯示呼叫階層' },
  showTypeHierarchy: { en: 'Show Type Hierarchy', zh: '顯示類型階層' },
  showOutline: { en: 'Show Outline', zh: '顯示大綱' },
  showProblems: { en: 'Show Problems (Project)', zh: '顯示問題（專案）' },
  showProject: { en: 'Show Project (modules, packages, libraries)', zh: '顯示專案（模組、套件、函式庫）' },
  copyForAgent: { en: 'Copy for agent', zh: '複製給 agent' },
  copyForAgentTitle: { en: 'Copy the problems as text to paste into an agent', zh: '把問題複製成文字，貼給 agent' },
})

export type PanelMode = 'incoming' | 'outgoing' | 'supertypes' | 'subtypes' | 'outline' | 'problems' | 'project'

export type Library = { name: string; group?: string; version?: string; test: boolean }
type ProjectData = {
  projects: { name: string; root: string; javaVersion?: string; jdk?: string; jdkMajor?: number; sourceFolders: { uri: string; display: string; test: boolean; packages: { name: string; files: string[] }[] }[]; libraries: Library[] }[]
  truncated: boolean
}
type Item = { name: string; kind: number; detail?: string; uri: string; range: Range; selectionRange: Range; data?: unknown }
type Diagnostic = { range: Range; severity: number; message: string; code?: unknown; source?: string }
type TreeNode = {
  label: string
  detail?: string
  icon: string[]
  /** Where clicking the row goes. */
  go?: { uri: string; range: Range }
  /** A library row: clicking it offers what can be done with it. */
  library?: Library
  /** Hierarchy nodes: the item whose children load on expand. */
  item?: Item
  /** undefined: not loaded yet (hierarchy); [] a leaf. */
  children?: TreeNode[]
  expanded?: boolean
  loading?: boolean
  error?: string
}
export type PanelState = { mode: PanelMode; subject?: Item; roots: TreeNode[]; selected: number[]; height: number; note?: string }

export type TreePanelHost = {
  editor: monaco.editor.IStandaloneCodeEditor
  request: (method: string, params: unknown) => Promise<any>
  /** `changedOnly`: only problems on lines that differ from git's HEAD. */
  problems: (changedOnly?: boolean) => Promise<{ files: { uri: string; diagnostics: Diagnostic[] }[]; truncated: boolean }>
  symbols: SymbolSource
  /** Project folder, to show paths relative to it. */
  root: string
  /** Opens a location; `state` travels along when it opens another tab. */
  open: (uri: string, range: Range, state: PanelState) => void
  notify: (text: string, error?: boolean) => void
  /** Copies the project's problems for an agent. */
  copyProblems?: () => void
  /** The project view's data (worker op projectTree). */
  projectTree: () => Promise<ProjectData>
  /** A library row was clicked. */
  library: (library: Library) => void
}

const BUTTONS: Record<PanelMode, Message> = {
  incoming: M.incoming,
  outgoing: M.outgoing,
  supertypes: M.supertypes,
  subtypes: M.subtypes,
  outline: M.outline,
  problems: M.problems,
  project: M.project,
}
const GROUPS: Record<PanelMode, PanelMode[]> = {
  incoming: ['incoming', 'outgoing'],
  outgoing: ['incoming', 'outgoing'],
  supertypes: ['supertypes', 'subtypes'],
  subtypes: ['supertypes', 'subtypes'],
  outline: ['outline', 'problems', 'project'],
  problems: ['outline', 'problems', 'project'],
  project: ['outline', 'problems', 'project'],
}
const SEVERITY_ICONS = ['', 'codicon-error', 'codicon-warning', 'codicon-info', 'codicon-lightbulb']
const MIN_HEIGHT = 80
const EXPAND_ALL_PROBLEMS = 300

const el = (id: string) => document.getElementById(id)!
/** "1.8" -> 8, "17" -> 17. */
const level = (version: string | undefined) => {
  const m = /^(?:1\.)?(\d+)/.exec(version ?? '')
  return m ? Number(m[1]) : undefined
}
const itemNode = (item: Item): TreeNode => ({ label: item.name, detail: item.detail, icon: symbolIcon(item.kind), item, go: { uri: item.uri, range: item.selectionRange } })

function relative(uri: string, root: string): string {
  let file: string
  try {
    file = decodeURIComponent(new URL(uri).pathname).replace(/^\/([a-zA-Z]:)/, '$1')
  } catch {
    return uri
  }
  const base = root.replace(/\\/g, '/').replace(/\/$/, '')
  return file.toLowerCase().startsWith(base.toLowerCase() + '/') ? file.slice(base.length + 1) : file
}

export function createTreePanel(host: TreePanelHost) {
  const panel = el('tree-panel')
  const title = el('tree-title')
  const modes = el('tree-modes')
  const body = el('tree-body')
  const close = el('tree-close')
  const resize = el('tree-resize')
  let state: PanelState | null = null
  let rows: { node: TreeNode; path: number[]; depth: number }[] = []
  const listeners = new Set<() => void>()

  // ---- loading ----------------------------------------------------------------------------------

  async function hierarchyChildren(mode: PanelMode, item: Item): Promise<TreeNode[]> {
    switch (mode) {
      case 'incoming': {
        const calls = ((await host.request('callHierarchy/incomingCalls', { item })) ?? []) as { from: Item; fromRanges: Range[] }[]
        // Clicking a caller goes to the call, not to the caller's declaration.
        return calls.map((c) => ({ ...itemNode(c.from), go: { uri: c.from.uri, range: c.fromRanges[0] ?? c.from.selectionRange } }))
      }
      case 'outgoing': {
        const calls = ((await host.request('callHierarchy/outgoingCalls', { item })) ?? []) as { to: Item }[]
        return calls.map((c) => itemNode(c.to))
      }
      case 'supertypes':
      case 'subtypes':
        return (((await host.request(`typeHierarchy/${mode}`, { item })) ?? []) as Item[]).map(itemNode)
      default:
        return []
    }
  }

  // Outline rows need the symbols' full ranges to follow the cursor; kept beside the nodes.
  const ranges = new WeakMap<TreeNode, Range>()

  function outlineNodes(symbols: DocumentSymbol[], uri: string): TreeNode[] {
    return symbols.map((s) => {
      const n: TreeNode = { label: s.name, detail: s.detail, icon: symbolIcon(s.kind), go: { uri, range: s.selectionRange }, children: outlineNodes(s.children ?? [], uri), expanded: true }
      ranges.set(n, s.range)
      return n
    })
  }

  async function loadOutline(target: PanelState): Promise<void> {
    const model = host.editor.getModel()
    const symbols = await host.symbols.get()
    if (state !== target || !model) return
    // Keep what was collapsed when the outline is rebuilt after an edit.
    const collapsed = new Set<string>()
    const remember = (nodes: TreeNode[], prefix: string) =>
      nodes.forEach((n) => {
        const key = `${prefix}/${n.label}`
        if (!n.expanded) collapsed.add(key)
        remember(n.children ?? [], key)
      })
    remember(target.roots, '')
    const roots = outlineNodes(symbols, model.uri.toString(true))
    const restore = (nodes: TreeNode[], prefix: string) =>
      nodes.forEach((n) => {
        const key = `${prefix}/${n.label}`
        if (collapsed.has(key)) n.expanded = false
        restore(n.children ?? [], key)
      })
    restore(roots, '')
    target.roots = roots
    target.note = roots.length ? undefined : t(M.noSymbols)
    followCursor()
    render()
  }

  /** Problems view: only those on lines changed since the last commit. */
  let changedOnly = false
  async function loadProblems(target: PanelState): Promise<void> {
    const { files, truncated } = await host.problems(changedOnly)
    if (state !== target) return
    const total = files.reduce((n, f) => n + f.diagnostics.length, 0)
    const expandedBefore = new Map(target.roots.map((r) => [r.go?.uri, r.expanded]))
    target.roots = files.map((file) => {
      const path = relative(file.uri, host.root)
      const slash = path.lastIndexOf('/')
      return {
        label: path.slice(slash + 1),
        detail: `${slash > 0 ? path.slice(0, slash) : ''}  (${file.diagnostics.length})`,
        icon: ['codicon', 'codicon-file-code'],
        go: { uri: file.uri, range: file.diagnostics[0].range },
        expanded: expandedBefore.get(file.uri) ?? total <= EXPAND_ALL_PROBLEMS,
        children: file.diagnostics.map((d) => ({
          label: d.message.split('\n')[0],
          detail: d.code !== undefined && d.code !== null ? t(M.lineWithCode, d.range.start.line + 1, String(d.code)) : t(M.line, d.range.start.line + 1),
          icon: ['codicon', SEVERITY_ICONS[d.severity] ?? 'codicon-info'],
          go: { uri: file.uri, range: d.range },
          children: [],
        })),
      }
    })
    target.note = files.length ? (truncated ? t(M.problemsTruncated) : undefined) : t(changedOnly ? M.noChangedProblems : M.noProblems)
    render()
  }

  async function loadProject(target: PanelState): Promise<void> {
    let data: ProjectData
    try {
      data = await host.projectTree()
    } catch (error) {
      if (state !== target) return
      target.note = t(M.failed, String((error as Error)?.message ?? error))
      return render()
    }
    if (state !== target) return
    const zero = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }
    const single = data.projects.length === 1
    target.roots = data.projects.map((p) => {
      const jdk = p.jdk ? p.jdk.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : ''
      return {
        label: p.name,
        // An older JDK than the project's level cannot compile it: say so (install that JDK, or set it under More project JDKs).
        detail: [p.javaVersion ? `Java ${p.javaVersion}` : '', jdk, level(p.javaVersion) && p.jdkMajor && level(p.javaVersion)! > p.jdkMajor ? t(M.jdkTooOld, level(p.javaVersion)!) : ''].filter(Boolean).join(' · '),
        icon: ['codicon', 'codicon-project'],
        expanded: single || p.sourceFolders.length > 0,
        children: [
          // Resource folders and empty generated ones have no Java files to show.
          ...p.sourceFolders.filter((f) => f.packages.length).map((f) => ({
            label: f.display,
            detail: f.test ? t(M.testFolder) : '',
            icon: ['codicon', f.test ? 'codicon-beaker' : 'codicon-folder'],
            expanded: !f.test,
            children: f.packages.map((pkg) => ({
              label: pkg.name,
              detail: String(pkg.files.length),
              icon: ['codicon', 'codicon-package'],
              expanded: f.packages.length === 1,
              children: pkg.files.map((file) => ({
                label: file.replace(/\.java$/i, ''),
                icon: ['codicon', 'codicon-symbol-class'],
                go: { uri: `${f.uri.replace(/\/$/, '')}/${pkg.name.startsWith('(') ? '' : pkg.name.split('.').map(encodeURIComponent).join('/') + '/'}${encodeURIComponent(file)}`, range: zero },
                children: [],
              })),
            })),
          })),
          ...(p.libraries.length
            ? [
                {
                  label: t(M.libraries, p.libraries.length),
                  icon: ['codicon', 'codicon-library'],
                  expanded: false,
                  children: p.libraries.map((lib) => ({
                    label: lib.version ? `${lib.name} ${lib.version}` : lib.name,
                    detail: [lib.group ?? '', lib.test ? t(M.testScope) : ''].filter(Boolean).join(' · '),
                    icon: ['codicon', 'codicon-package'],
                    library: lib,
                    children: [],
                  })),
                },
              ]
            : []),
        ],
      }
    })
    target.note = data.projects.length ? (data.truncated ? t(M.projectTruncated) : undefined) : t(M.noProjects)
    render()
  }

  async function expand(target: TreeNode): Promise<void> {
    if (!state) return
    target.expanded = true
    if (target.children || !target.item) return render()
    const mine = state
    target.loading = true
    render()
    try {
      target.children = await hierarchyChildren(mine.mode, target.item)
    } catch (error) {
      target.error = String((error as Error)?.message ?? error)
      target.children = []
    } finally {
      target.loading = false
    }
    if (state === mine) render()
  }

  // ---- rendering --------------------------------------------------------------------------------

  function titleText(s: PanelState): string {
    const name = s.subject?.name ?? ''
    switch (s.mode) {
      case 'incoming':
        return t(M.incomingTitle, name)
      case 'outgoing':
        return t(M.outgoingTitle, name)
      case 'supertypes':
        return t(M.supertypesTitle, name)
      case 'subtypes':
        return t(M.subtypesTitle, name)
      case 'outline':
        return t(M.outlineTitle, host.editor.getModel()?.uri.path.split('/').pop() ?? '')
      case 'project':
        return t(M.projectTitle, host.root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '')
      case 'problems': {
        const all = s.roots.flatMap((r) => r.children ?? [])
        const count = (icon: string) => all.filter((n) => n.icon.includes(icon)).length
        return t(M.problemsTitle, count('codicon-error'), count('codicon-warning'))
      }
    }
  }

  function render(): void {
    if (!state) return
    const s = state
    rows = []
    const walk = (n: TreeNode, path: number[], depth: number) => {
      rows.push({ node: n, path, depth })
      if (n.expanded) n.children?.forEach((c, i) => walk(c, [...path, i], depth + 1))
    }
    s.roots.forEach((r, i) => walk(r, [i], 0))
    title.textContent = titleText(s)
    title.title = title.textContent
    modes.replaceChildren(
      ...GROUPS[s.mode].map((mode) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'tree-mode'
        button.textContent = t(BUTTONS[mode])
        button.setAttribute('aria-pressed', String(mode === s.mode))
        button.onclick = () => mode !== s.mode && void switchTo(mode)
        return button
      }),
      ...(s.mode === 'problems'
        ? [
            Object.assign(document.createElement('button'), {
              type: 'button',
              className: 'tree-mode',
              textContent: t(M.changedOnly),
              title: t(M.changedOnlyTitle),
              onclick: () => {
                changedOnly = !changedOnly
                if (state) void loadProblems(state)
              },
            }),
          ].map((b) => (b.setAttribute('aria-pressed', String(changedOnly)), b))
        : []),
      ...(s.mode === 'problems' && host.copyProblems
        ? [
            Object.assign(document.createElement('button'), {
              type: 'button',
              className: 'tree-mode tree-copy',
              textContent: `⧉ ${t(M.copyForAgent)}`,
              title: t(M.copyForAgentTitle),
              onclick: () => host.copyProblems!(),
            }),
          ]
        : []),
    )
    const selected = s.selected.join('/')
    const note = (text: string, depth: number) => {
      const div = document.createElement('div')
      div.className = 'tree-note'
      div.style.paddingLeft = `${4 + depth * 14 + 20}px`
      div.textContent = text
      return div
    }
    body.replaceChildren(
      ...rows.flatMap(({ node: n, path, depth }) => {
        const row = document.createElement('div')
        row.className = 'tree-row' + (path.join('/') === selected ? ' selected' : '')
        row.style.paddingLeft = `${4 + depth * 14}px`
        row.setAttribute('role', 'treeitem')
        const leaf = n.children !== undefined && n.children.length === 0 && !n.loading
        const chevron = document.createElement('span')
        chevron.className = 'tree-chevron' + (leaf ? '' : ` codicon codicon-chevron-${n.expanded ? 'down' : 'right'}`)
        chevron.onclick = (event) => {
          event.stopPropagation()
          select(path)
          void toggle(n)
        }
        const icon = document.createElement('span')
        icon.className = ['tree-icon', ...n.icon].join(' ')
        const name = document.createElement('span')
        name.className = 'tree-name'
        name.textContent = n.label
        const detail = document.createElement('span')
        detail.className = 'tree-detail'
        detail.textContent = n.detail ?? ''
        row.title = n.library ? `${n.label}\n${t(M.libraryTip)}` : n.label
        row.append(chevron, icon, name, detail)
        row.onclick = () => {
          select(path)
          go(n)
        }
        row.ondblclick = () => void toggle(n)
        if (n.item && n.expanded && (n.loading || n.error || n.children?.length === 0)) {
          return [row, note(n.loading ? t(M.loading) : n.error ? t(M.failed, n.error) : t(M.none), depth + 1)]
        }
        return [row]
      }),
      ...(s.note ? [note(s.note, -1)] : []),
    )
    body.querySelector('.tree-row.selected')?.scrollIntoView({ block: 'nearest' })
    for (const listener of listeners) listener()
  }

  function select(path: number[]): void {
    if (!state) return
    state.selected = path
    render()
  }

  async function toggle(n: TreeNode): Promise<void> {
    if (n.expanded) {
      n.expanded = false
      render()
    } else await expand(n)
  }

  function go(n: TreeNode): void {
    if (state && n.go) host.open(n.go.uri, n.go.range, state)
    else if (n.library) host.library(n.library)
  }

  /** Outline: select the symbol the cursor is in (unless the person is moving around the tree). */
  function followCursor(): void {
    if (state?.mode !== 'outline' || document.activeElement === body) return
    const position = host.editor.getPosition()
    if (!position) return
    // Outline nodes mirror the symbols, so a symbol path is a row path.
    const toSymbols = (nodes: TreeNode[]): DocumentSymbol[] =>
      nodes.map((n) => ({ name: n.label, kind: 0, range: rangeOf(n), selectionRange: n.go!.range, children: toSymbols(n.children ?? []) }))
    const path = pathAt(toSymbols(state.roots), position)
    if (path.length) state.selected = path
  }
  const rangeOf = (n: TreeNode) => ranges.get(n) ?? n.go!.range

  // ---- showing ----------------------------------------------------------------------------------

  function open(next: PanelState): void {
    state = next
    panel.hidden = false
    setHeight(next.height || 220)
    render()
  }

  async function switchTo(mode: PanelMode, subject?: Item): Promise<void> {
    const height = state?.height ?? 220
    if (mode === 'outline' || mode === 'problems' || mode === 'project') {
      const next: PanelState = { mode, roots: [], selected: [], height, note: t(M.loading) }
      open(next)
      await (mode === 'outline' ? loadOutline(next) : mode === 'problems' ? loadProblems(next) : loadProject(next))
      return
    }
    const item = subject ?? state?.subject
    if (!item) return
    const root = itemNode(item)
    open({ mode, subject: item, roots: [root], selected: [0], height })
    await expand(root)
  }

  function restore(saved: PanelState): void {
    open(saved)
    // The outline is per file and problems change: rebuild those for this tab.
    if (saved.mode === 'outline' || saved.mode === 'problems') void switchTo(saved.mode)
  }

  function hide(): void {
    state = null
    panel.hidden = true
    body.replaceChildren()
    host.editor.focus()
    for (const listener of listeners) listener()
  }

  function setHeight(height: number): void {
    const max = Math.max(MIN_HEIGHT, window.innerHeight - 120)
    const h = Math.min(max, Math.max(MIN_HEIGHT, Math.round(height)))
    panel.style.height = `${h}px`
    if (state) state.height = h
  }

  // ---- input ------------------------------------------------------------------------------------

  close.onclick = hide
  body.tabIndex = 0
  body.addEventListener('keydown', (event) => {
    if (!state || !rows.length) return
    const index = Math.max(0, rows.findIndex((r) => r.path.join('/') === state!.selected.join('/')))
    const current = rows[index]
    switch (event.key) {
      case 'ArrowDown':
        select(rows[Math.min(rows.length - 1, index + 1)].path)
        break
      case 'ArrowUp':
        select(rows[Math.max(0, index - 1)].path)
        break
      case 'ArrowRight':
        if (!current.node.expanded) void expand(current.node)
        else if (current.node.children?.length) select([...current.path, 0])
        break
      case 'ArrowLeft':
        if (current.node.expanded && current.node.children?.length !== 0) void toggle(current.node)
        else if (current.path.length > 1) select(current.path.slice(0, -1))
        break
      case 'Enter':
        go(current.node)
        break
      case 'Escape':
        hide()
        break
      default:
        return
    }
    event.preventDefault()
  })
  resize.addEventListener('pointerdown', (event) => {
    const startY = event.clientY
    const startHeight = panel.offsetHeight
    resize.setPointerCapture(event.pointerId)
    const move = (e: PointerEvent) => setHeight(startHeight + startY - e.clientY)
    const up = () => {
      resize.removeEventListener('pointermove', move)
      resize.removeEventListener('pointerup', up)
    }
    resize.addEventListener('pointermove', move)
    resize.addEventListener('pointerup', up)
  })

  host.symbols.onDidChange(() => {
    if (state?.mode === 'outline') void loadOutline(state)
  })
  let cursorTimer: ReturnType<typeof setTimeout> | undefined
  host.editor.onDidChangeCursorPosition(() => {
    if (state?.mode !== 'outline') return
    clearTimeout(cursorTimer)
    cursorTimer = setTimeout(() => {
      followCursor()
      render()
    }, 150)
  })

  async function prepare(kind: 'call' | 'type', mode?: PanelMode): Promise<void> {
    const model = host.editor.getModel()
    const position = host.editor.getPosition()
    if (!model || !position) return
    const params = { textDocument: { uri: model.uri.toString(true) }, position: { line: position.lineNumber - 1, character: position.column - 1 } }
    try {
      const items = (await host.request(kind === 'call' ? 'textDocument/prepareCallHierarchy' : 'textDocument/prepareTypeHierarchy', params)) as Item[] | null
      if (!items?.length) return host.notify(t(kind === 'call' ? M.notOnMethod : M.notOnType))
      // Interfaces: who implements them; classes: what they extend (both one click apart).
      await switchTo(mode ?? (items[0].kind === 11 ? 'subtypes' : 'supertypes'), items[0])
      body.focus()
    } catch (error) {
      host.notify(String((error as Error)?.message ?? error), true)
    }
  }

  const ed = host.editor
  ed.addAction({
    id: 'orca-java.callHierarchy',
    label: t(M.showCallHierarchy),
    keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyH],
    contextMenuGroupId: 'navigation',
    contextMenuOrder: 10,
    run: () => prepare('call', 'incoming'),
  })
  ed.addAction({
    id: 'orca-java.typeHierarchy',
    label: t(M.showTypeHierarchy),
    contextMenuGroupId: 'navigation',
    contextMenuOrder: 11,
    run: () => prepare('type'),
  })
  ed.addAction({ id: 'orca-java.outline', label: t(M.showOutline), run: () => switchTo('outline') })
  ed.addAction({ id: 'orca-java.project', label: t(M.showProject), run: () => switchTo('project') })
  ed.addAction({
    id: 'orca-java.problems',
    label: t(M.showProblems),
    // Not Ctrl+Shift+M: Orca takes it (new markdown tab) before the editor sees it.
    keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyM],
    run: () => switchTo('problems'),
  })

  return {
    restore,
    hide,
    show: (mode: 'outline' | 'problems') => void switchTo(mode),
    get mode(): PanelMode | null {
      return state?.mode ?? null
    },
    /** Called whenever the panel redraws or closes. */
    onDidRender(listener: () => void): void {
      listeners.add(listener)
    },
    /** The worker says the project's problems changed. */
    problemsChanged(): void {
      if (state?.mode === 'problems') void loadProblems(state)
    },
    /** Development: the visible rows, and acting on the first row containing `text`. */
    rows: () => rows.map((r) => `${'  '.repeat(r.depth)}${r.node.children?.length === 0 ? '·' : r.node.expanded ? '▾' : '▸'} ${r.node.label} ${r.node.detail ?? ''}`.trimEnd()),
    act(text: string, how: 'open' | 'toggle'): void {
      const row = rows.find((r) => `${r.node.label} ${r.node.detail ?? ''}`.includes(text))
      if (!row) return console.warn(`[orca-java] debug tree row not found: ${text}`)
      select(row.path)
      if (how === 'open') go(row.node)
      else void toggle(row.node)
    },
  }
}

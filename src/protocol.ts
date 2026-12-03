// Messages between the editor frame and the plugin worker.
//
// The isolated frame's CSP is `connect-src 'self' data: blob:`, so it cannot open a socket to the
// worker. Everything goes through Orca's plugin bridge instead:
//   frame -> worker: `orca.plugin.request('lsp', { messages })`     (batched, in order)
//   worker -> frame: `orca.plugin.request('poll')` long-poll           (avoids panels.post limits)

export type JsonRpcId = number | string | null
export type LspMessage = {
  jsonrpc: '2.0'
  id?: JsonRpcId
  method?: string
  params?: any
  result?: any
  error?: { code: number; message: string; data?: any }
}

/** Custom notifications the worker adds to the poll stream; the frame consumes them itself. */
export const STATUS = 'orca-java/status'
export const REVEAL = 'orca-java/reveal'
/** Worker -> tab: apply these text edits to your file (part of a workspace edit). `{ uri, edits }` */
export const APPLY_EDITS = 'orca-java/applyEdits'
/** Worker -> tab: these files changed on disk. `{ uris }` */
export const FILES_CHANGED = 'orca-java/filesChanged'
/** Worker -> tab: project-wide problem totals changed. `{ errors, warnings }` */
export const PROBLEMS = 'orca-java/problems'
/** Worker -> tab: the project's run / debug / test session changed. `RunState` (worker/runner.ts) */
export const RUN = 'orca-java/run'
/** Worker -> tab: program output. `{ chunks: { category, text }[], reset? }` */
export const RUN_OUTPUT = 'orca-java/runOutput'
/** Worker -> tab: a file's breakpoints changed. `{ uri, breakpoints }` */
export const BREAKPOINTS = 'orca-java/breakpoints'
/** Worker -> tab: the file is about to be saved; run the save actions and answer `saveActionsDone`. `{ id, organize, format }` */
export const SAVE_ACTIONS = 'orca-java/saveActions'
/** Development only: `orca plugin dev request <dir> debug --data <DebugParams>` drives open editors. */
export const DEBUG = 'orca-java/debug'
export type DebugParams = {
  line?: number
  column?: number
  type?: string
  command?: string
  /** Arguments for `command` (run through editor.trigger instead of the action). */
  args?: unknown
  report?: boolean
  setLine?: string
  /** Select [startLine, startColumn, endLine, endColumn] (1-based). */
  select?: [number, number, number, number]
  /** Replace the whole document. */
  setText?: string
  /** Quick input: press Enter this many times, each time one is showing (multi-step prompts). */
  quickAccept?: number
  /** Quick input: type this into the one showing (e.g. the symbol search). */
  quickType?: string
  /** Code action menu: accept the first item whose text contains this. */
  pickAction?: string
  /** Rename input: the new name to accept once the rename box is up. */
  renameTo?: string
  /** Report the text of these lines (of the model on screen) too. */
  lines?: number[]
  /** Report where this text occurs in the model on screen (line:column). */
  find?: string
  /** Tree panel: open / expand-collapse the first row containing this text. */
  treeOpen?: string
  treeToggle?: string
  /** Run panel: [what, argument], e.g. ["toggleBreakpoint", 10], ["editBreakpoint", 10], ["debug"], ["next"], ["show", "tests"]. */
  run?: [string, unknown?]
  /** Report the theme variables and the context menu's colours. */
  theme?: boolean
  /** Log the "copy for agent" texts of this tab. */
  agentText?: boolean
  /** Press Enter in the open quick input box. */
  quickEnter?: boolean
  /** Only these fields of the report (Orca cuts long log lines). */
  fields?: string[]
  /** Click the first visible element matching this CSS selector. */
  click?: string
  /** Log the HTML and key styles of the first element matching this CSS selector (in the report). */
  html?: string
  /** Only the tab whose file URI contains this (case-insensitive) acts. */
  only?: string
  /** Milliseconds to wait before reporting (default 2500). */
  wait?: number
}

export type StatusParams = { text: string; state: 'starting' | 'importing' | 'ready' | 'error' }
export type Range = { start: { line: number; character: number }; end: { line: number; character: number } }

export type AttachInput = { text: string; path?: string }
export type AttachOutput =
  | {
      ok: true
      uri: string
      path: string
      relative: string
      root: string
      /** Whether the person trusts the workspace (a project not trusted gets the syntax server only); `askTrust`: ask now. */
      trust?: 'trusted' | 'untrusted' | 'unknown'
      askTrust?: boolean
      trustFolder?: string
      reveal: Range | null
      candidates: string[]
      panel?: unknown
      indentation?: { insertSpaces?: boolean; tabSize?: number; indentSize?: number }
    }
  | { ok: false; reason: string; candidates?: string[] }

/** `panel`: the asking tab's tree panel state, restored by the tab that opens the file. */
export type OpenInput = { uri: string; range?: Range; panel?: unknown }
export type OpenOutput = { ok: boolean; reason?: string }

export type ReadOutput = { files: { uri: string; text: string }[] }

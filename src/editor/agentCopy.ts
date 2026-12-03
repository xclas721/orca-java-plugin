// "Copy for agent": the code's place, this file's problems, the project's problems, as text to
// paste into an agent's prompt. The texts themselves are made in ../agentText.

import * as monaco from './monaco'
import type { Range } from '../protocol'
import { packageOf, problemsText, qualifiedName, referenceText, type AgentProblemFile, type AgentSeverity } from '../agentText'
import { pathAt, type DocumentSymbol, type SymbolSource } from './outline'
import { copyText } from './clipboard'
import { messages, t } from '../i18n'

const M = messages({
  copyReference: { en: 'Copy Reference for Agent', zh: '複製位置給 agent' },
  copyFileProblems: { en: 'Copy Problems in This File for Agent', zh: '複製這個檔案的問題給 agent' },
  copyProjectProblems: { en: 'Copy Project Problems for Agent', zh: '複製專案的問題給 agent' },
  copied: { en: 'Copied for the agent: {0}', zh: '已複製給 agent：{0}' },
  copyFailed: { en: 'Could not copy to the clipboard', zh: '無法複製到剪貼簿' },
  lines: { en: '{0} lines', zh: '{0} 行' },
  apiChanges: { en: 'Java: Public API Changes Since the Last Commit', zh: 'Java：和上次 commit 比，對外介面（API）改了什麼' },
  apiNoGit: { en: 'This project is not in a git repository', zh: '這個專案不在 git 版本庫裡' },
  apiNone: { en: 'No changes to the public API since the last commit', zh: '和上次 commit 比，對外介面沒有變' },
  apiCopyAll: { en: 'Copy all {0} change(s) for the agent', zh: '把 {0} 項變更全部複製給 agent' },
  apiPlaceholder: { en: 'Public API changes: pick one to open its file', zh: '對外介面的變更：選一項開啟它的檔案' },
  apiTruncated: { en: '(only the first 200 changed files)', zh: '（只看前 200 個改過的檔案）' },
  typeAdded: { en: 'new type', zh: '新的型別' },
  agentInstructions: { en: 'Java: Copy Agent Instructions (ask the language server)', zh: 'Java：複製給 agent 的說明（讓 agent 查語言伺服器）' },
  agentQueriesOff: { en: 'Agent queries are turned off (setting: Let agents ask the language server)', zh: '已關閉讓 agent 查語言伺服器（設定：Let agents ask the language server）' },
  typeRemoved: { en: 'type removed', zh: '型別被移除' },
})

type ApiChange = { type: string; kind: 'added' | 'removed' | 'typeAdded' | 'typeRemoved'; member?: string }
export type ApiChangesResult = { git: boolean; files: { uri: string; relative: string; changes: ApiChange[] }[]; truncated: boolean; text: string }

type Diagnostic = { range: Range; severity?: number; message: string; code?: unknown }

export type AgentCopyHost = {
  editor: monaco.editor.IStandaloneCodeEditor
  /** This tab's own file. */
  model: () => monaco.editor.ITextModel
  /** Workspace-relative path of a file URI, with forward slashes. */
  relative: (uri: string) => string
  symbols: SymbolSource
  problems: () => Promise<{ files: { uri: string; diagnostics: Diagnostic[] }[]; truncated: boolean }>
  read: (uris: string[]) => Promise<{ uri: string; text: string }[]>
  notify: (text: string, error?: boolean) => void
  apiChanges: () => Promise<ApiChangesResult>
  quick: () => any
  open: (uri: string) => void
  agentQueryInfo: () => Promise<{ enabled: boolean; command: string; script: string; usage: string }>
}

const LSP_SEVERITY: Record<number, AgentSeverity> = { 1: 'error', 2: 'warning', 3: 'info', 4: 'hint' }
const lineOf = (text: string | undefined, line: number) => text?.split(/\r?\n/)[line]

/** Copies `text`, and says so in the status bar. */
export async function copyForAgent(text: string, notify: (text: string, error?: boolean) => void): Promise<boolean> {
  const ok = await copyText(text)
  const first = text.split('\n')[0]
  notify(ok ? t(M.copied, first.length > 80 ? `${first.slice(0, 80)}… (${t(M.lines, text.split('\n').length)})` : first) : t(M.copyFailed), !ok)
  return ok
}

/** For an agent's instructions file (CLAUDE.md, AGENTS.md): how to ask the language server. */
export function agentInstructionsText(command: string, usage: string): string {
  const quoted = command.includes('"') || !/\s/.test(command) ? command : `"${command}"`
  return [
    '## Java language server',
    '',
    `The Java language server running in Orca answers questions about this code. Run \`${quoted} <command>\`:`,
    '',
    usage
      .split('\n')
      .slice(2)
      .map((line) => line.replace(/^  orca-java /, `  ${quoted} `))
      .join('\n'),
    '',
    'Use it instead of grep to find where something is declared, every place that uses or calls it (before renaming,',
    'changing or deleting it), what type a name has, and whether the code compiles right now (after editing).',
  ].join('\n')
}

export function registerAgentCopy(host: AgentCopyHost) {
  const { editor } = host

  async function reference(): Promise<string> {
    const shown = editor.getModel() ?? host.model()
    const selection = editor.getSelection() ?? new monaco.Selection(1, 1, 1, 1)
    const symbols: DocumentSymbol[] = await host.symbols.get().catch(() => [])
    const names: DocumentSymbol[] = []
    let level: DocumentSymbol[] | undefined = symbols
    for (const index of pathAt(symbols, selection.getStartPosition())) {
      names.push(level![index])
      level = level![index].children
    }
    const empty = selection.isEmpty()
    // A selection ending at the start of a line does not take that line.
    const endLine = !empty && selection.endColumn === 1 && selection.endLineNumber > selection.startLineNumber ? selection.endLineNumber - 1 : selection.endLineNumber
    // Over several lines, whole lines: the indentation stays right.
    const code = empty
      ? undefined
      : endLine > selection.startLineNumber
        ? shown.getValueInRange(new monaco.Range(selection.startLineNumber, 1, endLine, shown.getLineMaxColumn(endLine)))
        : shown.getValueInRange(selection)
    return referenceText({
      path: shown.uri.scheme === 'file' ? host.relative(shown.uri.toString()) : shown.uri.toString(),
      startLine: selection.startLineNumber,
      endLine: empty ? undefined : endLine,
      symbol: qualifiedName(packageOf(shown.getValue()), names) || undefined,
      code,
    })
  }

  function fileProblems(): string {
    const model = host.model()
    const markers = monaco.editor.getModelMarkers({ resource: model.uri })
    const severity = (s: monaco.MarkerSeverity): AgentSeverity => (s === monaco.MarkerSeverity.Error ? 'error' : s === monaco.MarkerSeverity.Warning ? 'warning' : s === monaco.MarkerSeverity.Info ? 'info' : 'hint')
    const path = host.relative(model.uri.toString())
    return problemsText(
      [
        {
          path,
          problems: markers.map((m) => ({
            line: m.startLineNumber,
            column: m.startColumn,
            severity: severity(m.severity),
            message: m.message,
            code: typeof m.code === 'string' ? m.code : m.code?.value,
            text: m.startLineNumber <= model.getLineCount() ? model.getLineContent(m.startLineNumber) : undefined,
          })),
        },
      ],
      { scope: path },
    )
  }

  async function projectProblems(): Promise<string> {
    const { files, truncated } = await host.problems()
    // The source lines of the files with errors (a few dozen at most), for context.
    const withErrors = files.filter((f) => f.diagnostics.some((d) => d.severity === 1)).slice(0, 40)
    const own = host.model()
    const texts = new Map<string, string>([[own.uri.toString(true).toLowerCase(), own.getValue()]])
    const missing = withErrors.map((f) => f.uri).filter((u) => !texts.has(u.toLowerCase()))
    if (missing.length) for (const file of await host.read(missing).catch(() => [])) texts.set(file.uri.toLowerCase(), file.text)
    const list: AgentProblemFile[] = files.map((file) => ({
      path: host.relative(file.uri),
      problems: file.diagnostics.map((d) => ({
        line: d.range.start.line + 1,
        column: d.range.start.character + 1,
        severity: LSP_SEVERITY[d.severity ?? 1] ?? 'info',
        message: d.message,
        code: d.code === undefined || d.code === null ? undefined : String(d.code),
        text: lineOf(texts.get(file.uri.toLowerCase()), d.range.start.line),
      })),
    }))
    const text = problemsText(list, { scope: 'the project' })
    return truncated ? `${text}\n(the language server listed only the first problems)` : text
  }

  const run = (make: () => string | Promise<string>) => async () => {
    try {
      await copyForAgent(await make(), host.notify)
    } catch (error) {
      host.notify(String((error as Error)?.message ?? error), true)
    }
  }
  const copyProjectProblems = run(projectProblems)

  /** What the uncommitted edits did to the public API, to look through or hand to an agent. */
  async function showApiChanges(): Promise<void> {
    try {
      const result = await host.apiChanges()
      if (!result.git) return host.notify(t(M.apiNoGit), true)
      if (!result.files.length) return host.notify(t(M.apiNone))
      const count = result.files.reduce((n, f) => n + f.changes.length, 0)
      const items: any[] = [{ label: t(M.apiCopyAll, count), description: result.truncated ? t(M.apiTruncated) : undefined, value: { copy: true } }]
      for (const file of result.files) {
        items.push({ type: 'separator', label: file.relative })
        for (const c of file.changes) {
          const removed = c.kind === 'removed' || c.kind === 'typeRemoved'
          items.push({
            label: `${removed ? '−' : '+'} ${c.member ?? c.type}`,
            description: c.member ? c.type : t(c.kind === 'typeAdded' ? M.typeAdded : M.typeRemoved),
            value: { uri: removed && c.kind === 'typeRemoved' ? null : file.uri },
          })
        }
      }
      const picked = (await host.quick().pick(items, { placeHolder: t(M.apiPlaceholder), matchOnDescription: true })) as { value?: { copy?: boolean; uri?: string | null } } | undefined
      if (picked?.value?.copy) await copyForAgent(result.text, host.notify)
      else if (picked?.value?.uri) host.open(picked.value.uri)
    } catch (error) {
      host.notify(String((error as Error)?.message ?? error), true)
    }
  }

  editor.addAction({ id: 'orca-java.copyReference', label: t(M.copyReference), contextMenuGroupId: '9_cutcopypaste', contextMenuOrder: 10, run: run(reference) })
  editor.addAction({ id: 'orca-java.copyFileProblems', label: t(M.copyFileProblems), contextMenuGroupId: '9_cutcopypaste', contextMenuOrder: 11, run: run(fileProblems) })
  editor.addAction({ id: 'orca-java.copyProjectProblems', label: t(M.copyProjectProblems), run: copyProjectProblems })
  editor.addAction({ id: 'orca-java.apiChanges', label: t(M.apiChanges), run: showApiChanges })
  editor.addAction({
    id: 'orca-java.agentInstructions',
    label: t(M.agentInstructions),
    run: run(async () => {
      const info = await host.agentQueryInfo()
      if (!info.enabled) throw new Error(t(M.agentQueriesOff))
      return agentInstructionsText(info.command, info.usage)
    }),
  })

  return {
    copyProjectProblems,
    /** Development: the texts, without the clipboard. */
    texts: async () => ({ reference: await reference(), fileProblems: fileProblems(), projectProblems: await projectProblems() }),
  }
}

// Small things around editing: save actions, a new class / interface / enum / record, going back to where a
// file was last looked at, imports for code pasted from another Java file, and organizing the
// imports of a whole project.

import * as monaco from './monaco'
import type { Range } from '../protocol'
import { messages, t } from '../i18n'
import { declaredPackage, newTypeText, parseTypeName, sourceFolderOf, type TypeKind } from '../newFile'

const M = messages({
  organizeProject: { en: 'Organize Imports in Project', zh: '整理專案所有檔案的匯入' },
  organizeProjectConfirm: { en: 'Organize the imports of every Java file in {0}? Unused imports are removed; ambiguous ones are left alone.', zh: '整理 {0} 所有 Java 檔的匯入？沒用到的會移除，有多個候選的不動。' },
  organizeProjectYes: { en: 'Organize imports', zh: '整理匯入' },
  cancel: { en: 'Cancel', zh: '取消' },
  organizing: { en: 'Organizing imports in {0}…', zh: '正在整理 {0} 的匯入…' },
  organized: { en: 'Organized the imports in {0}', zh: '已整理 {0} 的匯入' },
  newType: { en: 'New Java Class, Interface, Enum or Record…', zh: '新增 Java 類別、介面、列舉或 record…' },
  newTypeKind: { en: 'What to create', zh: '要建立什麼' },
  newTypePrompt: { en: 'Name, with its package (Enter creates the file and opens it)', zh: '名稱，含 package（Enter 建立檔案並打開）' },
  newTypeInvalid: { en: 'Not a Java name, e.g. demo.model.Customer', zh: '不是 Java 名稱，例如 demo.model.Customer' },
  newTypeFailed: { en: 'Could not create the file', zh: '無法建立檔案' },
  noSourceFolder: { en: 'The package of this file does not match its folder, so the source folder is unknown', zh: '這個檔案的 package 跟資料夾不符，找不到 source 資料夾' },
  goToTest: { en: 'Go to Test or Tested Class', zh: '跳到測試／被測類別' },
  noTestFound: { en: 'No test class found for this class (looked for names like {0}Test)', zh: '找不到這個類別的測試（找的是 {0}Test 這類名稱）' },
  noTargetFound: { en: 'No class found that this test is for', zh: '找不到這個測試對應的類別' },
  pickTest: { en: 'Tests of this class', zh: '這個類別的測試' },
  pickTarget: { en: 'Classes this test may be for', zh: '這個測試可能對應的類別' },
  otherProject: { en: 'another project', zh: '其他專案' },
  pastedImports: { en: 'Added {0} import(s) for the pasted code', zh: '已為貼上的程式碼加上 {0} 個匯入' },
})

type TextEdit = { range: Range; newText: string }

export type AssistHost = {
  editor: monaco.editor.IStandaloneCodeEditor
  model: () => monaco.editor.ITextModel
  readOnly: boolean
  /** The file on disk and its project. */
  file: string
  root: string
  request: (method: string, params: unknown) => Promise<any>
  command: (command: string, args: unknown[]) => Promise<any>
  editCommand: (command: string, args: unknown[]) => Promise<{ keep: TextEdit[] }>
  plugin: (op: string, input: Record<string, unknown>) => Promise<any>
  quick: () => { pick: (items: any[], options: any) => Promise<any>; input: (options: any) => Promise<string | undefined> }
  notify: (text: string, error?: boolean) => void
  /** Opens a file (in this tab's Orca workspace). */
  open: (uri: string) => void
}

/** Test sources by their folder, as Maven and Gradle lay them out. */
const inTestFolder = (file: string, root: string) => {
  const relative = file.toLowerCase().startsWith(root.toLowerCase()) ? file.slice(root.length) : file
  return /(^|[\\/])(test|tests|testFixtures|integrationTest|it)([\\/]|$)/i.test(relative)
}

const toRange = (r: Range) => new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1)

function applyEdits(model: monaco.editor.ITextModel, edits: TextEdit[]): void {
  if (!edits.length) return
  model.pushStackElement()
  model.pushEditOperations(null, edits.map((e) => ({ range: toRange(e.range), text: e.newText })), () => null)
  model.pushStackElement()
}

/** The text edits of a WorkspaceEdit for one file. */
function editsFor(edit: any, uri: monaco.Uri): TextEdit[] {
  const same = (u: string) => u.toLowerCase() === uri.toString(true).toLowerCase() || u.toLowerCase() === uri.toString().toLowerCase()
  const out: TextEdit[] = []
  for (const [u, edits] of Object.entries(edit?.changes ?? {})) if (same(u)) out.push(...(edits as TextEdit[]))
  for (const change of edit?.documentChanges ?? []) if (change?.textDocument && same(change.textDocument.uri)) out.push(...change.edits)
  return out
}

export function createEditorAssist(host: AssistHost) {
  const { editor } = host
  const own = () => editor.getModel() === host.model()

  // ---- save actions -------------------------------------------------------------------------
  async function saveActions(params: { id: number; organize: boolean; format: boolean; ranges?: { start: number; end: number }[] }): Promise<void> {
    const model = host.model()
    try {
      if (params.organize) {
        const edits = (await host.request('textDocument/willSaveWaitUntil', { textDocument: { uri: model.uri.toString(true) }, reason: 1 })) as TextEdit[] | null
        applyEdits(model, edits ?? [])
      }
      // The format action works on the model on screen; a library may be shown instead.
      if (params.format && own() && params.ranges) {
        // Changed lines only, last ones first so earlier ranges keep their line numbers.
        const options = model.getOptions()
        for (const r of [...params.ranges].sort((a, b) => b.start - a.start)) {
          const end = Math.min(r.end, model.getLineCount() - 1)
          if (r.start > end) continue
          const range = { start: { line: r.start, character: 0 }, end: { line: end, character: model.getLineMaxColumn(end + 1) - 1 } }
          const edits = (await host.request('textDocument/rangeFormatting', { textDocument: { uri: model.uri.toString(true) }, range, options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } })) as TextEdit[] | null
          applyEdits(model, edits ?? [])
        }
      } else if (params.format && own()) await editor.getAction('editor.action.formatDocument')?.run()
    } catch (error) {
      console.warn(`[orca-java] save actions: ${(error as Error)?.message ?? error}`)
    }
    await host.plugin('saveActionsDone', { id: params.id, text: model.getValue() }).catch(() => {})
  }

  // ---- a new class, interface, enum or record --------------------------------------------------
  // Orca does not tell an editor tab its file, so an empty new file cannot be filled in from the
  // tab; the file is made here instead, already declaring its package and type.
  async function newType(): Promise<void> {
    const source = host.model().getValue()
    const current = declaredPackage(source)
    const folder = sourceFolderOf(host.file, current)
    if (folder === null) return host.notify(t(M.noSourceFolder), true)
    const kinds: { label: string; kind: TypeKind }[] = [
      { label: 'class', kind: 'class' },
      { label: 'interface', kind: 'interface' },
      { label: 'enum', kind: 'enum' },
      { label: 'record', kind: 'record' },
    ]
    const picked = (await host.quick().pick(kinds, { placeHolder: t(M.newTypeKind) })) as { kind?: TypeKind } | undefined
    if (!picked?.kind) return
    const prefix = current ? `${current}.` : ''
    const typed = await host.quick().input({
      prompt: t(M.newTypePrompt),
      value: prefix,
      valueSelection: [prefix.length, prefix.length],
      validateInput: async (value: string) => (parseTypeName(value, current) ? undefined : t(M.newTypeInvalid)),
    })
    const parsed = typed === undefined ? null : parseTypeName(typed, current)
    if (!parsed) return
    const file = [folder, ...(parsed.pkg ? parsed.pkg.split('.') : []), `${parsed.name}.java`].join('/')
    const result = (await host.plugin('newFile', { path: file, text: newTypeText(parsed.pkg, parsed.name, picked.kind) }).catch((error) => ({ ok: false, reason: String(error?.message ?? error) }))) as { ok: boolean; reason?: string }
    if (!result.ok) host.notify(result.reason ?? t(M.newTypeFailed), true)
  }
  editor.addAction({ id: 'orca-java.newType', label: t(M.newType), contextMenuGroupId: '1_modification', contextMenuOrder: 20, run: () => newType() })

  // ---- where the file was last looked at ----------------------------------------------------
  let viewTimer: ReturnType<typeof setTimeout> | undefined
  const saveView = () => {
    clearTimeout(viewTimer)
    viewTimer = setTimeout(() => {
      if (!own()) return
      const state = editor.saveViewState()
      if (state) void host.plugin('viewState', { file: host.file, state: JSON.parse(JSON.stringify(state)) }).catch(() => {})
    }, 1000)
  }
  async function restoreView(): Promise<boolean> {
    try {
      const { state } = await host.plugin('viewState', { file: host.file })
      if (!state || !own()) return false
      editor.restoreViewState(state)
      return true
    } catch {
      return false
    }
  }

  // ---- imports for pasted code --------------------------------------------------------------
  const selectedText = () =>
    (editor.getSelections() ?? [])
      .filter((s) => !s.isEmpty())
      .map((s) => editor.getModel()!.getValueInRange(s))
      .join('\n')
  const onCopy = () => {
    const text = selectedText()
    const model = editor.getModel()
    if (text && model?.uri.scheme === 'file') void host.plugin('copied', { text, uri: model.uri.toString(true) }).catch(() => {})
  }
  editor.getDomNode()?.addEventListener('copy', onCopy, true)
  editor.getDomNode()?.addEventListener('cut', onCopy, true)

  editor.onDidPaste((event) => {
    const model = host.model()
    if (!own() || host.readOnly) return
    const text = model.getValueInRange(event.range)
    if (!text.trim()) return
    void (async () => {
      const { uri } = await host.plugin('copiedFrom', { text })
      if (!uri || uri.toLowerCase() === model.uri.toString(true).toLowerCase()) return
      // Let the paste reach the server first.
      await new Promise((resolve) => setTimeout(resolve, 400))
      const r = event.range
      const location = { uri: model.uri.toString(true), range: { start: { line: r.startLineNumber - 1, character: r.startColumn - 1 }, end: { line: r.endLineNumber - 1, character: r.endColumn - 1 } } }
      const options = model.getOptions()
      const result = await host.command('java.edit.handlePasteEvent', [JSON.stringify({ location, text, copiedDocumentUri: uri, formattingOptions: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } })])
      const edits = editsFor(result?.additionalEdit, model.uri)
      if (!edits.length) return
      applyEdits(model, edits)
      host.notify(t(M.pastedImports, edits.reduce((n, e) => n + (e.newText.match(/^import /gm)?.length ?? 0), 0) || edits.length))
    })().catch((error) => console.warn(`[orca-java] paste imports: ${error?.message ?? error}`))
  })

  // ---- organize imports in the whole project ------------------------------------------------
  const projectName = host.root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? host.root
  async function organizeProject(): Promise<void> {
    const picked = await host.quick().pick([{ label: t(M.organizeProjectYes), value: true }, { label: t(M.cancel), value: false }], { placeHolder: t(M.organizeProjectConfirm, projectName) })
    if (picked?.value !== true) return
    host.notify(t(M.organizing, projectName))
    try {
      const { keep } = await host.editCommand('java.edit.organizeImports', [monaco.Uri.file(host.root).toString()])
      applyEdits(host.model(), keep)
      host.notify(t(M.organized, projectName))
    } catch (error) {
      host.notify(String((error as Error)?.message ?? error), true)
    }
  }
  // ---- test <-> tested class (vscode-java-test's server finds them by name and relevance) ----------
  async function goToTestOrTarget(): Promise<void> {
    const toTest = !inTestFolder(host.file, host.root)
    const result = (await host.command('vscode.java.test.navigateToTestOrTarget', [host.model().uri.toString(true), toTest]).catch((error) => {
      host.notify(String(error?.message ?? error), true)
      return null
    })) as { items?: { simpleName: string; fullyQualifiedName: string; uri: string; relevance: number; outOfBelongingProject?: boolean }[] } | null
    if (!result) return
    const items = [...(result.items ?? [])].sort((a, b) => Number(!!a.outOfBelongingProject) - Number(!!b.outOfBelongingProject) || b.relevance - a.relevance)
    const base = host.file.split(/[\\/]/).pop()!.replace(/\.java$/i, '')
    if (!items.length) return host.notify(toTest ? t(M.noTestFound, base) : t(M.noTargetFound), true)
    if (items.length === 1) return host.open(items[0].uri)
    const picked = (await host.quick().pick(
      items.map((i) => ({ label: i.simpleName, description: i.fullyQualifiedName, detail: i.outOfBelongingProject ? t(M.otherProject) : undefined, uri: i.uri })),
      { placeHolder: t(toTest ? M.pickTest : M.pickTarget), matchOnDescription: true },
    )) as { uri?: string } | undefined
    if (picked?.uri) host.open(picked.uri)
  }
  editor.addAction({ id: 'orca-java.goToTest', label: t(M.goToTest), contextMenuGroupId: 'navigation', contextMenuOrder: 9, run: () => goToTestOrTarget() })

  editor.addAction({ id: 'orca-java.organizeImportsProject', label: t(M.organizeProject), contextMenuGroupId: '1_modification', contextMenuOrder: 10, run: () => organizeProject() })

  return {
    saveActions,
    newType,
    restoreView,
    /** Call once the tab shows its file: remembers the view from then on. */
    trackView(): void {
      editor.onDidChangeCursorPosition(saveView)
      editor.onDidScrollChange(saveView)
    },
    organizeProject,
  }
}

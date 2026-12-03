// JDT LS's client-side commands, which it puts on code actions when the client says it
// supports them (extendedClientCapabilities in worker/hub.ts): source actions that ask which fields
// or methods to use, and refactorings that need a follow-up (such as renaming what they extracted).
// Each one asks the server what can be chosen, lets the person pick in Monaco's quick input, then has
// the server build the edit; the worker applies the edit and hands back the part for this tab.

import * as monaco from './monaco'
import { IQuickInputService } from '@monaco/platform/quickinput/common/quickInput.js'
import type { Range } from '../protocol'
import { formatSignature, parseSignature } from './signature'
import { messages, t, type Message } from '../i18n'

const M = messages({
  cancel: { en: 'Cancel', zh: '取消' },
  replace: { en: 'Replace', zh: '取代' },
  regenerate: { en: 'Regenerate', zh: '重新產生' },
  continue: { en: 'Continue', zh: '繼續' },
  listSeparator: { en: ', ', zh: '、' },
  thisClass: { en: 'This class', zh: '這個類別' },
  toStringExists: { en: '{0} already has toString(). Replace it?', zh: '{0} 已經有 toString()，要取代嗎？' },
  pickToStringFields: { en: 'Select the fields to include in toString()', zh: '選擇要放進 toString() 的欄位' },
  noFields: { en: '{0} has no fields to use', zh: '{0} 沒有可用的欄位' },
  methodsExist: { en: '{0} already has {1}. Regenerate?', zh: '{0} 已經有 {1}，要重新產生嗎？' },
  pickHashCodeFields: { en: 'Select the fields to compare in hashCode() and equals()', zh: '選擇 hashCode() 和 equals() 要比較的欄位' },
  allHaveAccessors: { en: 'Every field already has a getter and setter', zh: '所有欄位都已經有 getter / setter' },
  pickAccessorFields: { en: 'Select the fields to generate getters and setters for', zh: '選擇要產生 getter / setter 的欄位' },
  noSuperConstructors: { en: 'No superclass constructor can be called', zh: '沒有可以呼叫的父類別建構函式' },
  pickSuperConstructors: { en: 'Select the superclass constructors to match', zh: '選擇要對應的父類別建構函式' },
  pickConstructorFields: { en: 'Select the fields the constructor initializes', zh: '選擇要由建構函式初始化的欄位' },
  noOverridable: { en: 'The superclass has no methods to override', zh: '父類別沒有可以覆寫的方法' },
  unimplementedIn: { en: '{0} · unimplemented', zh: '{0} · 未實作' },
  pickOverride: { en: 'Select the methods to override or implement in {0}', zh: '選擇要在 {0} 覆寫或實作的方法' },
  noDelegateFields: { en: 'No fields to delegate to', zh: '沒有可以委派的欄位' },
  pickDelegateField: { en: 'Select the field to delegate to', zh: '選擇要委派的欄位' },
  pickDelegateMethods: { en: 'Select the delegate methods to generate', zh: '選擇要產生的委派方法' },
  confirmRefactor: { en: 'This refactoring may change behavior. Continue?', zh: '這個重構可能改變程式行為。要繼續嗎？' },
  confirmRefactorDetail: { en: 'This refactoring may change behavior: {0}. Continue?', zh: '這個重構可能改變程式行為：{0}。要繼續嗎？' },
  unsupportedFollowUp: { en: 'Follow-up command {0} is not supported yet', zh: '還不支援後續指令 {0}' },
  pickScope: { en: 'Where should the field be initialized?', zh: '在哪裡初始化這個欄位？' },
  scopeField: { en: 'Field declaration', zh: '欄位宣告處' },
  scopeMethod: { en: 'Current method', zh: '目前的方法' },
  scopeConstructor: { en: 'Class constructors', zh: '建構函式' },
  noExpression: { en: 'No expression to extract at the cursor. Select some code first', zh: '游標這裡沒有可以擷取的運算式，請先選取一段程式碼' },
  pickExpressionMethod: { en: 'Select the expression to extract to a method', zh: '選擇要擷取成方法的運算式' },
  pickExpressionVariable: { en: 'Select the expression to extract to a variable', zh: '選擇要擷取成變數的運算式' },
  pickExpressionConstant: { en: 'Select the expression to extract to a constant', zh: '選擇要擷取成常數的運算式' },
  pickExpressionField: { en: 'Select the expression to extract to a field', zh: '選擇要擷取成欄位的運算式' },
  defaultPackage: { en: '(default package)', zh: '（預設套件）' },
  noInterfaceMembers: { en: 'This class has no public methods to put in an interface', zh: '這個類別沒有可以放進介面的 public 方法' },
  extractInterfaceMembers: { en: 'Extract Interface (1/3): Select the members to declare in the interface', zh: 'Extract Interface (1/3)：選擇要宣告在介面裡的成員' },
  extractInterfaceName: { en: 'Extract Interface (2/3): Name of the new interface', zh: 'Extract Interface (2/3)：新介面的名稱' },
  noInterfacePackage: { en: 'No package found for the new interface', zh: '找不到可以放新介面的套件' },
  extractInterfacePackage: { en: 'Extract Interface (3/3): Select the package for the new interface', zh: 'Extract Interface (3/3)：新介面要放在哪個套件' },
  changeSignaturePrompt: {
    en: 'Change Signature: edit it directly (name, return type, the order / types / names of parameters, throws; write a new parameter as "type name = default")',
    zh: 'Change Signature：直接修改（可改名稱、回傳類型、參數的順序／類型／名稱、throws；新增的參數寫成「類型 名稱 = 預設值」）',
  },
  changeSignatureFormat: { en: 'Format: [modifier] returnType name(type name, …) [throws exception, …]', zh: '格式：[modifier] 回傳類型 名稱(類型 名稱, …) [throws 例外狀況, …]' },
  noMovePackage: { en: 'No Java package to move it to', zh: '找不到可以搬過去的 Java 套件' },
  moveFileTo: { en: 'Move {0} to which package? (All references are updated)', zh: '把 {0} 搬到哪個套件？（會更新所有參考）' },
  noMoveMethodTarget: {
    en: 'No class to move this method to (it needs a field or parameter whose type is a class of the project)',
    zh: '這個方法沒有可以搬過去的類別（需要一個類型是專案類別的欄位或參數）',
  },
  field: { en: 'Field', zh: '欄位' },
  methodParameter: { en: 'Method parameter', zh: '方法參數' },
  moveMethodTo: { en: 'Move method {0} to which class?', zh: '把方法 {0} 搬到哪個類別？' },
  noOtherClass: { en: 'The project has no other class to move it to', zh: '專案裡沒有其他可以搬過去的類別' },
  moveStaticTo: { en: 'Move static member {0} to which class?', zh: '把 static 成員 {0} 搬到哪個類別？' },
  moveTypeNewFile: { en: 'Move {0} to a new file', zh: '把 {0} 搬到新檔案' },
  moveTypeOtherClass: { en: 'Move {0} to another class', zh: '把 {0} 搬到另一個類別' },
  moveHow: { en: 'How should it be moved?', zh: '要怎麼搬？' },
  moveTypeTo: { en: 'Move {0} to which class?', zh: '把 {0} 搬到哪個類別？' },
  noReferences: { en: 'No references', zh: '沒有參考' },
  noImplementations: { en: 'No implementations', zh: '沒有實作' },
  invalidName: { en: 'Enter a valid Java name', zh: '請輸入有效的 Java 名稱' },
})

type TextEdit = { range: Range; newText: string }
type VariableBinding = { bindingKey: string; name: string; type: string; isField: boolean; isSelected?: boolean }
type MethodBinding = { bindingKey: string; name: string; parameters: string[] }

export type JavaCommandHost = {
  editor: monaco.editor.IStandaloneCodeEditor
  /** The tab's own document. */
  model: () => monaco.editor.ITextModel
  /** A `java/...` request to JDT LS. */
  request: (method: string, params: unknown) => Promise<any>
  /** A `java/...` request whose result (or its `editField`) is a WorkspaceEdit the worker applies. */
  requestEdit: (method: string, params: unknown, editField?: string) => Promise<{ keep: TextEdit[]; rest: any }>
  notify: (text: string, error?: boolean) => void
  /** A file URI as a path relative to the project, for display. */
  relative: (uri: string) => string
  /** Peeks `locations` at `position` of `uri` (the Code Lens "N references" click). */
  showLocations: (uri: string, position: { line: number; character: number }, locations: { uri: string; range: Range }[]) => Promise<void>
}

export const JAVA_CLIENT_COMMANDS = [
  'java.action.generateToStringPrompt',
  'java.action.hashCodeEqualsPrompt',
  'java.action.generateAccessorsPrompt',
  'java.action.generateConstructorsPrompt',
  'java.action.generateDelegateMethodsPrompt',
  'java.action.overrideMethodsPrompt',
  'java.action.applyRefactoringCommand',
  'java.action.rename',
  'java.show.references',
  'java.show.implementations',
]

type Item<T> = { label: string; description?: string; picked?: boolean; value: T }

export function registerJavaCommands(host: JavaCommandHost): void {
  const { editor } = host

  const applyKeep = (edits: TextEdit[]) => {
    if (!edits.length) return
    const model = host.model()
    const range = (r: Range) => new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1)
    model.pushStackElement()
    model.pushEditOperations(editor.getSelections(), edits.map((e) => ({ range: range(e.range), text: e.newText })), () => null)
    model.pushStackElement()
  }

  const register = (id: string, run: (quick: any, ...args: any[]) => Promise<void>) => {
    monaco.editor.registerCommand(id, (accessor, ...args) => {
      const quick = accessor.get(IQuickInputService)
      return run(quick, ...args).catch((error) => host.notify(String(error?.message ?? error), true))
    })
  }

  /**
   * Check boxes, plus one keyboard shortcut over Monaco's picker: Enter with nothing checked takes the
   * highlighted row (Space in the filter box types a space instead of checking it).
   */
  function pickMany<T>(quick: any, items: Item<T>[], placeHolder: string): Promise<T[] | undefined> {
    return new Promise((resolve) => {
      const picker = quick.createQuickPick()
      picker.canSelectMany = true
      picker.matchOnDescription = true
      picker.placeholder = placeHolder
      picker.items = items
      picker.selectedItems = items.filter((item) => item.picked)
      let result: T[] | undefined
      // A multi-select picker highlights nothing until an arrow key: highlight the first match.
      picker.onDidChangeValue((value: string) => {
        const text = value.trim().toLowerCase()
        const first = text ? items.find((item) => `${item.label} ${item.description ?? ''}`.toLowerCase().includes(text)) : undefined
        if (first) setTimeout(() => (picker.activeItems = [first]))
      })
      picker.onDidAccept(() => {
        const chosen = (picker.selectedItems.length ? picker.selectedItems : picker.activeItems.slice(0, 1)) as Item<T>[]
        result = chosen.map((item) => item.value)
        picker.hide()
      })
      picker.onDidHide(() => {
        picker.dispose()
        resolve(result)
      })
      picker.show()
    })
  }

  async function pickOne<T>(quick: any, items: Item<T>[], placeHolder: string): Promise<T | undefined> {
    const picked = (await quick.pick(items, { placeHolder, matchOnDescription: true })) as Item<T> | undefined
    return picked?.value
  }

  /** An input box; `validate` returns a message while the text is not acceptable. */
  async function askText(quick: any, prompt: string, value: string, validate?: (value: string) => string | null): Promise<string | undefined> {
    const answer = (await quick.input({ prompt, value, validateInput: async (text: string) => validate?.(text) ?? undefined })) as string | undefined
    return answer?.trim() || undefined
  }

  const confirm = async (quick: any, question: string, yes: string) => (await pickOne(quick, [{ label: yes, value: true }, { label: t(M.cancel), value: false }], question)) === true

  const fieldItems = (fields: VariableBinding[], pickAll = false): Item<VariableBinding>[] =>
    fields.map((f) => ({ label: f.name, description: f.type, picked: pickAll || f.isSelected !== false, value: f }))

  const generate = async (method: string, params: unknown) => applyKeep((await host.requestEdit(method, params)).keep)

  register('java.action.generateToStringPrompt', async (quick, params) => {
    const status = await host.request('java/checkToStringStatus', params)
    if (status?.exists && !(await confirm(quick, t(M.toStringExists, status.type), t(M.replace)))) return
    const fields = status?.fields?.length ? await pickMany(quick, fieldItems(status.fields), t(M.pickToStringFields)) : []
    if (!fields) return
    await generate('java/generateToString', { context: params, fields })
  })

  register('java.action.hashCodeEqualsPrompt', async (quick, params) => {
    const status = await host.request('java/checkHashCodeEqualsStatus', params)
    if (!status?.fields?.length) return host.notify(t(M.noFields, status?.type ?? t(M.thisClass)))
    let regenerate = false
    if (status.existingMethods?.length) {
      if (!(await confirm(quick, t(M.methodsExist, status.type, status.existingMethods.join(t(M.listSeparator))), t(M.regenerate)))) return
      regenerate = true
    }
    const fields = await pickMany(quick, fieldItems(status.fields, true), t(M.pickHashCodeFields))
    if (!fields) return
    await generate('java/generateHashCodeEquals', { context: params, fields, regenerate })
  })

  register('java.action.generateAccessorsPrompt', async (quick, params) => {
    type AccessorField = { fieldName: string; isStatic: boolean; generateGetter: boolean; generateSetter: boolean; typeName: string }
    const accessors = (await host.request('java/resolveUnimplementedAccessors', params)) as AccessorField[] | null
    if (!accessors?.length) return host.notify(t(M.allHaveAccessors))
    const items = accessors.map((a) => ({
      label: a.fieldName,
      description: `${a.isStatic ? 'static ' : ''}${a.typeName} · ${[a.generateGetter && 'getter', a.generateSetter && 'setter'].filter(Boolean).join(', ')}`,
      picked: true,
      value: a,
    }))
    const chosen = await pickMany(quick, items, t(M.pickAccessorFields))
    if (!chosen?.length) return
    await generate('java/generateAccessors', { context: params, accessors: chosen })
  })

  register('java.action.generateConstructorsPrompt', async (quick, params) => {
    const status = await host.request('java/checkConstructorsStatus', params)
    const constructors: MethodBinding[] = status?.constructors ?? []
    if (!constructors.length) return host.notify(t(M.noSuperConstructors))
    let chosenConstructors = constructors
    if (constructors.length > 1) {
      const picked = await pickMany(
        quick,
        constructors.map((c) => ({ label: `${c.name}(${c.parameters.join(', ')})`, picked: true, value: c })),
        t(M.pickSuperConstructors),
      )
      if (!picked?.length) return
      chosenConstructors = picked
    }
    let fields: VariableBinding[] = []
    if (status?.fields?.length) {
      const picked = await pickMany(quick, fieldItems(status.fields), t(M.pickConstructorFields))
      if (!picked) return
      fields = picked
    }
    await generate('java/generateConstructors', { context: params, constructors: chosenConstructors, fields })
  })

  register('java.action.overrideMethodsPrompt', async (quick, params) => {
    type OverridableMethod = { bindingKey: string; name: string; parameters: string[]; unimplemented: boolean; declaringClass: string; declaringClassType: string }
    const result = await host.request('java/listOverridableMethods', params)
    const methods: OverridableMethod[] = result?.methods ?? []
    if (!methods.length) return host.notify(t(M.noOverridable))
    const items = methods.map((m) => ({
      label: `${m.name}(${m.parameters.join(', ')})`,
      description: m.unimplemented ? t(M.unimplementedIn, m.declaringClass) : m.declaringClass,
      picked: m.unimplemented,
      value: m,
    }))
    const chosen = await pickMany(quick, items, t(M.pickOverride, result.type))
    if (!chosen?.length) return
    await generate('java/addOverridableMethods', { context: params, overridableMethods: chosen })
  })

  register('java.action.generateDelegateMethodsPrompt', async (quick, params) => {
    type DelegateField = { field: VariableBinding; delegateMethods: MethodBinding[] }
    const status = await host.request('java/checkDelegateMethodsStatus', params)
    const fields: DelegateField[] = status?.delegateFields ?? []
    if (!fields.length) return host.notify(t(M.noDelegateFields))
    const field =
      fields.length === 1 ? fields[0] : await pickOne(quick, fields.map((f) => ({ label: f.field.name, description: f.field.type, value: f })), t(M.pickDelegateField))
    if (!field) return
    const methods = await pickMany(
      quick,
      field.delegateMethods.map((m) => ({ label: `${field.field.name}.${m.name}(${m.parameters.join(', ')})`, value: m })),
      t(M.pickDelegateMethods),
    )
    if (!methods?.length) return
    await generate('java/generateDelegateMethods', { context: params, delegateEntries: methods.map((delegateMethod) => ({ field: field.field, delegateMethod })) })
  })

  // ---- refactorings ----

  type RefactorResult = { errorMessage?: string; command?: { command: string; arguments?: any[] }; confirmationToken?: string }

  /**
   * Runs a refactoring request whose `edit` the worker applies. The server may first answer with a
   * confirmation token (the change can alter behaviour): ask, then send it again with the token.
   */
  async function refactor(quick: any, method: string, params: Record<string, unknown>): Promise<RefactorResult | undefined> {
    let { keep, rest } = await host.requestEdit(method, params, 'edit')
    if (rest?.confirmationToken) {
      const detail = String(rest.errorMessage ?? '').split('\n').filter(Boolean).slice(0, 3).join(' / ')
      if (!(await confirm(quick, detail ? t(M.confirmRefactorDetail, detail) : t(M.confirmRefactor), t(M.continue)))) return undefined
      ;({ keep, rest } = await host.requestEdit(method, { ...params, confirmationToken: rest.confirmationToken }, 'edit'))
    }
    if (rest?.errorMessage) {
      host.notify(rest.errorMessage, true)
      return undefined
    }
    applyKeep(keep)
    const next = rest?.command
    if (next?.command === 'java.action.rename') renameAt(next.arguments?.[0])
    else if (next?.command) host.notify(t(M.unsupportedFollowUp, next.command))
    return rest ?? {}
  }

  const emptyRange = (params: any) => {
    const r = params?.range
    return !!r && r.start.line === r.end.line && r.start.character === r.end.character
  }

  const pickScope = async (quick: any, scopes: unknown): Promise<string | null | undefined> => {
    if (!Array.isArray(scopes) || !scopes.length) return null
    if (scopes.length === 1) return scopes[0]
    return pickOne(quick, scopes.map((s: string) => ({ label: SCOPES[s] ? t(SCOPES[s]) : s, value: s })), t(M.pickScope))
  }

  /** The extract refactorings that can start from the cursor, with what to ask when there are several expressions. */
  const EXTRACT_WHAT: Record<string, Message> = {
    extractMethod: M.pickExpressionMethod,
    extractVariable: M.pickExpressionVariable,
    extractVariableAllOccurrence: M.pickExpressionVariable,
    extractConstant: M.pickExpressionConstant,
    extractField: M.pickExpressionField,
  }

  /** With nothing selected, the server proposes the expressions around the cursor. */
  async function inferExpression(quick: any, command: string, params: unknown): Promise<any | undefined> {
    const expressions = ((await host.request('java/inferSelection', { command, context: params })) ?? []) as { name: string; length: number; offset: number; params?: string[] }[]
    if (!expressions.length) {
      host.notify(t(M.noExpression))
      return undefined
    }
    if (expressions.length === 1) return expressions[0]
    return pickOne(quick, expressions.map((e) => ({ label: e.name, value: e })), t(EXTRACT_WHAT[command] ?? M.pickExpressionVariable))
  }

  type PackageNode = { displayName: string; uri?: string; path?: string; isParentOfSelectedFile?: boolean }
  const packageItems = (nodes: PackageNode[]): Item<PackageNode>[] =>
    [...nodes]
      .sort((a, b) => Number(!!b.isParentOfSelectedFile) - Number(!!a.isParentOfSelectedFile))
      .map((node) => ({
        label: `${node.isParentOfSelectedFile ? '* ' : ''}${node.displayName || t(M.defaultPackage)}`,
        description: node.uri ? host.relative(node.uri) : node.path,
        value: node,
      }))

  async function extractInterfaceArguments(quick: any, params: unknown): Promise<unknown[] | undefined> {
    type Member = { name: string; typeName: string; parameters?: string[]; handleIdentifier: string }
    const status = (await host.request('java/checkExtractInterfaceStatus', params)) as { members: Member[]; subTypeName: string; destinationResponse?: { destinations?: PackageNode[] } } | null
    if (!status?.members?.length) {
      host.notify(t(M.noInterfaceMembers))
      return undefined
    }
    const members = await pickMany(
      quick,
      status.members.map((m) => ({ label: m.parameters ? `${m.name}(${m.parameters.join(', ')})` : m.name, description: m.typeName, value: m.handleIdentifier })),
      t(M.extractInterfaceMembers),
    )
    if (!members?.length) return undefined
    const name = await askText(quick, t(M.extractInterfaceName), `I${status.subTypeName}`, validJavaName)
    if (!name) return undefined
    const destinations = status.destinationResponse?.destinations ?? []
    if (!destinations.length) {
      host.notify(t(M.noInterfacePackage), true)
      return undefined
    }
    const target = destinations.length === 1 ? destinations[0] : await pickOne(quick, packageItems(destinations), t(M.extractInterfacePackage))
    if (!target) return undefined
    return [members, name, target]
  }

  /** Change Signature: the whole signature in one input box, e.g. `public String greet(String name, int times) throws IOException`. */
  async function changeSignatureArguments(quick: any, params: unknown): Promise<unknown[] | undefined> {
    type Parameter = { type: string; name: string; defaultValue?: string; originalIndex: number }
    type Info = { methodIdentifier: string; modifier: string; returnType: string; methodName: string; parameters: Parameter[]; exceptions: { type: string; typeHandleIdentifier?: string }[]; errorMessage?: string }
    const info = (await host.request('java/getChangeSignatureInfo', params)) as Info | null
    if (!info) return undefined
    if (info.errorMessage) {
      host.notify(info.errorMessage, true)
      return undefined
    }
    const current = formatSignature(info.modifier, info.returnType, info.methodName, info.parameters, info.exceptions.map((e) => e.type))
    let parsed: ReturnType<typeof parseSignature> = null
    const text = await askText(quick, t(M.changeSignaturePrompt), current, (value) => {
      parsed = parseSignature(value)
      return parsed ? null : t(M.changeSignatureFormat)
    })
    if (!text || !(parsed = parseSignature(text))) return undefined
    if (text.trim() === current) return undefined
    const result = parsed as NonNullable<ReturnType<typeof parseSignature>>
    const used = new Set<number>()
    const parameters: Parameter[] = result.parameters.map((p) => {
      // A parameter keeps its identity by name; a renamed one by its position and type.
      let original = info.parameters.find((o) => o.name === p.name && !used.has(o.originalIndex))
      original ??= info.parameters.find((o, index) => index === result.parameters.indexOf(p) && o.type === p.type && !used.has(o.originalIndex) && !result.parameters.some((q) => q.name === o.name))
      if (original) used.add(original.originalIndex)
      return { type: p.type, name: p.name, defaultValue: p.defaultValue ?? original?.defaultValue ?? 'null', originalIndex: original ? original.originalIndex : -1 }
    })
    const exceptions = result.exceptions.map((type) => info.exceptions.find((e) => e.type === type) ?? { type, typeHandleIdentifier: null })
    const isDelegate = false
    const preview = false
    return [info.methodIdentifier, isDelegate, result.name, result.modifier, result.returnType, parameters, exceptions, preview]
  }

  register('java.action.applyRefactoringCommand', async (quick, command: string, params: any, commandInfo: any) => {
    if (command === 'moveFile') return commandInfo?.uri ? moveFile(quick, commandInfo.uri) : undefined
    if (command === 'moveInstanceMethod') return moveInstanceMethod(quick, params, commandInfo)
    if (command === 'moveStaticMember') return moveStaticMember(quick, params, commandInfo)
    if (command === 'moveType') return moveType(quick, params, commandInfo)

    const commandArguments: unknown[] = []
    if (command === 'extractField' || command === 'convertVariableToField') {
      if (command === 'extractField' && emptyRange(params)) {
        const expression = await inferExpression(quick, command, params)
        if (!expression) return
        const scope = await pickScope(quick, expression.params)
        if (scope === undefined) return
        if (scope) commandArguments.push(scope)
        commandArguments.push(expression)
      } else {
        const scope = await pickScope(quick, commandInfo?.initializedScopes)
        if (scope === undefined) return
        if (scope) commandArguments.push(scope)
      }
    } else if (command in EXTRACT_WHAT) {
      if (emptyRange(params)) {
        const expression = await inferExpression(quick, command, params)
        if (!expression) return
        commandArguments.push(expression)
      }
    } else if (command === 'extractInterface') {
      const chosen = await extractInterfaceArguments(quick, params)
      if (!chosen) return
      commandArguments.push(...chosen)
    } else if (command === 'changeSignature') {
      const chosen = await changeSignatureArguments(quick, params)
      if (!chosen) return
      commandArguments.push(...chosen)
    }
    const options = host.model().getOptions()
    await refactor(quick, 'java/getRefactorEdit', { command, context: params, options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces }, commandArguments })
  })

  // ---- Move ----

  const move = (quick: any, params: Record<string, unknown>) => refactor(quick, 'java/move', params)

  async function moveFile(quick: any, uri: string): Promise<void> {
    const response = (await host.request('java/getMoveDestinations', { moveKind: 'moveResource', sourceUris: [uri], params: null })) as { destinations?: PackageNode[]; errorMessage?: string } | null
    if (response?.errorMessage) return host.notify(response.errorMessage, true)
    if (!response?.destinations?.length) return host.notify(t(M.noMovePackage), true)
    const name = decodeURIComponent(uri).replace(/^.*[\\/]/, '')
    const target = await pickOne(quick, packageItems(response.destinations.filter((d) => !d.isParentOfSelectedFile)), t(M.moveFileTo, name))
    if (!target) return
    await move(quick, { moveKind: 'moveResource', sourceUris: [uri], params: null, destination: target, updateReferences: true })
  }

  async function moveInstanceMethod(quick: any, params: any, commandInfo: any): Promise<void> {
    const base = { moveKind: 'moveInstanceMethod', sourceUris: [params.textDocument.uri], params }
    const response = (await host.request('java/getMoveDestinations', base)) as { destinations?: { name: string; type: string; isField: boolean }[]; errorMessage?: string } | null
    if (response?.errorMessage) return host.notify(response.errorMessage, true)
    if (!response?.destinations?.length) return host.notify(t(M.noMoveMethodTarget), true)
    const target = await pickOne(
      quick,
      response.destinations.map((d) => ({ label: `${d.type} ${d.name}`, description: d.isField ? t(M.field) : t(M.methodParameter), value: d })),
      t(M.moveMethodTo, commandInfo?.displayName ?? ''),
    )
    if (!target) return
    await move(quick, { ...base, destination: target })
  }

  /** A class of the project (source only), for "move to another class". */
  async function pickClass(quick: any, placeHolder: string, projectName: string | null, exclude: Set<string>): Promise<unknown | undefined> {
    const types = ((await host.request('java/searchSymbols', { query: '*', projectName, sourceOnly: true })) ?? []) as { name: string; containerName?: string }[]
    const items = types
      .filter((t) => !exclude.has(t.containerName ? `${t.containerName}.${t.name}` : t.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => ({ label: t.name, description: t.containerName, value: t }))
    if (!items.length) {
      host.notify(t(M.noOtherClass), true)
      return undefined
    }
    return pickOne(quick, items, placeHolder)
  }

  async function moveStaticMember(quick: any, params: any, commandInfo: any): Promise<void> {
    const exclude = new Set<string>()
    if (commandInfo?.enclosingTypeName) {
      exclude.add(commandInfo.enclosingTypeName)
      // JDT's ASTNode kinds: 55 type, 71 enum, 81 annotation type.
      if ([55, 71, 81].includes(commandInfo.memberType)) exclude.add(`${commandInfo.enclosingTypeName}.${commandInfo.displayName}`)
    }
    const target = await pickClass(quick, t(M.moveStaticTo, commandInfo?.displayName ?? ''),commandInfo?.projectName ?? null, exclude)
    if (!target) return
    await move(quick, { moveKind: 'moveStaticMember', sourceUris: [params.textDocument.uri], params, destination: target })
  }

  async function moveType(quick: any, params: any, commandInfo: any): Promise<void> {
    const kinds: string[] = commandInfo?.supportedDestinationKinds ?? []
    if (!kinds.length) return
    const kind =
      kinds.length === 1
        ? kinds[0]
        : await pickOne(
            quick,
            kinds.map((k) => ({ label: t(k === 'newFile' ? M.moveTypeNewFile : M.moveTypeOtherClass, commandInfo.displayName), value: k })),
            t(M.moveHow),
          )
    if (!kind) return
    const base = { sourceUris: [params.textDocument.uri], params }
    if (kind === 'newFile') return void (await move(quick, { ...base, moveKind: 'moveTypeToNewFile' }))
    const exclude = new Set<string>()
    if (commandInfo.enclosingTypeName) {
      exclude.add(commandInfo.enclosingTypeName)
      exclude.add(`${commandInfo.enclosingTypeName}.${commandInfo.displayName}`)
    }
    const target = await pickClass(quick, t(M.moveTypeTo, commandInfo.displayName),commandInfo.projectName ?? null, exclude)
    if (!target) return
    await move(quick, { ...base, moveKind: 'moveTypeToClass', destination: target })
  }

  // ---- Code Lens ----

  for (const id of ['java.show.references', 'java.show.implementations']) {
    register(id, async (_quick, uri: string, position: { line: number; character: number }, locations: { uri: string; range: Range }[]) => {
      if (!Array.isArray(locations) || !locations.length) return host.notify(t(id.endsWith('references') ? M.noReferences : M.noImplementations))
      await host.showLocations(uri, position, locations)
    })
  }

  register('java.action.rename', async (_quick, position?: { uri?: string; offset?: number; length?: number }) => renameAt(position))

  /** After an extract refactoring: put the cursor on the new name and start renaming it. */
  function renameAt(position?: { uri?: string; offset?: number; length?: number }): void {
    const model = host.model()
    if (position?.uri && decodeURIComponent(position.uri).toLowerCase() !== model.uri.toString(true).toLowerCase()) return
    if (typeof position?.offset === 'number') {
      const start = model.getPositionAt(position.offset)
      const end = model.getPositionAt(position.offset + (position.length ?? 0))
      editor.setSelection(new monaco.Selection(start.lineNumber, start.column, end.lineNumber, end.column))
    }
    // Let the edit that came with the refactoring land first.
    setTimeout(() => void editor.getAction('editor.action.rename')?.run(), 50)
  }
}

const SCOPES: Record<string, Message> = {
  field: M.scopeField,
  method: M.scopeMethod,
  constructor: M.scopeConstructor,
}

const validJavaName = (value: string) => (/^[A-Za-z_$][\w$]*$/.test(value.trim()) ? null : t(M.invalidName))

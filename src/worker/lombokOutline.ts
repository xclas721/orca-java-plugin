// The members Lombok generates, added to JDT LS's outline (textDocument/documentSymbol).
//
// Lombok changes the compiler's AST, not the Java model JDT LS builds the outline from, so the
// outline shows `@Data class Person { String name; }` without getName(). This works the members out from the annotations in the source.
//
// Covered: @Getter/@Setter (class and field, AccessLevel.NONE), @Data, @Value, @ToString,
// @EqualsAndHashCode, @NoArgsConstructor/@RequiredArgsConstructor/@AllArgsConstructor (staticName),
// @Builder/@SuperBuilder (builder(), toBuilder), @With, @Accessors(fluent = true), and the logger
// annotations (@Slf4j, @Log4j2, ...). Not read: lombok.config (e.g. a project-wide accessors prefix).
//
// Generated symbols carry `lombok: true`, are listed after the real members, and point at the field
// they come from (or the annotation): the editor skips them when it asks "which member is the cursor in".

export type Position = { line: number; character: number }
export type Range = { start: Position; end: Position }
export type DocumentSymbol = {
  name: string
  detail?: string
  kind: number
  range: Range
  selectionRange: Range
  children?: DocumentSymbol[]
  lombok?: true
}

const KIND = { class: 5, method: 6, field: 8, constructor: 9, enum: 10, interface: 11, struct: 23 }

const LOGGERS: Record<string, string> = {
  Slf4j: 'Logger',
  XSlf4j: 'XLogger',
  Log: 'Logger',
  Log4j: 'Logger',
  Log4j2: 'Logger',
  CommonsLog: 'Log',
  JBossLog: 'Logger',
  Flogger: 'FluentLogger',
  CustomLog: 'Logger',
}
const CORE = ['Getter', 'Setter', 'Data', 'Value', 'ToString', 'EqualsAndHashCode', 'NoArgsConstructor', 'RequiredArgsConstructor', 'AllArgsConstructor', 'Builder', 'With', 'NonNull']
/** Which package each annotation lives in, for wildcard imports. */
const PACKAGES: Record<string, string[]> = {
  lombok: CORE,
  'lombok.experimental': ['SuperBuilder', 'Accessors', 'NonFinal', 'With', 'Wither'],
  'lombok.extern.slf4j': ['Slf4j', 'XSlf4j'],
  'lombok.extern.java': ['Log'],
  'lombok.extern.log4j': ['Log4j', 'Log4j2'],
  'lombok.extern.apachecommons': ['CommonsLog'],
  'lombok.extern.jbosslog': ['JBossLog'],
  'lombok.extern.flogger': ['Flogger'],
}

type Annotation = { name: string; args: string; start: number; end: number }
type Field = { symbol: DocumentSymbol; name: string; type: string; isStatic: boolean; isFinal: boolean; initialized: boolean; annotations: Annotation[] }

/** Blanks comments (and the inside of string / char literals when `strings`) without moving offsets. */
/** Comments become spaces; with `strings`, so do the insides of string and char literals (offsets kept). */
export function blank(text: string, strings: boolean): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const c = text[i]
    const next = text[i + 1]
    if (c === '/' && next === '/') {
      const end = text.indexOf('\n', i)
      const stop = end < 0 ? text.length : end
      out += ' '.repeat(stop - i)
      i = stop
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2)
      const stop = end < 0 ? text.length : end + 2
      out += text.slice(i, stop).replace(/[^\n]/g, ' ')
      i = stop
    } else if (c === '"' && text.startsWith('"""', i)) {
      const end = text.indexOf('"""', i + 3)
      const stop = end < 0 ? text.length : end + 3
      out += strings ? '"""' + text.slice(i + 3, stop - 3).replace(/[^\n]/g, ' ') + '"""' : text.slice(i, stop)
      i = stop
    } else if (c === '"' || c === "'") {
      let j = i + 1
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1
      const stop = Math.min(j + 1, text.length)
      out += strings ? c + ' '.repeat(Math.max(0, stop - i - 2)) + (stop - i >= 2 ? text[stop - 1] : '') : text.slice(i, stop)
      i = stop
    } else {
      out += c
      i++
    }
  }
  return out
}

/** The annotations in `code` (comments already blanked), with offsets relative to `base`. */
function annotationsIn(code: string, plain: string, base: number): Annotation[] {
  const found: Annotation[] = []
  const re = /@\s*([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(plain))) {
    if (m[1] === 'interface') continue
    let end = m.index + m[0].length
    let args = ''
    let j = end
    while (j < plain.length && /\s/.test(plain[j])) j++
    if (plain[j] === '(') {
      let depth = 0
      let k = j
      for (; k < plain.length; k++) {
        if (plain[k] === '(') depth++
        else if (plain[k] === ')' && --depth === 0) break
      }
      args = code.slice(j + 1, k)
      end = k + 1
      re.lastIndex = end
    }
    found.push({ name: m[1].replace(/\s+/g, ''), args, start: base + m.index, end: base + end })
  }
  return found
}

/** Simple annotation names that resolve to Lombok in this file. */
function lombokNames(text: string): Set<string> {
  const names = new Set<string>()
  for (const m of text.matchAll(/^\s*import\s+(lombok(?:\.[\w$]+)*)\s*\.\s*(\*|[\w$]+)\s*;/gm)) {
    if (m[2] === '*') for (const name of PACKAGES[m[1]] ?? []) names.add(name)
    else names.add(m[2])
  }
  return names
}

const offsetsOf = (text: string) => {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1)
  return {
    offset: (p: Position) => Math.min(text.length, (starts[p.line] ?? text.length) + p.character),
    position: (offset: number): Position => {
      let lo = 0
      let hi = starts.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (starts[mid] <= offset) lo = mid
        else hi = mid - 1
      }
      return { line: lo, character: offset - starts[lo] }
    },
  }
}

const capitalize = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)
const MODIFIERS = new Set(['public', 'protected', 'private', 'static', 'final', 'transient', 'volatile'])

/**
 * Adds the Lombok-generated members to each class in `symbols` (JDT LS's hierarchical outline of
 * `text`). Returns `symbols` unchanged when the file uses no Lombok.
 */
export function addLombokMembers(symbols: DocumentSymbol[], text: string): DocumentSymbol[] {
  if (!Array.isArray(symbols) || !/\blombok\b/.test(text)) return symbols
  const imported = lombokNames(text)
  const code = blank(text, false)
  const plain = blank(text, true)
  const { offset, position } = offsetsOf(text)
  const isLombok = (a: Annotation, simple: string) => a.name === simple ? imported.has(simple) : a.name.startsWith('lombok.') && a.name.endsWith(`.${simple}`)
  const find = (list: Annotation[], ...simple: string[]) => list.find((a) => simple.some((s) => isLombok(a, s)))
  const disabled = (a: Annotation | undefined) => !!a && /\bNONE\b/.test(a.args)
  const flag = (a: Annotation | undefined, key: string) => !!a && new RegExp(`\\b${key}\\s*=\\s*true\\b`).test(a.args)
  const stringArg = (a: Annotation | undefined, key: string) => (a ? (new RegExp(`\\b${key}\\s*=\\s*"([^"]*)"`).exec(a.args)?.[1] ?? '') : '')
  const header = (s: DocumentSymbol) => {
    const from = offset(s.range.start)
    const to = offset(s.selectionRange.start)
    return { from, code: code.slice(from, to), plain: plain.slice(from, to) }
  }

  function fieldOf(symbol: DocumentSymbol): Field {
    const h = header(symbol)
    const annotations = annotationsIn(h.code, h.plain, h.from)
    // The declaration without its annotations: modifiers, then the type.
    let rest = h.plain
    for (const a of [...annotations].reverse()) rest = rest.slice(0, a.start - h.from) + ' '.repeat(a.end - a.start) + rest.slice(a.end - h.from)
    const words = rest.trim().split(/\s+/)
    let i = 0
    const mods = new Set<string>()
    while (i < words.length && MODIFIERS.has(words[i])) mods.add(words[i++])
    let type = words.slice(i).join(' ').replace(/\s*([<>,\[\]])\s*/g, '$1').replace(/,/g, ', ').trim()
    // `int a, b;`: the second field's declaration starts at its own name; borrow the type before it.
    if (!type) type = /([\w$.<>\[\], ?]+?)\s+[\w$]+\s*(?:=[^,;]*)?,\s*$/.exec(plain.slice(Math.max(0, h.from - 200), h.from))?.[1]?.trim() ?? 'Object'
    const after = plain.slice(offset(symbol.selectionRange.end), offset(symbol.range.end) + 1)
    return {
      symbol,
      name: symbol.name,
      type,
      isStatic: mods.has('static'),
      isFinal: mods.has('final'),
      initialized: /^\s*(?:\[\s*\]\s*)*=/.test(after),
      annotations,
    }
  }

  function visit(type: DocumentSymbol): void {
    const children = type.children ?? []
    for (const child of children) if ([KIND.class, KIND.enum].includes(child.kind)) visit(child)
    if (type.kind !== KIND.class && type.kind !== KIND.enum) return
    const h = header(type)
    if (/\b(record|interface)\b/.test(h.plain.replace(/@\s*interface/g, ''))) return
    const own = annotationsIn(h.code, h.plain, h.from)
    const fields = children.filter((c) => c.kind === KIND.field).map(fieldOf)
    const usesLombok = (list: Annotation[]) => list.some((a) => a.name.startsWith('lombok.') || imported.has(a.name))
    if (!usesLombok(own) && !fields.some((f) => usesLombok(f.annotations))) return
    const methodNames = new Set(children.filter((c) => c.kind === KIND.method).map((c) => c.name.replace(/\(.*$/, '')))
    const hasConstructor = children.some((c) => c.kind === KIND.constructor)
    const className = type.name.replace(/<.*$/, '')
    const at = (start: number, end: number): Range => ({ start: position(start), end: position(end) })
    const added: DocumentSymbol[] = []
    const add = (name: string, kind: number, detail: string, range: Range, why: string) => {
      const base = name.replace(/\(.*$/, '')
      if (kind === KIND.method && methodNames.has(base)) return
      if (kind === KIND.method) methodNames.add(base)
      if (added.some((s) => s.name === name)) return
      added.push({ name, detail: `${detail}${detail ? "  " : ""}· @${why}`, kind, range, selectionRange: range, lombok: true })
    }
    const fieldRange = (f: Field) => f.symbol.selectionRange
    const annotationRange = (a: Annotation) => at(a.start, a.end)

    const data = find(own, 'Data')
    const value = find(own, 'Value')
    const classGetter = find(own, 'Getter')
    const classSetter = find(own, 'Setter')
    const classWith = find(own, 'With', 'Wither')
    const accessors = find(own, 'Accessors')
    const fluent = flag(accessors, 'fluent')
    const instance = fields.filter((f) => !f.isStatic && !f.name.startsWith('$'))
    const finalOf = (f: Field) => f.isFinal || (!!value && !find(f.annotations, 'NonFinal'))

    // Accessors, in field order.
    for (const f of fields) {
      const fieldAccessors = find(f.annotations, 'Accessors') ?? accessors
      const fluentHere = fieldAccessors ? flag(fieldAccessors, 'fluent') : fluent
      const getter = find(f.annotations, 'Getter') ?? (f.isStatic ? undefined : classGetter ?? data ?? value)
      if (getter && !disabled(getter)) {
        const bool = f.type === 'boolean'
        const name = fluentHere ? f.name : bool ? (/^is[A-Z]/.test(f.name) ? f.name : `is${capitalize(f.name)}`) : `get${capitalize(f.name)}`
        add(`${name}()`, KIND.method, ` : ${f.type}`, fieldRange(f), getter.name.replace(/^.*\./, ''))
      }
      const setter = find(f.annotations, 'Setter') ?? (f.isStatic || finalOf(f) ? undefined : classSetter ?? data)
      if (setter && !disabled(setter) && !finalOf(f)) {
        const bare = f.type === 'boolean' && /^is[A-Z]/.test(f.name) ? f.name.slice(2) : capitalize(f.name)
        add(`${fluentHere ? f.name : `set${bare}`}(${f.type})`, KIND.method, fluentHere ? ` : ${className}` : ' : void', fieldRange(f), setter.name.replace(/^.*\./, ''))
      }
      const wither = find(f.annotations, 'With', 'Wither') ?? (f.isStatic ? undefined : classWith)
      if (wither && !disabled(wither) && !(finalOf(f) && f.initialized)) {
        const bare = f.type === 'boolean' && /^is[A-Z]/.test(f.name) ? f.name.slice(2) : capitalize(f.name)
        add(`with${bare}(${f.type})`, KIND.method, ` : ${className}`, fieldRange(f), wither.name.replace(/^.*\./, ''))
      }
    }

    // Constructors.
    const all = instance.filter((f) => !(finalOf(f) && f.initialized))
    const required = instance.filter((f) => !f.initialized && (finalOf(f) || !!find(f.annotations, 'NonNull')))
    const explicit = find(own, 'NoArgsConstructor', 'RequiredArgsConstructor', 'AllArgsConstructor')
    const constructor = (a: Annotation, params: Field[], why: string) => {
      const list = params.map((f) => f.type).join(', ')
      const staticName = stringArg(a, 'staticName')
      if (staticName) add(`${staticName}(${list})`, KIND.method, ` : ${className}`, annotationRange(a), why)
      else add(`${className}(${list})`, KIND.constructor, '', annotationRange(a), why)
    }
    for (const a of own) {
      if (isLombok(a, 'NoArgsConstructor')) constructor(a, [], 'NoArgsConstructor')
      else if (isLombok(a, 'RequiredArgsConstructor')) constructor(a, required, 'RequiredArgsConstructor')
      else if (isLombok(a, 'AllArgsConstructor')) constructor(a, all, 'AllArgsConstructor')
    }
    const builder = find(own, 'Builder', 'SuperBuilder')
    if (!hasConstructor && !explicit) {
      if (data) constructor({ ...data, args: stringArg(data, 'staticConstructor') ? `staticName = "${stringArg(data, 'staticConstructor')}"` : '' }, required, 'Data')
      else if (value) constructor({ ...value, args: stringArg(value, 'staticConstructor') ? `staticName = "${stringArg(value, 'staticConstructor')}"` : '' }, all, 'Value')
      else if (builder && isLombok(builder, 'Builder')) constructor({ ...builder, args: '' }, all, 'Builder')
    }

    // Object methods, builder, logger.
    const toString = find(own, 'ToString') ?? data ?? value
    if (toString) add('toString()', KIND.method, ' : String', annotationRange(toString), toString.name.replace(/^.*\./, ''))
    const equality = find(own, 'EqualsAndHashCode') ?? data ?? value
    if (equality) {
      add('equals(Object)', KIND.method, ' : boolean', annotationRange(equality), equality.name.replace(/^.*\./, ''))
      add('hashCode()', KIND.method, ' : int', annotationRange(equality), equality.name.replace(/^.*\./, ''))
    }
    if (builder) {
      const why = builder.name.replace(/^.*\./, '')
      const builderName = stringArg(builder, 'builderMethodName') || 'builder'
      const builderType = stringArg(builder, 'builderClassName') || `${className}Builder`
      add(`${builderName}()`, KIND.method, ` : ${builderType}`, annotationRange(builder), why)
      if (flag(builder, 'toBuilder')) add('toBuilder()', KIND.method, ` : ${builderType}`, annotationRange(builder), why)
    }
    for (const a of own) {
      const simple = a.name.replace(/^.*\./, '')
      if (LOGGERS[simple] && isLombok(a, simple) && !children.some((c) => c.kind === KIND.field && c.name === 'log')) {
        if (!added.some((s) => s.name === 'log')) added.unshift({ name: 'log', detail: ` : ${LOGGERS[simple]}  · @${simple}`, kind: KIND.field, range: annotationRange(a), selectionRange: annotationRange(a), lombok: true })
      }
    }
    if (added.length) type.children = [...children, ...added]
  }

  for (const symbol of symbols) visit(symbol)
  return symbols
}

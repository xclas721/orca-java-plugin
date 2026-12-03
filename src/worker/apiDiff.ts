// "What did this change do to the public API": the public and protected members of each type in a
// file, before (git's HEAD) and after (the text now), compared. Read from the source text alone
// (comments and string contents blanked first), so it needs no build and works on the HEAD version
// that no language server has open. Parameter names, annotations and field initializers are left
// out: changing them does not change the API.

import { blank } from './lombokOutline'

/** Type name (nested ones as Outer.Inner) -> its API member signatures. */
export type ApiSurface = Map<string, Set<string>>
export type ApiChange = { type: string; kind: 'added' | 'removed' | 'typeAdded' | 'typeRemoved'; member?: string }

const TYPE_HEADER = /(?:^|[\s;{}])((?:(?:public|protected|private|static|final|abstract|sealed|non-sealed|strictfp)\s+)*)(class|interface|enum|record|@interface)\s+([A-Za-z_$][\w$]*)/g

/** Removes annotations (with their arguments) from a declaration. */
function stripAnnotations(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '@' && /[A-Za-z_]/.test(text[i + 1] ?? '') && !text.startsWith('@interface', i)) {
      let j = i + 1
      while (j < text.length && /[\w$.]/.test(text[j])) j++
      while (j < text.length && /\s/.test(text[j])) j++
      if (text[j] === '(') {
        let depth = 0
        for (; j < text.length; j++) {
          if (text[j] === '(') depth++
          else if (text[j] === ')' && --depth === 0) {
            j++
            break
          }
        }
      }
      out += ' '
      i = j - 1
    } else out += text[i]
  }
  return out
}

/** The text without what is in parentheses (annotation arguments, parameter lists). */
function outsideParens(text: string): string {
  let out = ''
  let depth = 0
  for (const c of text) {
    if (c === '(') depth++
    else if (c === ')') depth = Math.max(0, depth - 1)
    else if (depth === 0) out += c
  }
  return out
}

/** Splits on commas that are not inside <...> or (...). */
function topLevelSplit(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  let previous = ''
  for (const c of text) {
    if ('<([{'.includes(c)) depth++
    // The > of a lambda's -> closes nothing.
    else if ('>)]}'.includes(c) && !(c === '>' && previous === '-')) depth--
    previous = c
    if (c === ',' && depth === 0) {
      parts.push(current)
      current = ''
    } else current += c
  }
  if (current.trim()) parts.push(current)
  return parts
}

const squash = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .replace(/([<([]) /g, '$1')
    .replace(/ ([>)\],])/g, '$1')
    .replace(/ ?, ?/g, ', ')
    .replace(/ ?\.\.\. ?/g, '... ')
    .trim()

/** A member declaration's API form, or null when it is not public / protected (or not a member). */
function memberSignature(raw: string, typeName: string, inInterface: boolean): string | null {
  const text = squash(stripAnnotations(raw).replace(/\bdefault\b(?=[^(]*\()/, ''))
  if (!text || /^(static|\{)$/.test(text)) return null
  const visible = /\b(public|protected)\b/.test(text) || (inInterface && !/\bprivate\b/.test(text))
  if (!visible) return null
  const paren = text.indexOf('(')
  // In an interface `public` and `abstract` (and `static final` on fields) go without saying: spelled out or
  // not, the API is the same.
  const implied = inInterface ? ['public', 'abstract'] : []
  const keep = (mods: string, field = false) =>
    mods
      .split(' ')
      .filter((m) => ['public', 'protected', 'static', 'abstract', 'final'].includes(m) && !implied.includes(m) && !(field && inInterface && (m === 'static' || m === 'final')))
      .join(' ')
  if (paren >= 0 && !text.slice(0, paren).includes('=')) {
    // Method or constructor: [modifiers] [<T>] [type] name(params) [throws X, Y]
    const head = text.slice(0, paren).trim()
    const close = text.lastIndexOf(')')
    const params = topLevelSplit(text.slice(paren + 1, close))
      .map((p) => p.trim().replace(/\bfinal\s+/g, ''))
      .map((p) => p.replace(/\s+[A-Za-z_$][\w$]*(\[\])*$/, (m) => m.match(/\[\]/g)?.join('') ?? ''))
    const throwsPart = /\bthrows\s+(.+)$/.exec(text.slice(close + 1))?.[1]
    const words = head.split(' ')
    const name = words.pop()!
    const mods = words.filter((w) => /^(public|protected|private|static|abstract|final|synchronized|native|default)$/.test(w))
    const rest = words.slice(mods.length).join(' ')
    const signature = `${keep(mods.join(' '))} ${rest} ${name}(${params.join(', ')})${throwsPart ? ` throws ${squash(throwsPart)}` : ''}`
    return squash(signature.replace(new RegExp(`^(\\S+ )*${typeName}\\(`), (m) => m))
  }
  // Field(s): [modifiers] type a [= x], b
  const declaration = text.replace(/=.*$/, '').trim()
  const words = declaration.split(' ')
  const name = words.pop()
  if (!name || !/^[A-Za-z_$][\w$]*$/.test(name)) return null
  const mods = words.filter((w) => /^(public|protected|private|static|final|transient|volatile)$/.test(w))
  // No type: not a field (a record's compact constructor, `public P {`).
  if (words.length === mods.length) return null
  return squash(`${keep(mods.join(' '), true)} ${words.slice(mods.length).join(' ')} ${name}`)
}

/** The API surface of a Java source. */
export function apiSurface(source: string): ApiSurface {
  const text = blank(source, true)
  const surface: ApiSurface = new Map()
  // Types by the brace depth of their body.
  const stack: { name: string; depth: number; kind: string; visible: boolean; constants: boolean }[] = []
  const headers: { at: number; name: string; kind: string; visible: boolean }[] = []
  for (const m of text.matchAll(TYPE_HEADER)) headers.push({ at: (m.index ?? 0) + m[0].length, name: m[3], kind: m[2], visible: /\b(public|protected)\b/.test(m[1]) })
  let depth = 0
  let start = 0
  let pendingType: (typeof headers)[number] | null = null
  let parens = 0
  let initializer: number | null = null
  const addConstants = (top: (typeof stack)[number], segment: string) => {
    top.constants = false
    for (const constant of topLevelSplit(segment)) {
      const name = /^\s*([A-Za-z_$][\w$]*)/.exec(stripAnnotations(constant))?.[1]
      if (name && top.visible) surface.get(top.name)?.add(`constant ${name}`)
    }
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    while (headers.length && headers[0].at <= i) pendingType = headers.shift()!
    if (c === '(') parens++
    else if (c === ')') parens--
    if (parens > 0) continue
    // Inside a field's initializer ({1, 2}, an anonymous class, a lambda body): only its braces count.
    if (initializer !== null) {
      if (c === '{') depth++
      else if (c === '}' && --depth === initializer) initializer = null
      continue
    }
    const top = stack[stack.length - 1]
    const inBody = top && depth === top.depth
    if (top?.constants && depth >= top.depth && !pendingType) {
      // Inside an enum's constant list (constant bodies included) until its first ';' or its end.
      if (c === '{') depth++
      else if (c === '}' && depth > top.depth) depth--
      else if ((c === ';' || c === '}') && depth === top.depth) {
        addConstants(top, text.slice(start, i))
        if (c === '}') {
          depth--
          stack.pop()
        }
        start = i + 1
      }
      continue
    }
    if (c === '{') {
      if (pendingType) {
        const outer = stack.map((s) => s.name).join('.')
        const name = outer ? `${outer}.${pendingType.name}` : pendingType.name
        const visible = (pendingType.visible || top?.kind === 'interface') && (stack.length === 0 || top.visible)
        stack.push({ name, depth: depth + 1, kind: pendingType.kind, visible, constants: pendingType.kind === 'enum' })
        if (visible && !surface.has(name)) surface.set(name, new Set())
        if (visible && pendingType.kind === 'record') {
          // A record's components are its public accessors.
          const components = /^\s*(?:<[^{]*?>)?\s*\(([^{]*?)\)/.exec(text.slice(pendingType.at, i))?.[1] ?? ''
          for (const component of topLevelSplit(components)) {
            const words = squash(stripAnnotations(component)).split(' ')
            const field = words.pop()
            if (field && words.length) surface.get(name)!.add(`public ${words.join(' ')} ${field}()`)
          }
        }
        pendingType = null
      } else if (inBody && outsideParens(text.slice(start, i)).includes('=')) {
        // A field's initializer: the declaration goes on to its ';'.
        initializer = depth
        depth++
        continue
      } else if (inBody) {
        const signature = memberSignature(text.slice(start, i), top.name.split('.').pop()!, top.kind === 'interface' || top.kind === '@interface')
        if (signature && top.visible) surface.get(top.name)?.add(signature)
      }
      depth++
      start = i + 1
    } else if (c === '}') {
      depth--
      if (top && depth < top.depth) stack.pop()
      start = i + 1
    } else if (c === ';' && inBody) {
      const segment = text.slice(start, i)
      for (const part of topLevelSplit(segment).map((p, n, all) => (n === 0 ? p : `${all[0].replace(/[A-Za-z_$][\w$]*\s*(=.*)?$/, '').trim()} ${p.trim()}`))) {
        const signature = memberSignature(part, top.name.split('.').pop()!, top.kind === 'interface' || top.kind === '@interface')
        if (signature && top.visible) surface.get(top.name)?.add(signature)
      }
      start = i + 1
    }
  }
  return surface
}

/** What changed between two versions of a file's API. */
export function apiChanges(before: string | null, after: string | null): ApiChange[] {
  const a = before === null ? new Map() : apiSurface(before)
  const b = after === null ? new Map() : apiSurface(after)
  const out: ApiChange[] = []
  for (const [type, members] of a) {
    if (!b.has(type)) {
      out.push({ type, kind: 'typeRemoved' })
      continue
    }
    for (const m of members) if (!b.get(type)!.has(m)) out.push({ type, kind: 'removed', member: m })
  }
  for (const [type, members] of b) {
    if (!a.has(type)) {
      out.push({ type, kind: 'typeAdded' })
      continue
    }
    for (const m of members) if (!a.get(type)!.has(m)) out.push({ type, kind: 'added', member: m })
  }
  return out
}

/** The changes as text for an agent's prompt (or a commit message, or a reviewer). */
export function apiChangesText(files: { relative: string; changes: ApiChange[] }[]): string {
  if (!files.length) return 'No changes to the public API since the last commit.'
  const lines = ['Public API changes since the last commit (public and protected members; parameter names, annotations and bodies not compared):']
  for (const file of files) {
    lines.push('', file.relative)
    for (const c of file.changes) {
      if (c.kind === 'typeAdded') lines.push(`  + type ${c.type}`)
      else if (c.kind === 'typeRemoved') lines.push(`  - type ${c.type}`)
      else lines.push(`  ${c.kind === 'added' ? '+' : '-'} ${c.type}: ${c.member}`)
    }
  }
  return lines.join('\n')
}

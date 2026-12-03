// Change Signature is edited as one line of text: the method's signature as Java writes it.

export type SignatureParameter = { type: string; name: string; defaultValue?: string }
const VISIBILITY = ['public', 'protected', 'private']

export function formatSignature(modifier: string, returnType: string, name: string, parameters: SignatureParameter[], exceptions: string[]): string {
  const head = [VISIBILITY.includes(modifier) ? modifier : '', returnType, name].filter(Boolean).join(' ')
  return `${head}(${parameters.map((p) => `${p.type} ${p.name}`).join(', ')})${exceptions.length ? ` throws ${exceptions.join(', ')}` : ''}`
}

/** Splits at commas outside `<...>` (generic arguments). */
function splitTopLevel(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const c of text) {
    if (c === '<' || c === '(') depth++
    else if (c === '>' || c === ')') depth--
    if (c === ',' && depth === 0) {
      parts.push(current)
      current = ''
    } else current += c
  }
  if (current.trim() || parts.length) parts.push(current)
  return parts.map((p) => p.trim())
}

/** `[modifier] returnType name(type name [= default], ...) [throws A, B]`; null when it does not read as one. */
export function parseSignature(text: string): { modifier: string; returnType: string; name: string; parameters: SignatureParameter[]; exceptions: string[] } | null {
  const open = text.indexOf('(')
  const close = text.lastIndexOf(')')
  if (open < 0 || close < open) return null
  const head = /^\s*(?:(public|protected|private)\s+)?(\S.*?)\s+([A-Za-z_$][\w$]*)\s*$/.exec(text.slice(0, open))
  if (!head) return null
  const tail = text.slice(close + 1).trim()
  const throws = tail ? /^throws\s+(.+)$/.exec(tail) : null
  if (tail && !throws) return null
  const parameters: SignatureParameter[] = []
  for (const part of splitTopLevel(text.slice(open + 1, close))) {
    const m = /^(\S.*?)\s+([A-Za-z_$][\w$]*)(?:\s*=\s*(.+))?$/.exec(part)
    if (!m) return null
    parameters.push({ type: m[1].trim(), name: m[2], ...(m[3] ? { defaultValue: m[3].trim() } : {}) })
  }
  if (new Set(parameters.map((p) => p.name)).size !== parameters.length) return null
  return { modifier: head[1] ?? '', returnType: head[2].trim(), name: head[3], parameters, exceptions: throws ? splitTopLevel(throws[1]).filter(Boolean) : [] }
}

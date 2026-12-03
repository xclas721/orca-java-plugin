// A new Java type's file: where it goes (the source folder of the file the person is in, plus the
// package) and what it starts with.

export type TypeKind = 'class' | 'interface' | 'enum' | 'record'

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/

/** The package a Java source declares, past comments. */
export function declaredPackage(source: string): string {
  return /^\s*package\s+([\w.]+)\s*;/m.exec(source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''))?.[1] ?? ''
}

/** The source folder of `file` in package `pkg`: `.../src/main/java` for `.../src/main/java/demo/A.java` in `demo`. */
export function sourceFolderOf(file: string, pkg: string): string | null {
  const parts = file.replace(/\\/g, '/').split('/').slice(0, -1)
  const pkgParts = pkg ? pkg.split('.') : []
  if (pkgParts.length > parts.length) return null
  const tail = parts.slice(parts.length - pkgParts.length)
  if (tail.join('/').toLowerCase() !== pkgParts.join('/').toLowerCase()) return null
  return parts.slice(0, parts.length - pkgParts.length).join('/')
}

/**
 * What the person typed: a qualified name (`demo.model.Foo`), or a bare name (`Foo`) for the
 * current package. The input box starts with the current package, so both read naturally.
 */
export function parseTypeName(input: string, currentPackage: string): { pkg: string; name: string } | null {
  const text = input.trim().replace(/\.java$/i, '')
  if (!text) return null
  const parts = text.split('.')
  const name = parts.pop()!
  if (!IDENTIFIER.test(name) || !parts.every((p) => IDENTIFIER.test(p))) return null
  return { pkg: parts.length ? parts.join('.') : currentPackage, name }
}

/** The file's text. */
export function newTypeText(pkg: string, name: string, kind: TypeKind): string {
  const header = pkg ? `package ${pkg};\n\n` : ''
  const body = kind === 'record' ? `public record ${name}() {\n\n}\n` : `public ${kind} ${name} {\n\n}\n`
  return header + body
}

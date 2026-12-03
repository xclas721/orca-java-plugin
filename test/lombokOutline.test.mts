// Offline checks of the Lombok members added to the outline.
// Run: npm test
import { addLombokMembers, type DocumentSymbol, type Position } from '../src/worker/lombokOutline'

let failures = 0
const eq = (actual: unknown, expected: unknown, what: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) {
    failures++
    console.log(`  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`)
  }
}

const positionOf = (text: string, offset: number): Position => {
  const before = text.slice(0, offset).split('\n')
  return { line: before.length - 1, character: before[before.length - 1].length }
}

/**
 * A JDT-like outline: each type's range starts at its first annotation and ends at its closing
 * brace; each field's range runs from its annotations to its semicolon; selection ranges are names.
 */
function outline(text: string): DocumentSymbol[] {
  const symbol = (kind: number, name: string, start: number, nameAt: number, end: number): DocumentSymbol => ({
    name,
    kind,
    range: { start: positionOf(text, start), end: positionOf(text, end) },
    selectionRange: { start: positionOf(text, nameAt), end: positionOf(text, nameAt + name.length) },
    children: [],
  })
  const startOf = (at: number) => {
    // Back over annotation lines and modifiers to the start of the declaration.
    let lineStart = text.lastIndexOf('\n', at - 1) + 1
    while (lineStart > 0) {
      const prev = text.lastIndexOf('\n', lineStart - 2) + 1
      const line = text.slice(prev, lineStart)
      if (!/^\s*@/.test(line) || /[;{}]/.test(line)) break
      lineStart = prev
    }
    return lineStart + (/^\s*/.exec(text.slice(lineStart))?.[0].length ?? 0)
  }
  const roots: DocumentSymbol[] = []
  // A method or constructor body: a scope whose contents are not members.
  const body = (): DocumentSymbol => ({ name: '', kind: 0, range: { start: positionOf(text, 0), end: positionOf(text, 0) }, selectionRange: { start: positionOf(text, 0), end: positionOf(text, 0) }, children: [] })
  const stack: { symbol: DocumentSymbol; depth: number }[] = []
  let depth = 0
  const re = /\b(class|enum|record|interface)\s+(\w+)|\{|\}|^\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*(?:(?:private|public|protected|static|final|transient)\s+)*([\w<>\[\], ?]+?)\s+(\w+)\s*(=[^;]*)?;|^\s*(?:public\s+)?(\w+)\s*\(([^)]*)\)\s*\{|^\s*(?:public\s+)?[\w<>]+\s+(\w+)\(([^)]*)\)\s*\{/gm
  let m: RegExpExecArray | null
  let pendingType: DocumentSymbol | null = null
  while ((m = re.exec(text))) {
    const parent = stack[stack.length - 1]?.symbol
    const push = (s: DocumentSymbol) => (parent ? parent.children!.push(s) : roots.push(s))
    if (m[1]) {
      const nameAt = m.index + m[0].indexOf(m[2], m[1].length)
      pendingType = symbol(m[1] === 'enum' ? 10 : m[1] === 'interface' ? 11 : 5, m[2], startOf(m.index), nameAt, nameAt)
      push(pendingType)
    } else if (m[0] === '{') {
      depth++
      if (pendingType) stack.push({ symbol: pendingType, depth })
      pendingType = null
    } else if (m[0] === '}') {
      const top = stack[stack.length - 1]
      if (top && top.depth === depth) {
        top.symbol.range.end = positionOf(text, m.index + 1)
        stack.pop()
      }
      depth--
    } else if (m[4] && parent && stack[stack.length - 1].depth === depth) {
      const nameAt = m.index + m[0].lastIndexOf(m[4], m[0].length - (m[5]?.length ?? 0) - 1)
      push(symbol(8, m[4], startOf(nameAt), nameAt, m.index + m[0].length))
    } else if (m[6] && parent && m[6] === parent.name) {
      const nameAt = m.index + m[0].indexOf(m[6])
      push(symbol(9, `${m[6]}(${m[7].split(',').filter(Boolean).map((p) => p.trim().split(/\s+/)[0]).join(', ')})`, startOf(nameAt), nameAt, nameAt))
      depth++
      stack.push({ symbol: body(), depth })
    } else if (m[8] && parent) {
      const nameAt = m.index + m[0].indexOf(m[8] + '(')
      push(symbol(6, `${m[8]}(${m[9].split(',').filter(Boolean).map((p) => p.trim().split(/\s+/)[0]).join(', ')})`, startOf(nameAt), nameAt, nameAt))
      depth++
      stack.push({ symbol: body(), depth })
    }
  }
  return roots
}

const generated = (text: string, type?: string) => {
  const symbols = addLombokMembers(outline(text), text)
  const find = (list: DocumentSymbol[]): DocumentSymbol | undefined => {
    for (const s of list) {
      if (!type || s.name === type) return s
      const inner = find(s.children ?? [])
      if (inner) return inner
    }
  }
  return (find(symbols)?.children ?? []).filter((c) => c.lombok).map((c) => c.name)
}

// ---- @Data ----------------------------------------------------------------------------------------
eq(
  generated(`package demo.model;

import lombok.Data;

@Data
public class Person {
    private String name;
    private int age;
    private boolean active;
    private final long id;
    private static int count;
}
`),
  ['getName()', 'setName(String)', 'getAge()', 'setAge(int)', 'isActive()', 'setActive(boolean)', 'getId()', 'Person(long)', 'toString()', 'equals(Object)', 'hashCode()'],
  '@Data: accessors (is for boolean, no setter for final, nothing for static), required-args constructor, toString / equals / hashCode',
)
{
  const text = 'import lombok.Data;\n\n@Data\nclass P {\n    private String name;\n}\n'
  const p = addLombokMembers(outline(text), text)[0]
  const getter = p.children!.find((c) => c.name === 'getName()')!
  eq([getter.kind, getter.detail, getter.selectionRange.start.line], [6, ' : String  · @Data', 4], 'a getter: a method, its type and annotation, pointing at the field')
  const ctor = p.children!.find((c) => c.kind === 9)!
  eq([ctor.name, ctor.selectionRange.start], ['P()', { line: 2, character: 0 }], 'the constructor points at @Data')
  eq(p.children!.findIndex((c) => c.lombok), 1, 'generated members come after the real ones')
}

// ---- what is already written wins, and what lombok does not see --------------------------------
eq(
  generated(`import lombok.Data;
@Data
class P {
    private String name;
    public P(String name) { this.name = name; }
    public String getName() { return name; }
}
`),
  ['setName(String)', 'toString()', 'equals(Object)', 'hashCode()'],
  'a written getter and constructor are not added again',
)
eq(generated('class P {\n    private String name;\n}\n'), [], 'no lombok: nothing')
eq(generated('import com.example.Data;\n@Data\nclass P {\n    private String name;\n}\n'), [], 'another @Data is not Lombok')
eq(generated('@lombok.Getter\nclass P {\n    private String name;\n}\n'), ['getName()'], 'a qualified annotation needs no import')
eq(generated('import lombok.*;\n@Getter @Setter\nclass P {\n    private String name; // @Setter(AccessLevel.NONE)\n}\n'), ['getName()', 'setName(String)'], 'a wildcard import; annotations in comments do not count')

// ---- field-level, AccessLevel.NONE, fluent accessors ---------------------------------------------
eq(
  generated(`import lombok.*;
@Getter
@Setter
class P {
    @Setter(AccessLevel.NONE) private String id;
    @Getter(AccessLevel.NONE) private String secret;
    private boolean isOpen;
}
`),
  ['getId()', 'setSecret(String)', 'isOpen()', 'setOpen(boolean)'],
  'AccessLevel.NONE turns one accessor off; an isX boolean keeps its name',
)
eq(generated('import lombok.Getter;\nclass P {\n    @Getter private static int count;\n    private int other;\n}\n'), ['getCount()'], 'a field-level getter, also on a static field')
eq(generated('import lombok.Getter;\nimport lombok.experimental.Accessors;\n@Getter @Accessors(fluent = true)\nclass P {\n    private String name;\n}\n'), ['name()'], '@Accessors(fluent = true)')

// ---- @Value, constructors, builder, with, logger --------------------------------------------------
eq(
  generated('import lombok.Value;\n@Value\nclass Point {\n    int x;\n    int y;\n}\n'),
  ['getX()', 'getY()', 'Point(int, int)', 'toString()', 'equals(Object)', 'hashCode()'],
  '@Value: getters only, all-args constructor',
)
eq(
  generated('import lombok.*;\n@NoArgsConstructor\n@AllArgsConstructor(staticName = "of")\n@RequiredArgsConstructor\nclass P {\n    private final String id;\n    private final String kind = "x";\n    @NonNull private String name;\n    private String note;\n}\n'),
  ['P()', 'of(String, String, String)', 'P(String, String)'],
  'explicit constructors: initialized finals are left out, @NonNull is required, staticName makes a factory',
)
eq(
  generated('import lombok.Builder;\n@Builder(toBuilder = true)\nclass Order {\n    private String id;\n    private int qty;\n}\n'),
  ['Order(String, int)', 'builder()', 'toBuilder()'],
  '@Builder: builder(), toBuilder(), the all-args constructor',
)
eq(generated('import lombok.With;\nclass P {\n    @With private final String name;\n}\n'), ['withName(String)'], '@With')
eq(generated('import lombok.extern.slf4j.Slf4j;\n@Slf4j\nclass Service {\n    void run() {\n    }\n}\n'), ['log'], '@Slf4j: the log field')

// ---- nested types, records ----------------------------------------------------------------------
eq(generated('import lombok.Data;\nclass Outer {\n    @Data\n    static class Inner {\n        private String a;\n    }\n}\n', 'Inner'), ['getA()', 'setA(String)', 'Inner()', 'toString()', 'equals(Object)', 'hashCode()'], 'a nested class')
eq(generated('import lombok.Builder;\n@Builder\nrecord R(String a) {\n}\n'), [], 'records are left alone')

console.log(failures ? `${failures} failure(s)` : 'lombok outline ok')
process.exit(failures ? 1 : 0)

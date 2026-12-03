// Offline checks of reading .editorconfig indentation (src/worker/editorConfig.ts).
// Run: npm test
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { editorConfigIndentation, editorConfigWhitespace, globRegex, intellijIndentation, parseIntellijCodeStyle, projectIndentation } from '../src/worker/editorConfig'

let failures = 0
const eq = (actual: unknown, expected: unknown, what: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) {
    failures++
    console.log(`  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`)
  }
}

const matches = (glob: string, paths: string[]) => paths.filter((p) => globRegex(glob).test(p))
eq(matches('*', ['A.java', 'src/A.java']), ['A.java', 'src/A.java'], 'glob *: any file in any folder')
eq(matches('*.java', ['A.java', 'src/main/A.java', 'A.kt']), ['A.java', 'src/main/A.java'], 'glob *.java')
eq(matches('*.{java,kt}', ['A.java', 'B.kt', 'C.xml']), ['A.java', 'B.kt'], 'glob with braces')
eq(matches('src/**/*.java', ['src/main/A.java', 'test/A.java', 'src/A.java']), ['src/main/A.java'], 'glob with a folder: anchored to the .editorconfig folder')
eq(matches('[A-B]*.java', ['A.java', 'B.java', 'C.java']), ['A.java', 'B.java'], 'glob with a character class')
eq(matches('[z-a].java', ['a.java']), [], 'an impossible character class: matches nothing, does not throw')
eq(matches('file{0..99999999999}.java', ['file12.java']), ['file12.java'], 'a huge number range: any number')
eq(matches('file{1..3}.java', ['file2.java', 'file4.java', 'file12.java']), ['file2.java'], 'a number range')
eq(matches('{src,test}/**/*.java', ['src/a/A.java', 'test/A.java', 'lib/A.java']), ['src/a/A.java'], 'braces and ** together')
eq(matches('/src/*.java', ['src/A.java', 'x/src/A.java']), ['src/A.java'], 'a leading slash: anchored')
{
  // Built to make a backtracking regular expression take hours; the repository writes both sides.
  const started = Date.now()
  const evil = '*a'.repeat(30) + '**a'.repeat(30) + 'b'
  const name = 'a'.repeat(250) + '/' + 'a'.repeat(250)
  matches(evil, [name, `x/${name}`])
  matches('[{a*,a*}{a*,a*}{a*,a*}{a*,a*}{a*,a*}{a*,a*}x]', [name])
  eq(Date.now() - started < 2000, true, `hostile globs finish quickly (${Date.now() - started} ms)`)
  const spaces = 'x' + ' '.repeat(200_000) + 'y'
  const trimStart = Date.now()
  eq(editorConfigWhitespace(spaces, { trim_trailing_whitespace: 'true' }), spaces, 'a long run of spaces inside a line is kept')
  eq(Date.now() - trimStart < 1000, true, 'trimming stays linear on a long run of spaces')
}

const both = { trim_trailing_whitespace: 'true', insert_final_newline: 'true' }
eq(editorConfigWhitespace('a  \n\tb\t\nc', both), 'a\n\tb\nc\n', 'trailing spaces and tabs trimmed, final newline added')
eq(editorConfigWhitespace('a \r\nb', both), 'a\r\nb\r\n', 'CRLF kept, and used for the final newline')
eq(editorConfigWhitespace('a  \n', {}), 'a  \n', 'not asked: unchanged')
eq(editorConfigWhitespace('', both), '', 'an empty file stays empty')

const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-java-ec-'))
try {
  const java = path.join(dir, 'ws', 'app', 'src', 'A.java')
  mkdirSync(path.dirname(java), { recursive: true })
  writeFileSync(java, 'class A {}\n')
  const ws = path.join(dir, 'ws')
  eq(editorConfigIndentation(java, ws), {}, 'no .editorconfig: nothing said')
  writeFileSync(path.join(dir, '.editorconfig'), 'root = true\n[*]\nindent_style = tab\n')
  eq(editorConfigIndentation(java, ws), {}, 'files above the workspace are not read')
  writeFileSync(path.join(ws, '.editorconfig'), '# team\nroot = true\n\n[*]\nindent_style = space\nindent_size = 4\n\n[*.java]\nindent_size = 2\n')
  eq(editorConfigIndentation(java, ws), { insertSpaces: true, indentSize: 2, tabSize: 2 }, 'a later section wins; tab_width follows indent_size')
  writeFileSync(path.join(ws, 'app', '.editorconfig'), '[*.java]\nindent_style = tab\ntab_width = 8\nindent_size = tab\n')
  eq(editorConfigIndentation(java, ws), { insertSpaces: false, tabSize: 8, indentSize: 8 }, 'a nearer file wins; indent_size = tab means the tab width')
  writeFileSync(path.join(ws, 'app', '.editorconfig'), 'root = true\n[*.xml]\nindent_size = 3\n')
  eq(editorConfigIndentation(java, ws), {}, 'root = true: nothing above it is read')

  const styles = path.join(ws, '.idea', 'codeStyles')
  mkdirSync(styles, { recursive: true })
  writeFileSync(path.join(styles, 'Project.xml'), '<component name="ProjectCodeStyleConfiguration">\n  <code_scheme name="Project" version="173">\n    <codeStyleSettings language="XML">\n      <indentOptions>\n        <option name="INDENT_SIZE" value="3" />\n      </indentOptions>\n    </codeStyleSettings>\n    <codeStyleSettings language="JAVA">\n      <indentOptions>\n        <option name="INDENT_SIZE" value="2" />\n        <option name="CONTINUATION_INDENT_SIZE" value="4" />\n      </indentOptions>\n    </codeStyleSettings>\n  </code_scheme>\n</component>\n')
  writeFileSync(path.join(styles, 'codeStyleConfig.xml'), '<component name="ProjectCodeStyleConfiguration">\n  <state>\n    <option name="USE_PER_PROJECT_SETTINGS" value="false" />\n  </state>\n</component>\n')
  eq(intellijIndentation(java, ws), {}, 'IntelliJ: a project style the project does not use is ignored')
  writeFileSync(path.join(styles, 'codeStyleConfig.xml'), '<component name="ProjectCodeStyleConfiguration">\n  <state>\n    <option name="USE_PER_PROJECT_SETTINGS" value="true" />\n  </state>\n</component>\n')
  eq(intellijIndentation(java, ws), { insertSpaces: true, indentSize: 2, tabSize: 4 }, 'IntelliJ: the Java section, not the XML one')
  eq(projectIndentation(java, ws), { insertSpaces: true, indentSize: 2, tabSize: 4 }, 'no .editorconfig indentation: IntelliJ fills in')
  writeFileSync(path.join(ws, 'app', '.editorconfig'), 'root = true\n[*.java]\nindent_size = 8\n')
  eq(projectIndentation(java, ws), { insertSpaces: true, indentSize: 8, tabSize: 8 }, '.editorconfig wins where it says something')
  eq(parseIntellijCodeStyle('<codeStyleSettings language="JAVA"><indentOptions><option name="USE_TAB_CHARACTER" value="true" /></indentOptions></codeStyleSettings>', '<option name="USE_PER_PROJECT_SETTINGS" value="true" />'), { insertSpaces: false, indentSize: 4, tabSize: 4 }, 'IntelliJ: tabs')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log(failures ? `${failures} failure(s)` : 'editorconfig ok')
process.exit(failures ? 1 : 0)

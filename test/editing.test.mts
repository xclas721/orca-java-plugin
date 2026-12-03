// Offline checks of the editing helpers: a new file's text, the project's format-on-save setting,
// remembered view states.
// Run: npm test
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { declaredPackage, newTypeText, parseTypeName, sourceFolderOf } from '../src/newFile'
import { projectFormatOnSave } from '../src/worker/javaConfig'
import { ViewStates } from '../src/worker/viewStates'

let failures = 0
const eq = (actual: unknown, expected: unknown, what: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) {
    failures++
    console.log(`  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`)
  }
}

// ---- a new type ----------------------------------------------------------------------------------
eq(declaredPackage('/* package x; */\npackage demo.app;\nclass A {}'), 'demo.app', 'the declared package, past comments')
eq(sourceFolderOf('C:\\p\\src\\main\\java\\demo\\app\\Foo.java', 'demo.app'), 'C:/p/src/main/java', 'source folder from the file and its package')
eq(sourceFolderOf('/p/src/Foo.java', ''), '/p/src', 'the default package')
eq(sourceFolderOf('/p/src/other/Foo.java', 'demo'), null, 'a package that does not match the folder')
eq(parseTypeName('demo.model.Customer', 'demo'), { pkg: 'demo.model', name: 'Customer' }, 'a qualified name')
eq(parseTypeName('Customer', 'demo'), { pkg: 'demo', name: 'Customer' }, 'a bare name goes in the current package')
eq(parseTypeName(' demo.Customer.java ', 'x'), { pkg: 'demo', name: 'Customer' }, 'spaces and .java are dropped')
eq(parseTypeName('demo.', 'demo'), null, 'no name yet')
eq(parseTypeName('demo.my-model.Customer', 'demo'), null, 'not a package name')
eq(newTypeText('demo', 'Customer', 'class'), 'package demo;\n\npublic class Customer {\n\n}\n', 'a class in its package')
eq(newTypeText('', 'Main', 'interface'), 'public interface Main {\n\n}\n', 'the default package has no package line')
eq(newTypeText('demo', 'Point', 'record'), 'package demo;\n\npublic record Point() {\n\n}\n', 'a record')

// ---- the project's format on save ------------------------------------------------------------------
{
  const root = mkdtempSync(path.join(os.tmpdir(), 'orca-java-fos-'))
  try {
    eq(projectFormatOnSave(root), null, 'no .vscode/settings.json')
    mkdirSync(path.join(root, '.vscode'))
    const write = (text: string) => writeFileSync(path.join(root, '.vscode', 'settings.json'), text)
    write('{ // team rules\n "editor.formatOnSave": true }')
    eq(projectFormatOnSave(root), true, 'editor.formatOnSave, with comments')
    write('{ "editor.formatOnSave": true, "[java]": { "editor.formatOnSave": false } }')
    eq(projectFormatOnSave(root), false, '[java] wins')
    write('{ "java.format.enabled": true }')
    eq(projectFormatOnSave(root), null, 'not said')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// ---- remembered view states ----------------------------------------------------------------------
{
  const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-java-views-'))
  const file = path.join(dir, 'state', 'views.json')
  try {
    const views = new ViewStates(file)
    views.set('C:\\P\\A.java', { cursor: 1 })
    views.set('C:\\p\\b.java', { cursor: 2 })
    eq(views.get('c:\\p\\a.java'), { cursor: 1 }, 'kept per file, case does not matter')
    views.flush()
    eq(existsSync(file), true, 'written to disk')
    eq(new ViewStates(file).get('C:\\p\\B.java'), { cursor: 2 }, 'read back by the next worker')
    for (let i = 0; i < 310; i++) views.set(`C:\\p\\F${i}.java`, { i })
    views.flush()
    const kept = JSON.parse(readFileSync(file, 'utf8')) as unknown[]
    eq(kept.length, 300, 'only the most recent 300 files')
    eq(new ViewStates(file).get('C:\\p\\A.java'), null, 'the oldest are dropped')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log(failures ? `${failures} failure(s)` : 'editing ok')
process.exit(failures ? 1 : 0)

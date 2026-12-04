// Offline checks of the "copy for agent" texts.
// Run: npm test
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { outputText, packageOf, problemsText, qualifiedName, referenceText, testFailuresText, trimTrace } from '../src/agentText'
import { createAgentWatch, editedJavaFiles, errorsOf, introduced } from '../src/worker/agentWatch'

let failures = 0
const eq = (actual: unknown, expected: unknown, what: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) {
    failures++
    console.log(`  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`)
  }
}

// ---- references --------------------------------------------------------------------------------
eq(referenceText({ path: 'src/main/java/demo/Greeter.java', startLine: 12, symbol: 'demo.Greeter#greet(String)' }), 'src/main/java/demo/Greeter.java:12 (demo.Greeter#greet(String))', 'a place without a selection')
eq(
  referenceText({ path: 'A.java', startLine: 3, endLine: 5, code: 'int a = 1;\nint b = 2;\n' }),
  'A.java:3-5\n```java\nint a = 1;\nint b = 2;\n```',
  'a selection carries its code in a fence',
)
eq(referenceText({ path: 'A.java', startLine: 1, endLine: 1, code: 'String s = "```";' }).split('\n')[1], '````java', 'the fence is longer than backticks in the code')

eq(qualifiedName('demo', [{ name: 'Greeter', kind: 5 }, { name: 'greet(String)', kind: 6 }]), 'demo.Greeter#greet(String)', 'a method of a class')
eq(qualifiedName('demo', [{ name: 'Outer', kind: 5 }, { name: 'Inner', kind: 5 }, { name: 'name', kind: 8 }]), 'demo.Outer.Inner#name', 'a field of a nested class')
eq(qualifiedName('', [{ name: 'Main', kind: 5 }]), 'Main', 'a class in the default package')
eq(qualifiedName('demo', [{ name: 'App', kind: 5 }, { name: 'main(String[])', kind: 6 }, { name: 'new Runnable() {...}', kind: 5 }, { name: 'run()', kind: 6 }]), 'demo.App#main(String[])', 'things inside a method are left out')
eq(qualifiedName('demo', []), '', 'outside any type')
eq(qualifiedName('demo', [{ name: 'demo', kind: 4 }]), '', 'on the package line')

eq(packageOf('/* package fake; */\n// package fake2;\npackage demo.app ;\nclass A {}'), 'demo.app', 'the package, past comments')
eq(packageOf('class A {}'), '', 'no package')

// ---- problems ----------------------------------------------------------------------------------
{
  const files = [
    { path: 'src/B.java', problems: [{ line: 4, column: 2, severity: 'warning' as const, message: 'The import x is never used', code: '268435844' }] },
    {
      path: 'src/A.java',
      problems: [
        { line: 9, column: 5, severity: 'error' as const, message: 'greeter cannot be resolved\nsecond line', text: '    greeter.hi();  ' },
        { line: 3, column: 1, severity: 'error' as const, message: 'Syntax error' },
        { line: 1, column: 1, severity: 'info' as const, message: 'just so you know' },
      ],
    },
  ]
  eq(
    problemsText(files, { scope: 'the project' }).split('\n'),
    [
      'Java problems in the project (2 errors, 1 warning):',
      'src/A.java:3:1: error: Syntax error',
      'src/A.java:9:5: error: greeter cannot be resolved',
      '    greeter.hi();',
      'src/B.java:4:2: warning: The import x is never used [268435844]',
      'src/A.java:1:1: info: just so you know',
    ],
    'errors first, by file and line, with the source line',
  )
  eq(problemsText(files, { includeWarnings: false }).split('\n').length, 4, 'errors only')
  eq(problemsText(files, { max: 1 }).split('\n').slice(-1)[0], '… and 3 more', 'a cap counts the rest')
  eq(problemsText([{ path: 'a', problems: [] }], { scope: 'src/A.java' }), 'No Java problems in src/A.java.', 'nothing to report')
}

// ---- tests -------------------------------------------------------------------------------------
{
  const trace = [
    'org.opentest4j.AssertionFailedError: expected: <1> but was: <2>',
    '\tat org.junit.jupiter.api.AssertionUtils.fail(AssertionUtils.java:55)',
    '\tat org.junit.jupiter.api.Assertions.assertEquals(Assertions.java:150)',
    '\tat demo.AppTest.fails(AppTest.java:20)',
    '\tat java.base/jdk.internal.reflect.DirectMethodHandleAccessor.invoke(DirectMethodHandleAccessor.java:103)',
    '\tat java.base/java.lang.reflect.Method.invoke(Method.java:580)',
    '\tat demo.Helper.call(Helper.java:7)',
    '\tat org.junit.platform.commons.util.ReflectionUtils.invokeMethod(ReflectionUtils.java:728)',
    'Caused by: java.lang.IllegalStateException: boom',
    '\tat demo.Greeter.greet(Greeter.java:11)',
    '\t... 70 more',
  ].join('\n')
  eq(
    trimTrace(trace).split('\n'),
    [
      'org.opentest4j.AssertionFailedError: expected: <1> but was: <2>',
      '\t… 2 framework frames',
      '\tat demo.AppTest.fails(AppTest.java:20)',
      '\t… 2 framework frames',
      '\tat demo.Helper.call(Helper.java:7)',
      '\t… 1 framework frame',
      'Caused by: java.lang.IllegalStateException: boom',
      '\tat demo.Greeter.greet(Greeter.java:11)',
      '\t... 70 more',
    ],
    'framework frames folded, project frames and causes kept',
  )
  eq(trimTrace('x\n\tat demo.A.a(A.java:1)\n\tat org.junit.Foo.bar(Foo.java:1)'), 'x\n\tat demo.A.a(A.java:1)', 'trailing framework frames dropped')

  const text = testFailuresText({
    title: 'AppTest',
    summary: { total: 4, passed: 2, failed: 1, skipped: 1 },
    tests: [
      { name: 'passes(demo.AppTest)', className: 'demo.AppTest', method: 'passes()', state: 'passed' },
      { name: 'fails(demo.AppTest)', className: 'demo.AppTest', method: 'fails()', state: 'failed', trace, expected: '1', actual: '2', location: 'src/test/java/demo/AppTest.java:20' },
    ],
  }).split('\n')
  eq(text.slice(0, 5), ['Test run "AppTest": 4 tests, 2 passed, 1 failed, 1 skipped.', '', 'FAILED demo.AppTest#fails() (src/test/java/demo/AppTest.java:20)', 'expected: 1', 'actual:   2'], 'summary, then each failure with its place')
  eq(text.includes('\tat demo.AppTest.fails(AppTest.java:20)') && !text.some((l) => l.includes('org.junit.jupiter')), true, 'failure traces are trimmed')
  eq(testFailuresText({ title: 'x', summary: { total: 1, passed: 1, failed: 0, skipped: 0 }, tests: [] }), 'Test run "x": 1 test, 1 passed, 0 failed, 0 skipped.', 'all passed')
}

// ---- output ------------------------------------------------------------------------------------
eq(outputText('a\nb\n\n'), 'a\nb', 'short output as it is')
eq(outputText(Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n'), 3).split('\n'), ['… 7 earlier lines left out', 'line 7', 'line 8', 'line 9'], 'long output keeps its end')

// ---- agents hear about compile errors ----------------------------------------------------------
{
  eq(editedJavaFiles('Edit', { file_path: 'C:/p/A.java' }), ['C:/p/A.java'], 'an Edit of a Java file')
  eq(editedJavaFiles('Write', { file_path: '/p/pom.xml' }), [], 'not a Java file')
  eq(editedJavaFiles('Read', { file_path: '/p/A.java' }), [], 'reading is not editing')
  eq(editedJavaFiles('Bash', { command: 'sed -i x A.java' }), [], 'shell commands are not followed')

  const d = (line: number, message: string, severity = 1, code = '1') => ({ range: { start: { line, character: 4 }, end: { line, character: 9 } }, message, severity, code })
  const before = errorsOf([{ uri: 'file:///p/A.java', diagnostics: [d(3, 'x cannot be resolved'), d(5, 'unused', 2)] }])
  const after = errorsOf([
    { uri: 'file:///p/A.java', diagnostics: [d(9, 'x cannot be resolved'), d(10, 'x cannot be resolved')] },
    { uri: 'file:///p/B.java', diagnostics: [d(2, 'The constructor A() is undefined')] },
  ])
  eq(before.size, 1, 'warnings are not errors')
  eq(
    introduced(before, after).map((e) => `${e.uri}:${e.line}`),
    ['file:///p/A.java:10', 'file:///p/B.java:2'],
    'an error that only moved is old; a second one like it and one in another file are new',
  )

  // The whole exchange, with a fake project server.
  const root = path.join(os.tmpdir(), 'orca-agent-watch')
  mkdirSync(path.join(root, 'src'), { recursive: true })
  const fileA = path.join(root, 'src', 'A.java')
  writeFileSync(fileA, 'class A {\n  void a() {\n    int x = y;\n  }\n}\n')
  const uriA = pathToFileURL(fileA).href
  let published: { uri: string; diagnostics: any[] }[] = []
  const hub = { root, ready: true, idleSince: 0, filesFlushedAt: 0, diagnosticsAt: 0, problems: () => ({ files: published, truncated: false }) }
  const logs: string[] = []
  let enabled = true
  const watch = createAgentWatch({ hubs: () => [hub as any], workspaceOf: async () => root, enabled: async () => enabled, log: (l) => logs.push(l) })
  const event = (tool: string, input: unknown) => ({ agent: 'claude', workspaceId: 'w', terminalId: 't1', tool, input })

  eq(await watch.before(event('Edit', { file_path: fileA })), undefined, 'the edit itself goes ahead')
  watch.after(event('Edit', { file_path: fileA }))
  // The server sees the change and publishes an error.
  setTimeout(() => {
    hub.filesFlushedAt = Date.now()
    published = [{ uri: uriA, diagnostics: [d(2, 'y cannot be resolved to a variable', 1, '33554515')] }]
    hub.diagnosticsAt = Date.now()
  }, 300)
  const t0 = Date.now()
  const denied = (await watch.before(event('Bash', { command: 'mvn test' }))) as { deny: string } | undefined
  eq(!!denied, true, `the next call is stopped (${Date.now() - t0} ms)`)
  const lines = denied?.deny.split('\n') ?? []
  eq(lines.slice(2), ['Java problems in the project (1 error, 0 warnings):', 'src/A.java:3:5: error: y cannot be resolved to a variable [33554515]', '    int x = y;'], 'with a path from the workspace and the source line')
  eq(await watch.before(event('Bash', { command: 'mvn test' })), undefined, 'making the call again goes ahead')

  // The agent fixes it in a second edit: nothing to say.
  await watch.before(event('Edit', { file_path: fileA }))
  watch.after(event('Edit', { file_path: fileA }))
  setTimeout(() => {
    hub.filesFlushedAt = Date.now()
    published = []
    hub.diagnosticsAt = Date.now()
  }, 100)
  eq(await watch.before(event('Read', { file_path: fileA })), undefined, 'a fix is not reported')

  // An error a person made before the agent's edit is not the agent's.
  published = [{ uri: uriA, diagnostics: [d(0, 'old error')] }]
  await watch.before(event('Edit', { file_path: fileA }))
  watch.after(event('Edit', { file_path: fileA }))
  setTimeout(() => {
    hub.filesFlushedAt = Date.now()
    hub.diagnosticsAt = Date.now()
  }, 100)
  eq(await watch.before(event('Read', { file_path: fileA })), undefined, 'errors from before the edit are not reported')

  eq(hub.idleSince > 0, true, "an agent's edit keeps the project's server from being stopped as idle")

  // No server for the project yet: the edit starts one, and is not checked.
  const started: string[] = []
  const cold = createAgentWatch({ hubs: () => [], workspaceOf: async () => root, enabled: async () => true, log: () => {}, startFor: (f) => started.push(f) })
  eq(await cold.before(event('Edit', { file_path: fileA })), undefined, 'no server yet: the edit goes ahead')
  eq(started, [fileA], "no server yet: the edit starts the project's server")

  enabled = false
  published = []
  await watch.before(event('Edit', { file_path: fileA }))
  watch.after(event('Edit', { file_path: fileA }))
  published = [{ uri: uriA, diagnostics: [d(1, 'new')] }]
  hub.filesFlushedAt = hub.diagnosticsAt = Date.now()
  await new Promise((r) => setTimeout(r, 1200))
  eq(await watch.before(event('Read', { file_path: fileA })), undefined, 'turned off: nothing is stopped')
  rmSync(root, { recursive: true, force: true })
}

console.log(failures ? `${failures} failure(s)` : 'agent text ok')
process.exit(failures ? 1 : 0)

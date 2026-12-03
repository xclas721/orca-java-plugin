import assert from 'node:assert/strict'
import { applyTextEdits, applyContentChanges, fileOps } from '../src/worker/edits.ts'
const r = (l1: number, c1: number, l2: number, c2: number) => ({ start: { line: l1, character: c1 }, end: { line: l2, character: c2 } })
const crlf = 'a = 1;\r\nb = 2;\r\nc = 3;\r\n'
assert.equal(applyTextEdits(crlf, [{ range: r(1, 0, 1, 1), newText: 'bee' }]), 'a = 1;\r\nbee = 2;\r\nc = 3;\r\n')
assert.equal(applyTextEdits(crlf, [{ range: r(0, 99, 0, 99), newText: '!' }]), 'a = 1;!\r\nb = 2;\r\nc = 3;\r\n')
assert.equal(applyTextEdits(crlf, [{ range: r(0, 0, 0, 0), newText: 'X' }, { range: r(0, 0, 0, 0), newText: 'Y' }]), 'XYa = 1;\r\nb = 2;\r\nc = 3;\r\n')
assert.equal(applyTextEdits(crlf, [{ range: r(2, 0, 3, 0), newText: '' }, { range: r(0, 0, 1, 0), newText: '' }]), 'b = 2;\r\n')
assert.equal(applyTextEdits('x\ny', [{ range: r(5, 0, 5, 0), newText: 'z' }]), 'x\nyz')
assert.equal(applyContentChanges('hello', [{ range: r(0, 5, 0, 5), text: ' world' }, { range: r(0, 0, 0, 1), text: 'H' }]), 'Hello world')
assert.equal(applyContentChanges('x', [{ text: 'full' }]), 'full')
assert.deepEqual(fileOps({ changes: { 'file:///a': [{ range: r(0, 0, 0, 0), newText: 'q' }] } }).map((o) => o.kind), ['edit'])
assert.deepEqual(fileOps({ documentChanges: [{ kind: 'create', uri: 'file:///n' }, { textDocument: { uri: 'file:///n', version: null }, edits: [] }, { kind: 'rename', oldUri: 'file:///a', newUri: 'file:///b' }] }).map((o) => o.kind), ['create', 'edit', 'rename'])
console.log('edits ok')

// 任务卡四格：写集与验收判据必须被解析，并进入派发文案。
import assert from 'node:assert/strict'
import { normalizeDefinition, cardContract } from '../src/host/workflow.js'

const { definition: def, errors } = normalizeDefinition({
  name: '卡片验收',
  nodes: [{
    id: 'build',
    bot: '干活的',
    prompt: '把事做了',
    write_set: ['src/a.js', 'docs/b.md'],
    acceptance: { command: 'node tools/test-a.mjs', expect: '3/3 通过' },
  }],
})
assert.deepEqual(errors, [])
const node = def.nodes.find(n => n.id === 'build')
assert.deepEqual(node.writeSet, ['src/a.js', 'docs/b.md'])
assert.equal(node.acceptance.command, 'node tools/test-a.mjs')
assert.equal(node.acceptance.expect, '3/3 通过')
console.log('✅ 写集与验收判据被解析')

const contract = cardContract(node)
assert.ok(contract.includes('【写集】') && contract.includes('src/a.js'), '写集进契约')
assert.ok(contract.includes('【验收判据】') && contract.includes('3/3 通过'), '判据进契约')
console.log('✅ 两格都进了派发文案')

const bad = normalizeDefinition({
  name: '坏卡',
  nodes: [{ id: 'x', bot: '某人', prompt: '干活', acceptance: { command: 'node x.mjs' } }],
})
assert.ok((bad.errors ?? []).some(e => e.includes('acceptance')), '缺 expect 应报错')
console.log('✅ 验收判据缺一半时拒绝')

const empty = cardContract({ prompt: 'x' })
assert.equal(empty, '', '没有写集和判据时契约文案为空')
console.log('✅ 旧节点（无两格）不受影响')

console.log('\n任务卡四格：4/4 通过')

// 密钥作用域：scope 列表 + Bot 自己的 allowedSecrets 双重门。
import assert from 'node:assert/strict'
import { canUseSecret } from '../src/host/secrets.js'

const teamSecret = { name: 'TEAM', scope: [] }
const scoped = { name: 'ONLY_A', scope: ['甲'] }

assert.equal(canUseSecret({ botName: '乙', botAllowed: [], secret: teamSecret }), true)
console.log('✅ 团队密钥：人人可用')

assert.equal(canUseSecret({ botName: '甲', botAllowed: [], secret: scoped }), true)
assert.equal(canUseSecret({ botName: '乙', botAllowed: [], secret: scoped }), false)
console.log('✅ scope 限制：只有甲能用')

assert.equal(canUseSecret({ botName: '甲', botAllowed: ['OTHER'], secret: teamSecret }), false)
console.log('✅ Bot 白名单：不在列表里就拒绝')

assert.equal(canUseSecret({ botName: '甲', botAllowed: ['TEAM'], secret: teamSecret }), true)
assert.equal(canUseSecret({ botName: '甲', botAllowed: [], secret: undefined }), false)
console.log('✅ 双重门 + 不存在即拒绝')

console.log('\n密钥作用域：4/4 通过')

// 数据范围：allowedData 为空不限制；否则路径必须在白名单前缀下。
import assert from 'node:assert/strict'
import { withinDataScope } from '../src/host/tool-gate.js'

assert.equal(withinDataScope({ allowedData: [] }, 'D:/x/y.md'), true)
console.log('✅ 空 allowedData：不限制')

assert.equal(withinDataScope({ allowedData: ['D:/data/a'] }, 'D:/data/a/x.md'), true)
console.log('✅ 前缀内：放行')

assert.equal(withinDataScope({ allowedData: ['D:/data/a'] }, 'D:/data/b/x.md'), false)
console.log('✅ 前缀外：拒绝')

assert.equal(withinDataScope({ allowedData: ['D:/data/a'] }, 'D:\\data\\a\\x.md'), true)
console.log('✅ 反斜杠归一化')

assert.equal(withinDataScope({ allowedData: ['D:/data/a'] }, undefined), true)
console.log('✅ 非文件工具：不猜、不拦')

console.log('\n数据范围：5/5 通过')

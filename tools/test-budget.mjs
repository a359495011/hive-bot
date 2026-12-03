// 字节预算：25% 预留、16KB 下限、不可为负、中文按字节。
import assert from 'node:assert/strict'
import { availableBytes, byteLength, workReserve, WORK_RESERVE_RATIO, MIN_WORK_RESERVE_BYTES } from '../src/host/budget.js'

assert.equal(workReserve(100_000), 25_000)
console.log('✅ 大窗口：预留 25%')

assert.equal(workReserve(40_000), MIN_WORK_RESERVE_BYTES)
console.log('✅ 小窗口：预留不低于 16KB')

assert.equal(availableBytes({ windowBytes: 100_000, nativeBytes: 10_000, currentTurnBytes: 5_000, attachmentBytes: 2_000 }), 58_000)
console.log('✅ 可用 = 窗口 − 原生 − 当前轮 − 附件 − 预留')

assert.equal(availableBytes({ windowBytes: 100_000, nativeBytes: 90_000 }), 0)
console.log('✅ 超支时钳到 0，不给负数')

assert.equal(byteLength('中文'), 6)
assert.equal(byteLength('abc'), 3)
assert.equal(byteLength('😀'), 4)
console.log('✅ 中文 3 字节/字、emoji 4 字节')

assert.ok(WORK_RESERVE_RATIO === 0.25)
console.log('\n字节预算：6/6 通过')

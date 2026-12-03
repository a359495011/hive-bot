// 密钥：值不返回、脱敏、0600、作用域。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SecretStore } from '../src/host/secrets.js'

const dir = mkdtempSync(join(tmpdir(), 'hive-secret-'))
let pass = 0
const ok = (name, fn) => { fn(); pass += 1; console.log(`✅ ${name}`) }

try {
  const store = new SecretStore(dir).load()
  ok('写入后 list 不含值', () => {
    store.add({ name: 'XIAOYU_KEY', value: 'sk-test-123456', scope: [], by: '主人' })
    const list = store.list()
    assert.equal(list.length, 1)
    assert.equal(list[0].name, 'XIAOYU_KEY')
    assert.equal(JSON.stringify(list).includes('sk-test-123456'), false)
  })

  ok('文件 0600 且值只在 secrets.json', () => {
    assert.ok(existsSync(store.file))
    const mode = statSync(store.file).mode & 0o777
    if (process.platform !== 'win32') assert.equal(mode, 0o600)
    const raw = readFileSync(store.file, 'utf8')
    assert.ok(raw.includes('sk-test-123456'))
  })

  ok('redact 抹掉值，长值优先', () => {
    const text = '请求头 Bearer sk-test-123456 和 sk-test-12345'
    const out = store.redact(text)
    assert.equal(out.includes('sk-test-123456'), false)
    assert.ok(out.includes('***XIAOYU_KEY***'))
  })

  ok('redactDeep 处理嵌套对象', () => {
    const out = store.redactDeep({ headers: { auth: 'sk-test-123456' }, list: ['sk-test-123456'] })
    assert.equal(JSON.stringify(out).includes('sk-test-123456'), false)
  })

  ok('作用域按 Bot 名过滤', () => {
    store.add({ name: 'ONLY_A', value: 'sk-only-a-1234', scope: ['甲'] })
    assert.deepEqual(store.namesFor('甲').sort(), ['ONLY_A', 'XIAOYU_KEY'].sort())
    assert.deepEqual(store.namesFor('乙'), ['XIAOYU_KEY'])
  })

  console.log(`\n密钥：${pass}/5 通过`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}

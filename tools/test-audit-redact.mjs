// 审计脱敏：假密钥写进 audit，落盘文件里搜不到明文。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AuditLog } from '../src/host/audit.js'
import { SecretStore } from '../src/host/secrets.js'

const dir = mkdtempSync(join(tmpdir(), 'hive-audit-'))
try {
  const audit = new AuditLog(dir)
  const secrets = new SecretStore(dir)
  secrets.add({ name: 'XIAOYU_KEY', value: 'sk-test-123456' })

  const write = audit.write.bind(audit)
  audit.write = entry => write(secrets.redactDeep(entry))
  audit.write({ kind: 'test', message: '请求失败：Bearer sk-test-123456 无效' })

  const file = join(dir, 'audit.jsonl')
  assert.ok(existsSync(file), '审计文件没生成')
  const raw = readFileSync(file, 'utf8')
  assert.equal(raw.includes('sk-test-123456'), false, '明文密钥进了审计')
  assert.ok(raw.includes('***XIAOYU_KEY***'), '脱敏标记没出现')
  console.log('✅ 审计落盘无明文，出现 ***XIAOYU_KEY***')
  console.log('\n审计脱敏：1/1 通过')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

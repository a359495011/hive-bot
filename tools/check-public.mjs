// 发布前检查：待分发包里出现地基文件/内部接口/疑似密钥 → 退出码 1。
// 用法: node tools/check-public.mjs <待发布目录> [--json]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, basename } from 'node:path'

const target = process.argv[2]
if (target === undefined || !existsSync(target)) {
  console.error('用法: node tools/check-public.mjs <待发布目录>')
  process.exit(2)
}

// 地基路径与文件：出现即失败
const FORBIDDEN_PATHS = [
  'index.js', 'client.js', 'ui.html', 'REBUILD.md',
  'src', 'tools', 'docs', 'node_modules', '.git',
]
// 地基代码特征
const FORBIDDEN_CONTENT = [
  { pattern: /\/hive\/(groups|memory|status|secrets|assets)/, reason: '引用了内部面板接口' },
  { pattern: /from ['"]\.\/src\/host\//, reason: '引用了地基源码' },
  { pattern: /(sk-[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/, reason: '疑似密钥' },
  { pattern: /(password|passwd|secret)\s*[:=]\s*['"][^'"]{6,}/i, reason: '疑似明文口令' },
]

const violations = []
const walk = dir => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const rel = relative(target, full)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      if (FORBIDDEN_PATHS.includes(name)) {
        violations.push({ path: rel, reason: '禁止发布的目录' })
        continue
      }
      walk(full)
      continue
    }
    if (FORBIDDEN_PATHS.includes(basename(name))) {
      violations.push({ path: rel, reason: '禁止发布的文件' })
      continue
    }
    if (stat.size > 2 * 1024 * 1024) continue
    const text = readFileSync(full, 'utf8')
    for (const rule of FORBIDDEN_CONTENT) {
      if (rule.pattern.test(text)) violations.push({ path: rel, reason: rule.reason })
    }
  }
}
walk(target)

if (violations.length === 0) {
  console.log(`CHECK_PUBLIC_OK 目录=${target} 违规=0`)
  process.exit(0)
}
console.error(`CHECK_PUBLIC_FAIL 目录=${target} 违规=${violations.length}`)
for (const item of violations) console.error(`  - ${item.path}：${item.reason}`)
process.exit(1)

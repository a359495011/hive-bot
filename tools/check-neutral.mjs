// check-neutral.mjs —— 引擎行业中立性检查
// 目的：工蜂要能包容所有行业 → 引擎（index.js + src/）里不应出现行业/平台/品类词。
// 行业词只允许出现在：packs/（编制包）、assets/（数据包）、docs/（文档）、locale（文案模板）
//
// 用法: node tools/check-neutral.mjs [--strict]
//   --strict：把「文案里的行业词」也当失败（默认只警告）

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, extname } from 'node:path'

const root = process.cwd()
const strict = process.argv.includes('--strict')

const BANNED = [
  // 行业 / 平台
  '电商', '拼多多', '抖音', '快手', '淘宝', '天猫', '京东', '小红书', '视频号',
  // 品类 / 业务对象
  '商品', '产品清单', '库存', '订单', '退款', '发货', '物流', '售后', '售前',
  '客服', '商务', '达人', '佣金', '寄样', '店铺', '直播', '短视频', '剪辑',
]

// 只扫引擎：index.js + src/**
function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (['.js', '.mjs', '.ts'].includes(extname(name))) out.push(full)
  }
  return out
}

const files = [join(root, 'index.js'), ...walk(join(root, 'src'))].filter(f => {
  try { return statSync(f).isFile() } catch { return false }
})

const hits = []
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  const lines = text.split(/\r?\n/)
  lines.forEach((line, index) => {
    for (const word of BANNED) {
      if (!line.includes(word)) continue
      // 注释行只警告
      const isComment = /^\s*(\/\/|\*|\/\*)/.test(line)
      hits.push({ file: relative(root, file), line: index + 1, word, isComment, text: line.trim().slice(0, 120) })
    }
  })
}

const codeHits = hits.filter(h => !h.isComment)
const commentHits = hits.filter(h => h.isComment)

console.log(`扫描引擎文件: ${files.length} 个`)
console.log(`代码行命中: ${codeHits.length}   注释行命中: ${commentHits.length}\n`)

if (codeHits.length > 0) {
  console.log('=== 代码里的行业词（必须处理）===')
  for (const h of codeHits) console.log(`  ${h.file}:${h.line}  「${h.word}」  ${h.text}`)
}
if (commentHits.length > 0) {
  console.log('\n=== 注释里的行业词（建议泛化）===')
  for (const h of commentHits.slice(0, 20)) console.log(`  ${h.file}:${h.line}  「${h.word}」`)
  if (commentHits.length > 20) console.log(`  … 共 ${commentHits.length} 条`)
}

const failed = codeHits.length > 0 || (strict && commentHits.length > 0)
console.log(`\n${failed ? '❌ 引擎未做到行业中立' : '✅ 引擎代码无行业词'}`)
process.exit(failed ? 1 : 0)

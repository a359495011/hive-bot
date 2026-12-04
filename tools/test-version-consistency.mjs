// 版本一致性与对外元数据检查：
// 1) README 里的版本必须与 package.json 一致（防止出现鱼鱼那种 v0.2 / 0.6.1 打架）
// 2) README 不得残留旧品牌/旧版本痕迹
// 3) 插件详情页需要的字段必须存在
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const readme = readFileSync('README.md', 'utf8')

assert.match(pkg.version, /^\d+\.\d+\.\d+$/, 'package.json version 必须是 x.y.z')
assert.ok(readme.includes(pkg.version), `README 必须出现当前版本 ${pkg.version}`)
console.log(`✅ README 与 package.json 版本一致：${pkg.version}`)

assert.ok(typeof pkg.displayName === 'string' && pkg.displayName.trim() !== '', '缺 displayName（插件详情页标题）')
assert.ok(typeof pkg.description === 'string' && pkg.description.trim() !== '', '缺 description（插件详情页描述）')
assert.ok(!/[A-Za-z]/.test(pkg.description) || /[\u4e00-\u9fa5]/.test(pkg.description), 'description 应给中文客户看')
console.log('✅ 详情页元数据齐全，描述为中文')

const stale = ['ds-bot', 'DS Bot', 'dsb)', 'Early release']
const hits = stale.filter(token => readme.includes(token))
assert.deepEqual(hits, [], `README 残留旧品牌/旧文案：${hits.join(' / ')}`)
console.log('✅ README 无旧品牌与旧版本痕迹')

console.log('\n版本一致性：3/3 通过')

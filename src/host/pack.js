// pack.js — 编制包导入的校验层（纯函数，不碰磁盘与 Bot 实例）。
//
// 为什么单独拎出来：校验三踩过一个坑——图校验只查「系统现有 Bot」，
// 而导入时包内 Bot 还没建，于是任何包都报「工作流引用的 Bot 不存在」。
// 校验放在这里，tools/assert-pack-import.mjs 就能不起宿主直接断言这条路径。

/** 语义化版本比较：a>b 返回 1，a<b 返回 -1，相等 0。 */
export function compareVersion(a, b) {
  const pa = String(a).split('.').map(part => Number.parseInt(part, 10) || 0)
  const pb = String(b).split('.').map(part => Number.parseInt(part, 10) || 0)
  for (let index = 0; index < Math.max(pa.length, pb.length); index += 1) {
    const left = pa[index] ?? 0
    const right = pb[index] ?? 0
    if (left > right) return 1
    if (left < right) return -1
  }
  return 0
}

/**
 * 兼容层：有 pack.version 走新格式；否则旧格式（schemaVersion=0）转成新格式。
 * @returns {{pack:object}|{error:string}}
 */
export function normalizePack(raw, version) {
  const isPack = raw?.pack?.version !== undefined
  if (isPack) return { pack: raw }
  if (raw?.schemaVersion !== 0 && !Array.isArray(raw?.bots)) {
    return { error: `无法识别的包格式：schemaVersion=${raw?.schemaVersion}` }
  }
  return {
    pack: {
      pack: {
        version: 1,
        min_hivebot_version: version,   // 转出来的包按当前版本记
        created_at: new Date().toISOString(),
        converted_from: 'legacy-team',
      },
      bots: Array.isArray(raw?.bots) ? raw.bots : [],
      groups: Array.isArray(raw?.groups) ? raw.groups : [],
      workflows: [],
      knowledge: [],
    },
  }
}

/**
 * 导入前校验：只读、不落库。任意一条 error 都要整包拒绝（不部分导入）。
 *
 * @param {object} pack - 归一化后的包
 * @param {object} deps
 * @param {string} deps.version - 当前 Hive 版本
 * @param {(name:string)=>boolean} deps.botExists - 系统现有 Bot
 * @param {(yaml:string, options:object)=>{ok:boolean,errors:string[],definition?:object}} deps.validateWorkflow
 * @returns {{errors:string[], botList:object[], groupList:object[], workflowList:object[], knowledgeList:object[], incomingNames:Set<string>}}
 */
export function validatePackForImport(pack, deps) {
  const errors = []
  const botList = Array.isArray(pack?.bots) ? pack.bots : []
  const groupList = Array.isArray(pack?.groups) ? pack.groups : []
  const workflowList = Array.isArray(pack?.workflows) ? pack.workflows : []
  const knowledgeList = Array.isArray(pack?.knowledge) ? pack.knowledge : []

  // ── 校验一：版本兼容（不静默降级）──
  const minVersion = String(pack?.pack?.min_hivebot_version ?? '0.0.0')
  if (compareVersion(minVersion, deps.version) > 0) {
    errors.push(`包要求最低版本 ${minVersion}，当前 ${deps.version}，拒绝导入（不降级）`)
  }

  // ── 校验二：Bot 名冲突（报错，不覆盖）──
  const incomingNames = new Set()
  for (const entry of botList) {
    if (typeof entry?.name !== 'string' || entry.name.trim() === '') { errors.push('有一条 Bot 缺名字'); continue }
    const name = entry.name.trim()
    if (incomingNames.has(name)) errors.push(`包内 Bot 名重复：${name}`)
    incomingNames.add(name)
    if (deps.botExists(name)) errors.push(`Bot 已存在：${name}（不覆盖）`)
  }

  // ── 校验三：工作流引用的 Bot 必须存在（包内或现有）──
  // 图校验必须跳过 Bot 存在性：此刻包内 Bot 还没建，存在性由下面的 incomingNames 判。
  for (const wf of workflowList) {
    if (typeof wf?.yaml !== 'string' || wf.yaml.trim() === '') { errors.push(`工作流「${wf?.name ?? '?'}」缺 yaml`); continue }
    const checked = deps.validateWorkflow(wf.yaml, { skipBotCheck: true })
    if (!checked.ok) { errors.push(`工作流「${wf.name}」不合法：${checked.errors.join('；')}`); continue }
    for (const node of checked.definition.nodes) {
      if (node.type === 'approval') continue
      if (!incomingNames.has(node.bot) && !deps.botExists(node.bot)) {
        errors.push(`工作流「${wf.name}」引用了不存在的 Bot：${node.bot}`)
      }
    }
  }

  // ── 校验四：知识规则结构完整（不静默丢弃）──
  for (const rule of knowledgeList) {
    if (typeof rule?.industry !== 'string' || rule.industry.trim() === ''
      || typeof rule?.scene !== 'string' || rule.scene.trim() === ''
      || typeof rule?.hookPattern !== 'string' || rule.hookPattern.trim() === '') {
      errors.push('有一条知识规则缺 industry/scene/hookPattern')
    }
  }

  return { errors, botList, groupList, workflowList, knowledgeList, incomingNames }
}

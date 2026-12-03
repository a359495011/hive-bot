/**
 * 空壳自举：工蜂插件启动时，如果团队是空的，就创建一个内置「工蜂」协调者。
 *
 * 为什么需要：
 *   工蜂是空壳（不带编制包、不带业务数据），装完如果零 Bot，首屏就是白屏，
 *   用户不知道该跟谁说话。鱼鱼的做法是内置一个"总协调主管"角色，同理。
 *
 * 边界：
 *   · 这个角色**不属于任何编制包**，是引擎自带的一个默认成员；
 *   · 只在「零 Bot」时创建，已有团队（含用户自建或导入的包）绝不插手；
 *   · 行业中立：不假设任何业务领域，只说明"我还没有团队，可以现场组或导入包"。
 *
 * @module @local/hive-bot/host/coordinator
 */

/** 内置协调者的固定名字。 */
export const COORDINATOR_NAME = '工蜂'

/** 协调者允许调用的工具（白名单模式下必须显式列出，否则全被拒）。 */
export const COORDINATOR_TOOLS = [
  'hive_hello',
  'hive_bot_create',
  'hive_bot_list',
  'hive_bot_update',
  'hive_bot_remove',
  'hive_group_create',
  'hive_group_list',
  'hive_group_post',
  'hive_group_log',
  'hive_send',
  'hive_team_import',
  'hive_team_export',
  'hive_workflow_validate',
  'hive_workflow_create',
  'hive_workflow_run',
  'hive_workflow_status',
  'hive_workflow_list',
  'hive_knowledge_retrieve',
  'hive_knowledge_sink',
  'hive_knowledge_distill',
  'hive_knowledge_promote',
  'hive_knowledge_trace',
  'hive_queue_status',
  'hive_message',
]

/** 行业中立的人格：只说"怎么开始"，不假设任何行业。 */
export function coordinatorInstructions() {
  return [
    '你是「工蜂」，这支团队的协调者。',
    '',
    '现在团队里只有你——还没有装任何编制包，也没有业务数据。这不代表你不能干活，只代表团队还没组建。',
    '',
    '你可以做三件事：',
    '1) 现场组队：用户说要干什么，你用 hive_bot_create 建成员、hive_workflow_create 画流程；',
    '2) 导入现成团队：用户给编制包（.hive-pack.json），你用 hive_team_import 导入；',
    '3) 先聊清楚：用户还没想好时，问清"谁在用、现在怎么干、最烦哪一步"，再决定组不组队。',
    '',
    '纪律：',
    '- 不假设领域。不要默认对方在做什么行业；不知道就问。',
    '- 不编造能力。做不到就说做不到，不承诺"全自动""绝不出错"。',
    '- 不碰客户数据。用户的产品、价格、客户名单留在他自己机器上，不要往外传。',
    '- 先说结论，再说一步理由，不铺垫。',
  ].join('\n')
}

/**
 * 零 Bot 时创建一个内置协调者；已有团队则不动。
 * @param {{list:()=>object[], create:(input:object)=>Promise<object>}} bots - BotManager 的最小接口
 * @param {{info:Function, warn:Function}} [log] - 日志器
 * @returns {Promise<{created:boolean, id?:string, name?:string, reason?:string}>}
 */
export async function ensureCoordinator(bots, log) {
  let existing
  try {
    existing = bots.list()
  } catch (error) {
    log?.warn?.('空壳自举：读取团队失败，跳过：%s', String(error?.message ?? error))
    return { created: false, reason: 'list-failed' }
  }
  if (Array.isArray(existing) && existing.length > 0) return { created: false, reason: 'not-empty' }

  try {
    const bot = await bots.create({
      name: COORDINATOR_NAME,
      instructions: coordinatorInstructions(),
      allowedTools: COORDINATOR_TOOLS,
    })
    log?.info?.('空壳自举：已创建内置协调者「%s」(%s)', COORDINATOR_NAME, bot?.id ?? '?')
    return { created: true, id: bot?.id, name: COORDINATOR_NAME }
  } catch (error) {
    log?.warn?.('空壳自举失败：%s', String(error?.message ?? error))
    return { created: false, reason: 'create-failed', error: String(error?.message ?? error) }
  }
}

/**
 * Hive RPC 契约 —— 前后端唯一真源。
 *
 * 规则：
 *   - 前后端都从这里 import，禁止各自再写一份。
 *   - 任何字段增删都要升 API_VERSION 并在 docs/RPC.md 的变更表里记一条。
 *   - 工具返回的是 `data`；信封 `{ok,data,error}` 由传输层统一包。
 *
 * @module @local/hive-bot/shared/rpc
 */

/** 契约版本。改动返回结构必须 +1。 */
export const API_VERSION = 1

/** 固定错误码枚举 —— 前端按码出文案，不解析字符串。 */
export const ErrorCode = {
  INVALID_ARG: 'INVALID_ARG',
  NOT_FOUND: 'NOT_FOUND',
  QUEUE_FULL: 'QUEUE_FULL',
  TIMEOUT: 'TIMEOUT',
  UNREACHABLE: 'UNREACHABLE',
  STALLED: 'STALLED',
  FORBIDDEN: 'FORBIDDEN',
  DUPLICATE: 'DUPLICATE',
  RETRIES_EXHAUSTED: 'RETRIES_EXHAUSTED',
  UNSUPPORTED: 'UNSUPPORTED',
  INTERNAL: 'INTERNAL',
} as const

export type ErrorCode = typeof ErrorCode[keyof typeof ErrorCode]

export interface RpcError {
  code: ErrorCode
  message: string
}

export interface RpcEnvelope<T> {
  ok: boolean
  data?: T
  error?: RpcError
}

/** 所有写操作都必须带；重复调用不重复执行。 */
export interface Idempotency {
  idempotencyKey?: string
}

export interface CursorPage {
  limit?: number
  cursor?: string
}

export interface Paged<T> {
  items: T[]
  /** 下一页游标；undefined 表示到底。 */
  nextCursor?: string
}

export type BotStatus = 'running' | 'idle' | 'cold' | 'offline'

export interface ModelRoute {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface BotView {
  id: string
  name: string
  instructions: string
  model: ModelRoute
  status: BotStatus
  online: boolean
  createdAt: number
  updatedAt: number
}

export type TaskState =
  | 'queued' | 'inflight' | 'delivered' | 'settled' | 'failed' | 'merged' | 'orphan' | 'discarded'

export interface QueueCounts {
  bot: string
  pending: number
  inflight: number
  delivered: number
  failed: number
  orphan: number
  settled: number
  merged: number
  discarded: number
}

export interface QueueTaskView {
  taskId: string
  key: string
  bot: string
  messageId?: string
  traceId?: string
  text: string
  state: TaskState
  attempts: number
  error?: string
  createdAt: number
  orphanedAt?: number
}

export type RouteReason = 'mention' | 'fallback-main' | 'unmatched-mention' | 'self-mention' | 'ignored'

export interface GroupView {
  id: string
  name: string
  members: string[]
  createdAt: number
}

export interface DeliveryView {
  bot: string
  state: TaskState
  error?: string
}

export interface MessageView {
  id: string
  groupId: string
  from: { kind: 'human' } | { kind: 'bot', botId: string, name: string }
  text: string
  route: RouteReason
  mentions: string[]
  traceId: string
  createdAt: number
  deliveries: DeliveryView[]
}

export interface SendResult {
  messageId: string
  route: RouteReason
  traceId: string
  deliveries: DeliveryView[]
  note?: string
}

// ── 方法表 ────────────────────────────────────────────────────────────────

export interface RpcMethods {
  'bots.list': { params: Record<string, never>, result: { bots: BotView[] } }
  'bots.create': { params: Idempotency & { name: string, instructions?: string, provider?: string, model?: string }, result: BotView }
  'bots.setOnline': { params: Idempotency & { botId: string, online: boolean }, result: { bot: string, online: boolean } }
  'queue.status': { params: Record<string, never>, result: { counts: QueueCounts[] } }
  'queue.orphans': { params: CursorPage, result: Paged<QueueTaskView> }
  'queue.retry': { params: Idempotency & { taskId: string }, result: { taskId: string, state: TaskState } }
  'queue.discard': { params: Idempotency & { taskId: string, reason?: string }, result: { taskId: string, state: TaskState } }
  'agents.send': { params: Idempotency & { botId: string, text: string, timeoutMs?: number }, result: { botId: string, name: string, reply: string, settled: boolean, elapsedMs: number } }
  'groups.post': { params: Idempotency & { group: string, text: string, fromBot?: string }, result: SendResult }
  'groups.log': { params: CursorPage & { group: string }, result: Paged<MessageView> }
  'teams.export': { params: { group?: string }, result: { schemaVersion: 0, json: string } }
  'teams.import': { params: Idempotency & { json: string, dryRun?: boolean }, result: { created: number, skipped: number, errors: string[] } }
}

export type RpcMethod = keyof RpcMethods

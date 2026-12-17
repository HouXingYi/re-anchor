/**
 * @file AI 分析调用追踪、回执解码与脱敏诊断日志模块（Electron 主进程）。
 *
 * 【本文件职责】
 * 1. 为每次 AI 辅助采集调用分配唯一 `traceId` 并记录起始高精度时间（`beginAnalysis`）。
 * 2. 安全解码业务服务返回的 `X-RA-Trace` Base64URL 响应头（`decodeReceipt`），按严格白名单只提取
 *    调用状态与错误分类元数据，丢弃任何页面内容、模型回复、密钥或畸形字段。
 * 3. 在显式开启环境变量 `RA_AI_DIAGNOSTICS=1` 时向进程标准输出打印脱敏后的分阶段诊断日志（`logAnalysis`）。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程。
 * - 上游调用方：`ai/configure.ts`（开始分析与记录页面/核验失败）、`shared/common.ts`（`/analyze` 请求与响应/失败记录）、`app/studio.ts`（记录用户对 AI 草稿的采纳/拒绝结论）。
 * - 下游依赖：`ai/model-failure.ts`（`networkReason`、`ModelReceipt`）。
 */
import { randomUUID } from 'node:crypto'
import { networkReason, type ModelReceipt } from './model-failure'

/** 单次 AI 分析请求的链路追踪上下文（贯穿请求发起、响应与本地核验阶段）。 */
export type AnalysisCall = { id: string; start: number; failure?: string }

/**
 * 创建一次新的 AI 分析调用追踪上下文。
 * @returns 包含随机 UUID `id` 与起始时间戳 `start` 的上下文对象。
 */
export function beginAnalysis(): AnalysisCall {
  return { id: randomUUID(), start: performance.now() }
}

/**
 * 解码并按白名单过滤 `X-RA-Trace` 响应头，提取结构化模型调用回执。
 * 拒绝超长（>5120 字节）、含非法 Base64URL 字符、JSON 损坏或缺少布尔 `attempted` 的响应头，
 * 且剥离所有未列入白名单的字段以防隐私泄露。
 *
 * @param header HTTP 响应中的 `x-ra-trace` 头原文。
 * @returns 清洗后的 `ModelReceipt`；畸形或不存在时返回 `undefined`。
 */
export function decodeReceipt(header: string | null): ModelReceipt | undefined {
  if (!header || header.length > 5120 || !/^[\w-]+=*$/.test(header)) return
  try {
    const info = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'))
    if (typeof info.attempted !== 'boolean') return
    return {
      provider: info.provider === 'kimi' ? 'kimi' : undefined,
      attempted: info.attempted,
      httpStatus: Number.isInteger(info.httpStatus) ? info.httpStatus : undefined,
      connectionRetries: info.connectionRetries === 1 ? 1 : undefined,
      networkError: networkReason(info.networkError),
      errorCode:
        typeof info.errorCode === 'string' && /^[A-Z_]{1,40}$/.test(info.errorCode)
          ? info.errorCode
          : undefined,
    }
  } catch {
    return
  }
}

/**
 * 在开发诊断开关 `RA_AI_DIAGNOSTICS=1` 启用时输出结构化阶段日志（默认静默关闭）。
 * @param id 当次分析的唯一 `traceId`。
 * @param details 仅含状态码、阶段、耗时或结论枚举的脱敏字段对象。
 */
export function logAnalysis(id: string, details: Record<string, unknown>) {
  if (process.env.RA_AI_DIAGNOSTICS === '1') console.info('[AI]', { id, ...details })
}

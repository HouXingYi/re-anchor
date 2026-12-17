import { randomUUID } from 'node:crypto'
import { networkReason, type ModelReceipt } from './model-failure'

export type AnalysisCall = { id: string; start: number; failure?: string }

export function beginAnalysis(): AnalysisCall {
  return { id: randomUUID(), start: performance.now() }
}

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

export function logAnalysis(id: string, details: Record<string, unknown>) {
  if (process.env.RA_AI_DIAGNOSTICS === '1') console.info('[AI]', { id, ...details })
}

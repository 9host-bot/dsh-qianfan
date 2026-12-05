export const LLM_FAILURE_CODES = new Set(['AUTH','QUOTA','RATE_LIMIT','CONTEXT_WINDOW_EXCEEDED','INVALID_REQUEST','MISSING_CREDENTIAL','INVALID_CREDENTIAL','EMPTY_RESPONSE','MALFORMED_RESPONSE','ABORTED','TIMEOUT','TRANSPORT','SERVER'])
export class LlmError extends Error {
  constructor(message, code, options = {}) {
    super(message)
    this.name = 'LlmError'
    this.code = code
    Object.assign(this, options)
  }
  static fromFailure(failure, options) { return new LlmError(failure.message, failure.code, options) }
}
export class LlmAdapter {}
export function attributionHeaders(identity) { return { 'user-agent': 'test/0' } }
export function assertUsableApiKey(raw) { if (typeof raw !== 'string' || raw.trim().length === 0) throw new LlmError('bad key', 'INVALID_CREDENTIAL'); return raw.trim() }
export function isContextWindowExceededError(detail) { const t = JSON.stringify(detail ?? {}); return /context length|context window|too long/i.test(t) }
export function isQuotaExceededError(detail) { const t = JSON.stringify(detail ?? {}); return /quota|insufficient/i.test(t) }

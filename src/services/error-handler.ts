/**
 * DeepSeek upstream error types & helpers.
 */

export class RetryableDeepSeekError extends Error {
  readonly retryAfterMs: number
  constructor(message: string, retryAfterMs: number = 2000) {
    super(message)
    this.name = 'RetryableDeepSeekError'
    this.retryAfterMs = retryAfterMs
  }
}

export class DeepSeekUpstreamError extends Error {
  readonly upstreamCode: number
  readonly upstreamStatus: number
  constructor(message: string, upstreamCode: number, upstreamStatus: number) {
    super(message)
    this.name = 'DeepSeekUpstreamError'
    this.upstreamCode = upstreamCode
    this.upstreamStatus = upstreamStatus
  }
}

interface ParsedErrorBody {
  code: number
  msg: string
  data: unknown
}

/**
 * Inspect a non-stream response body from DeepSeek and throw a typed error.
 */
export function handleDeepSeekErrorBody(bodyText: string, httpStatus: number): never {
  let parsed: ParsedErrorBody | null = null
  try {
    parsed = JSON.parse(bodyText) as ParsedErrorBody
  } catch { /* fall through */ }

  if (parsed && typeof parsed.code === 'number') {
    const code = parsed.code
    const msg = parsed.msg || 'DeepSeek returned an error'
    // 40002 = Missing Token, 40001 = Invalid Token, 401 = unauthorized etc.
    if (code === 40002 || code === 40001 || code === 401) {
      throw new DeepSeekUpstreamError(`DeepSeek auth error (${code}): ${msg}`, code, 401)
    }
    if (code === 429 || httpStatus === 429) {
      throw new DeepSeekUpstreamError(`DeepSeek rate limit (${code}): ${msg}`, code, 429)
    }
    throw new DeepSeekUpstreamError(`DeepSeek upstream error (${code}): ${msg}`, code, httpStatus || 502)
  }

  if (bodyText.includes('_____tmd_____') || bodyText.includes('FAIL_SYS_USER_VALIDATE') || bodyText.includes('RGV587_ERROR')) {
    throw new DeepSeekUpstreamError(
      'DeepSeek anti-bot challenge detected. The cookies / token may be expired.',
      -1,
      403
    )
  }

  throw new Error(`DeepSeek returned status ${httpStatus}: ${bodyText.slice(0, 500)}`)
}

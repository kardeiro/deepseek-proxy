import crypto from 'crypto'
import { config } from '../core/config.js'
import { logger } from '../core/logger.js'
import { authManager } from './auth.js'
import {
  DeepSeekUpstreamError,
  RetryableDeepSeekError,
  handleDeepSeekErrorBody,
} from './error-handler.js'
import { solvePow, buildPowHeader, type PowChallenge } from './pow-solver.js'
import type {
  DeepSeekSessionResponse,
  DeepSeekCompletionPayload,
  DeepSeekSseChunk,
} from '../utils/types.js'

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36'

/**
 * Build the standard header set sent to every DeepSeek API call.
 * The `Authorization: Bearer <jwt>` header is what actually authenticates
 * the request - cookies alone are NOT enough (we tested extensively).
 */
function buildHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    'accept': 'application/json, text/plain, */*',
    'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8',
    'content-type': 'application/json',
    'origin': config.deepseek.baseUrl,
    'referer': config.deepseek.baseUrl + '/',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-origin',
    'user-agent': USER_AGENT,
    'x-app-version': config.deepseek.appVersion,
    'x-request-id': crypto.randomUUID(),
    'authorization': `Bearer ${authManager.getToken()}`,
    ...extra,
  }
}

/**
 * Create a new chat session. Returns the session id (used as
 * `chat_session_id` in subsequent completion calls).
 *
 * Endpoint: POST /api/v0/chat_session/create
 * Payload : { agent: "deepseek" }  (always - that's the only agent)
 */
export async function createChatSession(): Promise<string> {
  const url = `${config.deepseek.baseUrl}/api/v0/chat_session/create`
  const body = { agent: 'deepseek' }

  const response = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(config.timeouts.http),
  })

  const text = await response.text()
  if (!response.ok) {
    handleDeepSeekErrorBody(text, response.status)
  }

  let parsed: DeepSeekSessionResponse
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new DeepSeekUpstreamError(
      `Failed to parse session response: ${text.slice(0, 300)}`,
      -1,
      502
    )
  }

  if (parsed.code !== 0) {
    if (parsed.code === 40001 || parsed.code === 40003 || parsed.code === 40002) {
      authManager.markFailed()
      throw new DeepSeekUpstreamError(
        `DeepSeek auth failed (${parsed.code}): ${parsed.msg}. Run \`npm run get-token\` to refresh.`,
        parsed.code,
        401
      )
    }
    throw new DeepSeekUpstreamError(
      `DeepSeek session create failed (${parsed.code}): ${parsed.msg}`,
      parsed.code,
      502
    )
  }

  const sessionId = parsed.data?.biz_data?.id
  if (!sessionId) {
    throw new DeepSeekUpstreamError(
      `DeepSeek session response missing id: ${text.slice(0, 300)}`,
      -1,
      502
    )
  }

  logger.debug('DeepSeek', `Created chat session: ${sessionId}`)
  authManager.markSuccess()
  return sessionId
}

/**
 * Request a Proof-of-Work challenge from DeepSeek.
 * Endpoint: POST /api/v0/chat/create_pow_challenge
 */
export async function createPowChallenge(): Promise<PowChallenge> {
  const url = `${config.deepseek.baseUrl}/api/v0/chat/create_pow_challenge`
  const body = { target_path: '/api/v0/chat/completion' }

  const response = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(config.timeouts.http),
  })

  const text = await response.text()
  if (!response.ok) {
    handleDeepSeekErrorBody(text, response.status)
  }

  let parsed: any
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new DeepSeekUpstreamError(
      `Failed to parse PoW challenge response: ${text.slice(0, 300)}`,
      -1,
      502
    )
  }

  if (parsed.code !== 0) {
    throw new DeepSeekUpstreamError(
      `DeepSeek PoW challenge failed (${parsed.code}): ${parsed.msg}`,
      parsed.code,
      502
    )
  }

  const challenge = parsed.data?.biz_data?.challenge as PowChallenge | undefined
  if (!challenge) {
    throw new DeepSeekUpstreamError(
      `PoW challenge response missing challenge data: ${text.slice(0, 300)}`,
      -1,
      502
    )
  }

  logger.debug('DeepSeek', `Got PoW challenge: difficulty=${challenge.difficulty} salt=${challenge.salt}`)
  return challenge
}

/**
 * Send a completion request to DeepSeek. Returns a ReadableStream of
 * raw SSE bytes plus the AbortController so the caller can cancel.
 *
 * Endpoint: POST /api/v0/chat/completion
 *
 * Payload notes:
 *   - chat_session_id: from createChatSession()
 *   - parent_message_id: null for a fresh conversation
 *   - prompt: the user's message text (we pre-format the conversation
 *     history as a single prompt - DeepSeek's web API doesn't accept
 *     a message array like the official API does)
 *   - ref_file_ids: empty array (file uploads not yet supported)
 *   - thinking_enabled: true for deepseek-reasoner, false for deepseek_chat
 *   - search_enabled: true if the user wants web search results
 */
export async function createCompletionStream(
  params: Omit<DeepSeekCompletionPayload, 'ref_file_ids'> & { ref_file_ids?: string[] }
): Promise<{
  stream: ReadableStream<Uint8Array>
  controller: AbortController
}> {
  const url = `${config.deepseek.baseUrl}/api/v0/chat/completion`
  const payload: DeepSeekCompletionPayload = {
    chat_session_id: params.chat_session_id,
    parent_message_id: params.parent_message_id ?? null,
    prompt: params.prompt,
    ref_file_ids: params.ref_file_ids ?? [],
    thinking_enabled: params.thinking_enabled,
    search_enabled: params.search_enabled,
  }

  logger.debug('DeepSeek', `POST ${url}`, { session: payload.chat_session_id, thinking: payload.thinking_enabled, search: payload.search_enabled })

  // Step 1: Get a PoW challenge and try to solve it.
  // DeepSeek requires the X-DS-PoW-Response header for chat completion.
  let powHeaderValue: string | undefined
  try {
    const challenge = await createPowChallenge()
    const solution = await solvePow(challenge)
    if (solution) {
      powHeaderValue = buildPowHeader(solution)
      logger.debug('DeepSeek', `Built X-DS-PoW-Response header (${powHeaderValue.length} chars)`)
    } else {
      logger.warn('DeepSeek', 'PoW solver returned no solution - request will likely fail with MISSING_HEADER or INVALID_POW_RESPONSE')
    }
  } catch (err: any) {
    logger.warn('DeepSeek', `Failed to obtain/solve PoW challenge: ${err.message}`)
  }

  // Step 2: Send the completion request (with PoW header if we got it)
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), config.timeouts.chat)

  const extraHeaders: Record<string, string> = {}
  if (powHeaderValue) {
    extraHeaders['x-ds-pow-response'] = powHeaderValue
  }

  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: buildHeaders(extraHeaders),
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
  } catch (err: any) {
    clearTimeout(timeoutId)
    if (err.name === 'AbortError') {
      throw new RetryableDeepSeekError(`Completion request timed out after ${config.timeouts.chat}ms`)
    }
    throw new RetryableDeepSeekError(`Network error during completion: ${err.message}`)
  }

  // Check for PoW-related errors
  if (response.ok || response.status === 200) {
    const contentType = response.headers.get('content-type') || ''
    // If it's JSON (not SSE), it might be an error
    if (contentType.includes('application/json')) {
      const errText = await response.text()
      clearTimeout(timeoutId)
      try {
        const errJson = JSON.parse(errText)
        if (errJson.code === 40300 || errJson.msg === 'MISSING_HEADER') {
          throw new DeepSeekUpstreamError(
            `DeepSeek requires X-DS-PoW-Response header (PoW solver failed). ` +
            `Server response: ${errText.slice(0, 200)}`,
            errJson.code || 40300,
            403
          )
        }
        if (errJson.code === 40301 || errJson.msg === 'INVALID_POW_RESPONSE') {
          throw new DeepSeekUpstreamError(
            `DeepSeek rejected our PoW solution (INVALID_POW_RESPONSE). ` +
            `The WASM-based solver may need to be updated. Server response: ${errText.slice(0, 200)}`,
            40301,
            403
          )
        }
        handleDeepSeekErrorBody(errText, response.status)
      } catch (e) {
        if (e instanceof DeepSeekUpstreamError || e instanceof RetryableDeepSeekError) throw e
        handleDeepSeekErrorBody(errText, response.status)
      }
    }
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '')
    clearTimeout(timeoutId)
    handleDeepSeekErrorBody(errText, response.status)
  }

  if (!response.body) {
    clearTimeout(timeoutId)
    throw new DeepSeekUpstreamError('DeepSeek returned no body', -1, 502)
  }

  // The body is a stream of SSE-formatted bytes. We pass it through
  // untouched - the stream-handler will parse the lines.
  return { stream: response.body, controller }
}

/**
 * Abort a running completion by calling the upstream stop endpoint.
 * Best-effort - if it fails, the client just sees the stream end.
 *
 * Endpoint: POST /api/v0/chat/stop
 */
export async function stopCompletion(chatSessionId: string, messageId: string): Promise<void> {
  const url = `${config.deepseek.baseUrl}/api/v0/chat/stop`
  try {
    await fetch(url, {
      method: 'POST',
      headers: buildHeaders(),
      body: JSON.stringify({
        chat_session_id: chatSessionId,
        message_id: messageId,
      }),
      signal: AbortSignal.timeout(config.timeouts.http),
    })
  } catch (err: any) {
    logger.warn('DeepSeek', `Failed to stop completion: ${err.message}`)
  }
}

/**
 * Get current user info (used as a health check that the token is valid).
 * Endpoint: GET /api/v0/users/current
 */
export async function getCurrentUser(): Promise<{ code: number; msg: string; data: any }> {
  const url = `${config.deepseek.baseUrl}/api/v0/users/current`
  const response = await fetch(url, {
    method: 'GET',
    headers: buildHeaders(),
    signal: AbortSignal.timeout(config.timeouts.http),
  })
  const text = await response.text()
  try {
    return JSON.parse(text)
  } catch {
    throw new DeepSeekUpstreamError(`Failed to parse user response: ${text.slice(0, 300)}`, -1, 502)
  }
}

/** Re-export for convenience */
export { DeepSeekSseChunk }

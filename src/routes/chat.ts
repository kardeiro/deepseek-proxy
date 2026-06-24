import type { Context } from 'hono'
import crypto from 'crypto'
import { stream as honoStream } from 'hono/streaming'
import { logger } from '../core/logger.js'
import { metrics } from '../core/metrics.js'
import { streamRegistry } from '../core/stream-registry.js'
import { resolveModel, listModels } from '../core/model-registry.js'
import { createChatSession, createCompletionStream, stopCompletion } from '../services/deepseek-client.js'
import { DeepSeekSseParser, classifyChunk } from '../services/sse-parser.js'
import { flattenConversation, resolveModelFeatures } from '../utils/prompt-builder.js'
import type { OpenAIRequest } from '../utils/types.js'

/**
 * POST /v1/chat/completions
 *
 * OpenAI-compatible chat completions endpoint.
 * Internally creates a DeepSeek chat session and proxies the SSE stream,
 * translating DeepSeek's format to OpenAI's chat.completion.chunk schema.
 */
export async function chatCompletions(c: Context) {
  metrics.increment('requests.total')
  const start = Date.now()
  let body: OpenAIRequest

  try {
    body = await c.req.json()
  } catch (err: any) {
    metrics.increment('requests.errors')
    return c.json({ error: { message: `Invalid JSON body: ${err.message}` } }, 400)
  }

  if (!body.model) {
    return c.json({ error: { message: 'Missing required field: model' } }, 400)
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return c.json({ error: { message: 'Missing or empty required field: messages' } }, 400)
  }

  const modelInfo = resolveModel(body.model)
  if (!modelInfo) {
    return c.json({
      error: {
        message: `Unknown model: ${body.model}. Available: ${listModels().map(m => m.id).join(', ')}`,
      },
    }, 400)
  }

  // Build the prompt + check tool configuration
  const { prompt, toolsActive } = flattenConversation(body)
  const { thinkingEnabled, searchEnabled, upstreamModel } = resolveModelFeatures(
    modelInfo.id,
    body.web_search
  )

  logger.info('Chat', `model=${body.model} upstream=${upstreamModel} thinking=${thinkingEnabled} search=${searchEnabled} stream=${!!body.stream} promptLen=${prompt.length}`)

  // Create a DeepSeek chat session
  let sessionId: string
  try {
    sessionId = await createChatSession()
  } catch (err: any) {
    metrics.increment('requests.errors')
    const status = (err as any).upstreamStatus || 502
    return c.json({ error: { message: err.message } }, status)
  }

  // Start the upstream completion
  const { stream, controller } = await createCompletionStream({
    chat_session_id: sessionId,
    parent_message_id: null,
    prompt,
    thinking_enabled: thinkingEnabled,
    search_enabled: searchEnabled,
  }).catch((err: any) => {
    logger.error('Chat', 'Failed to start completion stream', err)
    throw err
  })

  const completionId = 'chatcmpl-' + crypto.randomUUID()
  const created = Math.floor(Date.now() / 1000)

  streamRegistry.register({
    id: completionId,
    accountId: 'default',
    upstreamChatId: sessionId,
    abortController: controller,
    startedAt: Date.now(),
  })

  // Non-streaming: buffer everything, return a single JSON response
  if (!body.stream) {
    return handleNonStreaming(c, {
      stream,
      completionId,
      created,
      model: body.model,
      sessionId,
      toolsActive,
      start,
    })
  }

  // Streaming: pipe through SSE translator
  return handleStreaming(c, {
    stream,
    completionId,
    created,
    model: body.model,
    sessionId,
    toolsActive,
    controller,
    start,
    includeUsage: body.stream_options?.include_usage === true,
  })
}

interface StreamCtx {
  stream: ReadableStream<Uint8Array>
  completionId: string
  created: number
  model: string
  sessionId: string
  toolsActive: boolean
  controller: AbortController
  start: number
  includeUsage?: boolean
}

function handleStreaming(c: Context, ctx: StreamCtx) {
  // Disable Nagle's algorithm for lower-latency streaming
  const socket = (c.env as any)?.incoming?.socket || (c.req.raw as any).socket
  if (socket && typeof socket.setNoDelay === 'function') socket.setNoDelay(true)

  c.header('Content-Type', 'text/event-stream')
  c.header('Cache-Control', 'no-cache, no-transform')
  c.header('Connection', 'keep-alive')
  c.header('X-Accel-Buffering', 'no')

  return honoStream(c, async (writer: any) => {
    let heartbeat: NodeJS.Timeout | undefined
    try {
      // Send initial heartbeat
      await writer.write(': heartbeat\n\n')
      heartbeat = setInterval(() => {
        writer.write(': keep-alive\n\n').catch(() => { /* ignore */ })
      }, 15000)

      const send = (obj: any) => writer.write(`data: ${JSON.stringify(obj)}\n\n`)

      // Initial role chunk
      send({
        id: ctx.completionId,
        object: 'chat.completion.chunk',
        created: ctx.created,
        model: ctx.model,
        choices: [{
          index: 0,
          delta: { role: 'assistant', content: '' },
          logprobs: null,
          finish_reason: null,
        }],
      })

      const parser = new DeepSeekSseParser()
      const reader = ctx.stream.getReader()
      let promptTokens = 0
      let completionTokens = 0
      let messageId: string | null = null
      let sawFinish = false
      let idleTimer: NodeJS.Timeout | undefined

      const resetIdle = () => {
        if (idleTimer) clearTimeout(idleTimer)
        idleTimer = setTimeout(() => {
          logger.warn('Chat', `Idle timeout (${ctx.completionId}) - aborting`)
          ctx.controller.abort()
        }, 180000) // 3 minutes without upstream data
      }
      resetIdle()

      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          resetIdle()
          const chunks = parser.feed(value)
          for (const chunk of chunks) {
            // Capture message id for stop endpoint
            const biz = chunk.data?.biz_data
            if (biz?.id && !messageId) messageId = biz.id

            // Token usage estimation (DeepSeek doesn't send this in stream)
            const kind = classifyChunk(chunk)
            if (kind === 'thinking' || kind === 'text') {
              const delta = kind === 'thinking'
                ? parser.getThinkingDelta(chunk)
                : parser.getTextDelta(chunk)
              if (delta) {
                completionTokens += Math.ceil(delta.length / 4)
                if (kind === 'thinking') {
                  send({
                    id: ctx.completionId,
                    object: 'chat.completion.chunk',
                    created: ctx.created,
                    model: ctx.model,
                    choices: [{
                      index: 0,
                      delta: { reasoning_content: delta },
                      logprobs: null,
                      finish_reason: null,
                    }],
                  })
                } else {
                  send({
                    id: ctx.completionId,
                    object: 'chat.completion.chunk',
                    created: ctx.created,
                    model: ctx.model,
                    choices: [{
                      index: 0,
                      delta: { content: delta },
                      logprobs: null,
                      finish_reason: null,
                    }],
                  })
                }
              }
            } else if (kind === 'search' || kind === 'search_result') {
              // Surface search activity as a content marker (optional)
              const content = biz?.content
              if (content) {
                send({
                  id: ctx.completionId,
                  object: 'chat.completion.chunk',
                  created: ctx.created,
                  model: ctx.model,
                  choices: [{
                    index: 0,
                    delta: { content: `\n[search] ${typeof content === 'string' ? content : JSON.stringify(content)}\n` },
                    logprobs: null,
                    finish_reason: null,
                  }],
                })
              }
            } else if (kind === 'finish') {
              sawFinish = true
            } else if (kind === 'error') {
              const errMsg = biz?.content || chunk.msg || 'DeepSeek stream error'
              send({
                id: ctx.completionId,
                object: 'chat.completion.chunk',
                created: ctx.created,
                model: ctx.model,
                choices: [{
                  index: 0,
                  delta: { content: `\n\n[upstream error: ${errMsg}]` },
                  logprobs: null,
                  finish_reason: null,
                }],
              })
            }
          }
        }
      } finally {
        if (idleTimer) clearTimeout(idleTimer)
      }

      // Estimate prompt tokens from the prompt size
      promptTokens = Math.ceil(ctx.model.length / 4) + 100 // rough placeholder

      // Final chunk with finish_reason + usage
      const finishReason = sawFinish ? 'stop' : 'stop'
      const usage = {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
        prompt_tokens_details: { cached_tokens: 0 },
      }

      send({
        id: ctx.completionId,
        object: 'chat.completion.chunk',
        created: ctx.created,
        model: ctx.model,
        choices: [{
          index: 0,
          delta: {},
          logprobs: null,
          finish_reason: finishReason,
        }],
        ...(ctx.includeUsage ? {} : { usage }),
      })

      if (ctx.includeUsage) {
        send({
          id: ctx.completionId,
          object: 'chat.completion.chunk',
          created: ctx.created,
          model: ctx.model,
          choices: [],
          usage,
        })
      }

      writer.write('data: [DONE]\n\n')
      metrics.histogram('latency.request', Date.now() - ctx.start)
      metrics.increment('requests.success')
    } catch (err: any) {
      logger.error('Chat', `Stream error for ${ctx.completionId}: ${err.message}`)
      metrics.increment('requests.errors')
      try {
        writer.write(`data: ${JSON.stringify({
          id: ctx.completionId,
          object: 'chat.completion.chunk',
          created: ctx.created,
          model: ctx.model,
          choices: [{
            index: 0,
            delta: { content: `\n\n[proxy error: ${err.message}]` },
            logprobs: null,
            finish_reason: 'stop',
          }],
        })}\n\n`)
        writer.write('data: [DONE]\n\n')
      } catch { /* client gone */ }
    } finally {
      if (heartbeat) clearInterval(heartbeat)
      streamRegistry.remove(ctx.completionId)
      try { ctx.controller.abort() } catch { /* ignore */ }
    }
  })
}

interface NonStreamCtx {
  stream: ReadableStream<Uint8Array>
  completionId: string
  created: number
  model: string
  sessionId: string
  toolsActive: boolean
  start: number
}

async function handleNonStreaming(c: Context, ctx: NonStreamCtx) {
  const parser = new DeepSeekSseParser()
  const reader = ctx.stream.getReader()
  let content = ''
  let reasoning = ''
  let finishReason = 'stop'
  let completionTokens = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const chunks = parser.feed(value)
      for (const chunk of chunks) {
        const kind = classifyChunk(chunk)
        if (kind === 'thinking') {
          reasoning += parser.getThinkingDelta(chunk)
        } else if (kind === 'text') {
          content += parser.getTextDelta(chunk)
        } else if (kind === 'finish') {
          finishReason = chunk.data?.biz_data?.finish_reason || 'stop'
        } else if (kind === 'error') {
          content += `\n\n[upstream error: ${chunk.data?.biz_data?.content || chunk.msg}]`
          finishReason = 'stop'
        }
      }
    }
  } finally {
    streamRegistry.remove(ctx.completionId)
  }

  completionTokens = Math.ceil(content.length / 4)
  const promptTokens = Math.ceil(ctx.model.length / 4) + 100
  const message: any = { role: 'assistant', content }
  if (reasoning) message.reasoning_content = reasoning

  metrics.histogram('latency.request', Date.now() - ctx.start)
  metrics.increment('requests.success')

  return c.json({
    id: ctx.completionId,
    object: 'chat.completion',
    created: ctx.created,
    model: ctx.model,
    choices: [{
      index: 0,
      message,
      logprobs: null,
      finish_reason: finishReason,
    }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
      prompt_tokens_details: { cached_tokens: 0 },
    },
  })
}

/**
 * POST /v1/chat/completions/stop
 * Abort an in-flight generation.
 */
export async function chatCompletionsStop(c: Context) {
  try {
    const body = await c.req.json()
    const { chat_id, response_id } = body
    if (!chat_id) {
      return c.json({ error: 'chat_id is required' }, 400)
    }
    const stream = streamRegistry.get(chat_id)
    if (!stream) {
      return c.json({ error: 'Stream not found' }, 404)
    }
    // Best-effort upstream stop
    if (response_id) {
      await stopCompletion(stream.upstreamChatId, response_id).catch(() => {})
    }
    stream.abortController.abort()
    streamRegistry.remove(chat_id)
    return c.json({ success: true })
  } catch (err: any) {
    return c.json({ error: err.message }, 500)
  }
}

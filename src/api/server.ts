import { Hono } from 'hono'
import { serve } from '@hono/node-server'
import crypto from 'crypto'
import { config } from '../core/config.js'
import { logger } from '../core/logger.js'
import { metrics } from '../core/metrics.js'
import { authManager } from '../services/auth.js'
import { streamRegistry } from '../core/stream-registry.js'
import { getCurrentUser } from '../services/deepseek-client.js'
import { app as modelsApp } from './models.js'
import { chatCompletions, chatCompletionsStop } from '../routes/chat.js'

const app = new Hono()

// --- Middleware: request counter & latency histogram ---
app.use('*', async (c, next) => {
  metrics.increment('requests.total')
  const start = Date.now()
  await next()
  metrics.histogram('latency.request', Date.now() - start)
})

// --- Middleware: optional API key auth on /v1/* ---
app.use('/v1/*', async (c, next) => {
  if (!config.auth.apiKey) return next()
  const auth = c.req.header('Authorization')
  if (!auth?.startsWith('Bearer ')) {
    return c.json({ error: { message: 'Missing or invalid Authorization header. Expected: Bearer <API_KEY>' } }, 401)
  }
  const token = auth.slice(7)
  const tokenBuf = Buffer.from(token)
  const keyBuf = Buffer.from(config.auth.apiKey)
  if (tokenBuf.length !== keyBuf.length || !crypto.timingSafeEqual(tokenBuf, keyBuf)) {
    return c.json({ error: { message: 'Invalid API key' } }, 401)
  }
  return next()
})

// --- Routes ---
app.route('', modelsApp)
app.post('/v1/chat/completions', chatCompletions)
app.post('/v1/chat/completions/stop', chatCompletionsStop)

// --- Health & metrics ---
app.get('/health', async (c) => {
  return c.json({
    status: authManager.isHealthy() ? 'ok' : 'degraded',
    timestamp: Date.now(),
    activeStreams: streamRegistry.size(),
    auth: {
      tokenLoaded: !!authManager.getToken(),
      healthy: authManager.isHealthy(),
    },
  })
})

app.get('/metrics', (c) => {
  return c.text(metrics.formatPrometheus(), 200, {
    'Content-Type': 'text/plain; version=0.0.4',
  })
})

// --- Error handlers ---
app.onError((err, c) => {
  logger.error('Server', `Unhandled error: ${err.message}`, err)
  metrics.increment('requests.errors')
  const status = (err as any).upstreamStatus || 500
  return c.json({ error: { message: err.message } }, status)
})

app.notFound((c) => c.json({ error: { message: 'Not found' } }, 404))

export async function startServer(): Promise<void> {
  // Validate auth config
  authManager.bootstrap()

  // Quick auth check against DeepSeek (best-effort, doesn't block startup)
  try {
    logger.info('Server', 'Verifying DeepSeek token...')
    const user = await getCurrentUser()
    if (user.code === 0) {
      logger.info('Server', `Token verified - logged in as: ${user.data?.email || user.data?.name || 'unknown'}`)
    } else if (user.code === 40002 || user.code === 40001 || user.code === 40003) {
      logger.error('Server', `Token verification failed: ${user.msg}. The proxy will start but requests will fail until you refresh the token.`)
    } else {
      logger.warn('Server', `Token verification returned unexpected code ${user.code}: ${user.msg}`)
    }
  } catch (err: any) {
    logger.warn('Server', `Could not verify token at startup: ${err.message}`)
  }

  const server = serve(
    {
      fetch: app.fetch,
      port: config.server.port,
      hostname: config.server.host,
    },
    (info) => {
      logger.info('Server', `DeepSeek Proxy listening on http://${info.address}:${info.port}`)
      logger.info('Server', `Endpoints:`)
      logger.info('Server', `  POST /v1/chat/completions        (OpenAI-compatible)`)
      logger.info('Server', `  POST /v1/chat/completions/stop   (abort a stream)`)
      logger.info('Server', `  GET  /v1/models                   (list models)`)
      logger.info('Server', `  GET  /v1/models/:model            (model info)`)
      logger.info('Server', `  GET  /health                      (health check)`)
      logger.info('Server', `  GET  /metrics                     (Prometheus metrics)`)
      if (config.auth.apiKey) {
        logger.info('Server', `Auth: enabled (clients must send Authorization: Bearer <API_KEY>)`)
      } else {
        logger.info('Server', `Auth: disabled (any client can call /v1/*)`)
      }
    }
  )

  const shutdown = (signal: string) => {
    logger.info('Server', `Received ${signal}, shutting down gracefully...`)
    streamRegistry.abortAll()
    server?.close()
    process.exit(0)
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}

export { app }

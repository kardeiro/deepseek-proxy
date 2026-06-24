import { Hono } from 'hono'
import { listModels, getModel } from '../core/model-registry.js'

const app = new Hono()

/**
 * GET /v1/models
 * Returns the list of models the proxy supports (OpenAI-compatible).
 */
app.get('/v1/models', (c) => {
  const models = listModels()
  return c.json({
    object: 'list',
    data: models.map(m => ({
      id: m.id,
      object: 'model',
      created: m.created,
      owned_by: m.owned_by,
      description: m.description,
      context_window: m.context_window,
    })),
  })
})

/**
 * GET /v1/models/:model
 * Returns info about a single model.
 */
app.get('/v1/models/:model', (c) => {
  const modelId = c.req.param('model')
  const model = getModel(modelId)
  if (!model) {
    return c.json({ error: { message: `Model '${modelId}' not found` } }, 404)
  }
  return c.json({
    id: model.id,
    object: 'model',
    created: model.created,
    owned_by: model.owned_by,
    description: model.description,
    context_window: model.context_window,
  })
})

export { app }

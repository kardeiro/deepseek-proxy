/**
 * Registry of DeepSeek models exposed via /v1/models.
 *
 * chat.deepseek.com currently exposes two conversational models:
 *  - `deepseek_chat`  (V3, fast, general purpose)
 *  - `deepseek_reasoner` (R1, deep reasoning, slower)
 *
 * Each can be combined with the web_search tool flag at request time.
 * We also expose convenience aliases that the proxy translates to the
 * right upstream payload options.
 */

export interface ModelInfo {
  id: string
  object: 'model'
  created: number
  owned_by: string
  description?: string
  context_window: number
  /** Maps to the upstream `model` field sent to DeepSeek */
  upstreamModel: 'deepseek_chat' | 'deepseek_reasoner'
  /** Whether to enable the "deep thinking" feature (R1 only) */
  thinkingEnabled: boolean
  /** Whether to enable the web search tool */
  searchEnabled: boolean
}

const EPOCH = Math.floor(Date.now() / 1000)

const MODELS: ModelInfo[] = [
  {
    id: 'deepseek-chat',
    object: 'model',
    created: EPOCH,
    owned_by: 'deepseek',
    description: 'DeepSeek-V3 chat model, fast and general purpose.',
    context_window: 65536,
    upstreamModel: 'deepseek_chat',
    thinkingEnabled: false,
    searchEnabled: false,
  },
  {
    id: 'deepseek-reasoner',
    object: 'model',
    created: EPOCH,
    owned_by: 'deepseek',
    description: 'DeepSeek-R1 reasoning model, deep thinking enabled.',
    context_window: 65536,
    upstreamModel: 'deepseek_reasoner',
    thinkingEnabled: true,
    searchEnabled: false,
  },
  {
    id: 'deepseek-chat-search',
    object: 'model',
    created: EPOCH,
    owned_by: 'deepseek',
    description: 'DeepSeek-V3 with web search enabled.',
    context_window: 65536,
    upstreamModel: 'deepseek_chat',
    thinkingEnabled: false,
    searchEnabled: true,
  },
  {
    id: 'deepseek-reasoner-search',
    object: 'model',
    created: EPOCH,
    owned_by: 'deepseek',
    description: 'DeepSeek-R1 with web search enabled.',
    context_window: 65536,
    upstreamModel: 'deepseek_reasoner',
    thinkingEnabled: true,
    searchEnabled: true,
  },
]

export function listModels(): ModelInfo[] {
  return MODELS
}

export function getModel(modelId: string): ModelInfo | undefined {
  return MODELS.find(m => m.id === modelId)
}

/**
 * Resolve any user-supplied model id to the proxy's internal ModelInfo.
 * Accepts a handful of common aliases too:
 *  - deepseek_v3, ds-chat, gpt-3.5-turbo (alias) -> deepseek-chat
 *  - deepseek_r1, ds-reasoner (alias)            -> deepseek-reasoner
 */
export function resolveModel(modelId: string): ModelInfo | undefined {
  const direct = getModel(modelId)
  if (direct) return direct

  const id = modelId.toLowerCase()
  if (['deepseek_v3', 'ds-chat', 'gpt-3.5-turbo', 'gpt-4o-mini'].includes(id)) {
    return getModel('deepseek-chat')
  }
  if (['deepseek_r1', 'ds-reasoner', 'o1', 'o1-mini'].includes(id)) {
    return getModel('deepseek-reasoner')
  }
  if (['deepseek_v3_search', 'ds-chat-search'].includes(id)) {
    return getModel('deepseek-chat-search')
  }
  if (['deepseek_r1_search', 'ds-reasoner-search'].includes(id)) {
    return getModel('deepseek-reasoner-search')
  }
  return undefined
}

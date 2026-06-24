/* ------------------------------------------------------------------ *
 * OpenAI-compatible request / response types
 * ------------------------------------------------------------------ */

export interface ToolCallFunction {
  name: string
  arguments: string
}

export interface MessageToolCall {
  id: string
  type: 'function'
  function: ToolCallFunction
}

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool' | 'function'
  content: string | null | Array<{
    type: string
    text?: string
    image_url?: { url: string }
  }>
  tool_calls?: MessageToolCall[]
  tool_call_id?: string
  name?: string
  reasoning_content?: string
}

export interface OpenAIRequest {
  model: string
  messages: Message[]
  stream?: boolean
  temperature?: number
  top_p?: number
  max_tokens?: number
  tools?: unknown[]
  tool_choice?: unknown
  stream_options?: { include_usage?: boolean }
  /** Proxy-specific extension: force web search on/off */
  web_search?: boolean
}

export interface ToolCall {
  index: number
  id?: string
  type: string
  function: {
    name: string
    arguments: string
  }
}

export interface ChoiceDelta {
  role?: string
  content?: string | null
  reasoning_content?: string | null
  tool_calls?: ToolCall[]
}

export interface Choice {
  index: number
  delta?: ChoiceDelta
  message?: ChoiceDelta
  finish_reason: string | null
}

export interface Usage {
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
  prompt_tokens_details?: { cached_tokens: number }
}

export interface ChatCompletionChunk {
  id: string
  object: string
  created: number
  model: string
  choices: Choice[]
  usage?: Usage
}

/* ------------------------------------------------------------------ *
 * DeepSeek upstream types
 * ------------------------------------------------------------------ */

export interface DeepSeekSessionCreatePayload {
  agent: string
}

export interface DeepSeekCompletionPayload {
  chat_session_id: string
  parent_message_id: string | null
  prompt: string
  ref_file_ids: string[]
  thinking_enabled: boolean
  search_enabled: boolean
}

export interface DeepSeekSessionResponse {
  code: number
  msg: string
  data: {
    biz_data: {
      id: string
    }
  } | null
}

/**
 * DeepSeek SSE event types we care about.
 * The upstream sends lines like:
 *   data: {"code":0,"msg":"ok","data":{"biz_data":{"id":"...","role":"user",...}}}
 *   data: {"code":0,"msg":"ok","data":{"biz_data":{"id":"...","role":"assistant","content":"...","type":"thinking"|"text"|"search"...}}}
 */
export interface DeepSeekSseChunk {
  code: number
  msg: string
  data: {
    biz_data?: {
      id: string
      role?: 'user' | 'assistant'
      content?: string
      type?: 'thinking' | 'text' | 'search' | 'search_result' | 'finish' | 'error' | string
      finish_reason?: string | null
      [k: string]: unknown
    }
  } | null
}

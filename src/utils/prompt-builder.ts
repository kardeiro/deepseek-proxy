import type { Message, OpenAIRequest } from './types.js'
import { getModel } from '../core/model-registry.js'

/**
 * DeepSeek's web API only accepts a single `prompt` string per completion.
 * It doesn't have a "messages" array like the OpenAI / DeepSeek official
 * API does. So we need to flatten the conversation history into a single
 * text prompt.
 *
 * The flattening format is:
 *
 *   <system instructions>
 *
 *   User: <user message 1>
 *
 *   Assistant: <assistant message 1>
 *
 *   User: <user message 2>
 *
 *   Assistant: <assistant message 2 (with reasoning + tool calls inlined)>
 *
 *   Tool Response (tool_name): <tool output>
 *
 *   ...
 *
 * Tool-call conventions (same as qwenproxy):
 *   - Assistant tool calls are inlined as <tool_call>{...}</tool_call>
 *   - Tool responses use the "Tool Response (name): output" format
 *   - The system prompt gets a TOOLS AVAILABLE block appended so the
 *     model knows what tools exist and how to format calls
 */

const SYSTEM_TOOL_TEMPLATE = `

# TOOLS AVAILABLE
You have access to the following tools:
{tools}

# TOOL CALLING FORMAT (MANDATORY)
To use a tool, you MUST output a JSON object wrapped EXACTLY in <tool_call> tags:

<tool_call>
{"name": "tool_name", "arguments": {"param_name": "value"}}
</tool_call>

CRITICAL RULES:
1. ONLY use the tags above for tool calling. NEVER output raw JSON without tags.
2. You can call multiple tools by outputting multiple <tool_call> blocks consecutively.
3. Do NOT output any other text (explanations, chat, etc.) after your <tool_call> blocks.
4. The JSON inside the tags MUST be valid and include ALL required braces and the "arguments" field.
5. If you need to use a tool, do it IMMEDIATELY without preamble.
6. NEVER invent, guess, or hallucinate tool names. You MUST ONLY use the exact tool names provided in the 'TOOLS AVAILABLE' list above.

`

const TOOL_CHOICE_FORCED_TEMPLATE = `
CRITICAL: You MUST call the tool "{forcedTool}" in this response.
`

const TOOL_USE_DISABLED_TEMPLATE = `

[TOOL USE DISABLED]
Do not call tools in this response. Answer directly using available context.
`

export interface FlattenedPrompt {
  /** The final prompt string sent to DeepSeek */
  prompt: string
  /** Whether tools are enabled and not explicitly disabled */
  toolsActive: boolean
  /** Whether the user explicitly disabled tool calls */
  toolChoice: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } }
}

function stringifyContent(content: Message['content']): string {
  if (content === null || content === undefined) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map(part => {
        if (part.type === 'text' && part.text) return part.text
        if (part.type === 'image_url' && part.image_url?.url) {
          return '[image uploaded - file uploads not yet supported by this proxy]'
        }
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }
  if (typeof content === 'object') {
    try { return JSON.stringify(content) } catch { return String(content) }
  }
  return String(content)
}

export function flattenConversation(req: OpenAIRequest): FlattenedPrompt {
  const messages = req.messages ?? []
  let systemPrompt = ''
  const turns: string[] = []

  const hasTools = Array.isArray(req.tools) && req.tools.length > 0
  const toolChoice = normalizeToolChoice(req.tool_choice)

  // First pass: extract system prompt + build conversation turns
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    const contentStr = stringifyContent(msg.content)

    if (msg.role === 'system') {
      systemPrompt += (systemPrompt ? '\n\n' : '') + contentStr
    } else if (msg.role === 'user') {
      turns.push(`User: ${contentStr}`)
    } else if (msg.role === 'assistant') {
      let assistantContent = contentStr
      // Inline reasoning content (for thinking-enabled models)
      if (msg.reasoning_content) {
        assistantContent = `<think>\n${msg.reasoning_content}\n</think>\n${assistantContent}`
      }
      // Inline tool calls
      if (msg.tool_calls && Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          const args = tc.function?.arguments
          let parsedArgs: unknown = {}
          if (typeof args === 'string') {
            try { parsedArgs = JSON.parse(args) } catch { parsedArgs = {} }
          } else if (args && typeof args === 'object') {
            parsedArgs = args
          }
          const payload = { name: tc.function?.name, arguments: parsedArgs }
          const toolCallStr = `\n<tool_call>\n${JSON.stringify(payload)}\n</tool_call>`
          assistantContent = assistantContent ? assistantContent + toolCallStr : toolCallStr.trim()
        }
      }
      turns.push(`Assistant: ${assistantContent.trim()}`)
    } else if (msg.role === 'tool' || msg.role === 'function') {
      let toolName = msg.name
      // Look back for the matching tool_call to get the name
      if (!toolName && msg.tool_call_id) {
        for (let j = i - 1; j >= 0; j--) {
          const prev = messages[j]
          if (prev.role === 'assistant' && prev.tool_calls) {
            const call = prev.tool_calls.find(t => t.id === msg.tool_call_id)
            if (call) { toolName = call.function?.name; break }
          }
        }
      }
      turns.push(`Tool Response (${toolName || 'tool'}): ${contentStr}`)
    }
  }

  // Append tool definitions to system prompt if tools are present
  if (hasTools && toolChoice !== 'none') {
    const formattedTools = (req.tools as Array<any>)
      .map(t => {
        if (t.type === 'function') {
          return {
            name: t.function.name,
            description: t.function.description || '',
            parameters: t.function.parameters,
          }
        }
        return t
      })
    const toolsJson = JSON.stringify(formattedTools, null, 2)
    systemPrompt += SYSTEM_TOOL_TEMPLATE.replace('{tools}', toolsJson)

    if (toolChoice && typeof toolChoice === 'object' && toolChoice.function) {
      systemPrompt += TOOL_CHOICE_FORCED_TEMPLATE.replace('{forcedTool}', toolChoice.function.name)
    }
  }

  if (hasTools && toolChoice === 'none') {
    systemPrompt += TOOL_USE_DISABLED_TEMPLATE
  }

  // Compose final prompt
  const parts: string[] = []
  if (systemPrompt) parts.push(systemPrompt.trim())
  parts.push(...turns)
  // Trailing cue so the model continues as assistant
  parts.push('Assistant:')

  const prompt = parts.join('\n\n')
  return { prompt, toolsActive: hasTools && toolChoice !== 'none', toolChoice }
}

function normalizeToolChoice(choice: unknown): FlattenedPrompt['toolChoice'] {
  if (!choice) return 'auto'
  if (typeof choice === 'string') {
    if (choice === 'auto' || choice === 'none' || choice === 'required') return choice
    return 'auto'
  }
  if (typeof choice === 'object' && choice !== null && (choice as any).type === 'function') {
    return choice as FlattenedPrompt['toolChoice'] extends object ? any : any
  }
  return 'auto'
}

/**
 * Decide whether to enable thinking and search based on the model id.
 */
export function resolveModelFeatures(modelId: string, reqWebSearch?: boolean): {
  thinkingEnabled: boolean
  searchEnabled: boolean
  upstreamModel: 'deepseek_chat' | 'deepseek_reasoner'
} {
  const model = getModel(modelId)
  if (model) {
    return {
      thinkingEnabled: model.thinkingEnabled,
      searchEnabled: reqWebSearch ?? model.searchEnabled,
      upstreamModel: model.upstreamModel,
    }
  }
  // Fallback: guess from the id
  const id = modelId.toLowerCase()
  const isReasoner = id.includes('reasoner') || id.includes('r1') || id.includes('reasoning')
  const hasSearch = id.includes('search') || reqWebSearch === true
  return {
    thinkingEnabled: isReasoner,
    searchEnabled: hasSearch,
    upstreamModel: isReasoner ? 'deepseek_reasoner' : 'deepseek_chat',
  }
}

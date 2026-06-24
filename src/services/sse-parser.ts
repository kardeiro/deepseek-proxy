import type { DeepSeekSseChunk } from '../utils/types.js'

/**
 * Parses a stream of raw SSE bytes from DeepSeek into structured
 * `DeepSeekSseChunk` events.
 *
 * DeepSeek's SSE format:
 *   data: {"code":0,"msg":"ok","data":{"biz_data":{...}}}\n\n
 *   data: {"code":0,"msg":"ok","data":{"biz_data":{...}}}\n\n
 *   data: [DONE]\n\n
 *
 * Each `biz_data` object is a single message chunk with:
 *   - id          : server-assigned message id
 *   - role        : "user" | "assistant"
 *   - content     : the text content (cumulative for assistant, full for user)
 *   - type        : "thinking" | "text" | "search" | "search_result" | "finish" | ...
 *   - finish_reason: null | "stop" | "length"
 */
export class DeepSeekSseParser {
  private buffer = ''
  private lastThinkingContent = ''
  private lastTextContent = ''

  /**
   * Feed raw bytes from the upstream. Returns an array of parsed chunks.
   */
  feed(bytes: Uint8Array): DeepSeekSseChunk[] {
    this.buffer += new TextDecoder().decode(bytes, { stream: true })
    return this.drain()
  }

  /**
   * Signal that the stream has ended. Returns any final buffered chunk.
   */
  flush(): DeepSeekSseChunk[] {
    const remaining = this.buffer.trim()
    this.buffer = ''
    if (!remaining) return []
    return this.parseLine(remaining)
  }

  private drain(): DeepSeekSseChunk[] {
    const chunks: DeepSeekSseChunk[] = []
    while (true) {
      const nlIdx = this.buffer.indexOf('\n')
      if (nlIdx === -1) break
      const line = this.buffer.slice(0, nlIdx)
      this.buffer = this.buffer.slice(nlIdx + 1)
      const trimmed = line.trim()
      if (!trimmed) continue
      chunks.push(...this.parseLine(trimmed))
    }
    return chunks
  }

  private parseLine(line: string): DeepSeekSseChunk[] {
    if (!line.startsWith('data:')) return []
    const dataStr = line.slice(5).trim()
    if (!dataStr || dataStr === '[DONE]') return []
    try {
      const chunk = JSON.parse(dataStr) as DeepSeekSseChunk
      return [chunk]
    } catch {
      // Could be a partial JSON across chunks - re-buffer it
      this.buffer = line + '\n' + this.buffer
      return []
    }
  }

  /**
   * Compute the delta (new text) from a thinking chunk.
   * DeepSeek sends cumulative content, so we diff against the last known.
   */
  getThinkingDelta(chunk: DeepSeekSseChunk): string {
    const content = chunk.data?.biz_data?.content ?? ''
    if (content.length > this.lastThinkingContent.length && content.startsWith(this.lastThinkingContent)) {
      const delta = content.slice(this.lastThinkingContent.length)
      this.lastThinkingContent = content
      return delta
    }
    // Content reset or non-cumulative - emit the full thing
    this.lastThinkingContent = content
    return content
  }

  /**
   * Compute the delta from a text chunk. Same diff logic as thinking.
   */
  getTextDelta(chunk: DeepSeekSseChunk): string {
    const content = chunk.data?.biz_data?.content ?? ''
    if (content.length > this.lastTextContent.length && content.startsWith(this.lastTextContent)) {
      const delta = content.slice(this.lastTextContent.length)
      this.lastTextContent = content
      return delta
    }
    this.lastTextContent = content
    return content
  }
}

/**
 * Categorize a DeepSeek chunk's biz_data.type into one of our
 * downstream event kinds.
 */
export type DeepSeekEventKind =
  | 'thinking'    // R1 reasoning output
  | 'text'        // final answer
  | 'search'      // search query echo
  | 'search_result'
  | 'finish'      // stream complete
  | 'error'       // upstream error embedded in stream
  | 'other'       // anything we don't care about (e.g. user echo)

export function classifyChunk(chunk: DeepSeekSseChunk): DeepSeekEventKind {
  const biz = chunk.data?.biz_data
  if (!biz) return 'other'
  if (biz.type === 'thinking') return 'thinking'
  if (biz.type === 'text') return 'text'
  if (biz.type === 'search') return 'search'
  if (biz.type === 'search_result' || biz.type === 'search_result_content') return 'search_result'
  if (biz.type === 'finish') return 'finish'
  if (biz.type === 'error') return 'error'
  if (biz.finish_reason === 'stop' || biz.finish_reason === 'length') return 'finish'
  // The "user" role echo comes back as type=undefined, role="user"
  if (biz.role === 'user') return 'other'
  // Default: if it has content but no type, treat as text
  if (biz.content) return 'text'
  return 'other'
}

/**
 * Tracks active streaming requests so they can be aborted by the client.
 */

export interface ActiveStream {
  id: string
  accountId: string
  upstreamChatId: string
  abortController: AbortController
  startedAt: number
}

class StreamRegistry {
  private streams: Map<string, ActiveStream> = new Map()

  register(stream: ActiveStream): void {
    this.streams.set(stream.id, stream)
  }

  get(id: string): ActiveStream | undefined {
    return this.streams.get(id)
  }

  remove(id: string): void {
    this.streams.delete(id)
  }

  size(): number {
    return this.streams.size
  }

  list(): ActiveStream[] {
    return Array.from(this.streams.values())
  }

  /** Abort all active streams - used during shutdown */
  abortAll(): void {
    for (const stream of this.streams.values()) {
      try {
        stream.abortController.abort()
      } catch { /* ignore */ }
    }
    this.streams.clear()
  }
}

export const streamRegistry = new StreamRegistry()

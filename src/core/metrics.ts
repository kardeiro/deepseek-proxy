/**
 * Minimal in-memory metrics collector.
 * Exposes counters/histograms in Prometheus text format on /metrics.
 */
class Metrics {
  private counters: Map<string, number> = new Map()
  private histograms: Map<string, number[]> = new Map()
  private gauges: Map<string, number> = new Map()
  private startedAt = Date.now()

  increment(name: string, value: number = 1): void {
    this.counters.set(name, (this.counters.get(name) || 0) + value)
  }

  histogram(name: string, value: number): void {
    if (!this.histograms.has(name)) this.histograms.set(name, [])
    const arr = this.histograms.get(name)!
    arr.push(value)
    if (arr.length > 1000) arr.shift()
  }

  gauge(name: string, value: number): void {
    this.gauges.set(name, value)
  }

  formatPrometheus(): string {
    const lines: string[] = []
    const uptime = (Date.now() - this.startedAt) / 1000

    lines.push(`# HELP deepseek_proxy_uptime_seconds Server uptime in seconds`)
    lines.push(`# TYPE deepseek_proxy_uptime_seconds gauge`)
    lines.push(`deepseek_proxy_uptime_seconds ${uptime}`)

    for (const [name, value] of this.counters.entries()) {
      lines.push(`# HELP ${name} counter`)
      lines.push(`# TYPE ${name} counter`)
      lines.push(`${name} ${value}`)
    }
    for (const [name, value] of this.gauges.entries()) {
      lines.push(`# TYPE ${name} gauge`)
      lines.push(`${name} ${value}`)
    }
    for (const [name, values] of this.histograms.entries()) {
      if (values.length === 0) continue
      const sum = values.reduce((a, b) => a + b, 0)
      const count = values.length
      const avg = sum / count
      lines.push(`# TYPE ${name} summary`)
      lines.push(`${name}_count ${count}`)
      lines.push(`${name}_sum ${sum}`)
      lines.push(`${name}_avg ${avg.toFixed(2)}`)
    }
    return lines.join('\n')
  }
}

export const metrics = new Metrics()

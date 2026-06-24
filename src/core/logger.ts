import { config } from './config.js'

type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}

const RESET = '\x1b[0m'
const COLORS: Record<LogLevel, string> = {
  debug: '\x1b[90m',
  info: '\x1b[36m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
}

const minPriority = LEVEL_PRIORITY[config.log.level]

function timestamp(): string {
  return new Date().toISOString()
}

function format(level: LogLevel, scope: string, msg: string, extra?: unknown): string {
  const color = COLORS[level]
  const ts = timestamp()
  const scopeStr = scope ? `[${scope}]` : ''
  let line = `${color}${ts} ${level.toUpperCase().padEnd(5)} ${scopeStr}${RESET} ${msg}`
  if (extra !== undefined) {
    if (extra instanceof Error) {
      line += `\n  ${extra.stack || extra.message}`
    } else if (typeof extra === 'object') {
      try {
        line += `\n  ${JSON.stringify(extra)}`
      } catch {
        line += `\n  ${String(extra)}`
      }
    } else {
      line += ` ${String(extra)}`
    }
  }
  return line
}

export const logger = {
  debug(scope: string, msg: string, extra?: unknown) {
    if (minPriority <= LEVEL_PRIORITY.debug) console.log(format('debug', scope, msg, extra))
  },
  info(scope: string, msg: string, extra?: unknown) {
    if (minPriority <= LEVEL_PRIORITY.info) console.log(format('info', scope, msg, extra))
  },
  warn(scope: string, msg: string, extra?: unknown) {
    if (minPriority <= LEVEL_PRIORITY.warn) console.warn(format('warn', scope, msg, extra))
  },
  error(scope: string, msg: string, extra?: unknown) {
    if (minPriority <= LEVEL_PRIORITY.error) console.error(format('error', scope, msg, extra))
  },
}

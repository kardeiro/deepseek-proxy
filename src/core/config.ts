import { z } from 'zod'

const envSchema = z.object({
  PORT: z.string().default('3000'),
  HOST: z.string().default('0.0.0.0'),
  API_KEY: z.string().default(''),

  // DeepSeek auth - user JWT obtained from DevTools console
  DEEPSEEK_USER_TOKEN: z.string().default(''),

  // DeepSeek API
  DEEPSEEK_BASE_URL: z.string().default('https://chat.deepseek.com'),
  DEEPSEEK_APP_VERSION: z.string().default('20240126.0'),

  // Timeouts
  HTTP_TIMEOUT: z.string().default('45000'),
  CHAT_TIMEOUT: z.string().default('180000'),
  STREAM_IDLE_TIMEOUT: z.string().default('180000'),

  // Logging
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
})

const env = envSchema.parse(process.env)

export const config = {
  server: {
    port: parseInt(env.PORT),
    host: env.HOST,
  },
  auth: {
    apiKey: env.API_KEY,
  },
  deepseek: {
    userToken: env.DEEPSEEK_USER_TOKEN,
    baseUrl: env.DEEPSEEK_BASE_URL,
    appVersion: env.DEEPSEEK_APP_VERSION,
  },
  timeouts: {
    http: parseInt(env.HTTP_TIMEOUT),
    chat: parseInt(env.CHAT_TIMEOUT),
    streamIdle: parseInt(env.STREAM_IDLE_TIMEOUT),
  },
  log: {
    level: env.LOG_LEVEL,
  },
}

export type Config = typeof config

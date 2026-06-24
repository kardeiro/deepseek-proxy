import { config } from '../core/config.js'
import { logger } from '../core/logger.js'

/**
 * Manages the DeepSeek JWT (userToken).
 *
 * The token is obtained manually by the user (via DevTools console)
 * and stored in the `DEEPSEEK_USER_TOKEN` env var. We don't auto-refresh
 * it because DeepSeek's web API doesn't expose a refresh endpoint that
 * works without the SPA running.
 *
 * If a request comes back with code 40001/40003 (invalid/expired token),
 * we surface a clear error message telling the user to refresh manually.
 */
class AuthManager {
  private token: string | null = null
  private failedAt: number | null = null
  private consecutiveFailures = 0

  bootstrap(): void {
    if (!config.deepseek.userToken) {
      throw new Error(
        '\n' +
        '====================================================\n' +
        ' DEEPSEEK_USER_TOKEN is not set.\n' +
        '\n' +
        ' Get your token by running:\n' +
        '   npm run get-token\n' +
        '\n' +
        ' Or manually:\n' +
        '   1. Open https://chat.deepseek.com and log in\n' +
        '   2. Open DevTools (F12) → Console\n' +
        '   3. Run:  copy(JSON.parse(localStorage.getItem("userToken")))\n' +
        '   4. Paste the clipboard into DEEPSEEK_USER_TOKEN in .env\n' +
        '===================================================='
      )
    }
    this.token = config.deepseek.userToken
    const preview = this.token.slice(0, 12) + '...' + this.token.slice(-8)
    logger.info('Auth', `Loaded DeepSeek JWT: ${preview}`)
  }

  getToken(): string {
    if (!this.token) {
      throw new Error('Auth manager not bootstrapped. Call bootstrap() first.')
    }
    return this.token
  }

  /**
   * Called when the upstream returns an auth error (40001/40003/401).
   * Stops the proxy from hammering the API with a dead token.
   */
  markFailed(): void {
    this.consecutiveFailures++
    this.failedAt = Date.now()
    logger.error(
      'Auth',
      'DeepSeek JWT appears to be expired or invalid. ' +
      'Run `npm run get-token` to refresh it and restart the proxy.'
    )
  }

  markSuccess(): void {
    this.consecutiveFailures = 0
    this.failedAt = null
  }

  isHealthy(): boolean {
    return this.consecutiveFailures < 3
  }
}

export const authManager = new AuthManager()

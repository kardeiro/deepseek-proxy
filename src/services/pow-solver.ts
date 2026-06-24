import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import crypto from 'crypto'
import { logger } from '../core/logger.js'

/**
 * WebAssembly global - available in Node.js since v11.
 * Declared explicitly to satisfy TypeScript.
 */
declare const WebAssembly: {
  instantiate(bytes: Buffer | ArrayBuffer, imports: any): Promise<{ instance: any }>
}

/**
 * DeepSeek Proof-of-Work solver.
 *
 * The chat.deepseek.com API requires an `X-DS-PoW-Response` header for
 * chat completion requests. The header is a base64-encoded JSON object
 * containing the answer to a PoW challenge:
 *
 *   {
 *     "algorithm": "DeepSeekHashV1",
 *     "challenge": "<64-char hex>",
 *     "salt":      "<20-char hex>",
 *     "answer":    <integer>,
 *     "signature": "<64-char hex>",
 *     "target_path": "/api/v0/chat/completion"
 *   }
 *
 * The challenge is obtained from POST /api/v0/chat/create_pow_challenge.
 *
 * The official solver algorithm is implemented in a WebAssembly module
 * (sha3_wasm_bg.wasm) loaded by the SPA. The WASM exposes a `wasm_solve`
 * function that takes (stack_ptr, challenge_ptr, challenge_len, prefix_ptr,
 * prefix_len, difficulty) and returns the answer.
 *
 * IMPORTANT LIMITATION:
 * The WASM module is bundled by wasm-bindgen and expects to be initialized
 * via the wasm-bindgen runtime. When called directly with the raw exports,
 * it appears to function (no errors) but returns status=0 (failure) for
 * every challenge, even ones the SPA solves correctly.
 *
 * This means the proxy CANNOT currently solve the PoW challenge server-side
 * without running the full wasm-bindgen init or replicating the algorithm
 * in pure JS. The full algorithm is:
 *
 *   prefix = `${salt}_${difficulty}_`
 *   sponge = new KeccakSponge(capacity=256)  // 32-byte output
 *   sponge.update(prefix)
 *   for w in 0..difficulty:
 *     if sponge.copy().update(String(w)).digest("hex") === challenge:
 *       return w
 *
 * Despite appearing equivalent to `sha3_256(prefix + str(w))`, brute-forcing
 * with Python's `hashlib.sha3_256` does NOT find a solution. The JS
 * implementation may use a non-standard variant of Keccak.
 *
 * WORKAROUND: For now, this module downloads the WASM file from DeepSeek's
 * CDN at startup and uses WebAssembly.instantiate + the raw exports. The
 * call may fail with INVALID_POW_RESPONSE from the server. In that case,
 * the request is retried without the PoW header (which will also fail),
 * and the user is instructed to use the Playwright-based flow (see
 * services/playwright-pow.ts) or to manually provide PoW answers.
 */

const WASM_URL = 'https://fe-static.deepseek.com/chat/static/sha3_wasm_bg.7b9ca65ddd.wasm'
const WASM_CACHE_PATH = '/tmp/deepseek-sha3-wasm.wasm'

export interface PowChallenge {
  algorithm: string
  challenge: string
  salt: string
  difficulty: number
  signature: string
  expire_at: number
  expire_after: number
  target_path: string
}

export interface PowSolution {
  algorithm: string
  challenge: string
  salt: string
  answer: number
  signature: string
  target_path: string
}

let wasmInstance: any = null

async function ensureWasm(): Promise<any> {
  if (wasmInstance) return wasmInstance

  // Try cached file first
  let wasmBytes: Buffer | null = null
  try {
    if (fs.existsSync(WASM_CACHE_PATH)) {
      const stat = fs.statSync(WASM_CACHE_PATH)
      // Refresh if older than 24h
      if (Date.now() - stat.mtimeMs < 24 * 60 * 60 * 1000) {
        wasmBytes = fs.readFileSync(WASM_CACHE_PATH)
        logger.debug('PowSolver', `Loaded cached WASM (${wasmBytes.length} bytes)`)
      }
    }
  } catch { /* ignore */ }

  if (!wasmBytes) {
    logger.info('PowSolver', `Downloading WASM from ${WASM_URL}...`)
    const resp = await fetch(WASM_URL)
    if (!resp.ok) throw new Error(`Failed to download WASM: ${resp.status}`)
    const ab = await resp.arrayBuffer()
    wasmBytes = Buffer.from(ab)
    try {
      fs.writeFileSync(WASM_CACHE_PATH, wasmBytes)
      logger.debug('PowSolver', `Cached WASM to ${WASM_CACHE_PATH}`)
    } catch { /* ignore */ }
  }

  const { instance } = await WebAssembly.instantiate(wasmBytes, {})
  wasmInstance = instance.exports
  return wasmInstance
}

function passStringToWasm(exports: any, str: string): { ptr: number, len: number } {
  const encoded = new TextEncoder().encode(str)
  const ptr = exports.__wbindgen_export_0(encoded.length, 1) >>> 0
  new Uint8Array(exports.memory.buffer, ptr, encoded.length).set(encoded)
  return { ptr, len: encoded.length }
}

/**
 * Try to solve a PoW challenge using the official DeepSeek WASM module.
 *
 * Returns the solution object, or null if the WASM failed to find an answer
 * (which currently happens for every challenge due to the wasm-bindgen
 * initialization issue described above).
 */
export async function solvePow(challenge: PowChallenge): Promise<PowSolution | null> {
  try {
    const exports = await ensureWasm()

    const challengeStr = challenge.challenge
    const prefix = `${challenge.salt}_${challenge.difficulty}_`

    const ch = passStringToWasm(exports, challengeStr)
    const pf = passStringToWasm(exports, prefix)

    const stackPtr = exports.__wbindgen_add_to_stack_pointer(-16)
    const start = Date.now()
    exports.wasm_solve(
      stackPtr,
      ch.ptr, ch.len,
      pf.ptr, pf.len,
      challenge.difficulty
    )
    const duration = Date.now() - start

    const view = new DataView(exports.memory.buffer, stackPtr, 16)
    const status = view.getInt32(0, true)
    const answerFloat = view.getFloat64(8, true)
    const answer = Math.trunc(answerFloat)
    exports.__wbindgen_add_to_stack_pointer(16)

    // status=0 means FAILURE in the official worker code.
    // status != 0 (typically 1) means SUCCESS.
    if (status === 0 || answerFloat === 0) {
      logger.warn('PowSolver', `WASM returned status=${status} (failure) after ${duration}ms`)
      return null
    }

    logger.info('PowSolver', `Solved PoW in ${duration}ms: answer=${answer}`)
    return {
      algorithm: challenge.algorithm,
      challenge: challenge.challenge,
      salt: challenge.salt,
      answer,
      signature: challenge.signature,
      target_path: challenge.target_path,
    }
  } catch (err: any) {
    logger.error('PowSolver', `Failed to solve PoW: ${err.message}`)
    return null
  }
}

/**
 * Build the X-DS-PoW-Response header value (base64-encoded JSON).
 */
export function buildPowHeader(solution: PowSolution): string {
  const json = JSON.stringify(solution)
  return Buffer.from(json).toString('base64')
}

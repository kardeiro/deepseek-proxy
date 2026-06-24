# DeepSeek Proxy

> ⚠️ **STATUS (Junho 2026): O proxy está implementado porém atualmente NÃO FUNCIONA** devido ao sistema de Proof-of-Work (PoW) que o DeepSeek adicionou recentemente à sua API. Veja a seção [Limitação Conhecida: PoW](#limitação-conhecida-pow) abaixo.

Proxy local **compatível com OpenAI** que roteia requisições para o **DeepSeek (chat.deepseek.com)** usando o JWT do seu próprio navegador — **sem Playwright, sem navegador headless, 100% Node.js puro**.

Inspirado na arquitetura do [qwenProxy](https://github.com/pedrofariasx/qwenproxy), mas simplificado para o DeepSeek.

[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue)](https://www.typescriptlang.org/)
[![Hono](https://img.shields.io/badge/Hono-4.x-green)](https://hono.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

---

## ⚠️ Limitação Conhecida: PoW

O DeepSeek adicionou recentemente um sistema de **Proof-of-Work** para validar requisições ao endpoint `/api/v0/chat/completion`. O fluxo é:

1. Cliente chama `POST /api/v0/chat/create_pow_challenge` e recebe um challenge (`{algorithm, challenge, salt, difficulty, signature}`)
2. Cliente precisa resolver o PoW: encontrar um inteiro `w` em `[0, difficulty)` tal que `hash(prefix + w) == challenge_bytes` onde `prefix = "${salt}_${difficulty}_"`
3. Cliente envia o resultado no header `X-DS-PoW-Response` (base64-encoded JSON)
4. Servidor valida e responde com o stream SSE, OU retorna:
   - `40300 MISSING_HEADER` se o header não foi enviado
   - `40301 INVALID_POW_RESPONSE` se a solução está errada

O algoritmo de hash é chamado de `DeepSeekHashV1` e é implementado em:
- **WASM**: `sha3_wasm_bg.7b9ca65ddd.wasm` (função `wasm_solve`)
- **JS puro**: chunk `76608.8f2a9fa413.js` (classe KeccakSponge com capacity=256)

### O que já tentamos (e por que falhou)

| Abordagem | Resultado |
|-----------|-----------|
| Chamar `wasm_solve` direto do Node via WebAssembly.instantiate | ❌ Retorna `status=0` (falha) para todos os challenges — falta a inicialização do wasm-bindgen runtime |
| Brute-force com `hashlib.sha3_256(prefix + str(w))` em Python | ❌ Nenhum match encontrado em 144000 iterações |
| Brute-force com `keccak_256` (pycryptodome) em Python | ❌ Nenhum match |
| Brute-force com `sha256`, `sha3_512`, double-hashing, etc. | ❌ Nenhum match |
| Carregar o worker JS `76608` no Node com polyfills | ❌ Webpack chunk loading (`8138`) falha fora do browser context |
| Rodar via Playwright headless + clicar no botão "Send" da SPA | ✅ **FUNCIONA** — a SPA resolve o PoW automaticamente |

### Caminhos possíveis (para quem quiser continuar)

1. **Replicar o wasm-bindgen init corretamente** — Precisa chamar a função de init do wasm-bindgen (`__wbindgen_wasm_init` ou similar) antes de chamar `wasm_solve`. O worker faz isso via `let d = v(); d.then(() => ...)`.
2. **Portar o algoritmo Keccak do worker-2 JS para Python/TS** — O arquivo `76608.8f2a9fa413.js` contém a implementação completa em JS puro, mas o webpack chunk loading impede de rodá-lo diretamente no Node.
3. **Usar Playwright para resolver o PoW sob demanda** — Spawn do browser, navegar até `chat.deepseek.com`, chamar `solveChallenge` da SPA, capturar o header. Funciona mas adiciona ~3-5s de latência por request.
4. **Aguardar o DeepSeek expor um endpoint público oficial** — A [API oficial do DeepSeek](https://platform.deepseek.com/api-docs/) NÃO requer PoW (apenas API key). Esse proxy só faz sentido para o endpoint web gratuito.

### Estado atual do código

- ✅ Estrutura completa do proxy (Hono + TypeScript)
- ✅ Endpoints OpenAI-compatible (`/v1/chat/completions`, `/v1/models`)
- ✅ Cliente HTTP do DeepSeek (`session create`, `pow challenge`, `completion`)
- ✅ Parser SSE do DeepSeek → OpenAI chunks
- ✅ Parser de tool calls (`<tool_call>` tags)
- ✅ Health check, métricas Prometheus, Docker-ready
- ✅ PoW solver que baixa o WASM e chama `wasm_solve` (mas retorna failure)
- ❌ **O PoW solver não produz soluções válidas** — requisições para `/api/v0/chat/completion` retornam `40301 INVALID_POW_RESPONSE`

Se você quer contribuir para resolver o PoW, veja [`src/services/pow-solver.ts`](src/services/pow-solver.ts) e os comentários explicando o problema.

---

## Features (planejadas / implementadas)

- **OpenAI API Compatible** — Interface idêntica a `/v1/chat/completions` e `/v1/models`. Funciona com qualquer SDK OpenAI (Node, Python, etc.).
- **Sem Playwright** — Zero dependência de navegador headless. Mais leve, mais rápido, menos consumo de RAM.
- **Streaming SSE** — Suporte completo a `stream: true` no formato OpenAI.
- **DeepSeek Reasoner (R1)** — Suporta o modelo de raciocínio, com `reasoning_content` exposto no formato OpenAI.
- **Web Search Tool** — Pode ser habilitado por modelo (`deepseek-chat-search`) ou por requisição (`web_search: true` no body).
- **Tool Calling** — Sistema de tool calling baseado em `<tool_call>` tags, similar ao qwenProxy.
- **Health & Metrics** — Endpoints `/health` e `/metrics` (formato Prometheus).
- **Docker Ready** — Deploy em VPS com Docker.

---

## Como Funciona

```
┌────────────────┐     HTTP      ┌──────────────────┐     HTTPS    ┌────────────────────┐
│  Cliente       │ ────────────► │  DeepSeek Proxy  │ ───────────► │  chat.deepseek.com │
│  (OpenAI SDK)  │               │  (Hono + Node)   │              │  (SSE stream)      │
└────────────────┘ ◄──────────── └──────────────────┘ ◄────────── └────────────────────┘
                                   ▲
                                   │ DEEPSEEK_USER_TOKEN (do .env)
                                   │
                          ┌────────┴────────┐
                          │   Você executa  │
                          │   npm run       │
                          │   get-token     │
                          │   (1x por dia)  │
                          └─────────────────┘
```

### Por que precisa do token JWT?

Diferente do Qwen, o DeepSeek não aceita autenticação por cookies sozinhos. Investiguei a API extensivamente:

| Tentativa | Resposta |
|-----------|----------|
| Cookies de sessão (`ds_session_id`, `aws-waf-token`, `smidV2`) | `{"code":40002,"msg":"Missing Token"}` ❌ |
| Endpoints de refresh (`/auth/refresh`, `/sessions/token`, etc.) | Não existem (retornam HTML do SPA) ❌ |
| `Authorization: Bearer <jwt>` no header | ✅ Funciona (mas precisa resolver PoW para chat completions) |

O JWT vive em `localStorage.userToken` (não em cookie), então **não há como o proxy obtê-lo sem ajuda do usuário**.

---

## Pré-requisitos

| Dependência | Versão | Observação |
|-------------|--------|-----------|
| Node.js | v20+ | [nvm](https://github.com/nvm-sh/nvm) recomendado |
| Conta DeepSeek | — | Crie em https://chat.deepseek.com (gratuita) |

---

## Instalação

```bash
git clone https://github.com/kardeiro/deepseek-proxy.git
cd deepseek-proxy
npm install
cp .env.example .env
```

---

## Configuração

### 1. Obter o token JWT

```bash
npm run get-token
```

Esse comando vai te mostrar as instruções:

1. Abra https://chat.deepseek.com no navegador e faça login
2. Abra DevTools (F12) → aba **Console**
3. Cole este snippet e dê Enter:
   ```js
   copy(JSON.parse(localStorage.getItem('userToken')))
   ```
4. O token agora está na área de transferência

### 2. Colar no `.env`

Edite o `.env` e cole o token:

```env
DEEPSEEK_USER_TOKEN=eyJhbGciOiJIUzI1NiIs...seu_token_aqui...
```

### 3. (Opcional) Proteger o proxy com API Key

```env
API_KEY=sua-chave-secreta-aqui
```

---

## Uso

### Iniciar o servidor

```bash
npm start
```

O proxy sobe em `http://localhost:3000` com as rotas:

| Rota | Método | Descrição |
|------|--------|-----------|
| `/v1/chat/completions` | POST | Chat completions (streaming + non-streaming) ⚠️ requer PoW válido |
| `/v1/chat/completions/stop` | POST | Abortar uma geração ativa |
| `/v1/models` | GET | Listar modelos disponíveis |
| `/v1/models/:model` | GET | Informações de um modelo específico |
| `/health` | GET | Health check |
| `/metrics` | GET | Métricas Prometheus |

### Modelos disponíveis

| ID | Descrição |
|----|-----------|
| `deepseek-chat` | DeepSeek-V3, rápido e general-purpose |
| `deepseek-reasoner` | DeepSeek-R1, com raciocínio habilitado (`reasoning_content`) |
| `deepseek-chat-search` | DeepSeek-V3 com busca web |
| `deepseek-reasoner-search` | DeepSeek-R1 com busca web |

### Exemplos

#### cURL

```bash
curl http://localhost:3000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $API_KEY" \
  -d '{
    "model": "deepseek-chat",
    "messages": [{"role": "user", "content": "Olá, quem é você?"}]
  }'
```

#### OpenAI SDK (Node.js)

```typescript
import OpenAI from 'openai'

const openai = new OpenAI({
  baseURL: 'http://localhost:3000/v1',
  apiKey: process.env.API_KEY || 'sk-no-key-required',
})

const completion = await openai.chat.completions.create({
  model: 'deepseek-chat',
  messages: [{ role: 'user', content: 'Escreva um haiku sobre TypeScript.' }],
})

console.log(completion.choices[0].message.content)
```

---

## Estrutura do Projeto

```
deepseek-proxy/
├── bin/
│   ├── get-token.mjs              # Helper: instruções para extrair o JWT
│   └── deepseek-proxy.mjs         # Entry point CLI
├── src/
│   ├── index.ts                   # Bootstrap do servidor
│   ├── api/
│   │   ├── models.ts              # Rotas /v1/models
│   │   └── server.ts              # Hono app + startup
│   ├── core/
│   │   ├── config.ts              # Config via Zod
│   │   ├── logger.ts              # Logger estruturado
│   │   ├── metrics.ts             # Métricas Prometheus
│   │   ├── model-registry.ts      # Catálogo de modelos
│   │   └── stream-registry.ts     # Tracking de streams ativos
│   ├── routes/
│   │   └── chat.ts                # Handler /v1/chat/completions (+ streaming)
│   ├── services/
│   │   ├── auth.ts                # Gerenciamento do JWT
│   │   ├── deepseek-client.ts     # Cliente HTTP do DeepSeek
│   │   ├── error-handler.ts       # Tipos de erro upstream
│   │   ├── pow-solver.ts          # Solver do Proof-of-Work (WASM)
│   │   └── sse-parser.ts          # Parser SSE DeepSeek
│   └── utils/
│       ├── prompt-builder.ts      # OpenAI messages -> DeepSeek prompt
│       └── types.ts               # Tipos compartilhados
├── Dockerfile
├── docker-compose.yml
├── .env.example
├── tsconfig.json
├── tsconfig.build.json
├── package.json
└── README.md
```

---

## Renovação do Token

O token JWT do DeepSeek expira em aproximadamente **24 horas**. Para renovar:

1. Rode `npm run get-token`
2. Abra https://chat.deepseek.com no navegador (você já deve estar logado)
3. No DevTools → Console, cole:
   ```js
   copy(JSON.parse(localStorage.getItem('userToken')))
   ```
4. Cole o novo token no `.env`
5. Reinicie o proxy: `Ctrl+C` e `npm start`

---

## Troubleshooting

| Problema | Solução |
|----------|---------|
| `DEEPSEEK_USER_TOKEN is not set` | Rode `npm run get-token` e preencha o `.env` |
| Erro 401 nas requisições | Token expirou. Renove com `npm run get-token` |
| `40300 MISSING_HEADER` | PoW solver não conseguiu gerar o header (ver logs) |
| `40301 INVALID_POW_RESPONSE` | PoW solver retornou uma solução inválida — veja a seção [Limitação Conhecida: PoW](#limitação-conhecida-pow) |
| Erro 403 `FAIL_SYS_USER_VALIDATE` | Anti-bot da AWS WAF te pegou. Aguarde alguns minutos |
| Stream para no meio | Timeout de idle (3 min). Aumente `STREAM_IDLE_TIMEOUT` no `.env` |
| `Port 3000 already in use` | Mude a porta no `.env` (`PORT=3001`) ou mate o processo |

---

## Disclaimer

> Este projeto é fornecido estritamente para fins educacionais e de pesquisa.

Os autores não incentivam ou endossam:
- Violação dos Termos de Serviço da plataforma DeepSeek.
- Automação não autorizada em larga escala.
- Uso para atividades maliciosas.

**Use por sua conta e risco.** Se você quer uma integração estável com DeepSeek, use a [API oficial](https://platform.deepseek.com/).

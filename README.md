# DeepSeek Proxy

Proxy local **compatível com OpenAI** que roteia requisições para o **DeepSeek (chat.deepseek.com)** usando o JWT do seu próprio navegador — **sem Playwright, sem navegador headless, 100% Node.js puro**.

Inspirado na arquitetura do [qwenProxy](https://github.com/pedrofariasx/qwenproxy), mas simplificado para o DeepSeek: em vez de automatizar um navegador para extrair tokens anti-bot (como o Qwen exige), o usuário extrai o JWT uma única vez do DevTools do próprio navegador e cola no `.env`. Simples assim.

[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue)](https://www.typescriptlang.org/)
[![Hono](https://img.shields.io/badge/Hono-4.x-green)](https://hono.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

---

## Features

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
| `Authorization: Bearer <jwt>` no header | ✅ Funciona |

O JWT vive em `localStorage.userToken` (não em cookie), então **não há como o proxy obtê-lo sem ajuda do usuário**. A solução mais limpa: você extrai uma vez com `npm run get-token` e o proxy usa direto.

---

## Pré-requisitos

| Dependência | Versão | Observação |
|-------------|--------|-----------|
| Node.js | v20+ | [nvm](https://github.com/nvm-sh/nvm) recomendado |
| Conta DeepSeek | — | Crie em https://chat.deepseek.com (gratuita) |
| Docker (opcional) | v24+ | Para deploy em VPS |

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

Com isso, clientes precisam enviar `Authorization: Bearer sua-chave-secreta-aqui` para chamar `/v1/*`.

---

## Uso

### Iniciar o servidor

```bash
npm start
```

O proxy sobe em `http://localhost:3000` com as rotas:

| Rota | Método | Descrição |
|------|--------|-----------|
| `/v1/chat/completions` | POST | Chat completions (streaming + non-streaming) |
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

Aliases aceitos: `deepseek_v3`, `ds-chat`, `deepseek_r1`, `ds-reasoner`, `gpt-3.5-turbo`, `gpt-4o-mini`, `o1`, `o1-mini` (todos mapeados para um dos 4 acima).

### Exemplos

#### cURL (non-streaming)

```bash
curl http://localhost:3000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $API_KEY" \
  -d '{
    "model": "deepseek-chat",
    "messages": [{"role": "user", "content": "Olá, quem é você?"}]
  }'
```

#### cURL (streaming)

```bash
curl -N http://localhost:3000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek-reasoner",
    "messages": [{"role": "user", "content": "Prove que sqrt(2) é irracional."}],
    "stream": true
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

#### OpenAI SDK (Python)

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:3000/v1",
    api_key="sua-chave-ou-sk-no-key-required"
)

stream = client.chat.completions.create(
    model="deepseek-reasoner",
    messages=[{"role": "user", "content": "Explique recursão."}],
    stream=True,
)

for chunk in stream:
    delta = chunk.choices[0].delta
    if delta.reasoning_content:
        print(f"[think] {delta.reasoning_content}", end="", flush=True)
    elif delta.content:
        print(delta.content, end="", flush=True)
```

---

## Deploy com Docker

```bash
# Crie o .env com seu DEEPSEEK_USER_TOKEN
docker-compose up -d
```

O container sobe na porta 3000 e reinicia automaticamente em caso de crash.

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

O token JWT do DeepSeek expira em aproximadamente **24 horas**. Quando isso acontecer, o proxy vai começar a retornar erro 401 nas requisições. Para renovar:

1. Rode `npm run get-token`
2. Abra https://chat.deepseek.com no navegador (você já deve estar logado)
3. No DevTools → Console, cole:
   ```js
   copy(JSON.parse(localStorage.getItem('userToken')))
   ```
4. Cole o novo token no `.env`
5. Reinicie o proxy: `Ctrl+C` e `npm start`

**Dica:** Você pode criar um alias no seu `.bashrc`/`.zshrc`:

```bash
alias ds-token='echo "copy(JSON.parse(localStorage.getItem(\"userToken\")))" | xclip -selection clipboard && echo "Comando copiado - cole no console do DeepSeek"'
```

---

## Troubleshooting

| Problema | Solução |
|----------|---------|
| `DEEPSEEK_USER_TOKEN is not set` | Rode `npm run get-token` e preencha o `.env` |
| Erro 401 nas requisições | Token expirou. Renove com `npm run get-token` |
| Erro 403 `FAIL_SYS_USER_VALIDATE` | Anti-bot da AWS WAF te pegou. Aguarde alguns minutos e tente novamente |
| Stream para no meio | Timeout de idle (3 min). Aumente `STREAM_IDLE_TIMEOUT` no `.env` |
| `Port 3000 already in use` | Mude a porta no `.env` (`PORT=3001`) ou mate o processo |
| Reasoning não vem no stream | Use o modelo `deepseek-reasoner` (não `deepseek-chat`) |

---

## Limitações Conhecidas

1. **Sem upload de arquivos** — Ainda não implementado. O campo `image_url` em mensagens multimodais é ignorado com um placeholder.
2. **Sem persistência de sessão** — Cada chamada cria uma nova `chat_session` no DeepSeek. Histórico é enviado via prompt concatenado.
3. **Token JWT manual** — Precisa ser renovado a cada ~24h. Não há refresh automático (o DeepSeek não expõe endpoint público pra isso).
4. **Sem múltiplas contas** — Diferente do qwenProxy, este proxy trabalha com uma conta por vez.

---

## Disclaimer

> Este projeto é fornecido estritamente para fins educacionais e de pesquisa.

Os autores não incentivam ou endossam:
- Violação dos Termos de Serviço da plataforma DeepSeek.
- Automação não autorizada em larga escala.
- Uso para atividades maliciosas.

**Use por sua conta e risco.**

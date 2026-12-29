import { registerHooks } from 'node:module'

// Point the harness import at the offline stub before the adapter is loaded.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@deepseek-ai/dsh-llm') {
      return { url: new URL('./stubs/dsh-llm.js', import.meta.url).href, shortCircuit: true }
    }
    return next(specifier, context)
  },
})
const { QianfanAdapter } = await import('../adapter.js')

let captured = null
function fakeFetch(response) {
  return async (url, init) => {
    captured = { url, init, body: JSON.parse(init.body) }
    return response
  }
}

function sseResponse(frames, { status = 200 } = {}) {
  const encoder = new TextEncoder()
  const bytes = frames.map(frame => encoder.encode(frame)).reduce((acc, part) => {
    const out = new Uint8Array(acc.length + part.length)
    out.set(acc); out.set(part, acc.length); return out
  }, new Uint8Array())
  let sent = false
  const stream = new ReadableStream({
    pull(controller) {
      if (sent) { controller.close(); return }
      sent = true
      // Split mid-frame to exercise buffering across chunk boundaries.
      const cut = Math.floor(bytes.length / 3)
      controller.enqueue(bytes.slice(0, cut))
      controller.enqueue(bytes.slice(cut, cut * 2))
      controller.enqueue(bytes.slice(cut * 2))
      controller.close()
    },
  })
  return new Response(stream, { status, headers: { 'content-type': 'text/event-stream' } })
}

function adapterFor(overrides = {}, accounts = null) {
  const config = {
    apiKey: 'bce-key', baseURL: 'https://qianfan.baidubce.com/v2/tokenplan/personal',
    models: ['deepseek-v4.1-flash-1017'], displayName: '百度千帆',
    temperature: 0.7, maxTokens: 4096, sendTemperature: false, extraHeaders: { 'x-extra': '1' },
    autoFailover: true, failoverCooldownMs: 300000,
    ...overrides,
  }
  const ladder = accounts ?? [
    { provider: 'qianfan', apiKey: config.apiKey, baseURL: config.baseURL, models: config.models, name: '默认账号' },
  ]
  return new QianfanAdapter({
    providerIds: () => ladder.map(account => account.provider),
    readAccount: async provider => ladder.find(account => account.provider === provider) ?? ladder[0],
    listAccounts: async provider => {
      const primary = ladder.find(account => account.provider === provider)
      if (primary === undefined) return ladder
      return [primary, ...ladder.filter(account => account.provider !== provider)]
    },
    resolveImage: async attachment => (attachment?.bytes === undefined
      ? undefined
      : { mediaType: attachment.mediaType ?? 'image/png', base64: attachment.bytes }),
    readGlobals: () => config,
  })
}

const messages = [
  { id: 'm1', role: 'system', content: [{ type: 'text', text: 'sys prompt' }] },
  { id: 'm2', role: 'user', content: [{ type: 'text', text: 'hello' }, { type: 'file', attachment: {} }] },
  { id: 'm3', role: 'assistant', content: [
    { type: 'text', text: 'calling' },
    { type: 'tool-call', id: 'call_1', name: 'read_file', arguments: '{"path":"a"}' } ] },
  { id: 'm4', role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: '{"ok":true}' }] },
]

const deltaFrame = payload => `data: ${JSON.stringify(payload)}\n\n`
const textFrames = [
  deltaFrame({ choices: [{ index: 0, delta: { reasoning_content: 'think...' } }] }),
  deltaFrame({ choices: [{ index: 0, delta: { content: '你好' } }] }),
  deltaFrame({ choices: [{ index: 0, delta: { content: '，世界' } }] }),
  deltaFrame({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 40 } } }),
  'data: [DONE]\n\n',
]

let chunks = []
globalThis.fetch = fakeFetch(sseResponse(textFrames))
for await (const chunk of adapterFor().stream({ provider: 'qianfan', model: 'deepseek-v4.1-flash-1017', messages, tools: [{ name: 'read_file', description: 'r', parameters: { type: 'object' } }] })) chunks.push(chunk)
console.log('TEXT CHUNKS', JSON.stringify(chunks))

console.log('WIRE url', captured.url)
console.log('WIRE headers', captured.init.headers['authorization'], captured.init.headers['x-extra'], captured.init.headers['user-agent'])
console.log('WIRE body', JSON.stringify(captured.body, null, 1))

const toolFrames = [
  deltaFrame({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_9', function: { name: 'search', arguments: '{"q":' } }] } }] }),
  deltaFrame({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"hi"}' } }] } }] }),
  deltaFrame({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
  'data: [DONE]\n\n',
]
chunks = []
globalThis.fetch = fakeFetch(sseResponse(toolFrames))
for await (const chunk of adapterFor().stream({ provider: 'qianfan', model: 'glm-5.3', messages })) chunks.push(chunk)
console.log('TOOL CHUNKS', JSON.stringify(chunks))

// non-SSE JSON fallback
const jsonResponse = new Response(JSON.stringify({ choices: [{ message: { content: 'plain', reasoning_content: 'r' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } }), { status: 200, headers: { 'content-type': 'application/json' } })
chunks = []
globalThis.fetch = fakeFetch(jsonResponse)
for await (const chunk of adapterFor().stream({ provider: 'qianfan', model: 'ernie-5.1', messages })) chunks.push(chunk)
console.log('JSON CHUNKS', JSON.stringify(chunks))

// empty stream
chunks = []
globalThis.fetch = fakeFetch(sseResponse(['data: [DONE]\n\n']))
try {
  for await (const chunk of adapterFor().stream({ provider: 'qianfan', model: 'glm-5.3', messages })) chunks.push(chunk)
  console.log('EMPTY: no throw (BAD)')
} catch (error) { console.log('EMPTY ERROR', error.code, error.message) }

// 401
globalThis.fetch = fakeFetch(new Response(JSON.stringify({ error: { message: 'invalid api key', type: 'authentication_error' } }), { status: 401, headers: { 'content-type': 'application/json' } }))
try {
  for await (const chunk of adapterFor().stream({ provider: 'qianfan', model: 'glm-5.3', messages })) void chunk
} catch (error) { console.log('401 ERROR', error.code, error.message, error.status) }

// 429 with retry-after
globalThis.fetch = fakeFetch(new Response(JSON.stringify({ error: { message: 'slow down' } }), { status: 429, headers: { 'retry-after': '2', 'content-type': 'application/json' } }))
try {
  for await (const chunk of adapterFor().stream({ provider: 'qianfan', model: 'glm-5.3', messages })) void chunk
} catch (error) { console.log('429 ERROR', error.code, error.providerRetryAfterMs) }

// 400 with context-length wording maps to CONTEXT_WINDOW_EXCEEDED
globalThis.fetch = fakeFetch(new Response(JSON.stringify({ error: { message: 'maximum context length exceeded', type: 'invalid_request_error' } }), { status: 400, headers: { 'content-type': 'application/json' } }))
try {
  for await (const chunk of adapterFor().stream({ provider: 'qianfan', model: 'glm-5.3', messages })) void chunk
} catch (error) { console.log('CONTEXT ERROR', error.code) }

// missing key
try {
  const adapter = new QianfanAdapter({
    providerIds: () => ['qianfan'],
    readAccount: async () => ({ apiKey: '', baseURL: 'https://x', models: [], name: '空账号' }),
    listAccounts: async () => [{ provider: 'qianfan', apiKey: '', baseURL: 'https://x', models: [], name: '空账号' }],
    readGlobals: () => ({ displayName: '百度千帆' }),
  })
  for await (const chunk of adapter.stream({ provider: 'qianfan', model: 'glm-5.3', messages })) void chunk
} catch (error) { console.log('KEY ERROR', error.message) }

// ---------------------------------------------------------------------------
// Images: an image block becomes an OpenAI image_url data URL.
// ---------------------------------------------------------------------------
{
  const imageMessages = [
    { id: 's1', role: 'user', content: [
      { type: 'text', text: '看图' },
      { type: 'image', attachment: { mediaType: 'image/png', bytes: 'aGVsbG8=' } },
    ] },
    { id: 's2', role: 'user', content: [
      { type: 'image', attachment: {}, offloaded: true },
      { type: 'text', text: '旧图' },
    ] },
  ]
  chunks = []
  globalThis.fetch = fakeFetch(sseResponse(textFrames))
  for await (const chunk of adapterFor().stream({ provider: 'qianfan', model: 'deepseek-v4.1-flash-1017', messages: imageMessages })) chunks.push(chunk)
  console.log('IMAGE body', JSON.stringify(captured.body.messages, null, 1))
}

// ---------------------------------------------------------------------------
// Failover: first account is refused before the first token, the spare answers.
// ---------------------------------------------------------------------------
{
  let calls = 0
  const seen = []
  globalThis.fetch = async (url, init) => {
    calls += 1
    seen.push(init.headers.authorization)
    if (calls === 1) {
      return new Response(JSON.stringify({ error: { message: 'quota exhausted', type: 'insufficient_quota' } }), {
        status: 429, headers: { 'content-type': 'application/json', 'retry-after': '3' },
      })
    }
    return sseResponse(textFrames)
  }
  const ladder = [
    { provider: 'qianfan', apiKey: 'key-primary', baseURL: 'https://qianfan.baidubce.com/v2/tokenplan/personal', models: ['m'], name: '个人版' },
    { provider: 'qianfan-team', apiKey: 'key-spare', baseURL: 'https://qianfan.baidubce.com/v2/tokenplan/team', models: ['m'], name: '企业版' },
  ]
  const adapter = adapterFor({}, ladder)
  chunks = []
  for await (const chunk of adapter.stream({ provider: 'qianfan', model: 'm', messages })) chunks.push(chunk)
  console.log('FAILOVER chunks', JSON.stringify(chunks.map(chunk => chunk.type)))
  console.log('FAILOVER auth', JSON.stringify(seen))

  // The refused account is cooling: the next request starts on the spare.
  const second = []
  globalThis.fetch = async (url, init) => {
    seen.push(init.headers.authorization)
    return sseResponse(textFrames)
  }
  for await (const chunk of adapter.stream({ provider: 'qianfan', model: 'm', messages })) second.push(chunk)
  console.log('COOLDOWN auth', JSON.stringify(seen.slice(-1)))
}

// Failover off: the refusal surfaces as-is.
{
  globalThis.fetch = fakeFetch(new Response(JSON.stringify({ error: { message: 'quota exhausted' } }), { status: 429, headers: { 'content-type': 'application/json' } }))
  const ladder = [
    { provider: 'qianfan', apiKey: 'k1', baseURL: 'https://a', models: ['m'], name: 'A' },
    { provider: 'qianfan-b', apiKey: 'k2', baseURL: 'https://b', models: ['m'], name: 'B' },
  ]
  const adapter = adapterFor({ autoFailover: false }, ladder)
  try {
    for await (const chunk of adapter.stream({ provider: 'qianfan', model: 'm', messages })) void chunk
    console.log('NOFAILOVER: no throw (BAD)')
  } catch (error) { console.log('NOFAILOVER ERROR', error.code) }
}

// ---------------------------------------------------------------------------
// DSH 0.4: stop sequences are string[], and prepareCall freezes one generation.
// ---------------------------------------------------------------------------
{
  const { default: assert } = await import('node:assert/strict')

  globalThis.fetch = fakeFetch(sseResponse(textFrames))
  chunks = []
  for await (const chunk of adapterFor().stream({
    provider: 'qianfan', model: 'glm-5.3', messages, stop: ['END', 'STOP'],
  })) chunks.push(chunk)
  assert.deepEqual(captured.body.stop, ['END', 'STOP'])
  console.log('STOP body', JSON.stringify(captured.body.stop))

  let globals = { displayName: '百度千帆', temperature: 0.7, maxTokens: 4096, sendTemperature: false, extraHeaders: {} }
  let ladder = [{ provider: 'qianfan', apiKey: 'key-first', baseURL: 'https://first.example', models: ['glm-5.3'], name: '第一代' }]
  const adapter = new QianfanAdapter({
    providerIds: () => ['qianfan'],
    readAccount: async () => ladder[0],
    listAccounts: async () => ladder,
    readGlobals: () => globals,
  })
  const prepared = await adapter.prepareCall('qianfan', 'glm-5.3')
  const modelInfo = prepared.model
  // Settings change after prepare: the prepared call keeps its own generation.
  globals = { ...globals, maxTokens: 1 }
  ladder = [{ provider: 'qianfan', apiKey: 'key-second', baseURL: 'https://second.example', models: ['glm-5.3'], name: '第二代' }]
  globalThis.fetch = fakeFetch(sseResponse(textFrames))
  chunks = []
  for await (const chunk of prepared.stream({ provider: 'qianfan', model: 'glm-5.3', messages })) chunks.push(chunk)
  assert.equal(captured.url, 'https://first.example/chat/completions')
  assert.equal(captured.init.headers.authorization, 'Bearer key-first')
  assert.equal(captured.body.max_tokens, 4096)
  assert.equal(modelInfo.id, 'glm-5.3')
  assert.ok(modelInfo.inputModalities.includes('text'))
  console.log('PREPARE snapshot', JSON.stringify({ url: captured.url, auth: captured.init.headers.authorization, max_tokens: captured.body.max_tokens }))
}

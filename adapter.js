/**
 * Baidu Qianfan (Token Plan) adapter for DeepSeek Harness.
 *
 * The Token Plan gateway is OpenAI-compatible: `POST {baseURL}/chat/completions`
 * with `stream: true` and server-sent events. Everything below is a straight
 * translation between that wire format and the harness' `StreamChunk` protocol.
 * The adapter emits the delta-only form of the protocol — `text-delta`,
 * `reasoning-delta`, `tool-call-delta`, `usage`, `finish` — and the harness
 * assembler builds the content blocks, so no `block-start` is needed.
 */

import {
  LlmAdapter,
  LlmError,
  attributionHeaders,
  isContextWindowExceededError,
  isQuotaExceededError,
} from '@deepseek-ai/dsh-llm'
import { describeModel } from './catalog.js'

/** Text blocks get index 0, reasoning blocks index 1; tool calls start after. */
const TEXT_INDEX = 0
const REASONING_INDEX = 1
const FIRST_TOOL_INDEX = 2

/** Stand-in text for file blocks (chat-completions has no file part). */
const ATTACHMENT_PLACEHOLDER = '（此处有一个文件附件，百度千帆适配器不支持文件输入）'
/** Offloaded images keep only their handle; say so instead of dropping silently. */
const OFFLOADED_PLACEHOLDER = '（此处有一张较早的图片，已按上下文预算省略）'

/** A refused request may be retried on the next account only before any token. */
const FAILOVER_CODES = new Set([
  'QUOTA',
  'RATE_LIMIT',
  'AUTH',
  'INVALID_CREDENTIAL',
  'MISSING_CREDENTIAL',
  'HTTP_402',
  'HTTP_429',
])

/** How long a refused account is skipped before it is offered again. */
const FAILOVER_COOLDOWN_MS = 5 * 60 * 1000

/** Display names for the `reasoning_effort` values the gateway accepts. */
const EFFORT_NAMES = { low: 'Low', medium: 'Medium', high: 'High', max: 'Max' }

/**
 * Inputs a catalog entry accepts. Unknown ids stay text-only: declaring images
 * for a model that rejects them turns a paste into a 400 in the middle of a chat.
 *
 * @param {{vision?: boolean}} known
 * @returns {('text'|'image')[]}
 */
function modalitiesOf(known) {
  return known.vision === true ? ['text', 'image'] : ['text']
}

/** @param {unknown} error */
function failoverEligible(error) {
  return error instanceof LlmError && typeof error.code === 'string' && FAILOVER_CODES.has(error.code)
}

/** @param {unknown} value */
function textOf(value) {
  return typeof value === 'string' ? value : ''
}

/** Join the text blocks of one message; attachments become a visible placeholder. */
function flattenContent(blocks) {
  if (!Array.isArray(blocks)) return ''
  const parts = []
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'text') parts.push(textOf(block.text))
    else if (block.type === 'image' || block.type === 'file') parts.push(ATTACHMENT_PLACEHOLDER)
  }
  return parts.filter(part => part.length > 0).join('\n')
}

/** Tool calls carried by one assistant message. */
function toolCallsOf(blocks) {
  const calls = []
  for (const block of blocks ?? []) {
    if (block?.type !== 'tool-call') continue
    calls.push({
      id: textOf(block.id) || `call-${String(calls.length)}`,
      type: 'function',
      function: { name: textOf(block.name), arguments: textOf(block.arguments) || '{}' },
    })
  }
  return calls
}

/** Resolve one image block to an OpenAI `image_url` data URL. */
async function imageDataURL(block, resolveImage) {
  if (resolveImage === undefined) return undefined
  const resolved = await resolveImage(block.attachment)
  if (resolved === undefined || resolved === null) return undefined
  const mediaType = textOf(resolved.mediaType) || 'image/png'
  const base64 = textOf(resolved.base64)
  return base64.length === 0 ? undefined : `data:${mediaType};base64,${base64}`
}

/** One user message: a plain string, or content parts once images are present. */
async function userWire(message, resolveImage) {
  const parts = []
  let hasImage = false
  for (const block of message.content ?? []) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'text') {
      parts.push({ type: 'text', text: textOf(block.text) })
    } else if (block.type === 'image') {
      const url = block.offloaded === true ? undefined : await imageDataURL(block, resolveImage)
      if (url === undefined) {
        parts.push({ type: 'text', text: block.offloaded === true ? OFFLOADED_PLACEHOLDER : ATTACHMENT_PLACEHOLDER })
      } else {
        parts.push({ type: 'image_url', image_url: { url } })
        hasImage = true
      }
    } else if (block.type === 'file') {
      parts.push({ type: 'text', text: ATTACHMENT_PLACEHOLDER })
    }
  }
  if (!hasImage) {
    return parts.map(part => part.text).filter(text => text.length > 0).join('\n')
  }
  const kept = parts.filter(part => part.type !== 'text' || part.text.length > 0)
  return kept.length > 0 ? kept : [{ type: 'text', text: '' }]
}

/** Project a harness request onto OpenAI chat-completions messages. */
async function toWireMessages(options, resolveImage) {
  const messages = []
  const systemParts = []
  const pushSystem = text => {
    if (text.trim().length > 0) systemParts.push(text)
  }

  if (typeof options.system === 'string') pushSystem(options.system)
  else if (Array.isArray(options.system)) pushSystem(flattenContent(options.system))

  for (const message of options.messages ?? []) {
    if (message === null || typeof message !== 'object') continue
    switch (message.role) {
      case 'system':
      case 'developer':
        // The wire protocol has no tool-set deltas: developer messages (which
        // may also carry tool additions/removals) collapse to their text.
        pushSystem(flattenContent(message.content))
        break
      case 'user':
        messages.push({ role: 'user', content: await userWire(message, resolveImage) })
        break
      case 'assistant': {
        const text = flattenContent(message.content)
        const toolCalls = toolCallsOf(message.content)
        if (text.length === 0 && toolCalls.length === 0) break
        const wire = { role: 'assistant', content: text.length > 0 ? text : null }
        if (toolCalls.length > 0) wire.tool_calls = toolCalls
        messages.push(wire)
        break
      }
      case 'tool':
        messages.push({
          role: 'tool',
          tool_call_id: textOf(message.toolCallId) || textOf(message.source?.callId),
          content: flattenContent(message.content),
        })
        break
      default:
        break
    }
  }

  if (systemParts.length > 0) messages.unshift({ role: 'system', content: systemParts.join('\n\n') })
  return messages
}

/** OpenAI-style tools; the harness schema already is JSON Schema. */
function toWireTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined
  return tools.map(tool => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters ?? { type: 'object', properties: {} },
    },
  }))
}

/** `retry-after` accepts seconds or milliseconds; the harness wants milliseconds. */
function retryAfterMs(headers) {
  const raw = headers?.get?.('retry-after')
  if (!raw) return undefined
  const seconds = Number.parseFloat(raw)
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : undefined
}

/** Parse an error body without letting malformed JSON mask the status code. */
function errorBody(raw) {
  try {
    return raw.length > 0 ? JSON.parse(raw) : undefined
  } catch {
    return undefined
  }
}

/** `https://host/v2/tokenplan/personal` → `.../chat/completions`. */
function chatCompletionsURL(baseURL) {
  const trimmed = String(baseURL ?? '').trim().replace(/\/+$/, '')
  if (trimmed.length === 0) return ''
  return trimmed.endsWith('/chat/completions') ? trimmed : `${trimmed}/chat/completions`
}

/** Harness usage counts are disjoint: cached input is reported separately. */
function toUsage(raw) {
  const input = Math.max(0, Number(raw?.prompt_tokens ?? 0) || 0)
  const output = Math.max(0, Number(raw?.completion_tokens ?? 0) || 0)
  const cached = Math.max(0, Number(raw?.prompt_tokens_details?.cached_tokens ?? raw?.cached_tokens ?? 0) || 0)
  const reasoning = Math.max(0, Number(raw?.completion_tokens_details?.reasoning_tokens ?? 0) || 0)
  const usage = {
    inputTokens: Math.max(0, input - cached),
    outputTokens: output,
    cacheReadTokens: cached,
  }
  if (reasoning > 0) usage.reasoningTokens = reasoning
  if (Number.isFinite(raw?.total_tokens)) usage.totalTokens = Number(raw.total_tokens)
  return usage
}

export class QianfanAdapter extends LlmAdapter {
  /**
   * @param {{
   *   providerIds: () => string[],
   *   readAccount: (provider: string) => Promise<{apiKey: string, baseURL: string,
   *     models: string[], name: string}>,
   *   readGlobals: () => {displayName: string, temperature?: number, maxTokens?: number,
   *     sendTemperature?: boolean, sendReasoningEffort?: boolean,
   *     extraHeaders?: Record<string, string>},
   * }} dependencies
   */
  constructor(dependencies) {
    super()
    this.dependencies = dependencies
    /** provider id → epoch ms until it may be used again. */
    this.cooling = new Map()
  }

  providerInfo(provider) {
    const globals = this.dependencies.readGlobals()
    return { id: provider, name: globals.displayName || '百度千帆' }
  }

  async listModels(provider) {
    const account = await this.dependencies.readAccount(provider)
    return (account.models ?? []).filter(id => typeof id === 'string' && id.length > 0).map(id => {
      const known = describeModel(id)
      return {
        provider,
        id,
        name: known.name,
        inputModalities: modalitiesOf(known),
      }
    })
  }

  async resolveModel(provider, model) {
    const known = describeModel(model)
    return {
      provider,
      id: model,
      name: known.name,
      inputModalities: modalitiesOf(known),
      ...(known.contextWindow === undefined ? {} : { context: { contextWindow: known.contextWindow } }),
      ...(known.maxTokens === undefined ? {} : { defaultMaxTokens: known.maxTokens }),
      ...(known.efforts === undefined ? {} : {
        reasoning: {
          efforts: known.efforts.map(id => ({ id, name: EFFORT_NAMES[id] ?? id })),
          defaultEffort: 'high',
        },
      }),
    }
  }

  /**
   * Bind the model metadata, globals and account ladder at prepare time, so a
   * settings edit between prepare and dispatch cannot mix two generations.
   */
  async prepareCall(provider, model, signal) {
    const info = await this.resolveModel(provider, model, signal)
    const globals = this.dependencies.readGlobals()
    const accounts = await this.dependencies.listAccounts(provider)
    return {
      model: info,
      stream: options => this.#streamWith(options, { globals, accounts }),
    }
  }

  async *stream(options) {
    const globals = this.dependencies.readGlobals()
    const accounts = await this.dependencies.listAccounts(options.provider)
    yield* this.#streamWith(options, { globals, accounts })
  }

  /** Shared body: send one already-captured generation. */
  async *#streamWith(options, generation) {
    const { globals, accounts } = generation
    const primary = accounts[0]
    if (primary === undefined) throw new LlmError('百度千帆没有可用的账号路由', 'INVALID_REQUEST')
    if (primary.apiKey.length === 0) {
      throw new LlmError(
        `账号「${primary.name}」没有可用的 API 密钥：请在 设置 → 百度千帆 里为它填入密钥。`,
        'MISSING_CREDENTIAL',
      )
    }

    const body = {
      model: options.model,
      messages: await toWireMessages(options, this.dependencies.resolveImage),
      stream: true,
      stream_options: { include_usage: true },
    }
    const tools = toWireTools(options.tools)
    if (tools !== undefined) body.tools = tools
    const maxTokens = options.maxTokens ?? globals.maxTokens
    if (typeof maxTokens === 'number' && maxTokens > 0) body.max_tokens = maxTokens
    if (globals.sendTemperature !== false && typeof options.temperature === 'number') body.temperature = options.temperature
    if (Array.isArray(options.stop) && options.stop.length > 0) body.stop = options.stop
    const known = describeModel(options.model)
    if (known.efforts !== undefined && globals.sendReasoningEffort !== false && typeof options.reasoningEffort === 'string' && options.reasoningEffort !== 'off') {
      // Only models the deep-thinking guide documents as accepting
      // reasoning_effort carry `efforts`; `off` simply omits the field.
      body.reasoning_effort = options.reasoningEffort
    }
    const payload = JSON.stringify(body)

    const candidates = accounts.filter(account => account.apiKey.length > 0)
    let failure = null

    for (const account of candidates) {
      // Skip an account that was just refused, so the spare answers immediately.
      // If every candidate is cooling, the first one is retried rather than
      // leaving the user with no answer.
      if (this.#cooling(account.provider) && candidates.some(next => !this.#cooling(next.provider))) continue

      const url = chatCompletionsURL(account.baseURL)
      if (url.length === 0) {
        failure = new LlmError('qianfan baseURL is not configured', 'INVALID_REQUEST')
        continue
      }

      const headers = {
        ...attributionHeaders(),
        ...(globals.extraHeaders ?? {}),
        authorization: `Bearer ${account.apiKey}`,
        'content-type': 'application/json',
        accept: 'text/event-stream',
      }

      let response
      try {
        response = await fetch(url, {
          method: 'POST',
          headers,
          body: payload,
          signal: options.signal,
          redirect: 'error',
        })
      } catch (error) {
        if (error?.name === 'AbortError') {
          yield { type: 'finish', reason: { kind: 'aborted', failure: { message: 'request aborted', code: 'ABORTED' } } }
          return
        }
        throw new LlmError(`qianfan request failed: ${String(error?.message ?? error)}`, 'TRANSPORT', { cause: error })
      }

      if (!response.ok) {
        const raw = await response.text().catch(() => '')
        const refused = this.#providerError(response, raw)
        failure = refused
        this.#cooldown(account.provider, refused, globals)
        // Failover only happens before the first token: the account whose answer
        // already started streaming is never replaced mid-answer.
        const spare = candidates
          .slice(candidates.indexOf(account) + 1)
          .some(next => !this.#cooling(next.provider))
        if (globals.autoFailover === false || !spare || !failoverEligible(refused)) throw refused
        continue
      }
      if (response.body === null) throw new LlmError('qianfan returned an empty response body', 'EMPTY_RESPONSE')

      this.cooling.delete(account.provider)
      const contentType = response.headers.get('content-type') ?? ''
      if (!contentType.includes('text/event-stream')) {
        yield* this.#fromJSON(await response.json(), options.model)
        return
      }
      yield* this.#fromSSE(response.body, options.model)
      return
    }

    throw failure ?? new LlmError('百度千帆没有可用的账号：列表里的账号都没有密钥', 'MISSING_CREDENTIAL')
  }

  /** True while a refused account waits out its cooldown. */
  #cooling(provider) {
    const until = this.cooling.get(provider)
    if (until === undefined) return false
    if (until > Date.now()) return true
    this.cooling.delete(provider)
    return false
  }

  /** Park a refused account for a while so a spare can take over immediately. */
  #cooldown(provider, error, globals) {
    const window = Number(globals.failoverCooldownMs)
    if (Number.isFinite(window) && window <= 0) return
    if (!failoverEligible(error)) return
    this.cooling.set(provider, Date.now() + (Number.isFinite(window) ? window : FAILOVER_COOLDOWN_MS))
  }

  /** Non-streaming fallback: some gateways ignore `stream: true`. */
  *#fromJSON(payload, model) {
    const choice = payload?.choices?.[0]
    const message = choice?.message ?? {}
    const reasoning = textOf(message.reasoning_content ?? message.reasoning)
    const text = textOf(message.content)
    if (reasoning.length > 0) yield { type: 'reasoning-delta', index: REASONING_INDEX, text: reasoning }
    if (text.length > 0) yield { type: 'text-delta', index: TEXT_INDEX, text }
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
    for (const [position, call] of calls.entries()) {
      yield {
        type: 'tool-call-delta',
        index: FIRST_TOOL_INDEX + position,
        id: textOf(call?.id) || `call-${String(position)}`,
        name: textOf(call?.function?.name) || undefined,
        argumentsDelta: textOf(call?.function?.arguments) || '{}',
      }
    }
    if (payload?.usage !== undefined) {
      const usage = toUsage(payload.usage)
      yield { type: 'usage', usage }
    }
    const sawContent = text.length > 0 || reasoning.length > 0 || calls.length > 0
    if (!sawContent) throw new LlmError('qianfan returned no content', 'EMPTY_RESPONSE')
    yield { type: 'finish', reason: finishReason(choice?.finish_reason, calls.length > 0) }
  }

  /** Streaming translation over `data:` frames. */
  async *#fromSSE(stream, model) {
    const decoder = new TextDecoder()
    const dataLines = []
    const toolIndexes = new Map()
    const toolIds = new Map()
    let nextToolIndex = FIRST_TOOL_INDEX
    let buffer = ''
    let sawContent = false
    let finish = 'stop'
    let usage
    let ended = false

    const translate = payload => {
      const chunks = []
      const choice = payload?.choices?.[0]
      const delta = choice?.delta ?? {}
      const reasoning = textOf(delta.reasoning_content ?? delta.reasoning)
      const text = textOf(delta.content)
      if (reasoning.length > 0) {
        sawContent = true
        chunks.push({ type: 'reasoning-delta', index: REASONING_INDEX, text: reasoning })
      }
      if (text.length > 0) {
        sawContent = true
        chunks.push({ type: 'text-delta', index: TEXT_INDEX, text })
      }
      for (const call of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
        const providerIndex = typeof call?.index === 'number' ? call.index : 0
        if (!toolIndexes.has(providerIndex)) toolIndexes.set(providerIndex, nextToolIndex++)
        const index = toolIndexes.get(providerIndex)
        const id = textOf(call?.id) || toolIds.get(providerIndex) || `call-${String(providerIndex)}`
        toolIds.set(providerIndex, id)
        const name = textOf(call?.function?.name)
        const argumentsDelta = textOf(call?.function?.arguments)
        sawContent = true
        chunks.push({
          type: 'tool-call-delta',
          index,
          id,
          ...(name.length > 0 ? { name } : {}),
          argumentsDelta,
        })
      }
      if (choice?.finish_reason !== null && choice?.finish_reason !== undefined) finish = choice.finish_reason
      if (payload?.usage !== undefined) usage = payload.usage
      return chunks
    }

    /** Consume every complete line already in the buffer, one frame per blank line. */
    const drain = function* () {
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '')
        buffer = buffer.slice(newline + 1)
        if (line.length === 0) {
          if (dataLines.length === 0) continue
          const data = dataLines.join('\n')
          dataLines.length = 0
          if (data === '[DONE]') {
            ended = true
            return
          }
          let payload
          try {
            payload = JSON.parse(data)
          } catch {
            throw new LlmError(`qianfan sent malformed event data: ${data.slice(0, 200)}`, 'MALFORMED_RESPONSE')
          }
          yield* translate(payload)
          continue
        }
        if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
        // `event:` lines and SSE comments carry nothing this translation needs.
      }
    }

    for await (const chunk of stream) {
      buffer += decoder.decode(chunk, { stream: true })
      yield* drain()
      if (ended) break
    }
    if (!ended) {
      buffer += decoder.decode()
      yield* drain()
      if (dataLines.length > 0) {
        const data = dataLines.join('\n')
        dataLines.length = 0
        if (data !== '[DONE]') {
          try {
            yield* translate(JSON.parse(data))
          } catch (error) {
            if (error instanceof LlmError) throw error
            throw new LlmError(`qianfan sent malformed event data: ${data.slice(0, 200)}`, 'MALFORMED_RESPONSE')
          }
        }
      }
    }

    if (usage !== undefined) {
      const counted = toUsage(usage)
      yield { type: 'usage', usage: counted }
    }
    const hasTools = toolIndexes.size > 0
    if (!sawContent) throw new LlmError('qianfan returned no content', 'EMPTY_RESPONSE')
    yield { type: 'finish', reason: finishReason(finish, hasTools) }
  }

  /** Map one HTTP failure to a harness error. */
  #providerError(response, raw) {
    const status = response.status
    const body = errorBody(raw)
    const detail = body?.error ?? body
    const message = textOf(detail?.message) || textOf(body?.message) || `qianfan HTTP ${String(status)}`
    const type = textOf(detail?.type) || textOf(detail?.code)
    const headerId = response.headers.get('x-request-id') ?? response.headers.get('x-bd-requestid')
    const requestId = typeof headerId === 'string' && headerId.length > 0 ? headerId : undefined
    const options = { status, requestId, providerRetryAfterMs: retryAfterMs(response.headers) }
    // DSH >= 0.3.0-rc.2 expects the classifier to receive provider
    // code/type/message text joined into one string, not a parsed object.
    const detailText = [type, message, raw].filter(text => typeof text === 'string' && text.length > 0).join(' ')
    if (status === 401 || status === 403 || type === 'authentication_error') return new LlmError(message, 'AUTH', options)
    if (status === 402 || isQuotaExceededError(detailText)) return new LlmError(message, 'QUOTA', options)
    if (status === 429) return new LlmError(message, 'RATE_LIMIT', options)
    if (isContextWindowExceededError(detailText)) return new LlmError(message, 'CONTEXT_WINDOW_EXCEEDED', options)
    if (status === 400 || status === 413 || status === 422 || type === 'invalid_request_error') {
      return new LlmError(message, 'INVALID_REQUEST', options)
    }
    if (status >= 500) return new LlmError(message, 'SERVER', options)
    return new LlmError(message, `HTTP_${String(status)}`, options)
  }
}

/** Map wire finish reasons onto the harness vocabulary. */
function finishReason(raw, hasTools) {
  if (hasTools) return { kind: 'tool-calls' }
  if (raw === 'length') return { kind: 'max-tokens' }
  return { kind: 'stop' }
}

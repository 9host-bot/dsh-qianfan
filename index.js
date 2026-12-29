/**
 * dsh-qianfan — Baidu Qianfan (百度千帆) provider for DeepSeek Harness.
 *
 * Multi-account: the plugin keeps a list of Qianfan accounts (name + API key +
 * endpoint + model list). Every account becomes its own LLM route so the model
 * picker can address it directly:
 *
 *   account #1  → provider `qianfan`
 *   account #n  → provider `qianfan-<slug>`  (slug from the account id)
 *
 * The first account is the default (the one a fresh chat picks unless the user
 * chooses another route), which is the same "default + others" shape the
 * opencode-go plugin uses for its multi-account support.
 *
 * The account list is a volatile settings field, so it can be edited live from
 * the GUI. The settings page talks to the Host route below instead of the
 * settings RPC: client plugins in this build do not receive `remote`,
 * `configForms` or `settingsScope`, but `ctx.get('settings')` on the Host always
 * works, so the route is the reliable write path for both keys and accounts.
 */

import { readFile } from 'node:fs/promises'
import Schema from '@deepseek-ai/schemastery'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { QianfanAdapter } from './adapter.js'
import {
  CATALOG,
  DEFAULT_MODELS,
  DISPLAY_NAME,
  PERSONAL_BASE_URL,
  TEAM_BASE_URL,
} from './catalog.js'

/** Provider route id of the default account, directory id and settings namespace. */
export const PROVIDER = 'qianfan'

/** Host route the settings page uses for account CRUD. */
export const ACCOUNTS_ROUTE = '/api/qianfan-accounts'

/** Credential reference consulted for the default account. */
const CREDENTIAL_REF = 'QIANFAN_API_KEY'

/** Environment variables consulted for the default account. */
const ENV_REFS = ['QIANFAN_API_KEY', 'BAIDU_API_KEY']

/** Upper bound so a runaway settings document cannot register 500 routes. */
const MAX_ACCOUNTS = 8

/**
 * Validate one supplied API key for HTTP header transport: trimmed, non-empty,
 * printable ASCII only. DSH >= 0.3.0-rc.2 removed the old dsh-llm helper, so
 * the plugin keeps the same rules locally instead of depending on that export.
 */
function assertUsableApiKey(raw, source) {
  const value = String(raw ?? '').trim()
  if (value.length === 0) {
    throw new LlmError(`百度千帆 API 密钥为空（${source}）`, 'MISSING_CREDENTIAL')
  }
  if (/[^\x21-\x7E]/.test(value)) {
    throw new LlmError(`百度千帆 API 密钥含无法放进 HTTP 头的字符（${source}）`, 'INVALID_CREDENTIAL')
  }
  return value
}

export const inject = ['llm']

export const Config = Schema.object({
  accounts: Schema.array(Schema.object({
    id: Schema.string().default('').description('账号标识，稳定不变，用于生成路由名。'),
    name: Schema.string().default('').description('账号显示名，例如「个人版」「企业版」「备用」。'),
    apiKey: Schema.string()
      .role('secret')
      .default('')
      .description('该账号的千帆 API 密钥（Token Plan「我的订阅」获取）。保存后不再回显。'),
    baseURL: Schema.string()
      .default(PERSONAL_BASE_URL)
      .description('接入点：个人版 .../v2/tokenplan/personal ，企业版 .../v2/tokenplan/team 。'),
    models: Schema.array(Schema.string())
      .default([...DEFAULT_MODELS])
      .description('该账号可用的模型 ID 清单。'),
  }))
    .volatile()
    .default([])
    .description('千帆账号列表。第一个账号是默认路由 qianfan，其余依次是 qianfan-<name>。'),
  apiKey: Schema.string()
    .role('secret')
    .volatile()
    .default('')
    .description('（未使用账号列表时的旧字段）默认账号的 API 密钥；留空则回退到 QIANFAN_API_KEY / BAIDU_API_KEY 环境变量。'),
  baseURL: Schema.string()
    .volatile()
    .default(PERSONAL_BASE_URL)
    .description('（旧字段）默认账号的接入点地址。'),
  models: Schema.array(Schema.string())
    .volatile()
    .default([...DEFAULT_MODELS])
    .description('（旧字段）默认账号的模型清单。'),
  displayName: Schema.string()
    .default(DISPLAY_NAME)
    .description('设置页与模型选择器里显示的提供商名称。'),
  temperature: Schema.number()
    .min(0)
    .max(2)
    .step(0.1)
    .default(0.7)
    .description('默认温度；请求没有单独指定温度时使用。'),
  sendTemperature: Schema.boolean()
    .default(false)
    .description('是否把温度发给接口。思考类模型通常不接受自定义温度，默认关闭。'),
  sendReasoningEffort: Schema.boolean()
    .default(true)
    .description('把推理档位（reasoning_effort）发给接口。只对目录里标为深度思考的模型生效；关掉则任何模型都不发。'),
  autoFailover: Schema.boolean()
    .volatile()
    .default(true)
    .description('主账号额度用完、被限流或密钥失效时，自动改用账号列表里下一个可用账号。'),
  failoverCooldownMs: Schema.number()
    .volatile()
    .default(300000)
    .description('账号被拒绝后的冷却时间（毫秒）；冷却期内跳过该账号，0 表示不冷却。'),
  maxTokens: Schema.number()
    .min(1)
    .default(32768)
    .description('请求没有指定 max_tokens 时使用的输出上限。'),
  extraHeaders: Schema.dict(Schema.string())
    .default({})
    .description('附加到每个请求的 HTTP 头（JSON 对象）。'),
})

/** Volatile fields arrive as live boxes; plain fields arrive as values. */
function box(value, fallback) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    const current = value.get()
    return current === undefined || current === null ? fallback : current
  }
  return value === undefined || value === null ? fallback : value
}

function textOf(value, fallback = '') {
  const text = box(value, fallback)
  return typeof text === 'string' ? text : fallback
}

/** Route-safe slug for an account id. */
function slug(value) {
  const text = String(value ?? '').toLowerCase()
  const ascii = text.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return ascii.length > 0 ? ascii.slice(0, 24) : ''
}

/** Stable, colliding-free route ids: first account keeps the plain provider id. */
function providerIdsFor(accounts) {
  const used = new Set()
  return accounts.map((account, index) => {
    let base = index === 0 ? PROVIDER : `${PROVIDER}-${slug(account.id) || slug(account.name) || `a${index + 1}`}`
    let candidate = base
    for (let suffix = 2; used.has(candidate); suffix += 1) candidate = `${base}-${suffix}`
    used.add(candidate)
    return candidate
  })
}

/** One account with defaults filled in and the model list de-duplicated. */
function normalizeAccount(raw, index) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const models = Array.isArray(source.models)
    ? source.models.map(model => String(model)).filter(model => model.trim().length > 0)
    : []
  const name = textOf(source.name).trim()
  return {
    id: textOf(source.id).trim() || `a${index + 1}`,
    name: name.length > 0 ? name : `账号 ${index + 1}`,
    apiKey: textOf(source.apiKey).trim(),
    baseURL: textOf(source.baseURL, PERSONAL_BASE_URL).trim() || PERSONAL_BASE_URL,
    models: models.length > 0 ? models : [...DEFAULT_MODELS],
  }
}

/** Accounts from the settings document, falling back to the legacy single fields. */
function accountsOf(config) {
  const raw = box(config.accounts, [])
  const accounts = Array.isArray(raw)
    ? raw.map((account, index) => normalizeAccount(account, index)).slice(0, MAX_ACCOUNTS)
    : []
  if (accounts.length === 0) {
    accounts.push(normalizeAccount({
      id: 'default',
      name: '默认账号',
      apiKey: box(config.apiKey, ''),
      baseURL: box(config.baseURL, PERSONAL_BASE_URL),
      models: box(config.models, DEFAULT_MODELS),
    }, 0))
  }
  return accounts
}

export function apply(ctx, config) {
  const readGlobals = () => ({
    displayName: textOf(config.displayName, DISPLAY_NAME) || DISPLAY_NAME,
    temperature: Number(box(config.temperature, 0.7)),
    maxTokens: Number(box(config.maxTokens, 32768)),
    sendTemperature: Boolean(box(config.sendTemperature, false)),
    sendReasoningEffort: Boolean(box(config.sendReasoningEffort, true)),
    autoFailover: Boolean(box(config.autoFailover, true)),
    failoverCooldownMs: Number(box(config.failoverCooldownMs, 300000)),
    extraHeaders: box(config.extraHeaders, {}),
  })

  const readAccounts = () => accountsOf(config)

  /** Default account key: config first, then the credential store, then env. */
  async function fallbackApiKey() {
    const credentials = ctx.get('credentials')
    const stored = (await credentials?.resolve?.(CREDENTIAL_REF))?.value
    if (typeof stored === 'string' && stored.trim().length > 0) {
      return assertUsableApiKey(stored.trim(), `credentials:${CREDENTIAL_REF}`)
    }
    for (const name of ENV_REFS) {
      const value = process.env[name]
      if (typeof value === 'string' && value.trim().length > 0) {
        return assertUsableApiKey(value.trim(), `env:${name}`)
      }
    }
    return ''
  }

  /** Resolve (provider, key, endpoint) for one route id. */
  async function resolveAccount(provider) {
    const accounts = readAccounts()
    const ids = providerIdsFor(accounts)
    const index = ids.indexOf(provider)
    if (index < 0) {
      throw new LlmError(`百度千帆没有名为 ${provider} 的账号路由（账号列表可能刚被修改，重新选一次模型即可）`, 'INVALID_REQUEST')
    }
    const account = accounts[index]
    const key = account.apiKey.length > 0
      ? assertUsableApiKey(account.apiKey, `account:${account.id}`)
      : index === 0
        ? await fallbackApiKey()
        : ''
    return { provider, ...account, apiKey: key }
  }

  /** Ordered account ladder: the account the caller picked first, then the rest. */
  async function listAccountLadder(provider) {
    const accounts = readAccounts()
    const ids = providerIdsFor(accounts)
    const primary = ids.indexOf(provider)
    const order = primary < 0 ? ids.map((_, index) => index) : [primary, ...ids.map((_, index) => index).filter(index => index !== primary)]
    const ladder = []
    for (const index of order) {
      try {
        ladder.push(await resolveAccount(ids[index]))
      } catch {
        // A route that just vanished must not break the rest of the ladder.
      }
    }
    return ladder
  }

  /** Resolve one image attachment to bytes for an OpenAI `image_url` data URL. */
  async function resolveImage(ref) {
    const attachments = ctx.get('attachments')
    const hostPath = attachments?.imageHostPath?.(ref)
    if (typeof hostPath !== 'string' || hostPath.length === 0) return undefined
    const bytes = await readFile(hostPath)
    return {
      mediaType: typeof ref?.mediaType === 'string' ? ref.mediaType : 'image/png',
      base64: bytes.toString('base64'),
    }
  }

  const adapter = new QianfanAdapter({
    providerIds: () => providerIdsFor(readAccounts()),
    readAccount: resolveAccount,
    listAccounts: listAccountLadder,
    resolveImage,
    readGlobals,
  })

  // ---------------------------------------------------------------------------
  // Registration. Handles can swap the route list live, which is what makes the
  // account list editable without a restart.
  // ---------------------------------------------------------------------------

  let routeHandle = null
  let directoryHandle = null
  let discoveryHandle = null

  function syncProviders() {
    const accounts = readAccounts()
    const ids = providerIdsFor(accounts)
    const globals = readGlobals()

    if (routeHandle === null) routeHandle = ctx.llm.registerAdapter(ids, adapter)
    else routeHandle.replace(ids)

    const entries = ids.map((provider, index) => ({
      provider,
      displayName: index === 0 ? globals.displayName : `${globals.displayName} · ${accounts[index].name}`,
      settingsNs: PROVIDER,
      settingsPath: [],
      declared: true,
      defaultBaseURL: accounts[index].baseURL,
    }))
    if (directoryHandle === null) directoryHandle = ctx.llm.registerConfigurableProviders(entries)
    else directoryHandle.replace(entries)

    // DSH >= 0.3.0-rc.2 keys model discovery by settings namespace rather
    // than by provider route, so one registration serves every account route.
    if (discoveryHandle === null) {
      discoveryHandle = ctx.llm.registerModelDiscovery(PROVIDER, async () => CATALOG.map(entry => ({
        id: entry.id,
        name: entry.name,
        ...(entry.contextWindow === undefined ? {} : { contextWindow: entry.contextWindow }),
        ...(entry.maxTokens === undefined ? {} : { maxTokens: entry.maxTokens }),
        inputModalities: entry.vision === true ? ['text', 'image'] : ['text'],
      })))
    }
  }

  ctx.effect(() => {
    syncProviders()
    return () => {
      discoveryHandle?.()
      discoveryHandle = null
      directoryHandle?.()
      routeHandle?.()
      directoryHandle = null
      routeHandle = null
    }
  }, 'qianfan: provider registration')

  // ---------------------------------------------------------------------------
  // Account CRUD route for the settings page.
  // ---------------------------------------------------------------------------

  /** Replace the whole account list through the settings service. */
  async function writeAccounts(next) {
    const settings = ctx.get('settings')
    if (!settings || typeof settings.mutate !== 'function') {
      throw new Error('settings service is unavailable in this Host')
    }
    await settings.mutate(PROVIDER, [{ op: 'set', path: ['accounts'], value: next }])
    syncProviders()
  }

  /** Public (masked) view of one account: keys never leave the Host. */
  function describeAccount(account, index, provider) {
    return {
      provider,
      id: account.id,
      name: account.name,
      baseURL: account.baseURL,
      models: account.models,
      hasKey: account.apiKey.length > 0,
      keyLength: account.apiKey.length,
      isDefault: index === 0,
    }
  }

  async function handleAccountsRequest(request, url) {
    const method = String(request.method ?? 'GET').toUpperCase()
    const describeAll = async () => {
      const accounts = readAccounts()
      const ids = providerIdsFor(accounts)
      const described = await Promise.all(accounts.map(async (account, index) => {
        let hasKey = account.apiKey.length > 0
        let keyLength = account.apiKey.length
        let source = hasKey ? 'account' : 'none'
        if (!hasKey && index === 0) {
          const fallback = await fallbackApiKey().catch(() => '')
          if (fallback.length > 0) {
            hasKey = true
            keyLength = fallback.length
            source = 'default'
          }
        }
        return { ...describeAccount(account, index, ids[index]), hasKey, keyLength, source }
      }))
      return {
        ok: true,
        namespace: PROVIDER,
        displayName: readGlobals().displayName,
        accounts: described,
        globals: {
          autoFailover: readGlobals().autoFailover,
          failoverCooldownMs: readGlobals().failoverCooldownMs,
        },
        presets: { personal: PERSONAL_BASE_URL, team: TEAM_BASE_URL },
        catalog: CATALOG.map(entry => ({
          id: entry.id,
          name: entry.name,
          ...(entry.contextWindow === undefined ? {} : { contextWindow: entry.contextWindow }),
        })),
      }
    }

    if (method !== 'POST') return { body: await describeAll() }

    const raw = await request.text().catch(() => '')
    if (raw.length > 64 * 1024) return { status: 413, body: { ok: false, error: 'body too large' } }
    let body
    try {
      body = JSON.parse(raw)
    } catch {
      return { status: 400, body: { ok: false, error: 'invalid JSON body' } }
    }
    const action = typeof body?.action === 'string' ? body.action : ''
    const accounts = readAccounts()

    const fail = (status, error) => ({ status, body: { ok: false, error } })

    /** Merge an incoming patch without ever letting an empty key erase ours. */
    const applyPatch = (current, patch) => {
      const next = { ...current }
      if (typeof patch?.name === 'string') next.name = patch.name.trim()
      if (typeof patch?.baseURL === 'string' && patch.baseURL.trim().length > 0) next.baseURL = patch.baseURL.trim()
      if (Array.isArray(patch?.models)) {
        const models = patch.models.map(model => String(model).trim()).filter(model => model.length > 0)
        if (models.length > 0) next.models = [...new Set(models)]
      }
      if (typeof patch?.apiKey === 'string' && patch.apiKey.trim().length > 0) next.apiKey = patch.apiKey.trim()
      return next
    }

    try {
      if (action === 'globals') {
        const patch = body.globals ?? {}
        const ops = []
        if (typeof patch.autoFailover === 'boolean') ops.push({ op: 'set', path: ['autoFailover'], value: patch.autoFailover })
        if (Number.isFinite(patch.failoverCooldownMs)) {
          const window = Math.max(0, Math.min(30 * 60 * 1000, Math.round(patch.failoverCooldownMs)))
          ops.push({ op: 'set', path: ['failoverCooldownMs'], value: window })
        }
        if (ops.length === 0) return fail(400, '没有可写入的全局配置')
        const settings = ctx.get('settings')
        await settings.mutate('qianfan', ops)
      } else if (action === 'add') {
        if (accounts.length >= MAX_ACCOUNTS) return fail(400, `最多只能配置 ${MAX_ACCOUNTS} 个账号`)
        const patch = body.account ?? {}
        const id = slug(patch.id) || `a${accounts.length + 1}`
        if (accounts.some(account => account.id === id)) return fail(400, `账号标识 ${id} 已存在`)
        const account = applyPatch(normalizeAccount({ id, name: patch.name ?? `账号 ${accounts.length + 1}` }, accounts.length), patch)
        if (account.apiKey.length === 0) return fail(400, '新增账号需要填写 API 密钥')
        await writeAccounts([...accounts, account])
      } else if (action === 'update') {
        const index = accounts.findIndex(account => account.id === body.id)
        if (index < 0) return fail(404, `没有账号 ${body.id}`)
        const next = accounts.map((account, at) => at === index ? applyPatch(account, body.account ?? {}) : account)
        await writeAccounts(next)
      } else if (action === 'remove') {
        const index = accounts.findIndex(account => account.id === body.id)
        if (index < 0) return fail(404, `没有账号 ${body.id}`)
        if (accounts.length === 1) return fail(400, '至少要保留一个账号')
        await writeAccounts(accounts.filter((_, at) => at !== index))
      } else if (action === 'move') {
        const index = accounts.findIndex(account => account.id === body.id)
        if (index < 0) return fail(404, `没有账号 ${body.id}`)
        const target = Number(body.to)
        if (!Number.isInteger(target) || target < 0 || target >= accounts.length) return fail(400, '目标位置无效')
        const next = [...accounts]
        const [moved] = next.splice(index, 1)
        next.splice(target, 0, moved)
        await writeAccounts(next)
      } else if (action === 'default') {
        const index = accounts.findIndex(account => account.id === body.id)
        if (index < 0) return fail(404, `没有账号 ${body.id}`)
        if (index === 0) return { body: await describeAll() }
        const next = [accounts[index], ...accounts.filter((_, at) => at !== index)]
        await writeAccounts(next)
      } else if (action === 'clearKey') {
        const index = accounts.findIndex(account => account.id === body.id)
        if (index < 0) return fail(404, `没有账号 ${body.id}`)
        await writeAccounts(accounts.map((account, at) => at === index ? { ...account, apiKey: '' } : account))
      } else {
        return fail(400, `unknown action: ${action}`)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return fail(200, message)
    }

    return { body: await describeAll() }
  }

  // The route is registered only once the `connection` service exists. At boot a
  // plugin may be applied before that service, and a one-shot `ctx.get` would
  // silently drop the route — then every page load shows 读取失败 / 404.
  const registerAccountsRoute = scope => {
    const connection = scope.get('connection')
    if (connection?.fetch === undefined || typeof connection.fetch.register !== 'function') {
      scope.logger?.warn?.('dsh-qianfan: connection.fetch is unavailable, the accounts route is not registered')
      return
    }
    scope.effect(
      () => connection.fetch.register({
        path: ACCOUNTS_ROUTE,
        methods: ['GET', 'HEAD', 'POST'],
        requestBody: 'buffered',
        fetch: async request => {
          const url = new URL(request.url, 'http://localhost')
          const result = await handleAccountsRequest(request, url)
          const status = result.status ?? 200
          return new Response(JSON.stringify(result.body), {
            status,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          })
        },
      }),
      'qianfan: account management route',
    )
  }

  if (typeof ctx.inject === 'function') ctx.inject(['connection'], registerAccountsRoute)
  else registerAccountsRoute(ctx)
}

/** Endpoint presets surfaced by the client settings page. */
export const BASE_URL_PRESETS = { personal: PERSONAL_BASE_URL, team: TEAM_BASE_URL }

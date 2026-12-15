// Smoke-test the Host half against the DSH 0.3.0-rc.2 service surface:
// no assertUsableApiKey export, async credentials.resolve, settings-namespace
// model discovery, and settings.mutate(ns, ops).
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@deepseek-ai/dsh-llm') {
      return { url: new URL('./stubs/dsh-llm.js', import.meta.url).href, shortCircuit: true }
    }
    if (specifier === '@deepseek-ai/schemastery') {
      return { url: new URL('./stubs/schemastery.js', import.meta.url).href, shortCircuit: true }
    }
    return next(specifier, context)
  },
})

const { apply, PROVIDER } = await import('../index.js')

let adapter = null
let discoveryNs = null
let discovery = null
let discoveryDisposed = false
const effects = []
const credentials = []

const ctx = {
  effect(fn, label) {
    effects.push(label)
    return fn()
  },
  inject(deps, callback) { callback(ctx) },
  get(name) {
    if (name === 'credentials') {
      return {
        resolve: async (ref) => {
          credentials.push(ref)
          return { value: 'stored-key' }
        },
      }
    }
    if (name === 'settings') return { mutate: async () => {} }
    if (name === 'connection') return { fetch: { register: () => () => {} } }
    if (name === 'attachments') return { imageHostPath: () => undefined }
    return undefined
  },
  logger: { warn() {} },
  llm: {
    registerAdapter(ids, instance) {
      adapter = instance
      const handle = () => {}
      handle.replace = () => {}
      return handle
    },
    registerConfigurableProviders() {
      const handle = () => {}
      handle.replace = () => {}
      return handle
    },
    registerModelDiscovery(ns, fn) {
      discoveryNs = ns
      discovery = fn
      return () => { discoveryDisposed = true }
    },
  },
}

const config = {
  accounts: [],
  apiKey: '',
  baseURL: 'https://qianfan.baidubce.com/v2/tokenplan/personal',
  models: ['deepseek-v4.1-flash-1017'],
  displayName: '百度千帆',
  temperature: 0.7,
  maxTokens: 32768,
  sendTemperature: false,
  sendReasoningEffort: true,
  autoFailover: true,
  failoverCooldownMs: 300000,
  extraHeaders: {},
}
apply(ctx, config)

assert.equal(discoveryNs, PROVIDER)
assert.ok(adapter !== null)
const discovered = await discovery({})
assert.ok(discovered.some(entry => entry.id === 'deepseek-v4.1-flash-1017' && entry.inputModalities.includes('image')))
const account = await adapter.dependencies.readAccount('qianfan')
assert.deepEqual(credentials, ['QIANFAN_API_KEY'])
assert.equal(account.apiKey, 'stored-key')
assert.ok(effects.includes('qianfan: account management route'))
console.log('host-load OK, discovery ns:', discoveryNs, 'models:', discovered.length)

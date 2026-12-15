// dsh-qianfan browser half — Settings › 百度千帆, the multi-account manager.
//
// Accounts live in the Host's `qianfan` settings namespace. Client plugins in
// this build do not receive `remote` / `configForms` / `settingsScope`, so the
// page talks to the plugin's own same-origin route (`/api/qianfan-accounts`),
// which writes through `ctx.get('settings').mutate()` on the Host.
//
// Each account is its own LLM route: the first account is `qianfan`, the rest
// are `qianfan-<id>`, so the model picker lists one provider per account.
//
// Hand-written, no bundler: the client module system wraps this in a CJS
// factory and adopts `{ apply, inject }` as a client plugin.
window.__ModuleLoader__.load({
  id: 'dsh-qianfan',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement
    const { useEffect, useMemo, useState } = React

    const ROUTE = '/api/qianfan-accounts'
    const NS = 'qianfan'
    const PERSONAL = 'https://qianfan.baidubce.com/v2/tokenplan/personal'
    const TEAM = 'https://qianfan.baidubce.com/v2/tokenplan/team'

    /** Theme tokens, with literal fallbacks so the page also renders standalone. */
    const color = {
      text: 'var(--dsw-alias-label-primary, #0f1115)',
      muted: 'var(--dsw-alias-label-secondary, #61666b)',
      faint: 'var(--dsw-alias-label-tertiary, #8b9096)',
      panel: 'var(--dsw-alias-bg-layer-2, #f5f6f7)',
      card: 'var(--dsw-alias-bg-layer-1, #ffffff)',
      line: 'var(--dsw-alias-border-l2, #e3e5e8)',
      lineSoft: 'var(--dsw-alias-border-l1, #eef0f2)',
      ink: 'var(--dsw-alias-label-primary, #0f1115)',
      onInk: 'var(--dsw-alias-bg-layer-1, #ffffff)',
      accent: 'var(--dsw-alias-brand-primary, #0f1115)',
      ok: 'var(--dsw-alias-state-success, #1a7f37)',
      warn: 'var(--dsw-alias-state-warning, #9a6700)',
      bad: 'var(--dsw-alias-state-error, #cf222e)',
    }

    const S = {
      page: { display: 'flex', flexDirection: 'column', gap: 14, padding: '4px 0 28px', color: color.text },
      head: { display: 'flex', flexDirection: 'column', gap: 4 },
      title: { margin: 0, fontSize: 16, fontWeight: 600, letterSpacing: 0.1 },
      subtitle: { margin: 0, fontSize: 12.5, lineHeight: '20px', color: color.muted },
      card: {
        border: `1px solid ${color.line}`, borderRadius: 12, background: color.card,
        padding: 14, display: 'flex', flexDirection: 'column', gap: 10,
      },
      row: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
      grow: { flex: 1, minWidth: 0 },
      name: { fontSize: 13.5, fontWeight: 600, color: color.text },
      badge: {
        fontSize: 11, padding: '2px 7px', borderRadius: 999, border: `1px solid ${color.line}`,
        color: color.muted, background: color.panel, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      },
      badgeMain: {
        fontSize: 11, padding: '2px 7px', borderRadius: 999, border: `1px solid ${color.accent}`,
        color: color.onInk, background: color.accent,
      },
      meta: { fontSize: 12, color: color.faint, wordBreak: 'break-all' },
      label: { fontSize: 12, fontWeight: 600, color: color.muted, marginBottom: 4, display: 'block' },
      input: {
        width: '100%', boxSizing: 'border-box', padding: '7px 10px', fontSize: 13,
        border: `1px solid ${color.line}`, borderRadius: 8, background: color.card,
        color: color.text, outline: 'none', fontFamily: 'inherit',
      },
      textarea: {
        width: '100%', boxSizing: 'border-box', padding: '7px 10px', fontSize: 12.5, minHeight: 64,
        border: `1px solid ${color.line}`, borderRadius: 8, background: color.card,
        color: color.text, outline: 'none', resize: 'vertical', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      },
      primary: {
        fontSize: 12.5, fontWeight: 600, padding: '7px 14px', borderRadius: 8,
        border: 'none', background: color.ink, color: color.onInk, cursor: 'pointer',
      },
      ghost: {
        fontSize: 12.5, padding: '6px 11px', borderRadius: 8, border: `1px solid ${color.line}`,
        background: 'transparent', color: color.text, cursor: 'pointer',
      },
      danger: {
        fontSize: 12.5, padding: '6px 11px', borderRadius: 8, border: `1px solid ${color.line}`,
        background: 'transparent', color: color.bad, cursor: 'pointer',
      },
      chip: (on) => ({
        fontSize: 12, padding: '4px 9px', borderRadius: 999, cursor: 'pointer',
        border: `1px solid ${on ? color.accent : color.line}`,
        background: on ? color.accent : 'transparent',
        color: on ? color.onInk : color.muted,
      }),
      status: { fontSize: 12, lineHeight: '18px', margin: 0 },
      notice: {
        fontSize: 12.5, lineHeight: '19px', margin: 0, padding: '9px 11px', borderRadius: 8,
        border: `1px solid ${color.lineSoft}`, background: color.panel, color: color.muted,
      },
    }

    const ok = (message) => ({ tone: 'ok', message })
    const bad = (message) => ({ tone: 'bad', message })

    function messageOf(value) {
      if (value instanceof Error) return value.message
      return typeof value === 'string' && value.length > 0 ? value : '请求失败'
    }

    async function readAccounts() {
      const response = await fetch(ROUTE, {
        method: 'GET',
        headers: { accept: 'application/json' },
        cache: 'no-store',
        credentials: 'same-origin',
      })
      const text = await response.text()
      let body = null
      try {
        body = text.length > 0 ? JSON.parse(text) : null
      } catch {
        throw new Error(`账号接口返回了非 JSON 内容（HTTP ${response.status}）`)
      }
      if (!response.ok || !body || body.ok !== true) {
        throw new Error(body?.error ? String(body.error) : `读取账号失败（HTTP ${response.status}）`)
      }
      return body
    }

    async function post(action, payload) {
      const response = await fetch(ROUTE, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action, ...payload }),
      })
      const text = await response.text()
      let body = null
      try {
        body = text.length > 0 ? JSON.parse(text) : null
      } catch {
        throw new Error(`账号接口返回了非 JSON 内容（HTTP ${response.status}）`)
      }
      if (!body || body.ok !== true) {
        throw new Error(body?.error ? String(body.error) : `操作失败（HTTP ${response.status}）`)
      }
      return body
    }

    function useAccountBook() {
      const [state, setState] = useState({ status: 'loading', data: null, error: '' })

      const load = React.useCallback(async () => {
        setState((current) => (current.status === 'loading' ? current : { ...current, status: 'loading' }))
        try {
          const data = await readAccounts()
          setState({ status: 'ready', data, error: '' })
        } catch (error) {
          setState({ status: 'error', data: null, error: messageOf(error) })
        }
      }, [])

      useEffect(() => {
        void load()
      }, [load])

      return { state, reload: load, setError: (message) => setState((current) => ({ ...current, error: message })) }
    }

    // ------------------------------------------------------------------------
    // Editor
    // ------------------------------------------------------------------------

    function draftOf(account) {
      return {
        id: account?.id ?? '',
        name: account?.name ?? '',
        apiKey: '',
        baseURL: account?.baseURL ?? PERSONAL,
        models: (account?.models ?? []).slice(),
        editing: account?.id ?? 'new',
        hasKey: account?.hasKey === true,
      }
    }

    function AccountEditor({ account, book, catalog, onDone, onError }) {
      const [draft, setDraft] = useState(() => draftOf(account))
      const [busy, setBusy] = useState(false)
      const isNew = draft.editing === 'new'
      const known = useMemo(() => new Set(catalog.map((entry) => entry.id)), [catalog])

      const patch = (fields) => setDraft((current) => ({ ...current, ...fields }))

      const toggleModel = (id) => {
        const has = draft.models.includes(id)
        patch({ models: has ? draft.models.filter((model) => model !== id) : [...draft.models, id] })
      }

      const save = async () => {
        setBusy(true)
        try {
          const account = {
            name: draft.name,
            baseURL: draft.baseURL,
            models: draft.models,
            ...(draft.apiKey.trim().length > 0 ? { apiKey: draft.apiKey.trim() } : {}),
          }
          if (isNew) await post('add', { account })
          else await post('update', { id: draft.id, account })
          await book.reload()
          onDone()
        } catch (error) {
          onError(messageOf(error))
        } finally {
          setBusy(false)
        }
      }

      return h('div', { style: { ...S.card, borderColor: color.accent } },
        h('div', { style: S.row },
          h('span', { style: S.name }, isNew ? '新增账号' : `编辑「${draft.name || draft.id}」`),
          h('span', { style: { ...S.meta, marginLeft: 'auto' } },
            isNew ? '新账号会成为一条新的提供商路由' : `路由 ${account?.provider ?? ''}`)),

        h('div', null,
          h('label', { style: S.label }, '账号名称'),
          h('input', {
            style: S.input,
            value: draft.name,
            placeholder: '例如 个人版 / 企业版 / 备用',
            onChange: (event) => patch({ name: event.target.value }),
          })),

        h('div', null,
          h('label', { style: S.label }, isNew ? 'API 密钥' : 'API 密钥（留空表示不修改）'),
          h('input', {
            style: S.input,
            type: 'password',
            value: draft.apiKey,
            placeholder: draft.hasKey ? '已保存，留空保持不变' : '粘贴千帆 Token Plan 的 API 密钥',
            autoComplete: 'off',
            onChange: (event) => patch({ apiKey: event.target.value }),
          })),

        h('div', null,
          h('label', { style: S.label }, '接入点地址'),
          h('div', { style: { ...S.row, marginBottom: 6 } },
            h('button', {
              type: 'button', style: S.ghost, onClick: () => patch({ baseURL: PERSONAL }),
            }, '个人版'),
            h('button', {
              type: 'button', style: S.ghost, onClick: () => patch({ baseURL: TEAM }),
            }, '企业版')),
          h('input', {
            style: S.input,
            value: draft.baseURL,
            spellCheck: false,
            onChange: (event) => patch({ baseURL: event.target.value }),
          })),

        h('div', null,
          h('div', { style: { ...S.row, marginBottom: 6 } },
            h('label', { style: { ...S.label, marginBottom: 0 } }, '模型清单'),
            h('span', { style: { ...S.meta, marginLeft: 'auto' } }, `${draft.models.length} 个`)),
          h('div', { style: { ...S.row, gap: 6, marginBottom: 4 } },
            ...catalog.map((entry) => h('button', {
              key: entry.id,
              type: 'button',
              style: S.chip(draft.models.includes(entry.id)),
              title: entry.name === entry.id ? entry.id : `${entry.name}（${entry.id}）`,
              onClick: () => toggleModel(entry.id),
            }, entry.name))),
          h('p', { style: { ...S.meta, marginTop: 0, marginBottom: 6 } },
            '标签显示模型全名，悬停可看完整 ID；下面是模型 ID 清单，可直接编辑。'),
          h('textarea', {
            style: S.textarea,
            value: draft.models.join('\n'),
            spellCheck: false,
            onChange: (event) => patch({ models: event.target.value.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0) }),
          }),
          draft.models.some((model) => !known.has(model))
            ? h('p', { style: { ...S.status, color: color.faint, marginTop: 6 } }, '清单里有目录之外的模型 ID，仍会按原样使用。')
            : null),
        h('div', { style: { ...S.row, marginTop: 2 } },
          h('button', { type: 'button', style: S.primary, disabled: busy, onClick: () => void save() }, busy ? '保存中…' : '保存'),
          h('button', { type: 'button', style: S.ghost, disabled: busy, onClick: onDone }, '取消')))
    }

    // ------------------------------------------------------------------------
    // Page
    // ------------------------------------------------------------------------

    function QianfanSettingsPage() {
      const book = useAccountBook()
      const [editing, setEditing] = useState(null)
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')

      const data = book.state.data
      const accounts = data?.accounts ?? []
      const catalog = data?.catalog ?? []
      const globals = data?.globals ?? { autoFailover: true, failoverCooldownMs: 300000 }

      const run = async (key, action, payload, success) => {
        setBusy(key)
        setNotice(null)
        try {
          await post(action, payload ?? {})
          await book.reload()
          setNotice(ok(success))
        } catch (error) {
          setNotice(bad(messageOf(error)))
        } finally {
          setBusy('')
        }
      }

      return h('div', { style: S.page },
        h('div', { style: S.head },
          h('h2', { style: S.title }, '百度千帆 · 多账号'),
          h('p', { style: S.subtitle },
            '每个账号都是一条独立的提供商路由：排在第一位的账号路由名是 qianfan（默认），其余是 qianfan-<账号标识>。在模型选择器里选不同的路由即可切换账号。')),

        h('div', { style: S.card },
          h('div', { style: S.row },
            h('div', { style: S.grow },
              h('span', { style: S.name }, '容量用完自动切换备用账号'),
              h('p', { style: { ...S.meta, margin: '4px 0 0' } },
                '主账号额度用完、被限流或密钥失效时，在出词前自动改用账号列表里的下一个账号；全部失败才报错。')),
            h('button', {
              type: 'button',
              style: globals.autoFailover ? S.primary : S.ghost,
              disabled: busy === 'globals',
              onClick: () => run(
                'globals',
                'globals',
                { globals: { autoFailover: !globals.autoFailover } },
                globals.autoFailover ? '已关闭自动切换。' : '已开启自动切换。',
              ),
            }, globals.autoFailover ? '已开启' : '已关闭')),
          h('p', { style: { ...S.meta, margin: 0 } },
            `拒绝后的冷却时间：${Math.round(globals.failoverCooldownMs / 1000)} 秒`)),

        book.state.status === 'error'
          ? h('div', { style: { ...S.card, borderColor: color.bad } },
            h('p', { style: { ...S.status, color: color.bad } }, `读取失败：${book.state.error}`),
            h('div', null, h('button', { type: 'button', style: S.ghost, onClick: () => void book.reload() }, '重新读取')))
          : null,

        book.state.status === 'loading' && data === null
          ? h('p', { style: { ...S.status, color: color.faint } }, '正在读取账号…')
          : null,

        accounts.length > 0
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            ...accounts.map((account, index) => {
              if (editing === account.id) {
                return h(AccountEditor, {
                  key: account.id,
                  account,
                  book,
                  catalog,
                  onDone: () => setEditing(null),
                  onError: (message) => setNotice(bad(message)),
                })
              }
              const host = (() => {
                try {
                  return new URL(account.baseURL).host
                } catch {
                  return account.baseURL
                }
              })()
              return h('div', { key: account.id, style: S.card },
                h('div', { style: S.row },
                  h('span', { style: S.name }, account.name),
                  index === 0 ? h('span', { style: S.badgeMain }, '默认') : null,
                  h('span', { style: S.badge }, account.provider),
                  h('span', {
                    style: { ...S.badge, color: account.hasKey ? color.ok : color.warn },
                  }, account.hasKey ? `密钥已配置 ${account.keyLength ? `(${account.keyLength} 字符)` : ''}` : `未配置密钥 · ${account.source ?? 'none'}`)),
                h('div', { style: S.meta }, `${host} · ${account.models.length} 个模型`),
                h('div', { style: { ...S.row, marginTop: 2 } },
                  index === 0 ? null : h('button', {
                    type: 'button', style: S.ghost, disabled: busy === `default-${account.id}`,
                    onClick: () => void run(`default-${account.id}`, 'default', { id: account.id }, `「${account.name}」现在是默认账号。`),
                  }, '设为默认'),
                  index === 0 ? null : h('button', {
                    type: 'button', style: S.ghost, disabled: busy === `up-${account.id}`,
                    onClick: () => void run(`up-${account.id}`, 'move', { id: account.id, to: index - 1 }, '已上移。'),
                  }, '上移'),
                  h('button', {
                    type: 'button', style: S.ghost,
                    onClick: () => { setNotice(null); setEditing(account.id) },
                  }, '编辑'),
                  h('button', {
                    type: 'button', style: S.danger, disabled: busy === `remove-${account.id}` || accounts.length === 1,
                    onClick: () => void run(`remove-${account.id}`, 'remove', { id: account.id }, `已删除「${account.name}」。`),
                  }, '删除')))
            }))
          : null,

        editing === 'new'
          ? h(AccountEditor, {
            account: { id: '', name: '', baseURL: PERSONAL, models: catalog.map((entry) => entry.id) },
            book,
            catalog,
            onDone: () => setEditing(null),
            onError: (message) => setNotice(bad(message)),
          })
          : accounts.length < 8
            ? h('div', { style: S.row },
              h('button', {
                type: 'button', style: S.primary,
                onClick: () => { setNotice(null); setEditing('new') },
              }, '新增账号'))
            : h('p', { style: { ...S.status, color: color.faint } }, '最多 8 个账号。'),

        notice !== null
          ? h('p', { style: { ...S.status, color: notice.tone === 'ok' ? color.ok : color.bad } }, notice.message)
          : null,

        h('p', { style: S.notice },
          '密钥只存在 Host 的配置里，页面永远不会回显它；留空保存表示保持原值。',
          ' 需要更多账号时，上面的路由会立即出现在模型选择器里，无需重启。',
          ' 支持图片输入：图片会随消息以 data URL 发送给百度千帆。'))
    }

    function apply(ctx) {
      const label = '百度千帆 / Qianfan'
      // DSH 0.3.0-rc.2 requires the settings.section slot to have been declared
      // before an entry registers into it; slots.inject waits for the declaration.
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: NS,
        order: 11,
        label: () => label,
        inject: () => ({ ctx }),
      }, QianfanSettingsPage))
    }

    exports.apply = apply
    exports.inject = ['slots']
    return module.exports
  },
})
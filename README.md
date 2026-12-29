# dsh-qianfan

Baidu Qianfan (百度千帆) Token Plan provider for [DeepSeek Harness](https://github.com/deepseek-ai/dsh).

Qianfan's Token Plan gateway is OpenAI-compatible, and this plugin wires it into DSH properly: one provider route per account, a curated model catalog, vision and thinking-effort metadata, streaming text/reasoning/tool calls, usage accounting, and a settings page in the GUI.

> Unofficial plugin. 百度千帆 and 文心 are trademarks of Baidu; this project is not affiliated with or endorsed by Baidu. The Qianfan mark in `assets/` is Baidu's trademark, used nominatively and solely to identify the service this plugin connects to.

## Features

- **OpenAI-compatible routes.** `POST {baseURL}/chat/completions` with SSE; streamed text, `reasoning_content`, and tool calls are translated into DSH's `StreamChunk` protocol, and usage is reported per request.
- **Two endpoints out of the box.** Personal `https://qianfan.baidubce.com/v2/tokenplan/personal` and team `https://qianfan.baidubce.com/v2/tokenplan/team`, one click each in the settings page.
- **Multi-account.** Up to 8 accounts, each with its own key, endpoint, and model list. Account 1 is the provider `qianfan` (display name 百度千帆); account *n* is `qianfan-<slug>`, so switching accounts in the model picker is just switching provider.
- **Automatic failover.** When an account runs out of quota, is rate-limited, or its key is refused, the request moves to the next account that has a key — before the first token is emitted. A refused account cools down for 5 minutes (configurable).
- **Curated catalog.** 18 models (DeepSeek-V4, ERNIE, MiniMax, Qwen3.5, GLM, Kimi, InternVL3) with context window and max output from Baidu's model list, plus `inputModalities` for the vision models. Unknown ids still work, as text-only without thinking metadata.
- **Thinking metadata.** Models documented as deep-thinking are tagged; models documented to accept `reasoning_effort` also expose an effort selector, and the adapter forwards the chosen value.
- **Live settings.** Add/remove/reorder accounts, edit keys and endpoints, pick models — applied immediately: provider routes and the model catalog are re-registered in place, no restart.
- **DSH 0.4 call binding.** `prepareCall` snapshots the globals and account ladder when a call is prepared, so a settings edit cannot pair model metadata from one generation with an endpoint from another. Stop sequences use the 0.4 `string[]` contract.
- **Secrets stay in DSH.** Keys are stored as a DSH secret field in the profile configuration and are never echoed back to the browser; they are only ever sent to the Qianfan endpoint you configured.

## Requirements

- DSH `0.4.0-rc.1` and later `0.4.x` builds (`engines.dsh: ^0.4.0-rc.1`; verified on `0.4.0-rc.1`).
- A Qianfan Token Plan subscription and its API key (千帆控制台 → Token Plan → 我的订阅).

## Install

From the plugin market, or as a bundle from this repository:

```sh
dsh plugin --profile <profile> add github:9host-bot/dsh-qianfan
```

Alternatively download the release tarball and install that package. After install, restart DSH once so the bundle's patch is applied; later updates only need a page reload for the client half.

## Configure

1. Open **Settings → 百度千帆 / Qianfan**.
2. Pick **Personal** or **Team**, or type any Token Plan base URL.
3. Paste the API key. The field never shows an existing key back — “已配置 / configured” means one is stored.
4. Choose the models for this account (the chips come from the catalog; the ID list below them is authoritative and editable).
5. Add more accounts if you have them, then pick a model under the **qianfan** provider (or `qianfan-<slug>`) in the model picker.

The settings page talks to a same-origin host route (`/api/qianfan-accounts`); no key material is ever returned by it — only “set / not set”, a length, and the endpoint.

## Models

The catalog follows Baidu's public model list (updated 2026-12-14). Context windows and output caps are advisory: Qianfan may change them, and an access point can have a smaller quota than the public list suggests. Unknown model ids are accepted as-is; they simply get no context/vision/thinking metadata.

Vision models (`internvl3-38b`, `deepseek-v4.1-flash-1214`, `deepseek-v4.1-flash-1017`, `deepseek-v4.1-flash`) accept images pasted into the composer. Other models are declared text-only, so the composer will not attach images to them.

## Images and files

Images in user messages are sent as OpenAI `image_url` data URLs, in content parts when text and images are mixed. File attachments have no representation in chat-completions: they degrade to a one-line placeholder instead of being dropped silently. Older images elided by DSH's context budget also become placeholders.

## Migrating from a hand-written provider

This plugin only registers routes that start with `qianfan`; it never touches an existing `llm-pi-ai` → `providers.baiduqianfan` entry. You can keep both and delete the manual one when you are happy.

## Troubleshooting

- **401 / INVALID_CREDENTIAL** — the key is wrong or expired for this endpoint. Personal and team keys are not interchangeable; check the preset.
- **404 on the endpoint** — Token Plan has no `/models` route at all. This plugin never calls it: model lists come from the catalog.
- **A model is missing from the picker** — add its id to the account's model list in the settings page; unknown ids are accepted.
- **Account is skipped** — it is cooling down after a quota/auth failure; wait 5 minutes (or set `autoFailover` off / shorten the cooldown).
- **Nothing appears in Settings** — the plugin is disabled or the bundle is not in the profile; check Plugins, then restart DSH.

## Development

Everything is plain ESM, no build step. The tests run offline against a small stub of `@deepseek-ai/dsh-llm`, so a clone with Node 22+ is enough:

```sh
npm test          # adapter protocol tests + client-half render smoke test
```

All three files that matter: `adapter.js` (wire format), `index.js` (routes, accounts, settings route), `lib/client.js` (settings page).

## License

MIT. See [LICENSE](LICENSE).

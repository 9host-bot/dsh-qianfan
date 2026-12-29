# dsh-qianfan（中文说明）

把百度千帆 Token Plan 接入 [DeepSeek Harness](https://github.com/deepseek-ai/dsh)。主说明见 [README.md](README.md)，此处是与中文用户相关的要点。

兼容 DeepSeek Harness `0.4.0-rc.1` 及后续 `0.4.x` 版本（`engines.dsh: ^0.4.0-rc.1`，已在 `0.4.0-rc.1` 验证）。

> 非官方插件。百度千帆、文心为百度商标；本项目与百度无隶属或背书关系。`assets/` 中的千帆标识为百度商标，仅以指称方式用于标明本插件所接入的服务。

## 做了什么

- **OpenAI 兼容路由**：`POST {baseURL}/chat/completions` + SSE，把流式文本、`reasoning_content`、工具调用翻译成 DSH 的 `StreamChunk`，并按请求上报用量。
- **两种接入点**：个人版 `https://qianfan.baidubce.com/v2/tokenplan/personal`、企业版 `https://qianfan.baidubce.com/v2/tokenplan/team`，设置页一键切换。
- **多账号**：最多 8 个账号，各自独立的密钥、接入点、模型清单。第 1 个账号是 provider `qianfan`（显示名「百度千帆」），第 *n* 个是 `qianfan-< slug >`，所以在模型选择器里切账号就是切 provider。
- **自动容灾**：某账号额度用尽、被限流或密钥失效时，在吐出第一个 token 之前换到下一个有密钥的账号；被拒的账号冷却 5 分钟（可配置）。
- **模型目录**：18 个模型（DeepSeek-V4、ERNIE、MiniMax、Qwen3.5、GLM、Kimi、InternVL3），上下文长度与最大输出取自百度公开模型列表，视觉模型额外声明 `inputModalities`。目录外的新 ID 照常可用，只是不带上下文/视觉/思考元数据。
- **思考档位**：百度文档标为深度思考的模型会带思考标记；其中支持 `reasoning_effort` 的模型提供档位选择，适配器按所选值下发，未声明档位的思考模型使用服务端默认行为。
- **设置即时生效**：增删/排序账号、改密钥与接入点、选模型后立即生效——provider 路由与模型目录就地重新注册，不用重启。
- **DSH 0.4 调用绑定**：`prepareCall` 在准备阶段固定全局配置与账号阶梯，避免准备与下发之间改设置导致“模型元数据来自一代、接入点来自另一代”；停止序列按 0.4 的 `string[]` 契约下发。
- **密钥留在 DSH**：密钥存为 profile 配置里的 secret 字段，不回显给浏览器，也只会发给你配置的千帆接入点。

## 安装与配置

1. 从插件市场安装，或用 bundle 方式安装本仓库：`dsh plugin --profile <profile> add github:9host-bot/dsh-qianfan`；也可以下载 Release 里的 tarball 安装。安装后重启 DSH 一次以应用 bundle 补丁。
2. 打开 **设置 → 百度千帆 / Qianfan**，选择个人版/企业版（或自定义接入点），粘贴 API 密钥。
3. 在下方选模型（芯片来自目录；下面的 ID 列表才是权威，可编辑），需要时再加账号；最后在主界面的模型选择器里选 `qianfan`（或 `qianfan-< slug >`）下的模型。

密钥框不会回显已存的密钥：显示「已配置」即表示已存。设置页只与同源宿主路由 `/api/qianfan-accounts` 通信，该路由只返回「是否已设置」、长度与接入点，绝不返回密钥。

## 与手写 provider 的关系

本插件只注册以 `qianfan` 开头的路由，不会改动你原有的 `llm-pi-ai` → `providers.baiduqianfan` 配置；两者可并存，满意后再删掉手写的那份。

## 排障

- **401 / INVALID_CREDENTIAL**：密钥与该接入点不匹配或已过期；个人版与企业版密钥不通用。
- **接入点 404**：Token Plan 没有 `/models` 路由；本插件从不调用它，模型清单来自内置目录。
- **选择器里缺模型**：把模型 ID 加进该账号的模型清单即可，目录外的 ID 也接受。
- **某个账号被跳过**：它刚因额度/鉴权失败进入冷却，等 5 分钟，或关掉 `autoFailover`、缩短冷却。
- **设置里看不到本项目**：插件被禁用，或 bundle 没进 profile；在「插件」里检查后重启 DSH。

## 开发

纯 ESM、无构建。测试用一个 `@deepseek-ai/dsh-llm` 桩件离线跑，克隆后用 Node 22+ 即可：

```sh
npm test
```

主要文件：`adapter.js`（线格式）、`index.js`（路由、账号、设置路由）、`lib/client.js`（设置页）。

## 许可证

MIT，见 [LICENSE](LICENSE)。

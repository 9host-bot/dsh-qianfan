/**
 * Static catalog for Baidu Qianfan's Token Plan endpoints.
 *
 * The Token Plan gateway (`/v2/tokenplan/*`) does not expose `GET /models`, so
 * model membership, context facts and capabilities come from the public model
 * list: https://cloud.baidu.com/doc/qianfan/s/rmh4stp0j (updated 2026-12-14).
 * `vision` follows its 视觉理解 section and `thinking` its 深度思考 section;
 * `efforts` is set only for models the deep-thinking guide documents as
 * accepting `reasoning_effort` (checked 2026-12-16).
 * This list is advisory: users may add ids that are not listed here, and an
 * unknown id simply keeps its text-only, no-thinking defaults.
 */

export const DISPLAY_NAME = '百度千帆'

export const PERSONAL_BASE_URL = 'https://qianfan.baidubce.com/v2/tokenplan/personal'
export const TEAM_BASE_URL = 'https://qianfan.baidubce.com/v2/tokenplan/team'

/**
 * Every model the public model list documents for chat completions.
 *
 * `vision: true` means the model accepts image parts (the 视觉理解 section).
 * `thinking: true` means the model emits a chain of thought before the answer
 * (the 深度思考 section); `efforts` lists the `reasoning_effort` values the
 * gateway accepts for the models that support tuning it.
 *
 * @type {{
 *   id: string, name: string, contextWindow?: number, maxTokens?: number,
 *   vision?: boolean, thinking?: boolean, efforts?: string[],
 * }[]}
 */
export const CATALOG = [
  // DeepSeek (1M context, 32k+ output; the V4.1 Flash variants also accept images)
  { id: 'deepseek-v4.1-flash-1214', name: 'DeepSeek-V4.1 Flash 1214', contextWindow: 1_000_000, maxTokens: 393_216, vision: true, thinking: true, efforts: ['low', 'medium', 'high'] },
  { id: 'deepseek-v4.1-flash-1017', name: 'DeepSeek-V4.1 Flash 1017', contextWindow: 1_000_000, maxTokens: 393_216, vision: true, thinking: true, efforts: ['low', 'medium', 'high'] },
  { id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1 Flash', contextWindow: 1_000_000, maxTokens: 393_216, vision: true, thinking: true, efforts: ['low', 'medium', 'high'] },
  { id: 'deepseek-v4-pro-0813', name: 'DeepSeek-V4 Pro 0813', contextWindow: 1_000_000, maxTokens: 393_216, thinking: true, efforts: ['low', 'medium', 'high'] },
  { id: 'deepseek-v4-pro', name: 'DeepSeek-V4 Pro', contextWindow: 1_000_000, maxTokens: 393_216, thinking: true, efforts: ['low', 'medium', 'high'] },
  // ERNIE
  { id: 'ernie-5.5-flash-preview', name: 'ERNIE-5.5 Flash Preview', contextWindow: 1_000_000, maxTokens: 1_000_000, thinking: true, efforts: ['low', 'medium', 'high'] },
  { id: 'ernie-light-dt-1.0', name: 'ERNIE-Light-DT 1.0', contextWindow: 1_000_000, maxTokens: 131_072, thinking: true, efforts: ['low', 'high', 'max'] },
  { id: 'ernie-5.1', name: 'ERNIE 5.1', contextWindow: 131_072, maxTokens: 65_536 },
  // MiniMax
  { id: 'minimax-m4', name: 'MiniMax-M4', contextWindow: 1_000_000, maxTokens: 262_144 },
  // Qwen (256k context, 80k thinking)
  { id: 'qwen3.5-397b-a17b', name: 'Qwen3.5-397B-A17B', contextWindow: 262_144, maxTokens: 65_536, thinking: true },
  { id: 'qwen3.5-122b-a10b', name: 'Qwen3.5-122B-A10B', contextWindow: 262_144, maxTokens: 65_536, thinking: true },
  { id: 'qwen3.5-27b', name: 'Qwen3.5-27B', contextWindow: 262_144, maxTokens: 65_536, thinking: true },
  { id: 'qwen3.5-35b-a3b', name: 'Qwen3.5-35B-A3B', contextWindow: 262_144, maxTokens: 65_536, thinking: true },
  // GLM
  { id: 'glm-5.4', name: 'GLM-5.4', contextWindow: 1_000_000, maxTokens: 131_072, thinking: true },
  { id: 'glm-5.3-flash', name: 'GLM-5.3 Flash', contextWindow: 1_000_000, maxTokens: 131_072, thinking: true },
  { id: 'glm-5.3', name: 'GLM-5.3', contextWindow: 1_000_000, maxTokens: 131_072, thinking: true },
  // Kimi
  { id: 'kimi-k2.6', name: 'Kimi-K2.6', contextWindow: 262_144, maxTokens: 262_144, thinking: true },
  // Vision
  { id: 'internvl3-38b', name: 'InternVL3-38B', contextWindow: 32_768, maxTokens: 8_192, vision: true },
]

/** @type {ReadonlyMap<string, typeof CATALOG[number]>} */
export const CATALOG_BY_ID = new Map(CATALOG.map(entry => [entry.id, entry]))

/** Models offered in a fresh configuration; everything else stays one click away. */
export const DEFAULT_MODELS = [
  'deepseek-v4.1-flash-1214',
  'deepseek-v4.1-flash-1017',
  'deepseek-v4.1-flash',
  'deepseek-v4-pro',
  'deepseek-v4-pro-0813',
  'glm-5.4',
  'glm-5.3',
  'glm-5.3-flash',
  'qwen3.5-27b',
  'qwen3.5-397b-a17b',
  'kimi-k2.6',
  'minimax-m4',
]

/** Model id accepted by `resolveModel`, with a friendly name when the catalog knows it. */
export function describeModel(id) {
  const known = CATALOG_BY_ID.get(id)
  return {
    id,
    name: known?.name ?? id,
    contextWindow: known?.contextWindow,
    maxTokens: known?.maxTokens,
    vision: known?.vision === true,
    thinking: known?.thinking === true,
    efforts: known?.efforts,
  }
}

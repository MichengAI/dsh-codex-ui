import type { Context } from '@deepseek-ai/cordis'
import { CODEX_UI_API_ENDPOINTS } from './business-api.ts'
import { detectExternalPredictionPlugin, isSubPluginDisabledOnDisk as checkDisabledOnDisk } from './profile-resolver.ts'
import { apply as applyPredictions } from './composer-prediction.ts'
import { collectModelCatalog } from './composer-models.ts'

export const name = 'codex-ui-composer'
export const inject = ['webServer', 'llm']

export function isSubPluginDisabledOnDisk(id: string, homeDir?: string, ctx?: Context): boolean {
  return checkDisabledOnDisk(id, homeDir, ctx)
}

export type ComposerPluginConfig = {
  /**
   * 是否允许智能输入预测（ghost 行内建议）。
   *
   * 这是**站点级**开关：置为 `false` 后，Host 不注册预测引擎，客户端状态端点回报
   * `prediction: false`，设置页的用户开关随之置灰。用户级开关（客户端 localStorage）
   * 只能在此为 `true` 时才生效——与主题子插件的 fail-closed 语义一致。
   *
   * 默认为 `true`；但当同 Profile 已安装且未停用外部插件 `dsh-composer-predictions` 时，
   * 除非在此显式传入 `prediction: true` 强制开启，否则会自动避让停用内置预测引擎。
   *
   * @default true
   */
  prediction?: boolean
  /** 固定预测调用的 LLM provider（例如 deepseek） */
  provider?: string
  /** 固定预测调用的 LLM model（例如 deepseek-chat） */
  model?: string
  /** 预测调用的 reasoning effort（off | low | high | max） */
  reasoningEffort?: string
  /** 预测生成的最大 token 数（16 ~ 4096，默认 1024） */
  maxOutputTokens?: number
  /** 单次预测超时时间毫秒数（1000 ~ 120000，默认 20000） */
  timeoutMs?: number
  /** 纳入上下文的最大历史消息条数（2 ~ 40，默认 10） */
  maxMessages?: number
  /** 纳入上下文的最大字符数（500 ~ 40000，默认 8000） */
  maxChars?: number
  /** 返回的最大候选数（1 ~ 5，默认 3） */
  maxSuggestions?: number
  /** 提取的工具活动摘要条数（0 ~ 20，默认 6） */
  maxToolNotes?: number
}

export type PredictionDecision = {
  allowed: boolean
  conflictWith?: string
}

/**
 * 判定站点级是否允许启用内置输入预测：
 * - 显式配置 `prediction: false` 时直接关闭；
 * - 显式配置 `prediction: true` 时允许覆盖并开启；
 * - 未显式配置时，若同 Profile 已启用 `dsh-composer-predictions` 则自动避让关闭，避免双插件同槽竞态与重复 token 消耗。
 */
export function resolvePredictionDecision(config: ComposerPluginConfig | undefined, ctx?: Context): PredictionDecision {
  if (config !== null && typeof config === 'object') {
    if (config.prediction === false) return { allowed: false }
    if (config.prediction === true) return { allowed: true }
  }
  const conflictWith = detectExternalPredictionPlugin(undefined, ctx)
  if (conflictWith !== undefined) return { allowed: false, conflictWith }
  return { allowed: true }
}

/** 严格读取配置并结合外部预测冲突状态判定是否允许内置预测。 */
export function resolvePredictionAllowed(config: ComposerPluginConfig | undefined, ctx?: Context): boolean {
  return resolvePredictionDecision(config, ctx).allowed
}

/**
 * Composer 输入框增强子组件 (Host 侧)
 * 1. 暴露 /api/michengai/dsh-codex-ui/composer (启停状态 + 预测开关状态)
 * 2. 暴露 /composer/prediction 与 /composer/prediction/stream (流式预测)
 */
export function apply(ctx: Context, config?: ComposerPluginConfig): void {
  const statusEndpoint = CODEX_UI_API_ENDPOINTS.composer

  let disposeEngine: (() => void) | undefined
  const reconcilePredictionEngine = () => {
    const disabled = isSubPluginDisabledOnDisk('codex-ui-composer', undefined, ctx)
    let decision = resolvePredictionDecision(config, ctx)
    const shouldRun = !disabled && decision.allowed

    if (shouldRun && !disposeEngine) {
      try {
        disposeEngine = applyPredictions(ctx, config)
      } catch (error) {
        disposeEngine = undefined
        decision = { allowed: false, ...(decision.conflictWith !== undefined ? { conflictWith: decision.conflictWith } : {}) }
        ctx.logger?.warn?.('[Codex UI] 动态注册预测引擎失败，已降级关闭预测：%s', error instanceof Error ? error.message : String(error))
      }
    } else if (!shouldRun && disposeEngine) {
      const dispose = disposeEngine
      disposeEngine = undefined
      try {
        dispose()
      } catch (error) {
        ctx.logger?.warn?.('[Codex UI] 注销预测引擎异常：%s', error instanceof Error ? error.message : String(error))
      }
    }

    return { disabled, decision }
  }

  // 1. 注册标准预测引擎（对齐成熟参考插件）；站点级关闭或检测到外部预测插件避让时完全不注册，也就不可能产生模型调用
  ctx.effect(() => {
    reconcilePredictionEngine()
    return () => {
      const dispose = disposeEngine
      disposeEngine = undefined
      dispose?.()
    }
  }, 'michengai-codex-ui: composer predictions engine')

  // 2. 状态端点
  ctx.effect(() => {
    const webServer = (ctx as any).webServer ?? (ctx as any).get?.('webServer')
    if (!webServer || typeof webServer.register !== 'function') return () => {}

    const disposeStatus = webServer.register({
      kind: 'exact',
      path: statusEndpoint,
      auth: 'anonymous',
      handler: (_request: any, response: any) => {
        const { disabled, decision } = reconcilePredictionEngine()
        response.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        response.end(JSON.stringify({
          enabled: !disabled,
          prediction: decision.allowed,
          ...(decision.conflictWith !== undefined ? { conflictWith: decision.conflictWith } : {}),
        }))
      },
    })

    const disposeModels = webServer.register({
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.composerModels,
      auth: 'anonymous',
      handler: async (_request: any, response: any) => {
        try {
          const providers = await collectModelCatalog(ctx)
          response.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          response.end(JSON.stringify({ ok: true, providers }))
        } catch (error) {
          response.writeHead(500, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          response.end(JSON.stringify({ ok: false, error: String(error) }))
        }
      },
    })

    return () => {
      disposeStatus?.()
      disposeModels?.()
    }
  }, 'michengai-codex-ui: composer state')
}

import type { Context } from '@deepseek-ai/cordis'
import { CODEX_UI_API_ENDPOINTS } from './business-api.ts'
import { authenticateBusinessRequest, captureScopedConnection } from './host-services.ts'
import { isSubPluginDisabledOnDisk as checkDisabledOnDisk } from './profile-resolver.ts'
import { createDesktopMenuHandler, type RouteRequest, type RouteResponse } from './desktop-menu-route.ts'

export const name = 'codex-ui-desktop-menu'
export const inject = ['webServer']

/** 子组件自身在 profile 配置里的 id。 */
const SUB_PLUGIN_ID = 'codex-ui-desktop-menu'

/**
 * 检查 profile 的 cordis.patch.yml 中是否显式配置了 disabled: true。
 */
export function isSubPluginDisabledOnDisk(id: string, homeDir?: string, ctx?: Context): boolean {
  return checkDisabledOnDisk(id, homeDir, ctx)
}

/**
 * 桌面端标题栏窗口菜单子组件 (Host 侧)
 *
 * 通过 webServer 暴露 /api/michengai/dsh-codex-ui/desktop-menu：
 * - 无 action：返回子插件启用状态（客户端据此决定是否注入菜单）
 * - ?action=status：宿主认证后返回重启能力探测、一次性令牌与当前重启阶段（不返回 appPath）
 * - ?action=restart：宿主认证并校验一次性令牌后排程重启，成功后立即轮换令牌
 *
 * 路由声明为 anonymous 以对齐其他业务 REST，实际鉴权统一委托给 authenticateBusinessRequest。
 * 停用此子组件或端点返回 disabled 时，客户端不注入任何菜单。
 */
export function apply(ctx: Context): void {
  const endpoint = CODEX_UI_API_ENDPOINTS.desktopMenu
  const scopedConnection = captureScopedConnection(ctx)
  const handler = createDesktopMenuHandler({
    isDisabled: () => isSubPluginDisabledOnDisk(SUB_PLUGIN_ID, undefined, ctx),
    authenticate: (request, response, peer) =>
      authenticateBusinessRequest(ctx, request, response, undefined, peer, scopedConnection()),
    onError: (error) => { ctx.logger?.warn?.('Codex UI 桌面重启失败：%s', error.message) },
  })

  ctx.effect(() => {
    const webServer = ctx.get('webServer') as {
      register: (options: {
        kind: 'exact' | 'prefix'
        path: string
        auth?: 'anonymous' | 'required' | 'deny'
        handler: (req: RouteRequest, res: RouteResponse, peer?: unknown) => void | Promise<void>
      }) => (() => void) | undefined
    } | undefined
    if (!webServer || typeof webServer.register !== 'function') return () => {}
    const dispose = webServer.register({
      // 用 prefix 而非 exact：同一个端点要同时吃 `?action=status` 与 `?action=restart`
      kind: 'prefix',
      path: endpoint,
      auth: 'anonymous',
      handler,
    })
    return () => {
      dispose?.()
    }
  }, 'michengai-codex-ui: desktop menu state')
}

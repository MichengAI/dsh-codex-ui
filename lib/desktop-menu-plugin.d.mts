import { Context } from "@deepseek-ai/cordis";
//#region src/desktop-menu-plugin.d.ts
declare const name = "codex-ui-desktop-menu";
declare const inject: string[];
/**
 * 检查 profile 的 cordis.patch.yml 中是否显式配置了 disabled: true。
 */
declare function isSubPluginDisabledOnDisk(id: string, homeDir?: string, ctx?: Context): boolean;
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
declare function apply(ctx: Context): void;
//#endregion
export { apply, inject, isSubPluginDisabledOnDisk, name };
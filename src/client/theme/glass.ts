/**
 * 玻璃质感（Glassmorphism）与云母模式（Mica）生命周期管理
 * 复用 DSH 官方验证的完整 CSS 规则与 Seam Stamper 打桩机制。
 */
import { GLASS_CSS_TEXT } from './glass-css.gen.ts'
import { startGlassSeamStamper } from './glass-seams.ts'
import { startGlassHeaderWidthTracker } from './header-width.ts'

export type GlassMode = 'mica' | 'compat'
export type GlassPreset = 'clear' | 'standard' | 'frosted'

export interface GlassPresetSpec {
  id: GlassPreset
  blur: number
  frost: number
}

export const GLASS_PRESETS: Record<GlassPreset, GlassPresetSpec> = {
  clear: { id: 'clear', blur: 0, frost: 8 },
  standard: { id: 'standard', blur: 14, frost: 25 },
  frosted: { id: 'frosted', blur: 20, frost: 45 },
}

export const GLASS_ATTRIBUTE = 'data-dsh-glass'
export const GLASS_FLOAT_ATTRIBUTE = 'data-dsh-glass-float'
export const GLASS_COMPAT_ATTRIBUTE = 'data-dsh-glass-compat'

const STYLE_TAG_ID = 'dsh-codex-ui-glass-style'

// 上游压缩样式仍作为基线保存；仅将输入卡片的玻璃面迁移到自有节点。
//
// 下面几条 replaceAll 是「字符串替换」，目标串按子串命中，三条 header 替换缺一不可：
//   ① `[data-phase=active] header`：只影响「层级 + 定位」那条短规则；
//   ② `[data-phase] header:not([class*=headerBlank])`：主卡片规则，同时因字符串重叠顺带命中它的
//      `:after` 兄弟规则。这一条不是可有可无：dsh-context 用 `.lc-pulse-header::after` 画 2px 渐变底线，
//      漏掉 `:after` 就会把那根线 display:none 掉（verify-glass-material 里有计算样式断言锁这条）；
//   ③ `[data-dsh-glass-frame][data-sidebar-collapsed] [data-phase] header…`：折叠侧栏变体。
//      它的 `[data-phase]` 前面多了 `[data-dsh-glass-frame][data-sidebar-collapsed] ` 一段前缀，
//      ② 的完整目标串在它里面并不连续，覆盖不到 —— 实测删掉这条会让折叠态的顶栏规则留在未排除状态。
//
// 另外：上游基线 glass-css.gen.ts 一旦改版（空格、引号、前缀任一变化）替换会静默落空，
// 字符串哨兵还可能被追加样式里的同形规则误满足，因此由用例「样式隔离不退化（Issue #113）」
// 对注入结果做结构不变量断言：整份样式里每条 header / bubble 规则都必须带排除条件，缺一条即红。
const GLASS_COMPOSER_CSS = GLASS_CSS_TEXT
  // 高亮伪元素会继承 body 的选中色，无需让长会话里的每个后代都匹配这条规则（Issue #121）。
  .replaceAll('[data-dsh-glass] ::selection{', 'html[data-dsh-glass] > body::selection{')
  // macOS Desktop 宿主在 html[data-platform=darwin] body 声明了 background: transparent（特异度 0,1,2），
  // 会压过上游的 [data-dsh-glass] body（0,1,1），使云母浮动模式透明掉 centerCol 后主区域透出系统灰底（Issue #128）。
  // 为云母浮动模式补充 html[data-dsh-glass][data-dsh-glass-float] > body（0,2,2）稳定压过宿主透明规则，
  // 同时保留原 [data-dsh-glass] body（0,1,1），让 macOS compat 模式维持原生侧栏 vibrancy 透视（centerCol 仍由宿主铺底）。
  .replaceAll(
    '[data-dsh-glass] body,[data-dsh-glass] [data-dsh-glass-ground-sample]{',
    'html[data-dsh-glass][data-dsh-glass-float] > body,[data-dsh-glass] body,[data-dsh-glass] [data-dsh-glass-ground-sample]{',
  )
  .replaceAll('[data-dsh-glass-float] [data-composer-card]:before', '[data-dsh-glass-float] [data-composer-card] > [data-dcu-glass-composer-surface]')
  .replaceAll('[data-dsh-glass-compat] [data-composer-card]:before', '[data-dsh-glass-compat] [data-composer-card] > [data-dcu-glass-composer-surface]')
  .replaceAll(
    '[data-dsh-glass-float] [data-phase=active] header',
    '[data-dsh-glass-float] [data-phase=active] header:not(.lc-pulse-header):not([class*="lc-"])',
  )
  .replaceAll(
    '[data-dsh-glass-float] [data-phase] header:not([class*=headerBlank])',
    '[data-dsh-glass-float] [data-phase] header:not([class*=headerBlank]):not(.lc-pulse-header):not([class*="lc-"])',
  )
  .replaceAll(
    '[data-dsh-glass-frame][data-sidebar-collapsed] [data-phase] header:not([class*=headerBlank])',
    '[data-dsh-glass-frame][data-sidebar-collapsed] [data-phase] header:not([class*=headerBlank]):not(.lc-pulse-header):not([class*="lc-"])',
  )
  .replaceAll(
    '[data-dsh-glass-float] [data-conversation-scroll] [class*=bubble]',
    '[data-dsh-glass-float] [data-conversation-scroll] [class*=bubble]:not([role=tooltip]):not([class*=tooltip])',
  )

/** 玻璃层追加样式（拼在生成 CSS 之后，同特异性下后者胜出）；导出以便契约测试断言 */
export const GLASS_EXTRA_CSS = `
/* 插件页顶栏色差彻底消除：静止与滚动吸顶均保持底板透明，与全局背景底色与渐变自然融为一体；吸顶时呈现纯净磨砂与细线悬浮效果 */
[data-dsh-glass] [data-plugin-bar]:before,
[data-dsh-glass] [class*="pageBar"]:before {
  background: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  transition: background 0.15s ease !important;
}

[data-dsh-glass] [data-plugin-bar][data-scrolled]:before,
[data-dsh-glass] [data-plugin-bar][data-compact]:before,
[data-dsh-glass] [class*="pageBar"][data-scrolled]:before,
[data-dsh-glass] [class*="pageBar"][data-compact]:before {
  background: transparent !important;
  backdrop-filter: blur(24px) !important;
  -webkit-backdrop-filter: blur(24px) !important;
}

[data-dsh-glass] [data-plugin-bar][data-compact]:after,
[data-dsh-glass] [class*="pageBar"][data-compact]:after,
[data-dsh-glass] [data-plugin-bar][data-scrolled]:after,
[data-dsh-glass] [class*="pageBar"][data-scrolled]:after {
  content: "" !important;
  position: absolute !important;
  inset-inline: 0 !important;
  bottom: 0 !important;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(255, 255, 255, 0.08)) !important;
  pointer-events: none !important;
}

/* 轨迹视图保持 100% 满宽排版，严禁被云母浮动模式缩减为居中窄列与圆角卡片 */
[data-dsh-glass-float] [data-dsh-glass-trajectory],
[data-dsh-glass] [data-dsh-glass-trajectory],
[data-dsh-glass] [data-conversation-composer-overlay] {
  width: 100% !important;
  max-width: none !important;
  height: 100% !important;
  margin: 0 !important;
  border: none !important;
  box-shadow: none !important;
  border-radius: 0 !important;
}

/* 云母浮动顶栏：浮动排版把滚动内容上提 95px，让它从顶栏下方穿过。
   ⚠ 绝对禁止在滚动容器 [data-conversation-scroll] 上使用 mask-image / clip-path 做顶部淡出：
   Chromium 会让被遮罩的元素成为 backdrop root，导致其内部所有 backdrop-filter（输入卡片、
   底部 dock 磨砂幕布）全部失效 —— 实测在真实宿主里把它设成 blur(24px) 后画面几乎没有任何
   变化（拉普拉斯方差仅降 17%），去掉 mask 后同一处方差降 86%，云母输入框恢复正常磨砂。
   这正是「还是透」的真因：兜底模糊一直在，只是被 mask 变成惰性。
   因此顶部遮挡改为与对标插件一致的做法：不给滚动容器加遮罩，只把顶栏自己的磨砂设为下限值，
   让从顶栏背后穿过的正文被磨砂化开。 */
[data-dsh-glass-float] [data-phase] header:not([class*="headerBlank"]):not(.lc-pulse-header):not([class*="lc-"]) {
  backdrop-filter: blur(max(var(--dsh-glass-blur, 12px), 12px)) !important;
  -webkit-backdrop-filter: blur(max(var(--dsh-glass-blur, 12px), 12px)) !important;
}

/* 宿主面板不知道浮动滚动区 padding-top:107px；仅在加了该内边距的滚动容器内补扣，避免底部操作伸进 composerSeat 或误伤独立容器内的面板。 */
[data-dsh-glass-float] [data-phase=active] [data-conversation-scroll] [data-session-panel] {
  max-height: calc(var(--dsh-conversation-viewport-height, 100dvh) - var(--dsh-composer-height, 152px) - 131px);
}

/* 浮动顶栏宽度跟随正文：新宿主（0.2.3 起）把内容宽度注册为不继承、只写在正文节点上，
   顶栏与正文互为兄弟读不到，只能退回按列宽估算的兜底宽度（拖宽输入区时顶栏不变）。
   这里优先读由 header-width 追踪器提升到会话根的绝对宽度，读不到时保持上游兜底不变。
   必须带上 [data-dsh-glass-float] 门控：平铺（compat）模式没有浮动顶栏卡片，这条只改 max-width
   会把宿主原生顶栏夹成内容宽+32 且不居中。折叠侧栏有自己的通栏规则，同样排除。 */
[data-dsh-glass-float] [data-dsh-glass-frame]:not([data-sidebar-collapsed]) [data-phase] header:not([class*="headerBlank"]):not(.lc-pulse-header):not([class*="lc-"]) {
  max-width: min(calc(var(--dcu-chat-content-width, var(--dsh-chat-user-width, clamp(680px, calc(var(--dsh-conversation-column-width, 1500px) * 0.64), 920px))) + 32px), calc(100% - 32px));
}

/* 防御 dsh-context 编队卡片样式污染（Issue #113）：
   .lc-pulse-header 属于编队内容流内部卡片，严禁继承宿主会话顶栏的浮动排版
   （100% 宽 + 居中最大宽 + 卡片描边 + 20px 圆角 + z-index:8 的高层级定位）。
   这里只把浮动顶栏注入的「定位与尺寸」回正为卡片自己的流式布局，让它在向上滚动时
   从真正的宿主顶栏下方平滑穿过；圆角、背景、边框、阴影等第三方视觉属性一律不碰。
   实测依据（dsh-context 已装产物）：该插件内部只有这一个 <header>（class=lc-pulse-header），
   顶栏规则原本会同时套上 width:100% / 居中 max-width / 卡片描边 / 20px 圆角 / z-index:8；
   它还用自己的 ::after 画一条 2px 渐变底线，所以「header:after{display:none}」那条兄弟规则
   也必须一起排除（当前靠目标串子串重叠顺带命中，用例已锁死，别改成更精确的写法）。
   注 1：lc- 是 dsh-context 插件的类名前缀契约；第三条选择器用子串匹配覆盖
        「外层包了一层 lc- 卡片、header 在里面」的嵌套形状。当前 dsh-context 只有上面那一个
        header，所以它今天与第一条选择器命中同一个节点，属于结构变化时的兜底；
        代价是它也会命中任何 lc- 容器内的 header，改动前先与 dsh-context 的实际 DOM 对一遍。
   注 2：此重置仅限定在云母浮动模式（[data-dsh-glass-float]），平铺（compat）模式下
        不存在这些顶栏规则，绝不越界。 */
[data-dsh-glass-float] header.lc-pulse-header,
[data-dsh-glass-float] header[class*="lc-pulse-"],
[data-dsh-glass-float] [class*="lc-"] header {
  position: relative !important;
  z-index: 1 !important;
  width: auto !important;
  max-width: none !important;
  margin: 0 !important;
}

/* 防御会话操作栏 Tooltip 气泡样式污染（Issue #113）：
   对话下方功能控件（复制、分支等）的 Tooltip 气泡挂载在会话滚动流内部，
   严禁被 [class*=bubble] 污染为亮色透明背景导致的白底白字；
   严格维持宿主规范的深色底板、纯白文字与统一 8px 圆角（对齐基线预设，仅限浮动模式）。 */
[data-dsh-glass-float] [role="tooltip"],
[data-dsh-glass-float] [class*="bubble"][role="tooltip"] {
  background: var(--dsw-alias-tooltip-bg, #1e1e24) !important;
  color: var(--dsw-alias-tooltip-label, #ffffff) !important;
  border: none !important;
  border-radius: var(--dsw-radius-md, 8px) !important;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25) !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
[data-dsh-glass-float] [role="tooltip"] * {
  color: inherit !important;
}

/* 对齐平铺风格（Compat）防漏字规范：将云母输入框卡片底色提升为高遮蔽度的 card-raised，
   并锁定至少 12px 高斯磨砂，将底层滚动的历史文字彻底化开为淡淡的柔和色块，杜绝锐利笔画穿透叠字 */
[data-dsh-glass-float] [data-composer-card] > [data-dcu-glass-composer-surface] {
  background: var(--dsh-glass-card-raised) !important;
  backdrop-filter: blur(max(var(--dsh-glass-blur, 12px), 12px)) !important;
  -webkit-backdrop-filter: blur(max(var(--dsh-glass-blur, 12px), 12px)) !important;
}

/* 平铺（compat）模式的卡片材质由上游固定为 12px，这里不再覆盖，避免浓厚预设把 compat 也带成 20px */

/* dock 磨砂幕布同样只给云母浮动模式加 12px 下限：compat 的 blur 完全交给上游，
   否则 clear 预设（blur:0）会被这条下限悄悄抬到 12px，与「平铺保持原版材质」的约定冲突 */
[data-dsh-glass-float] [data-dsh-glass-inputbar] > [class*="dock"]::before,
[data-dsh-glass-float] [data-dsh-glass-inputbar] > [data-composer-dock]::before {
  backdrop-filter: blur(max(var(--dsh-glass-blur, 12px), 12px)) !important;
  -webkit-backdrop-filter: blur(max(var(--dsh-glass-blur, 12px), 12px)) !important;
}

/* 斜杠指令/快捷指令候选面板（[data-trigger-menu] / Issue #72）：
   该菜单悬浮在输入卡片上方、直接压在滚动消息正文与代码块上。
   通用菜单 raised 填充（约 45%~58%）在密集文字流上无法有效阻断文字穿透（幽灵字叠字）。
   对齐参考插件模型菜单加浓规范，将表面材质提浓至 layer-2 @ 88% 并强化磨砂与边缘描边，同时同步渐隐阴影。 */
[data-trigger-menu] {
  --dsw-menu-surface-fill: color-mix(in srgb, var(--dsw-alias-bg-layer-2, #1e1e2e) 88%, transparent) !important;
  --dsw-specific-menu: color-mix(in srgb, var(--dsw-alias-bg-layer-2, #1e1e2e) 88%, transparent) !important;
  --dsw-menu-backdrop-filter: blur(24px) saturate(140%) !important;
}
[data-dsh-glass] [data-trigger-menu] {
  outline: 1px solid var(--dsh-glass-rim-soft, rgba(255, 255, 255, 0.12));
  outline-offset: -1px;
}

/* 浅色模式设置卡片与背景防御（Issue #102）：
   防止 --dsw-alias-bg-layer-2 或 --dsw-alias-settings-card-fill 被暗色规则或异常标记污染为深灰（#808081） */
[data-dsh-glass] body:not([data-ds-dark-theme]) [data-dsh-glass-settings],
[data-dsh-glass] body:not([data-ds-dark-theme])[data-dsh-glass-settings] {
  --dsw-alias-bg-layer-2: color-mix(in srgb, var(--dsw-static-neutral-bluish-00) var(--dsh-glass-settings-raised), transparent) !important;
  --dsw-alias-settings-card-fill: var(--dsw-alias-bg-layer-2, #ffffff) !important;
}
`

let styleTag: HTMLStyleElement | null = null
let seamDisposer: (() => void) | undefined
let headerWidthDisposer: (() => void) | undefined

/**
 * 应用玻璃质感、排版模式与材质预设
 */
export function applyGlassSettings(options: {
  enabled: boolean
  mode?: GlassMode
  preset?: GlassPreset
  glow?: boolean
}): void {
  if (typeof document === 'undefined') return

  const { enabled, mode = 'mica', preset = 'standard', glow = false } = options
  const root = document.documentElement

  if (!enabled) {
    disposeGlassMode()
    return
  }

  // 1. 确保注入完整编译过的 CSS 规则
  if (!styleTag) {
    styleTag = document.getElementById(STYLE_TAG_ID) as HTMLStyleElement | null
    if (!styleTag) {
      styleTag = document.createElement('style')
      styleTag.id = STYLE_TAG_ID
      styleTag.textContent = GLASS_COMPOSER_CSS + GLASS_EXTRA_CSS
    }
  }
  if (!styleTag.isConnected) {
    document.head.appendChild(styleTag)
  }

  // 2. 挂载主玻璃标记
  root.setAttribute(GLASS_ATTRIBUTE, '')

  // 3. 挂载排版模式标记（mica 为浮动卡片，compat 为原版排版兼容）
  const isCompat = mode === 'compat'
  root.toggleAttribute(GLASS_FLOAT_ATTRIBUTE, !isCompat)
  root.toggleAttribute(GLASS_COMPAT_ATTRIBUTE, isCompat)

  // 4. 计算并注入预设参数到 <html> 与 <body>
  const spec = GLASS_PRESETS[preset] ?? GLASS_PRESETS.standard
  const knobs: Record<string, string> = {
    '--dsh-glass-blur': `${spec.blur}px`,
    '--dsh-glass-frost': String(Math.min(spec.frost / 50, 1.4)),
    '--dsh-glass-brightness-black': '0',
    '--dsh-glass-brightness-white': '0',
    '--dsh-glass-glow': glow ? '1' : '0',
  }

  for (const [prop, val] of Object.entries(knobs)) {
    root.style.setProperty(prop, val)
  }
  if (document.body) {
    for (const [prop, val] of Object.entries(knobs)) {
      document.body.style.setProperty(prop, val)
    }
  }

  // 5. 启动或维持宿主 DOM 打桩器
  if (!seamDisposer) {
    seamDisposer = startGlassSeamStamper()
  }
  // 5.1 浮动顶栏宽度跟随：新宿主只把内容宽度发布到正文节点（且不继承），顶栏读不到，需要提升到会话根。
  if (!headerWidthDisposer) {
    headerWidthDisposer = startGlassHeaderWidthTracker()
  }

  // 6. 顶部渐隐条：宿主基线里已有 [data-dsh-glass-fade] 的样式（13px、blur 5px、
  //    上实下虚的 mask），但上游的 DOM 创建点不在我们这份构建里。云母浮动模式下滚动内容
  //    被上提 95px，顶栏上方 12px 留白与 20px 圆角切角都没有遮挡，正文会从这两处锐利露出；
  //    这条固定 13px 的渐隐条正好盖住留白带。它自身用 backdrop-filter 而非给滚动容器加 mask，
  //    不会把输入卡片/dock 的磨砂打死（滚动容器 mask 的坑见下方注释）。
  ensureGlassFade(!isCompat)
}

const FADE_ATTRIBUTE = 'data-dsh-glass-fade'

/** 云母模式挂载顶部渐隐条；平铺模式或关闭玻璃时移除 */
function ensureGlassFade(enabled: boolean): void {
  if (typeof document === 'undefined') return
  const existing = document.querySelector<HTMLElement>(`[${FADE_ATTRIBUTE}="top"]`)
  if (!enabled) {
    existing?.remove()
    return
  }
  if (existing !== null) return
  const body = document.body
  if (body === null) return
  const fade = document.createElement('div')
  fade.setAttribute(FADE_ATTRIBUTE, 'top')
  fade.setAttribute('aria-hidden', 'true')
  body.appendChild(fade)
}

/** 兼容旧接口 */
export function applyGlassMode(enabled: boolean, preset: GlassPreset = 'standard'): void {
  applyGlassSettings({ enabled, mode: 'mica', preset })
}

/**
 * 彻底释放玻璃质感、清理 DOM 属性与样式标签
 */
export function disposeGlassMode(): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.removeAttribute(GLASS_ATTRIBUTE)
  root.removeAttribute(GLASS_FLOAT_ATTRIBUTE)
  root.removeAttribute(GLASS_COMPAT_ATTRIBUTE)
  ensureGlassFade(false)

  const knobs = [
    '--dsh-glass-blur',
    '--dsh-glass-frost',
    '--dsh-glass-brightness-black',
    '--dsh-glass-brightness-white',
    '--dsh-glass-glow',
  ]
  for (const prop of knobs) {
    root.style.removeProperty(prop)
  }
  if (document.body) {
    for (const prop of knobs) {
      document.body.style.removeProperty(prop)
    }
  }

  if (seamDisposer) {
    seamDisposer()
    seamDisposer = undefined
  }
  if (headerWidthDisposer) {
    headerWidthDisposer()
    headerWidthDisposer = undefined
  }

  if (styleTag && styleTag.parentNode) {
    styleTag.remove()
    styleTag = null
  }
}

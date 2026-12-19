/**
 * 工作区分区（Codex 式）在宿主导航树上的落地层。
 *
 * 分工：
 * - **模型**（`./model.ts`）决定归属与顺序，纯函数、可单测；
 * - **本层**只做三件宿主侧的事：把分区标题插进原生列表、把归属翻译成宿主顺序（`workspaces.insertBefore`）、
 *   在项目行的 `···` 菜单里追加「分区 ›」入口。
 *
 * 不变量：永不移动、替换或删除宿主自己的行节点；标题只作为兄弟节点插在分组块之间，
 * 宿主重渲染后按需重新归位（位置一致时零写入）。
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { createElement } from 'react'
import { mountReactTree, unmountReactTree } from '../../react-mount.ts'
import {
  DEFAULT_SECTION_ID,
  PINNED_SECTION_ID,
  assignWorkspace,
  canMoveSectionDown,
  canMoveSectionUp,
  createSection,
  createSectionsState,
  deleteSection,
  flattenSections,
  isBuiltinSection,
  moveSectionDown,
  moveSectionUp,
  normalizeSections,
  parseSections,
  reconcileHostOrder,
  renameSection,
  sectionOf,
  serializeSections,
  type SectionsState,
} from './model.ts'
import { SectionLayoutMotion } from './motion.ts'
import { planWorkspaceMoves } from './order.ts'
import { SectionsLoadError, flushSectionsSave, loadSectionsDocument, scheduleSectionsSave } from './store.ts'

/** 分区标题行的标记属性，样式与测试都靠它定位。 */
export const SECTION_HEADER_ATTR = 'data-dcu-ws-section'

/** 顶部工作区横栏注入的新建分区操作标识。 */
export const CREATE_SECTION_ACTION = 'create-section'

/** 追加在项目行菜单里的入口标记。 */
export const MENU_ITEM_ATTR = 'data-dcu-ws-section-item'

/** 宿主工作区快照里我们需要的最小形状。 */
interface WorkspaceSnapshotLike {
  items: readonly { workspaceId: string }[]
}

/** 宿主 `ctx.workspaces` 的最小可用面。 */
interface WorkspacesLike {
  list: {
    getSnapshot: () => WorkspaceSnapshotLike
    subscribe: (listener: () => void) => () => void
  }
  insertBefore: (workspaceId: string, beforeWorkspaceId?: string) => Promise<unknown>
}

/** 宿主列表里每个工作区分组块的定位信息。 */
interface ProjectBlock {
  workspaceId: string
  /** 分组块节点；标题要插在它前面。 */
  block: HTMLElement
}

const HEADER_CLASS = 'dcu-ws-section'
const STYLE_ID = 'michengai-codex-ui-sections-styles'

/** 各分区的折叠状态（与本文件的分区数据分键存放）。 */
const COLLAPSED_STORAGE_KEY = 'michengai.codex-ui.workspace-sections-collapsed.v1'

/**
 * 分区标题、菜单与拖拽指示线的样式。
 * 只吃宿主主题变量，随明暗与主题切换自动跟随；宿主变量缺失时回退中性色。
 */
const SECTIONS_CSS = `
.dcu-ws-section{display:flex;align-items:center;gap:4px;height:30px;margin:8px 2px 2px;padding:0 4px 0 var(--dcu-section-lead,6px);font-size:12px;font-weight:500;letter-spacing:.2px;color:var(--dsw-alias-label-tertiary,rgba(127,127,127,.95));-webkit-app-region:no-drag;cursor:pointer;border-radius:6px;transition:background 150ms ease,color 150ms ease}
.dcu-ws-section:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.10));color:var(--dsw-alias-label-secondary,var(--dsw-alias-label-primary,inherit))}
.dcu-ws-section-label{flex:0 0 auto;max-width:70%;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 展开/收起箭头：16×20 的 slot，里面是细线 Chevron，展开旋转 90°。 */
.dcu-ws-section-chevron{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:20px;color:var(--dsw-alias-label-caption,var(--dsw-alias-label-tertiary,#888));transition:color 150ms ease}
.dcu-ws-section:hover .dcu-ws-section-chevron{color:var(--dsw-alias-label-secondary,var(--dsw-alias-label-primary,inherit))}
.dcu-ws-section-chevron svg{display:block;transition:transform .15s var(--ds-ease-in-out,cubic-bezier(.2,0,0,1))}
.dcu-ws-section[data-open='true'] .dcu-ws-section-chevron svg{transform:rotate(90deg)}
.dcu-ws-section-grow{flex:1 1 auto}
.dcu-ws-section-input{flex:1 1 auto;min-width:0;height:22px;padding:0 6px;border-radius:5px;font:inherit;font-size:12.5px;color:var(--dsw-alias-label-primary,inherit);background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.14));border:.5px solid var(--dsw-alias-border-l3,rgba(127,127,127,.4));outline:none}
.dcu-ws-section-editing{margin:4px 2px;padding-left:0}
/* 分区成员不加缩进：项目行以下全是宿主自己的排版（会话行、缩进变量都在里面），
   这里再补 padding 会把整个项目块连同会话一起右移，跟原生不一致。成员标记只用于折叠隐藏。 */
[data-dcu-section-member]{transition:max-height 180ms var(--ds-ease-in-out,cubic-bezier(.2,0,0,1)),opacity 180ms var(--ds-ease-in-out,cubic-bezier(.2,0,0,1))}
[data-dcu-section-hidden='true'],[data-dcu-section-relocating='true']{display:none !important}
/* 与宿主行操作区完全一致：按钮自带 margin:-4px，gap:13px 使视觉净间距为 5px；平时隐藏，悬停/聚焦/菜单打开时显现 */
.dcu-ws-section-actions{display:none;align-items:center;gap:13px;padding-right:6px;flex:none}
@media (hover:hover){.dcu-ws-section:hover .dcu-ws-section-actions{display:inline-flex}}
@media (hover:none){.dcu-ws-section-actions{display:inline-flex}}
.dcu-ws-section:focus-within .dcu-ws-section-actions,.dcu-ws-section[data-menu-open='true'] .dcu-ws-section-actions{display:inline-flex}
.dcu-ws-section-action{width:24px;height:24px;margin:-4px;padding:0;border:0;border-radius:var(--dsw-radius-xs,4px);background:transparent;color:var(--dsw-alias-label-tertiary,inherit);font:inherit;font-size:12px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.dcu-ws-section-action:hover{color:var(--dsw-alias-label-primary,inherit);background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.16))}
[data-sidebar-collapsed='true'] .dcu-ws-section{display:none !important}
/* 滚轮滚动时只让「当前分区」的标题吸顶（判定见 updateStickyHeaders），其余标题留在文档流里，
   否则多行标题会一起钉在顶部叠字。吸顶时把 8px 上外边距换成等量上内边距：标题占位总高不变，
   但贴住上沿后上方不会再留一条能看见滚动内容的空缝。背景吃侧栏填充色并补一层模糊，
   滚过去的会话行不会从标题后面透出来。 */
.dcu-ws-section[data-dcu-sticky='true']{position:sticky;top:0;z-index:3;box-sizing:border-box;margin-top:0;padding-top:8px;height:38px;background:var(--dsw-specific-sidebar-fill,var(--dsw-alias-bg-layer-1,#121214));backdrop-filter:blur(12px)}
/* z-index 取宿主顶级浮层的量级：分区标题 ··· 这条路径把面板挂在 body 上，宿主侧边栏/工作区树自己是
   更大的层级，1000 会让侧边栏的行文字压在面板上（表现为「菜单跑到侧边栏后面」）。
   面板本体由宿主 MenuSurface 原语渲染（表面 + material 磨砂层），这里只补壳外的几何与文字颜色，
   不碰填充与模糊——否则会和宿主的 material 叠加成双层，并把它的模糊打成惰性。 */
.dcu-ws-section-menu{position:fixed;z-index:2147483000;min-width:144px;max-width:360px;overflow:visible;padding:4px;display:flex;flex-direction:column;gap:0;border:none;border-radius:var(--dsw-radius-lg,14px);box-shadow:var(--dsw-elevation-prominent,0 6px 20px rgba(0,0,0,.45));color:var(--dsw-alias-label-primary,#ededed);isolation:isolate}
/* 滚动搬进内层：面板自身必须 overflow:visible，否则下面的 8px 透明桥会被横向裁掉 */
.dcu-ws-section-menu-scroll{display:flex;flex-direction:column;gap:0;min-height:0;flex:1 1 auto;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;max-height:inherit}
/* 父菜单与二级菜单之间有一小段空隙：铺一条透明桥，指针穿过去时不会触发离开事件。 */
.dcu-ws-section-menu[data-flyout='true']::before{content:'';position:absolute;top:0;bottom:0;left:-6px;width:8px}
/* 行样式一律交由宿主类名（克隆行自带），这里不再覆盖 button 的 padding / 圆角 / 字号，
   否则二级菜单的行与一级菜单的行会出现可见差异。 */
.dcu-ws-section[data-dcu-section-fixed='true']{cursor:default}
/* 跨分区拖拽拦截时以 CSS 隐藏宿主落点线，绝不侵入修改宿主 React 的 DOM className；移回合法区自然恢复 */
body[data-dcu-drag-blocked='true'] [class*="workspaceDropBefore"]::before,
body[data-dcu-drag-blocked='true'] [class*="workspaceDropAfter"]::after,
body[data-dcu-drag-blocked='true'] [class*="dropBefore"]::before,
body[data-dcu-drag-blocked='true'] [class*="dropAfter"]::after{display:none !important}
/* 顶部工作区横栏操作区扩展：原生宿主 max-width 为 60px 仅预留两颗按钮；注入新建分区后需放宽到 96px，
   未展开搜索时正常展示 3 颗按钮，当宿主展开搜索（添加 headerActionsHidden）时依然平滑折叠至 0 */
[data-sidebar-workspace-header] [class*="headerActions"]:not([class*="headerActionsHidden"]),
[class*="sectionHeader"] [class*="headerActions"]:not([class*="headerActionsHidden"]) {
  max-width: 96px;
}

`

/** 注入分区样式；已存在时复用（样式与组件生命周期解耦，卸载不摘除）。 */
function injectStyles(): void {
  if (document.getElementById(STYLE_ID) !== null) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = SECTIONS_CSS
  document.head.appendChild(style)
}

/** 内置分区的显示名走本地化；用户改过名则用用户的名字。 */
function localizeBuiltinName(
  sectionId: string,
  storedName: string,
  text: (key: string, fallback: string) => string,
): string {
  // 内置分区一律按 id 取本地化名，不再信任存储里的名字（老数据可能被改过名）。
  if (sectionId === PINNED_SECTION_ID) return text('sections.pinned', '置顶')
  if (sectionId === DEFAULT_SECTION_ID) return text('sections.default', '项目')
  return storedName
}

const MENU_CLASS = 'dcu-ws-section-menu'

/** 从行节点上读出工作区 id：`data-row-key="workspace:<id>"`，未分组桶为空串。 */
function workspaceIdOfRow(row: Element): string | undefined {
  const key = row.getAttribute('data-row-key')
  if (key === null || !key.startsWith('workspace:')) return undefined
  const id = key.slice('workspace:'.length)
  return id === '' ? undefined : id
}

/** 宿主侧栏是否处于收起（56px 导轨 / rail）形态。 */
export function isSidebarCollapsed(): boolean {
  return document.querySelector('[data-sidebar-collapsed="true"]') !== null
}

/**
 * 列表是否属于侧栏的「工作区」区块。
 *
 * 频道、定时等页签下也会出现树形列表，只有同时满足下面条件才算工作区，避免把分区标题塞进别的列表：
 * 同一区域的区块标题带有操作按钮（展开态 2 颗或收起态/无目录流 1 颗）、列表里确有工作区行。
 * 收起形态由 CSS 及 isSidebarCollapsed 守卫隐藏标题和按钮，此处负责结构判定。
 */
export function isWorkspaceRegion(list: HTMLElement): boolean {
  // 不用 class 里带 rail 的元素来排除「侧栏收起」：宿主把整条侧栏的外壳也命名成 shell-rail，
  // 一撞就把真正的工作区树排除了。收起态由 CSS 隐藏标题，这里只管「是不是工作区这一块」。
  if (list.querySelector('[data-row-key^="workspace:"]') === null) return false
  // 区块标题与列表之间还隔着 treeBody，需要向上找几层才能跨到同一个浏览器区块。
  let node: HTMLElement | null = list.parentElement
  for (let level = 0; level < 4 && node !== null; level += 1) {
    const header = node.querySelector<HTMLElement>('[class*="sectionHeader"]')
    if (header !== null) {
      const actions = header.querySelector<HTMLElement>('[class*="headerActions"]')
      if (actions !== null && actions.querySelectorAll('button').length >= 1) return true
    }
    node = node.parentElement
  }
  return false
}

/** 收集原生列表里的项目分组块，按 DOM 顺序。 */
export function collectProjectBlocks(root: ParentNode, list?: HTMLElement): ProjectBlock[] {
  const container = list ?? findWorkspaceList(root)
  if (container === undefined) return []
  const blocks: ProjectBlock[] = []
  for (const row of Array.from(root.querySelectorAll('[data-row-key^="workspace:"]'))) {
    const workspaceId = workspaceIdOfRow(row)
    if (workspaceId === undefined) continue
    const block = blockOf(row, container)
    if (block !== null) blocks.push({ workspaceId, block })
  }
  return blocks
}

/**
 * 找到承载全部项目行的滚动列表。
 *
 * 宿主结构是 `div[role=tree].list > div.groupSection > span > div[data-row-key]`，
 * 直接取 `row.parentElement.parentElement` 只会拿到第一个分组块内部，标题就会全挤在最上面。
 * 这里改成语义判定：从第一行向上找到「同时包含所有行」的祖先。
 */
export function findWorkspaceList(root: ParentNode): HTMLElement | undefined {
  const rows = Array.from(root.querySelectorAll('[data-row-key^="workspace:"]')).filter(
    row => workspaceIdOfRow(row) !== undefined,
  )
  if (rows.length === 0) return undefined
  const first = rows[0]!
  const last = rows[rows.length - 1]!
  // 只有一行时，它的父节点也「包含全部行」，所以不能一碰到就返回：
  // 一路向上找最外层候选，优先取 role=tree 的那一个（宿主的 .list）。
  let node: HTMLElement | null = first.parentElement
  let treeCandidate: HTMLElement | undefined
  let anyCandidate: HTMLElement | undefined
  while (node !== null) {
    if (node.contains(last) && isWorkspaceRegion(node)) {
      if (node.getAttribute('role') === 'tree') treeCandidate = node
      else anyCandidate = node
    }
    node = node.parentElement
  }
  return treeCandidate ?? anyCandidate
}

/** 行所属的分组块：行到列表之间、父节点就是列表的那一层。 */
function blockOf(row: Element, list: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = row instanceof HTMLElement ? row : null
  while (node !== null && node.parentElement !== list) node = node.parentElement
  return node
}

/**
 * 观察并驱动工作区分区。
 *
 * @param ctx - 客户端根 Context。
 * @returns 释放函数；卸载后标题、监听与在途写入全部撤销。
 */
let activeInstance: (() => void) | undefined

/** 宿主 0.2.3-alpha.4+ 在工作区菜单新增「归档所有会话」；日/俄文案含「セッション」「сеанс」，不可误判为会话菜单。 */
const WORKSPACE_ARCHIVE_ALL_SESSIONS_LABELS = new Set([
  '归档所有会话',
  'Archive all sessions',
  'すべてのセッションをアーカイブ',
  'Archivar todas las sesiones',
  'Archiver toutes les sessions',
  'Alle Sitzungen archivieren',
  'Архивировать все сеансы',
  'Arquivar todas as sessões',
])

export function observeWorkspaceSections(
  ctx: ClientContext,
  translate?: (key: string, fallback?: string) => string,
): () => void {
  if (typeof document === 'undefined') return () => {}
  const text = (key: string, fallback: string): string => {
    try {
      const value = translate?.(key, fallback)
      return value === undefined || value === '' ? fallback : value
    } catch {
      return fallback
    }
  }
  injectStyles()

  // 重挂载（HMR / 重复 activate）时旧实例的监听还在同一个标题节点上：
  // 一次点击会被两套 toggle 各处理一次，表现成「展开后立刻收回」。这里先停旧的。
  activeInstance?.()
  let disposed = false
  let state = createSectionsState()
  /** 分区文档是否已从宿主导入；未导入前不渲染标题、不做顺序写入。 */
  let sectionsLoaded = false
  let list: HTMLElement | undefined
  let baselineSet = false
  /** 菜单意图排队；一次写入同时等待服务确认与 DOM 到位，不用计帧猜测。 */
  interface SectionsUpdate {
    next: SectionsState
    workspaceIds?: readonly string[]
    rpcDone: boolean
    suppressMotion?: boolean
    layoutDone?: boolean
    motionDone?: boolean
    motion?: SectionLayoutMotion
  }
  const RELOCATING_ATTR = 'data-dcu-section-relocating'
  // 视觉暂隐的兜底上限：insertWorkspace 自身有 8s 提示 / 20s 超时；若流帧或 RPC 慢于 1.5s，
  // 宁可提前显形再收敛，也绝不让新增工作区在界面上长时间隐身。
  const RELOCATING_TIMEOUT_MS = 1500
  /** 正在等候异步顺序落地的新建工作区 ID，避免延迟流帧造成置顶/相邻分组闪烁或错位。 */
  const relocatingIds = new Set<string>()
  let relocatingCleanupTimer: number | undefined
  /** 记录上一次稳定布局后各分区标题的 offsetTop，用于与宿主 AnimatedRows 同步补间。 */
  const lastHeaderOffsets = new WeakMap<HTMLElement, { parent: Element | null; top: number }>()
  const syncedHostAnimations = new WeakSet<Animation>()
  const activeHeaderSyncAnimations = new WeakMap<HTMLElement, Animation>()

  function clearRelocating(): void {
    relocatingIds.clear()
    if (relocatingCleanupTimer !== undefined) {
      window.clearTimeout(relocatingCleanupTimer)
      relocatingCleanupTimer = undefined
    }
    for (const node of Array.from(document.querySelectorAll<HTMLElement>(`[${RELOCATING_ATTR}]`))) {
      node.removeAttribute(RELOCATING_ATTR)
    }
  }

  function markRelocating(ids: readonly string[]): void {
    for (const id of ids) relocatingIds.add(id)
    if (relocatingCleanupTimer !== undefined) window.clearTimeout(relocatingCleanupTimer)
    relocatingCleanupTimer = window.setTimeout(() => {
      relocatingCleanupTimer = undefined
      if (disposed || relocatingIds.size === 0) return
      if (list !== undefined) cancelHostRowAnimations(list)
      clearRelocating()
      syncNow()
    }, RELOCATING_TIMEOUT_MS)
  }

  function cancelHostRowAnimations(container: HTMLElement): void {
    // 沿用 SectionLayoutMotion 的 [data-row-key] 压制口径（含会话行）：
    // 归位暂隐窗口内若同步触发新建空白会话等行动画，一并掐断可防止工作区不动而子行独自穿插闪烁。
    for (const row of Array.from(container.querySelectorAll<HTMLElement>('[data-row-key]'))) {
      for (const animation of row.getAnimations?.() ?? []) {
        const effect = animation.effect as KeyframeEffect | null
        if (typeof effect?.getKeyframes === 'function' && effect.getKeyframes().some(frame => frame.transform !== undefined)) {
          animation.cancel()
        }
      }
    }
  }

  function recordHeaderOffsets(): void {
    for (const header of headers.values()) {
      if (!header.isConnected) continue
      lastHeaderOffsets.set(header, { parent: header.offsetParent, top: header.offsetTop })
    }
  }

  /**
   * 宿主展开/收起工作区或新建空白会话时，AnimatedRows 只对 [data-row-key] 行做 200ms 平滑位移；
   * 若插件分区标题原地瞬移，就会与下方行发生错位/重影碰撞。在绘制前同步补间位移量即可同频共舞。
   */
  function syncHeadersWithHostMotion(container: HTMLElement): void {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      recordHeaderOffsets()
      return
    }
    let hasFreshHostMove = false
    // 与上面的全行压制不同，此处仅扫描 workspace 级块（含未分组桶 workspace:）：
    // 只有工作区块纵坐标受影响时才需要带动下方分组标题同步补间，避免单工作区内展开误触发标题动画。
    for (const row of Array.from(container.querySelectorAll<HTMLElement>('[data-row-key^="workspace:"]'))) {
      for (const animation of row.getAnimations?.() ?? []) {
        if (syncedHostAnimations.has(animation)) continue
        const effect = animation.effect as KeyframeEffect | null
        if (typeof effect?.getKeyframes === 'function' && effect.getKeyframes().some(frame => frame.transform !== undefined)) {
          syncedHostAnimations.add(animation)
          hasFreshHostMove = true
        }
      }
    }
    const moves: Array<{ header: HTMLElement; dy: number }> = []
    for (const header of headers.values()) {
      if (!header.isConnected) continue
      const prev = lastHeaderOffsets.get(header)
      const currParent = header.offsetParent
      const currTop = header.offsetTop
      if (hasFreshHostMove && prev !== undefined && prev.parent === currParent && typeof header.animate === 'function') {
        let currentTranslateY = 0
        const running = activeHeaderSyncAnimations.get(header)
        if (running !== undefined && running.playState === 'running') {
          const transform = window.getComputedStyle(header).transform
          if (transform !== '' && transform !== 'none' && typeof DOMMatrix === 'function') {
            currentTranslateY = new DOMMatrix(transform).m42
          }
        }
        const dy = prev.top + currentTranslateY - currTop
        if (Math.abs(dy) >= 0.5) moves.push({ header, dy })
      }
      lastHeaderOffsets.set(header, { parent: currParent, top: currTop })
    }
    for (const { header, dy } of moves) {
      activeHeaderSyncAnimations.get(header)?.cancel()
      const anim = header.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
        { duration: 200, easing: 'ease-out' },
      )
      activeHeaderSyncAnimations.set(header, anim)
      void anim.finished.catch(() => {}).then(() => {
        if (activeHeaderSyncAnimations.get(header) === anim) activeHeaderSyncAnimations.delete(header)
        anim.cancel()
      })
    }
  }

  let activeUpdate: SectionsUpdate | undefined
  let writeGen = 0
  let waitNotice: HTMLElement | undefined
  let noticeTimer: number | undefined

  const clearWriteWait = (): void => {
    writeGen += 1
    if (noticeTimer !== undefined) window.clearTimeout(noticeTimer)
    noticeTimer = undefined
    waitNotice?.remove()
    waitNotice = undefined
  }

  const showAbortedNotice = (): void => {
    if (disposed || list?.parentElement === null || list === undefined) return
    clearWriteWait()
    waitNotice = document.createElement('div')
    waitNotice.setAttribute('data-dcu-sections-wait', 'aborted')
    waitNotice.setAttribute('role', 'alert')
    waitNotice.textContent = text('sections.writeAborted', '工作区移动未完成，已自动撤销。')
    waitNotice.style.cssText = 'padding: 8px 12px; font-size: 12px; color: var(--dsw-alias-text-danger, #ef4444);'
    list.parentElement.insertBefore(waitNotice, list)
    const notice = waitNotice
    noticeTimer = window.setTimeout(() => {
      noticeTimer = undefined
      if (waitNotice === notice) {
        notice.remove()
        waitNotice = undefined
      }
    }, 4000)
  }

  const insertWorkspace = async (service: WorkspacesLike, workspaceId: string, beforeWorkspaceId?: string): Promise<void> => {
    const curGen = ++writeGen
    const timer8s = window.setTimeout(() => {
      if (disposed || writeGen !== curGen || list?.parentElement === null || list === undefined) return
      waitNotice?.remove()
      waitNotice = document.createElement('div')
      waitNotice.setAttribute('data-dcu-sections-wait', '')
      waitNotice.setAttribute('role', 'status')
      waitNotice.textContent = text('sections.writePending', '工作区移动尚未完成，后续操作正在等待宿主响应。')
      waitNotice.style.cssText = 'padding: 8px 12px; font-size: 12px; color: var(--dsw-alias-text-secondary, inherit);'
      list.parentElement.insertBefore(waitNotice, list)
    }, 8000)

    let timer20s: number | undefined
    try {
      await Promise.race([
        service.insertBefore(workspaceId, beforeWorkspaceId),
        new Promise<never>((_, reject) => {
          timer20s = window.setTimeout(() => {
            if (writeGen === curGen) reject(new Error('宿主响应超时 (20s)'))
          }, 20000)
        }),
      ])
    } finally {
      window.clearTimeout(timer8s)
      if (timer20s !== undefined) window.clearTimeout(timer20s)
      if (writeGen === curGen) {
        waitNotice?.remove()
        waitNotice = undefined
      }
    }
  }
  const updates: SectionsUpdate[] = []
  let committedState = state
  let wired = false
  let syncing = false
  let rafId = 0
  let regionObserver: MutationObserver | undefined
  let observedRegion: HTMLElement | undefined
  let ancestorObserver: MutationObserver | undefined
  let observedAncestors: HTMLElement[] = []
  let collapseObserver: MutationObserver | undefined
  let menuObserver: MutationObserver | undefined
  let menuObserverActive = false
  let menuObserverTimer: number | undefined
  let menuRetryTimer: number | undefined
  let bootTimer: number | undefined
  let unsubscribe: (() => void) | undefined
  const headers = new Map<string, HTMLElement>()
  let menuHost: HTMLElement | undefined
  /** 取消「分区」行上待触发的收起定时器：指针移到二级菜单上时由面板侧调用。 */
  let cancelAnchorLeave: (() => void) | undefined
  /** 取消二级菜单自身待触发的收起定时器：指针移回行上时由行侧调用。 */
  let cancelPanelLeave: (() => void) | undefined
  /** 「分区 ›」二级菜单当前是否展开：菜单行会被重新注入，展开态必须按这个标志落到新节点上。 */
  let assignExpanded = false
  /** 当前二级菜单的锚点（「分区」那一行），悬停重复触发时用来去重。 */
  let assignAnchor: HTMLElement | undefined

  /**
   * 检查宿主是否已挂载目录选择流能力（`sidebar.workspaces.directoryFlow`）。
   * 仅当官方 slots 服务就绪且该 slot 被占用时显示分区内「添加工作区」按钮；
   * slots 缺失或未占用时不渲染无效入口，避免出现只能走兜底快捷键的残缺状态。
   */
  const isDirectoryFlowAvailable = (): boolean =>
    typeof ctx.slots?.entries === 'function' && ctx.slots.entries('sidebar.workspaces.directoryFlow').length > 0

  /**
   * 等待新工作区自动归属的目标分区 ID。
   * 用户在某个分区的菜单里点击「新建工作区」后暂存，当宿主创建新工作区时自动将其分配到该分区。
   */

  let pendingTargetSectionId: string | undefined
  let pendingTargetCleanupTimer: number | undefined
  let triggeringHostAdd = false

  function clearPendingTarget(): void {
    pendingTargetSectionId = undefined
    if (pendingTargetCleanupTimer !== undefined) {
      window.clearTimeout(pendingTargetCleanupTimer)
      pendingTargetCleanupTimer = undefined
    }
  }

  function schedulePendingTargetCleanup(): void {
    if (pendingTargetCleanupTimer !== undefined) window.clearTimeout(pendingTargetCleanupTimer)
    // 90 秒兜底过期，并配合全局手动入口即时清零机制，避免取消弹窗后误吞后续新建工作区
    pendingTargetCleanupTimer = window.setTimeout(() => {
      pendingTargetCleanupTimer = undefined
      pendingTargetSectionId = undefined
    }, 90000)
  }

  /** 在途的新建分区编辑行，供组件卸载（dispose）时清理残留的输入行 DOM。 */
  let activeCreatingRow: HTMLElement | null = null

  function positionCreatingRow(row: HTMLElement, host: HTMLElement, relativeToSectionId?: string): void {
    let ref: Node | null = null
    if (relativeToSectionId !== undefined) {
      const targetHeader = headers.get(relativeToSectionId)
      if (targetHeader !== undefined && targetHeader.parentElement === host) {
        const targetSection = state.sections.find(s => s.id === relativeToSectionId)
        const memberIds = targetSection?.ids ?? []
        let lastMemberEl: HTMLElement | null = null
        for (const mId of memberIds) {
          const el = host.querySelector<HTMLElement>(`[data-row-key="workspace:${mId}"]`)
          if (el !== null) {
            const block = blockOf(el, host)
            if (block !== null && block.parentElement === host) lastMemberEl = block
          }
        }
        ref = lastMemberEl !== null ? lastMemberEl.nextSibling : targetHeader.nextSibling
        if (row.parentElement !== host || row.nextSibling !== ref) {
          host.insertBefore(row, ref)
        }
        return
      }
    }

    const defaultHeader = headers.get(DEFAULT_SECTION_ID)
    if (defaultHeader !== undefined && defaultHeader.parentElement === host) {
      ref = defaultHeader
    } else {
      const lastHeader = Array.from(headers.values()).at(-1)
      if (lastHeader !== undefined && lastHeader.parentElement === host) {
        ref = lastHeader.nextSibling
      } else {
        ref = host.firstChild
      }
    }
    if (row.parentElement !== host || row.nextSibling !== ref) {
      host.insertBefore(row, ref)
    }
  }

  /**
   * 宿主顶栏/侧栏头部原生「添加工作区」按钮的 8 门精确文案（同步自宿主 `workspace.add`）。
   * 仅做精确全等匹配：既能绕开宿主工作区行右键菜单（`工作区“…”的操作`）与带省略号的菜单项（`添加工作区…`），
   * 又与下方选择器对 `[data-context-menu-trigger]`、`[aria-haspopup="menu"]` 及 `[data-row-key]` 的排除构成双重防护。
   */
  const HOST_ADD_WORKSPACE_LABELS = new Set([
    '添加工作区',
    'Add workspace',
    'ワークスペースを追加',
    'Agregar espacio de trabajo',
    'Ajouter un espace de travail',
    'Arbeitsbereich hinzufügen',
    'Добавить рабочую область',
    'Adicionar espaço de trabalho',
  ])

  function isHostAddWorkspaceButton(btn: HTMLButtonElement): boolean {
    if (btn.hasAttribute('data-dcu-action')) return false
    if (btn.hasAttribute('data-context-menu-trigger') || btn.getAttribute('aria-haspopup') === 'menu') return false
    if (btn.closest('[data-row-key]') !== null) return false
    const shortcuts = btn.getAttribute('aria-keyshortcuts') ?? ''
    if (/\bo\b/i.test(shortcuts) || /(?:^|\+)o$/i.test(shortcuts)) return true
    const label = btn.getAttribute('aria-label')?.trim() ?? ''
    return HOST_ADD_WORKSPACE_LABELS.has(label)
  }

  function findHostAddWorkspaceButton(): HTMLButtonElement | null {
    const candidates = document.querySelectorAll<HTMLButtonElement>(
      'button:not([data-dcu-action]):not([data-context-menu-trigger]):not([aria-haspopup="menu"])',
    )
    for (const btn of candidates) {
      if (isHostAddWorkspaceButton(btn)) return btn
    }
    return null
  }

  function findHostHeaderActions(targetList: HTMLElement | undefined = list): HTMLElement | null {
    const hostAddBtn = findHostAddWorkspaceButton()
    if (hostAddBtn !== null) {
      const parentActions = hostAddBtn.closest<HTMLElement>('[class*="headerActions"]')
      if (parentActions !== null) return parentActions
    }
    const byHeader = document.querySelector<HTMLElement>(
      '[data-sidebar-workspace-header] [class*="headerActions"], [class*="sectionHeader"] [class*="headerActions"]',
    )
    if (byHeader !== null) return byHeader
    const listEl = targetList ?? findWorkspaceList(document)
    if (listEl !== undefined) {
      const container = listEl.closest('[class*="root"]') ?? listEl.parentElement?.parentElement
      if (container !== null && container !== undefined) {
        const actions = container.querySelector<HTMLElement>('[class*="headerActions"]')
        if (actions !== null) return actions
      }
    }
    return null
  }

  function syncHostCreateSectionButton(targetList: HTMLElement | undefined = list): void {
    if (disposed) return
    if (!sectionsLoaded || targetList === undefined || isSidebarCollapsed()) {
      removeHostCreateSectionButton()
      return
    }
    const actionsContainer = findHostHeaderActions(targetList)
    if (actionsContainer === null) return

    let btn = actionsContainer.querySelector<HTMLButtonElement>(`button[data-dcu-action="${CREATE_SECTION_ACTION}"]`)
    if (btn === null) {
      const templateBtn = actionsContainer.querySelector<HTMLButtonElement>('button')
      if (templateBtn !== null) {
        btn = templateBtn.cloneNode(false) as HTMLButtonElement
      } else {
        btn = document.createElement('button')
        btn.className = `${HEADER_CLASS}-action`
      }
      btn.setAttribute('type', 'button')
      btn.setAttribute('data-dcu-action', CREATE_SECTION_ACTION)
      btn.removeAttribute('aria-keyshortcuts')
      btn.removeAttribute('tabindex')
      btn.removeAttribute('aria-haspopup')
      btn.removeAttribute('aria-expanded')
      btn.removeAttribute('data-context-menu-trigger')
      btn.innerHTML = iconPlus()

      const label = text('sections.new', '新建分区')
      btn.setAttribute('aria-label', label)
      btn.setAttribute('title', label)

      btn.addEventListener('click', event => {
        event.preventDefault()
        event.stopPropagation()
        startCreateSection()
      })

      // 插入位置：优先插在宿主原生「添加工作区」按钮之前
      const hostAddBtn = findHostAddWorkspaceButton()
      let insertAnchor: Element | null = hostAddBtn
      while (insertAnchor !== null && insertAnchor.parentElement !== actionsContainer) {
        insertAnchor = insertAnchor.parentElement
      }
      if (insertAnchor !== null && insertAnchor.parentElement === actionsContainer) {
        actionsContainer.insertBefore(btn, insertAnchor)
      } else {
        actionsContainer.appendChild(btn)
      }
    } else {
      const label = text('sections.new', '新建分区')
      if (btn.getAttribute('aria-label') !== label) {
        btn.setAttribute('aria-label', label)
        btn.setAttribute('title', label)
      }
    }
  }

  function removeHostCreateSectionButton(): void {
    for (const btn of Array.from(document.querySelectorAll(`button[data-dcu-action="${CREATE_SECTION_ACTION}"]`))) {
      btn.remove()
    }
  }

  function triggerHostAddWorkspace(): void {
    triggeringHostAdd = true
    try {
      // 优先寻找宿主侧边栏原生的「添加工作区」按钮并点击
      const hostAddBtn = findHostAddWorkspaceButton()
      if (hostAddBtn !== null) {
        hostAddBtn.click()
        return
      }
      // 兜底派发快捷键（Ctrl+O 或 Cmd+O）
      const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform)
      const event = new KeyboardEvent('keydown', {
        code: 'KeyO',
        key: 'o',
        ctrlKey: !isMac,
        metaKey: isMac,
        bubbles: true,
        cancelable: true,
      })
      document.dispatchEvent(event)
    } finally {
      triggeringHostAdd = false
    }
  }

  function startAddWorkspaceToSection(sectionId: string): void {
    pendingTargetSectionId = sectionId
    schedulePendingTargetCleanup()
    triggerHostAddWorkspace()
  }

  function onDocumentClickClearPending(event: MouseEvent): void {
    if (triggeringHostAdd || pendingTargetSectionId === undefined) return
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.closest(`.${HEADER_CLASS}-actions`) !== null) return
    const menuitem = target.closest('[role="menuitem"]')
    if (menuitem !== null && !menuitem.hasAttribute('data-dcu-action')) {
      const normalized = (menuitem.textContent ?? '').trim().replace(/[….]+\s*$/, '').trim()
      if (HOST_ADD_WORKSPACE_LABELS.has(normalized)) clearPendingTarget()
      return
    }
    const btn = target.closest<HTMLButtonElement>('button')
    if (btn !== null && isHostAddWorkspaceButton(btn)) clearPendingTarget()
  }

  function onDocumentKeydownClearPending(event: KeyboardEvent): void {
    if (triggeringHostAdd || pendingTargetSectionId === undefined) return
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.code === 'KeyO') {
      clearPendingTarget()
    }
  }

  const workspaces = (): WorkspacesLike | undefined => {
    const service = (ctx as unknown as { get?: (name: string) => unknown }).get?.('workspaces')
    if (service === undefined || service === null) return undefined
    const candidate = service as WorkspacesLike
    if (typeof candidate.insertBefore !== 'function' || candidate.list === undefined) return undefined
    return candidate
  }

  const knownIds = (): string[] => {
    const service = workspaces()
    if (service === undefined) return []
    try {
      return service.list.getSnapshot().items.map(item => item.workspaceId)
    } catch {
      return []
    }
  }

  const domOrder = (): string[] =>
    collectProjectBlocks(list ?? document, list).map(block => block.workspaceId)

  let hostReloadAttempts = 0
  const MAX_HOST_RELOAD_ATTEMPTS = 5
  /** 登录 / 权限态可能在会话中途变化：401 时低频再试几次，避免「登录后分区永久消失」。 */
  let authReloadAttempts = 0
  const MAX_AUTH_RELOAD_ATTEMPTS = 3
  const AUTH_RELOAD_DELAY = 20_000

  /**
   * 从宿主导入分区文档。
   *
   * 宿主返回 200 且内容为空（首次运行）时按默认结构启动：只有「置顶 + 项目」两个内置分区，
   * 首次同步会把宿主现有工作区顺序采纳进「项目」，与以前的全新安装行为一致。
   * 若宿主未就绪抛出异常（503、网络错误等）：不标记 sectionsLoaded，不触发 persist() 存盘，
   * 避免启动竞态下用空结构冲掉用户已有的真实分区，并在指数退避（最多 5 次）后安排恢复尝试。
   * 401 另走一条低频重试（最多 3 次、间隔 20s），覆盖「登录态在会话中途变化」的场景；
   * 403 / 404 这类不会自行恢复的客户端状态直接放弃，由页面重新挂载时再加载。
   */
  async function loadStateFromHost(): Promise<void> {
    let raw: string | null = null
    try {
      raw = await loadSectionsDocument()
    } catch (error) {
      const status = error instanceof SectionsLoadError ? error.status : 0
      if (status === 401) {
        if (!disposed && !sectionsLoaded) {
          if (authReloadAttempts < MAX_AUTH_RELOAD_ATTEMPTS) {
            authReloadAttempts++
            window.setTimeout(() => {
              if (!disposed && !sectionsLoaded) {
                void loadStateFromHost()
              }
            }, AUTH_RELOAD_DELAY)
          } else {
            console.warn('[Codex UI] 工作区分区需要登录后才能加载，已停止自动重试。')
          }
        }
        return
      }
      // 找不到路由、渠道被拒这类客户端状态不会靠定时重试恢复。
      if (status !== 0 && status < 500) return
      if (!disposed && !sectionsLoaded) {
        hostReloadAttempts++
        if (hostReloadAttempts <= MAX_HOST_RELOAD_ATTEMPTS) {
          const delay = Math.min(2000 * Math.pow(2, hostReloadAttempts - 1), 30000)
          window.setTimeout(() => {
            if (!disposed && !sectionsLoaded) {
              void loadStateFromHost()
            }
          }, delay)
        } else {
          console.warn('[Codex UI] 工作区分区宿主连接持续不可用，已停止后台恢复重试。')
        }
      }
      return
    }
    hostReloadAttempts = 0
    authReloadAttempts = 0
    const parsed = parseSections(raw)
    state = normalizeSections(parsed ?? { sections: [] })
    committedState = state
    sectionsLoaded = true
    scheduleSync()
  }

  /** 分区文档写回宿主；失败不阻塞界面，下一次用户操作会再触发保存。 */
  function persist(value: SectionsState = state): void {
    if (!sectionsLoaded) return
    scheduleSectionsSave(serializeSections(value))
  }

  function commit(next: SectionsState): void {
    commitExplicit(next, [])
  }

  /** 保留显式移动身份；在宿主确认且真实列表到位之前，不提前修改标题和折叠标记。 */
  function commitExplicit(next: SectionsState, workspaceIds?: readonly string[], suppressMotion = false): void {
    if (disposed) return
    state = next
    updates.push({ next, workspaceIds, rpcDone: false, suppressMotion })
    startNextUpdate()
  }

  /* ── 标题渲染 ── */

  function syncHeaderAddButton(header: HTMLElement, sectionId: string, name: string, available: boolean): void {
    const actions = header.querySelector<HTMLElement>(`.${HEADER_CLASS}-actions`)
    if (actions === null) return
    const existing = actions.querySelector<HTMLElement>('[data-dcu-action="add-workspace"]')
    if (available) {
      if (existing === null) actions.appendChild(buildAddWorkspaceActionButton(sectionId, name))
    } else if (existing !== null) {
      existing.remove()
    }
  }

  function ensureHeader(sectionId: string, name: string): HTMLElement {
    const displayName = localizeBuiltinName(sectionId, name, text)
    let header = headers.get(sectionId)
    if (header !== undefined && header.isConnected) {
      const label = header.querySelector<HTMLElement>(`.${HEADER_CLASS}-label`)
      if (label !== null && label.textContent !== displayName) label.textContent = displayName
      syncHeaderAddButton(header, sectionId, displayName, isDirectoryFlowAvailable())
      return header
    }
    header = document.createElement('div')
    header.className = HEADER_CLASS
    header.setAttribute(SECTION_HEADER_ATTR, sectionId)
    // 内置分区（置顶固定在首位、项目可上下移动，均不可改名/删除、不可拖动；置顶菜单只含新建分区，项目支持上下移动）。
    const fixed = isBuiltinSection(sectionId)
    if (fixed) header.setAttribute('data-dcu-section-fixed', 'true')
    header.draggable = false
    header.tabIndex = 0
    header.dataset.open = collapsed[sectionId] === true ? 'false' : 'true'

    const label = document.createElement('span')
    label.className = `${HEADER_CLASS}-label`
    label.textContent = displayName
    header.appendChild(label)

    // 折叠箭头贴在名称右侧（对齐 Codex 的「你好 ›」），展开时朝下、折叠时朝右。
    const chevron = document.createElement('span')
    chevron.className = `${HEADER_CLASS}-chevron`
    chevron.innerHTML = iconChevron()
    header.appendChild(chevron)

    const grow = document.createElement('span')
    grow.className = `${HEADER_CLASS}-grow`
    header.appendChild(grow)

    // 分区标题右侧操作区（与宿主项目行一致）：左边为「···」更多操作菜单，右边为「添加工作区」快捷按钮（按宿主 directoryFlow 能力门控）。
    const actions = document.createElement('span')
    actions.className = `${HEADER_CLASS}-actions`
    actions.appendChild(buildHeaderActionButton(sectionId, displayName))
    header.appendChild(actions)
    syncHeaderAddButton(header, sectionId, displayName, isDirectoryFlowAvailable())

    header.addEventListener('click', event => {
      if (event.target instanceof Element && event.target.closest(`.${HEADER_CLASS}-actions`) !== null) return
      toggleSection(sectionId)
    })
    header.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        toggleSection(sectionId)
      }
    })

    headers.set(sectionId, header)
    return header
  }

  /**
   * 分区标题右侧的「添加工作区」快捷按钮（位于 `···` 右侧）：
   * 复用宿主项目行图标按钮外壳与宿主原生 `IconProjectAddOutlineRegular` 图标。
   * 置顶、项目和自定义分区均有此按钮。
   */
  function buildAddWorkspaceActionButton(sectionId: string, name: string): HTMLElement {
    const hostButton = document.querySelector<HTMLButtonElement>(
      '[data-row-key^="workspace:"] [class*="rowActions"] button',
    )
    let button: HTMLElement
    if (hostButton !== null) {
      button = hostButton.cloneNode(true) as HTMLElement
      button.removeAttribute('aria-keyshortcuts')
      button.removeAttribute('tabindex')
      button.removeAttribute('aria-haspopup')
      button.removeAttribute('aria-expanded')
      button.removeAttribute('data-context-menu-trigger')
    } else {
      button = document.createElement('button')
      button.className = `${HEADER_CLASS}-action`
    }
    button.innerHTML = iconProjectAdd()
    button.setAttribute('type', 'button')
    button.setAttribute('data-dcu-action', 'add-workspace')
    const addLabel = text('sections.addWorkspace', '添加工作区')
    button.setAttribute('aria-label', `${name} ${addLabel}`)
    button.setAttribute('title', addLabel)
    button.addEventListener('click', event => {
      event.preventDefault()
      event.stopPropagation()
      startAddWorkspaceToSection(sectionId)
    })
    return button
  }

  /** 分区标题右侧的 `···`：直接克隆宿主项目行的原生图标按钮，样式与宿主完全一致。 */
  function buildHeaderActionButton(sectionId: string, name: string): HTMLElement {
    const hostButton = document.querySelector<HTMLButtonElement>(
      '[data-row-key^="workspace:"] [class*="rowActions"] button',
    )
    let button: HTMLElement
    if (hostButton !== null) {
      button = hostButton.cloneNode(true) as HTMLElement
      button.removeAttribute('aria-keyshortcuts')
      button.removeAttribute('tabindex')
    } else {
      button = document.createElement('button')
      button.className = `${HEADER_CLASS}-action`
      button.textContent = '···'
    }
    button.setAttribute('type', 'button')
    button.setAttribute('data-dcu-action', 'more')
    button.setAttribute('aria-label', `${name} ${text('sections.settings', '分区设置')}`)
    button.addEventListener('click', event => {
      event.preventDefault()
      event.stopPropagation()
      openSectionMenu(sectionId, button)
    })
    return button
  }

  function toggleSection(sectionId: string): void {
    const header = headers.get(sectionId)
    // 纯粹以当前 DOM 真实显示状态为准：
    // 若当前是 'false'（收起态），点击 100% 是【展开】（collapse = false）；
    // 绝不能按内存 map 猜测，否则初始状态偏差会导致点击后反而执行收起。
    const currentlyClosed = header?.dataset.open === 'false'
    const collapse = !currentlyClosed
    collapsed[sectionId] = collapse
    persistCollapsed()
    if (header !== undefined) header.dataset.open = collapse ? 'false' : 'true'
    animateSectionMembers(sectionId, collapse)
    scheduleSync()
  }

  /** 正在做折叠动画的分区：这段时间里 placeHeaders 不要改写成员的显示状态。 */
  const animatingSections = new Set<string>()
  /** 每个分区最近一次折叠动画的代号，用来丢弃过期回调。 */
  const animationGeneration = new Map<string, number>()
  const SECTION_ANIM_MS = 180

  /**
   * 折叠/展开动画。
   *
   * 成员是宿主的分组块，不能包容器，所以对块本身做 max-height 过渡（经典稳妥做法）：
   * 先量出当前高度写成具体 px，再过渡到 0；展开反向。用 max-height 而不是 `height:auto`
   * 是因为宿主块内部有自己的布局，auto 插值在逐帧重排时会互相压住（表现为项目文件夹重叠）。
   */
  function animateSectionMembers(sectionId: string, collapse: boolean): void {
    const blocks = Array.from(
      document.querySelectorAll<HTMLElement>(`[data-dcu-section-member="${sectionId}"]`),
    )
    if (blocks.length === 0) return
    const generation = (animationGeneration.get(sectionId) ?? 0) + 1
    animationGeneration.set(sectionId, generation)
    animatingSections.add(sectionId)

    for (const block of blocks) {
      if (!block.isConnected) continue
      if (collapse) {
        block.removeAttribute('data-dcu-section-hidden')
        block.style.overflow = 'hidden'
        const height = block.offsetHeight
        block.style.maxHeight = `${height}px`
        block.style.opacity = '1'
        void block.offsetHeight
        block.style.maxHeight = '0px'
        block.style.opacity = '0'
      } else {
        // 展开动效：从 0px 丝滑过渡拉伸到目标内容高度，透明度淡入
        block.removeAttribute('data-dcu-section-hidden')
        block.style.overflow = 'hidden'
        block.style.maxHeight = '0px'
        block.style.opacity = '0'
        void block.offsetHeight
        const targetHeight = Math.max(block.scrollHeight, block.offsetHeight || 40)
        block.style.maxHeight = `${targetHeight}px`
        block.style.opacity = '1'
      }
    }

    window.setTimeout(() => {
      if (animationGeneration.get(sectionId) !== generation) return
      blocks.forEach(block => {
        if (!block.isConnected) return
        block.style.removeProperty('max-height')
        block.style.removeProperty('overflow')
        block.style.removeProperty('opacity')
        if (collapse) {
          block.setAttribute('data-dcu-section-hidden', 'true')
        } else {
          block.removeAttribute('data-dcu-section-hidden')
        }
      })
      animatingSections.delete(sectionId)
      scheduleSync()
    }, SECTION_ANIM_MS + 30)
  }

  function readCollapsed(): Record<string, boolean> {
    try {
      const raw = window.localStorage.getItem(COLLAPSED_STORAGE_KEY)
      if (raw === null) return {}
      const parsed: unknown = JSON.parse(raw)
      return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, boolean>) : {}
    } catch {
      return {}
    }
  }

  function persistCollapsed(): void {
    try {
      window.localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(collapsed))
    } catch {
      // 存储不可用时只在本次会话生效。
    }
  }

  /** 上一次算对齐时的（标题数+列宽）组合，避免每帧量 rect。 */
  let lastAlignKey = ''

  /**
   * 获取逻辑上的下一个结构兄弟元素，跳过在途的新建分区编辑行（.dcu-ws-section-editing）。
   * 编辑行是临时行内输入层，对分区标题的结构定位完全透明，避免 sync 重排误将空分区标题搬到编辑行后面。
   */
  function nextStructuralSibling(node: Element | null): Element | null {
    let cur = node?.nextElementSibling ?? null
    while (cur !== null && cur.classList.contains(`${HEADER_CLASS}-editing`)) {
      cur = cur.nextElementSibling
    }
    return cur
  }

  /** 把标题按分区顺序放到各自第一个分组块前面；空分区贴着下一个分区显示。 */
  function placeHeaders(blocks: readonly ProjectBlock[], layoutState: SectionsState = state): void {
    if (blocks.length === 0) {
      // 当全部工作区被删空时，及时清理残留的空置顶/项目标题并复位折叠状态
      for (const builtinId of [PINNED_SECTION_ID, DEFAULT_SECTION_ID]) {
        const stale = headers.get(builtinId)
        if (stale !== undefined) {
          stale.remove()
          headers.delete(builtinId)
          if (collapsed[builtinId] === true) {
            delete collapsed[builtinId]
            persistCollapsed()
          }
        }
      }
      return
    }
    const target = blocks[0]!.block.parentElement
    if (target === null) return

    // 未分组桶是默认分区的末端成员（仅当默认分区在末位时作为其成员跟随折叠），也是宿主钉在列表底部的独立桶。
    const isDefaultLast =
      layoutState.sections.length > 0 &&
      layoutState.sections[layoutState.sections.length - 1]?.id === DEFAULT_SECTION_ID
    const ungrouped = Array.from(list?.querySelectorAll('[data-row-key="workspace:"]') ?? [])
      .map(row => (row instanceof HTMLElement ? blockOf(row, list!) : null))
      .find((block): block is HTMLElement => block !== null)
    const byId = new Map(blocks.map(item => [item.workspaceId, item.block]))
    const visibleById =
      relocatingIds.size === 0
        ? byId
        : new Map(blocks.filter(item => !relocatingIds.has(item.workspaceId)).map(item => [item.workspaceId, item.block]))
    // 分区模式判定：用户存在自定义分区，或者「置顶」分区中有项目
    const hasCustomSections = layoutState.sections.some(s => !isBuiltinSection(s.id))
    const hasPinnedItems = (layoutState.sections.find(s => s.id === PINNED_SECTION_ID)?.ids.length ?? 0) > 0
    const isPartitioned = hasCustomSections || hasPinnedItems
    // 末尾兜底锚点：存在未分组桶时，末尾任何空分区标题均应插入在未分组桶之前，绝不落到桶下方。
    let reference: Element | null = ungrouped ?? null
    // 从后向前确定边界：有成员贴自己的首项，空分区贴下一个标题；绝不插到上一区成员之前。
    for (let index = layoutState.sections.length - 1; index >= 0; index -= 1) {
      const section = layoutState.sections[index]!
      const first = section.ids.map(id => visibleById.get(id)).find(block => block !== undefined)
      if (first !== undefined) reference = first
      // 「置顶」没有成员时整行不渲染：空的置顶分区只剩一行标题，白占约 40px 高度，
      // 用户也没有任何办法把它收走。自定义空分区必须保留标题（那是新建分区后唯一的可见入口），
      // 所以这条只对内置置顶生效；重新置顶任意项目时标题会自动回到原位。
      if (section.id === PINNED_SECTION_ID && section.ids.length === 0) {
        const stale = headers.get(PINNED_SECTION_ID)
        if (stale !== undefined) {
          stale.remove()
          headers.delete(PINNED_SECTION_ID)
          // 置顶区收起状态下被清空的话，把折叠状态一并复位：下次置顶项目时应当直接可见。
          if (collapsed[PINNED_SECTION_ID] === true) {
            delete collapsed[PINNED_SECTION_ID]
            persistCollapsed()
          }
        }
        continue
      }
      // 兜底「项目」分区自适应隐身：
      // 1. 当用户未置顶且无自定义分区时（!isPartitioned），侧栏直接原生平铺，不展示多余的「项目」标题行；
      // 2. 当用户已创建自定义分区，但「项目」中无成员时（Issue #114），自动隐藏空「项目」标题行不占位；
      // 仅在处于分区模式且内部有实际成员时才渲染标题行。
      if (section.id === DEFAULT_SECTION_ID && (!isPartitioned || section.ids.length === 0)) {
        const stale = headers.get(DEFAULT_SECTION_ID)
        if (stale !== undefined) {
          stale.remove()
          headers.delete(DEFAULT_SECTION_ID)
          if (collapsed[DEFAULT_SECTION_ID] === true) {
            delete collapsed[DEFAULT_SECTION_ID]
            persistCollapsed()
          }
        }
        continue
      }
      const header = ensureHeader(section.id, section.name)
      if (header.parentElement !== target || nextStructuralSibling(header) !== reference) {
        target.insertBefore(header, reference)
      }
      reference = header
    }

    // 成员块打标记：CSS 据此做缩进（层级）与折叠隐藏。
    const memberOf = new Map<string, string>()
    for (const section of layoutState.sections) {
      for (const id of section.ids) memberOf.set(id, section.id)
    }
    for (const block of blocks) {
      if (relocatingIds.has(block.workspaceId)) {
        block.block.setAttribute(RELOCATING_ATTR, 'true')
      } else {
        block.block.removeAttribute(RELOCATING_ATTR)
      }
      const sectionId = memberOf.get(block.workspaceId)
      if (sectionId === undefined) {
        block.block.removeAttribute('data-dcu-section-member')
        block.block.removeAttribute('data-dcu-section-hidden')
        continue
      }
      block.block.setAttribute('data-dcu-section-member', sectionId)
      if (animatingSections.has(sectionId)) continue
      if (headers.get(sectionId)?.dataset.open === 'false') {
        block.block.setAttribute('data-dcu-section-hidden', 'true')
      } else {
        block.block.removeAttribute('data-dcu-section-hidden')
        // 关键：展开的分区里的成员必须彻底剥离内联高度/隐藏限制！
        // 如果是从收起分区拖过来的，或者带有以前收缩动画的残留样式，
        // 必须立刻清除，这样拖入展开分区后才能【立即自然显示】，无需重新收缩展开！
        block.block.style.removeProperty('max-height')
        block.block.style.removeProperty('overflow')
        block.block.style.removeProperty('opacity')
      }
    }

    // 标题文字与宿主的「工作区」标题左对齐：以宿主标签的左边缘为基准，换主题/换平台都能对齐。
    // 对齐只在与上次不同的宽度/标题数量下重算：每个同步拍都量一次 rect 会在拖动时反复触发布局。
    const alignKey = `${headers.size}:${list?.clientWidth ?? 0}`
    const label = document.querySelector<HTMLElement>('[class*="sectionLabel"]')
    // 置顶分区为空时整行不渲染，这里必须取第一个「真实存在」的标题做基准；
    // 否则会量到空矩形（left=0），把所有标题推到右边去。
    const firstHeader = layoutState.sections
      .map(section => headers.get(section.id))
      .find((header): header is HTMLElement => header !== undefined)
    if (label !== null && firstHeader !== undefined && alignKey !== lastAlignKey) {
      lastAlignKey = alignKey
      const lead = Math.max(0, Math.round(label.getBoundingClientRect().left - firstHeader.getBoundingClientRect().left))
      for (const header of headers.values()) header.style.setProperty('--dcu-section-lead', `${lead}px`)
    }

    // 未分组桶跟随默认分区折叠（仅当默认分区是最后一个分区时紧邻跟随，避免跨区挂件），但不参与宿主工作区排序。
    if (ungrouped !== undefined) {
      if (isDefaultLast) {
        ungrouped.setAttribute('data-dcu-section-member', DEFAULT_SECTION_ID)
        if (!animatingSections.has(DEFAULT_SECTION_ID)) {
          if (headers.get(DEFAULT_SECTION_ID)?.dataset.open === 'false') {
            ungrouped.setAttribute('data-dcu-section-hidden', 'true')
          } else {
            ungrouped.removeAttribute('data-dcu-section-hidden')
            ungrouped.style.removeProperty('max-height')
            ungrouped.style.removeProperty('overflow')
            ungrouped.style.removeProperty('opacity')
          }
        }
      } else {
        ungrouped.removeAttribute('data-dcu-section-member')
        ungrouped.removeAttribute('data-dcu-section-hidden')
        ungrouped.style.removeProperty('max-height')
        ungrouped.style.removeProperty('overflow')
        ungrouped.style.removeProperty('opacity')
      }
    }

    for (const [id, header] of Array.from(headers.entries())) {
      if (!layoutState.sections.some(section => section.id === id)) {
        header.remove()
        headers.delete(id)
      }
    }
    // 标题搬动/折叠后布局已变，吸顶归属要重算一次（滚动时也会算，这里补的是不滚也变的情况）。
    scheduleStickyUpdate()
  }

  /** 列表不在工作区视图（切换至频道、定时等非工作区页签）时摘掉标题，避免串到别的列表里。 */
  function detachHeaders(): void {
    for (const header of headers.values()) header.remove()
    headers.clear()
  }

  /* ── 标题吸顶 ── */

  /** 标题上的吸顶标记：只有「当前分区」的那一个带它，样式见 SECTIONS_CSS。 */
  const STICKY_ATTR = 'data-dcu-sticky'
  let stickyRaf = 0

  /** 从列表向上找真正的滚动容器（宿主的 `.listArea`），找不到时退化成文档滚动。 */
  function findStickyScroller(from: HTMLElement | undefined): HTMLElement | null {
    if (from === undefined) return null
    let node: HTMLElement | null = from.parentElement
    while (node !== null && node !== document.body) {
      const overflowY = getComputedStyle(node).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') return node
      node = node.parentElement
    }
    return null
  }

  /**
   * 只给「当前分区」的标题打吸顶标记。
   *
   * 多个标题同时 sticky 会一起钉在顶部叠字（后一个盖住前一个），所以取「已经越过滚动口上沿、
   * 且最靠下」的那个标题作为当前分区；换区时上一个标题退回文档流，随内容一起滚走。
   * 吸顶中的标题 border-box 正好贴上沿，因此用 `<= 上沿 + 1px` 判定它仍属于当前分区。
   */
  function updateStickyHeaders(): void {
    stickyRaf = 0
    if (disposed) return
    const connected = Array.from(headers.values()).filter(header => header.isConnected)
    if (connected.length === 0) return
    // 每次现算滚动口：宿主会重建列表容器，缓存下来会指向已经脱离文档的旧节点。
    const scroller = findStickyScroller(list)
    const edge = scroller === null ? 0 : scroller.getBoundingClientRect().top
    let active: HTMLElement | null = null
    // 按文档顺序取「最后一个已经越过上沿的标题」= 当前分区。
    // 不能取 rect.top 最大的那个：已经吸顶的标题 border-box 就贴上沿，永远比它后面已经滚过去的标题大，
    // 结果会一直钉在第一个吸顶的标题上，后一个分区永远抢不到。
    const ordered = connected
      .slice()
      .sort((left, right) =>
        left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
      )
    for (const header of ordered) {
      if (header.getBoundingClientRect().top <= edge + 1) active = header
    }
    for (const header of connected) {
      if (header === active) {
        if (!header.hasAttribute(STICKY_ATTR)) header.setAttribute(STICKY_ATTR, 'true')
      } else if (header.hasAttribute(STICKY_ATTR)) {
        header.removeAttribute(STICKY_ATTR)
      }
    }
  }

  function scheduleStickyUpdate(): void {
    if (stickyRaf !== 0 || disposed) return
    stickyRaf = window.requestAnimationFrame(updateStickyHeaders)
  }

  /** 滚动事件不冒泡，只能在捕获阶段拿；只要是列表的滚动祖先就重算一次。 */
  function onScrollForSticky(event: Event): void {
    const target = event.target
    if (target instanceof Document) {
      scheduleStickyUpdate()
      return
    }
    if (!(target instanceof Element) || list === undefined) return
    if (!target.contains(list)) return
    scheduleStickyUpdate()
  }

  document.addEventListener('scroll', onScrollForSticky, true)

  /* ── 分区菜单 ── */

  /** 清理「内部 pointerout 截断」监听（每次开面板重新挂，closeSectionMenu 里释放）。 */
  let flyoutExitCleanup: (() => void) | undefined

  /**
   * 截断子面板与父菜单之间「同一菜单内部」的 out 事件，避免宿主把跨 React 根的内部移动
   * 判成离开菜单。真正移出菜单（related 落在菜单外）的事件原样放行。
   */
  function guardFlyoutExit(parentMenu: HTMLElement, container: HTMLElement): () => void {
    const inside = (node: EventTarget | null, root: HTMLElement): boolean =>
      node instanceof Node && root.contains(node)
    const handler = (event: Event): void => {
      const related = (event as MouseEvent).relatedTarget
      if (!(related instanceof Node)) return
      if (inside(related, container)) {
        // 进入子面板，或在子面板内部换行
        event.stopPropagation()
        return
      }
      if (inside(event.target, container) && inside(related, parentMenu)) {
        // 从子面板退回父菜单
        event.stopPropagation()
      }
    }
    parentMenu.addEventListener('pointerout', handler)
    parentMenu.addEventListener('mouseout', handler)
    return () => {
      parentMenu.removeEventListener('pointerout', handler)
      parentMenu.removeEventListener('mouseout', handler)
    }
  }

  function closeSectionMenu(): void {
    flyoutExitCleanup?.()
    flyoutExitCleanup = undefined
    if (menuHost !== undefined) {
      // 先在容器上卸载 React 树，再摘掉容器，避免宿主菜单里残留孤儿节点
      unmountReactTree(menuHost)
      menuHost.remove()
    }
    assignExpanded = false
    assignAnchor?.setAttribute('aria-expanded', 'false')
    for (const h of headers.values()) h.removeAttribute('data-menu-open')
    // 注意：只清面板自己的收起定时器。cancelAnchorLeave 属于「分区」行上的定时器，
    // 在这里清掉会让「指针移到面板上取消行侧收起」失效（面板 180ms 后自己消失）。
    cancelPanelLeave = undefined
    menuHost = undefined
    assignAnchor = undefined
  }

  /**
   * 分区自己的菜单面板：直接用宿主原语渲染 —— `MenuSurface`（表面 + material 磨砂层）
   * 与 `MenuItemButton`（行）。既不手绘控件，也不依赖「页面上已经开着某个宿主菜单」，
   * 所以冷启动第一次点分区标题的 `···` 同样能弹出来。
   *
   * 嵌套在宿主行菜单里时挂进父菜单内部（outside-click 判定视为菜单内部，指针移入不会关父菜单）；
   * 独立打开时挂到 body。
   */
  function openHostPanel(
    anchor: HTMLElement,
    items: ReadonlyArray<{ label: string; icon: string; onSelect: () => void }>,
    flyoutFrom?: HTMLElement,
  ): void {
    closeSectionMenu()

    const parentMenu =
      flyoutFrom?.isConnected === true ? flyoutFrom : anchor.closest<HTMLElement>('[role="menu"]')
    const { MenuSurface, MenuItemButton } = primitives as unknown as {
      MenuSurface?: (props: Record<string, unknown>) => unknown
      MenuItemButton?: (props: Record<string, unknown>) => unknown
    }
    // 宿主缺原语就不弹（不自绘降级）：0.2.0-rc.1 起两端都已导出，这里只是给未来宿主留的护栏
    if (MenuSurface === undefined || MenuItemButton === undefined) return

    const container = document.createElement('div')
    // inset/margin 显式归零：容器可能被提升到 top layer（popover），UA 默认样式会居中并裁剪
    container.style.cssText =
      'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;z-index:2147483000;' +
      'margin:0;padding:0;border:0;background:transparent;overflow:visible;inset:auto'

    if (parentMenu !== null && parentMenu !== undefined) {
      // 挂进父菜单内部：宿主的 outside-click 判定才会把它当成菜单的一部分
      parentMenu.appendChild(container)
      // 子面板是另一棵 React 根：宿主菜单的 onPointerLeave 用 relatedTarget 判进出，
      // 跨根时会把「指针从父行移到子面板」错判成离开整个菜单，随即启动 200ms 收起，
      // 表现就是鼠标一进分区子菜单、整条菜单链一起消失（rc.5 实测，Web/桌面同源）。
      // 只截断「本菜单内部往返」的 out 事件，真正移出菜单的事件照常冒泡，宿主语义不变。
      flyoutExitCleanup?.()
      flyoutExitCleanup = guardFlyoutExit(parentMenu, container)
    } else {
      document.body.appendChild(container)
    }
    // 同步渲染：定位要量真实尺寸，异步渲染会让第一次量到 null 而丢掉定位
    try {
      mountReactTree(
        container,
        createElement(
          MenuSurface as never,
          {
            role: 'menu',
            'aria-label': text('sections.menu', '分区'),
            className: MENU_CLASS,
            'data-dcu-menu-surface': 'true',
            ...(parentMenu === null || parentMenu === undefined ? {} : { 'data-flyout': 'true' }),
          },
          createElement('div', { className: `${MENU_CLASS}-scroll` },
            items.map(item =>
              createElement(
                MenuItemButton as never,
                {
                  key: item.label,
                  icon: createElement('span', {
                    style: { display: 'inline-flex' },
                    dangerouslySetInnerHTML: { __html: item.icon },
                  }),
                  onSelect: () => {
                    closeSectionMenu()
                    item.onSelect()
                  },
                },
                item.label,
              ),
            ),
          ),
        ),
      )
    } catch (error) {
      unmountReactTree(container)
      flyoutExitCleanup?.()
      flyoutExitCleanup = undefined
      container.remove()
      throw error
    }

    // 提升到 top layer：宿主侧边栏/工作区树自己的层级可能高于任何 z-index 数字，
    // 仅靠 z-index 会出现「菜单被侧边栏行文字压住」。popover 进入 top layer 后与 z-index 无关，
    // 不支持的引擎靠上面的 z-index 兜底。
    try {
      container.setAttribute('popover', 'manual')
      ;(container as HTMLElement & { showPopover?: () => void }).showPopover?.()
    } catch {
      // 老引擎没有 popover API：保持 z-index 兜底，不阻断菜单
    }

    let leaveTimer: number | undefined
    const cancelLeave = (): void => {
      if (leaveTimer === undefined) return
      window.clearTimeout(leaveTimer)
      leaveTimer = undefined
    }
    cancelPanelLeave = cancelLeave
    container.addEventListener('mouseenter', () => {
      // 指针从「分区」行移到面板上：取消行侧 180ms 收起定时器，否则面板会在 180ms 后自己消失
      cancelAnchorLeave?.()
      cancelLeave()
    })
    container.addEventListener('mouseleave', () => {
      cancelLeave()
      leaveTimer = window.setTimeout(() => {
        leaveTimer = undefined
        closeSectionMenu()
      }, 180)
    })
    container.addEventListener('pointerdown', event => event.stopPropagation())
    container.addEventListener('mousedown', event => event.stopPropagation())
    // 宿主的 roving focus 把「一级菜单行 + 子面板行」当成同一个列表（listRef 就是菜单表面，
    // 子面板是它的最后一个子节点），所以凡是越过子面板边界的方向键都会把焦点甩回一级菜单
    // （实测：末项再按 ↓ 焦点跳到「置顶」）。↑/↓ 在边界处截住；Home 按宿主语义是「跳到列表
    // 第一项」= 一级菜单首行，这里改成落在面板首行；End 一并显式处理，避免将来宿主在面板
    // 之后再渲染行时又把焦点带出去。
    container.addEventListener('keydown', event => {
      const rows = Array.from(
        container.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      )
      if (rows.length === 0) return
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        event.stopPropagation()
        rows[event.key === 'Home' ? 0 : rows.length - 1]?.focus()
        return
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      const index = rows.indexOf(document.activeElement as HTMLElement)
      const atEdge = event.key === 'ArrowDown' ? index === rows.length - 1 : index <= 0
      if (!atEdge) return
      event.preventDefault()
      event.stopPropagation()
    })

    menuHost = container

    const surface = container.querySelector<HTMLElement>('[data-dcu-menu-surface]')
    if (surface !== null) {
      const rect = anchor.getBoundingClientRect()
      const width = surface.offsetWidth || 196
      const height = surface.offsetHeight || 120
      const maxHeight = Math.max(140, Math.min(360, window.innerHeight - 20))
      surface.style.maxHeight = `${maxHeight}px`
      if (parentMenu !== null && parentMenu !== undefined) {
        const parentRect = parentMenu.getBoundingClientRect()
        let left = parentRect.right + 2
        if (left + width > window.innerWidth - 10) left = Math.max(10, parentRect.left - width - 4)
        let top = rect.top - 4
        if (top + Math.min(height, maxHeight) > window.innerHeight - 10) {
          top = Math.max(10, window.innerHeight - Math.min(height, maxHeight) - 10)
        }
        surface.style.left = `${left}px`
        surface.style.top = `${top}px`
      } else {
        surface.style.left = `${Math.max(8, Math.min(rect.left + 4, window.innerWidth - width - 8))}px`
        surface.style.top = `${Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - height - 8))}px`
      }
    }
    container.style.visibility = 'visible'
  }

  function openSectionMenu(sectionId: string, anchor: HTMLElement): void {
    const section = state.sections.find(item => item.id === sectionId)
    if (section === undefined) return
    const builtin = sectionId === PINNED_SECTION_ID || sectionId === DEFAULT_SECTION_ID
    const items: Array<{ label: string; icon: string; onSelect: () => void }> = []
    if (!builtin) {
      items.push({
        label: text('sections.rename', '重命名'),
        icon: iconEdit(),
        onSelect: () => {
          closeSectionMenu()
          startRename(sectionId)
        },
      })
    }
    if (canMoveSectionUp(state, sectionId)) {
      items.push({
        label: text('sections.moveUp', '向上移动'),
        icon: iconUp(),
        onSelect: () => {
          closeSectionMenu()
          commitExplicit(moveSectionUp(state, sectionId), section.ids)
        },
      })
    }
    if (canMoveSectionDown(state, sectionId)) {
      items.push({
        label: text('sections.moveDown', '向下移动'),
        icon: iconDown(),
        onSelect: () => {
          closeSectionMenu()
          commitExplicit(moveSectionDown(state, sectionId), section.ids)
        },
      })
    }
    items.push({
      label: text('sections.new', '新建分区'),
      icon: iconPlus(),
      onSelect: () => {
        closeSectionMenu()
        startCreateSection(sectionId)
      },
    })
    if (!builtin) {
      items.push({
        label: text('sections.remove', '移除分区'),
        icon: iconClose(),
        onSelect: () => {
          closeSectionMenu()
          // 同步移除 DOM 标题节点并清理映射，点击当场立刻消失，绝不等待下一帧
          const header = headers.get(sectionId)
          header?.remove()
          headers.delete(sectionId)
          commitExplicit(deleteSection(state, sectionId), section.ids)
        },
      })
    }
    openHostPanel(anchor, items)
    headers.get(sectionId)?.setAttribute('data-menu-open', 'true')
  }

  /** 标题原地改名：只把标签换成输入框，不碰宿主节点。 */
  let editingInput: HTMLInputElement | undefined

  function startRename(sectionId: string): void {
    const header = headers.get(sectionId)
    const label = header?.querySelector<HTMLElement>(`.${HEADER_CLASS}-label`)
    if (header === undefined || label === null || label === undefined) return
    const section = state.sections.find(item => item.id === sectionId)
    if (section === undefined) return
    label.style.display = 'none'
    const input = document.createElement('input')
    input.className = `${HEADER_CLASS}-input`
    input.value = section.name
    input.maxLength = 24
    header.insertBefore(input, label)
    input.focus()
    input.select()
    editingInput = input
    const finish = (commitValue: boolean): void => {
      if (editingInput !== input) return
      editingInput = undefined
      const value = input.value.trim()
      input.remove()
      label.style.display = ''
      if (commitValue && value !== '') commit(renameSection(state, sectionId, value))
    }
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault()
        finish(true)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        finish(false)
      }
    })
    input.addEventListener('blur', () => finish(true))
  }

  /** 新建分区：在列表里插一行输入框，回车创建（宿主 web 里 window.prompt 被禁用，所以不用 prompt）。 */
  function startCreateSection(relativeToSectionId?: string, workspaceId?: string): void {
    if (isSidebarCollapsed()) return
    const host = list ?? findWorkspaceList(document)
    if (host === undefined) return
    const row = document.createElement('div')
    row.className = `${HEADER_CLASS} ${HEADER_CLASS}-editing`
    const input = document.createElement('input')
    input.className = `${HEADER_CLASS}-input`
    input.placeholder = text('sections.newName', '新分区名称')
    input.maxLength = 24
    row.appendChild(input)

    positionCreatingRow(row, host, relativeToSectionId)
    activeCreatingRow = row

    input.focus()
    input.scrollIntoView?.({ block: 'nearest' })

    let done = false
    const finish = (commitValue: boolean): void => {
      if (done) return
      done = true
      activeCreatingRow = null
      const value = input.value.trim()
      row.remove()
      if (!commitValue || value === '') return
      const id = `s${Date.now().toString(36)}`
      const created = createSection(state, id, value, relativeToSectionId)
      if (workspaceId === undefined) commit(created)
      else commitExplicit(assignWorkspace(created, workspaceId, id), [workspaceId])
    }
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault()
        finish(true)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        finish(false)
      }
    })
    input.addEventListener('blur', () => finish(true))
  }

  function onKeydownToCloseSectionMenu(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || menuHost === undefined) return
    closeSectionMenu()
  }

  function onPointerdownToCloseSectionMenu(event: PointerEvent): void {
    if (menuHost === undefined) return
    if (event.target instanceof Node && menuHost.contains(event.target)) return
    closeSectionMenu()
  }

  document.addEventListener('keydown', onKeydownToCloseSectionMenu, true)
  document.addEventListener('pointerdown', onPointerdownToCloseSectionMenu, true)

  /**
   * 保留项目之间的原生拖拽排序，同时严格禁止跨分区拖拽（跨分区转移全靠菜单操作）。
   *
   * 1. 同分区内部：完全放行宿主原生的拖拽排序事件，顺序变化由 reconcileHostOrder 自动持久化。
   * 2. 跨分区或分区标题：在捕获阶段拦截 dragover 与 drop，显示禁止符号，阻止跨分区落点。
   */
  let draggingWorkspaceId: string | undefined
  let draggingSectionId: string | undefined

  /**
   * 跨分区拖拽拦截时切换 body 标记。
   * 由 CSS 控制宿主伪元素显隐，完全不触碰宿主 DOM className，
   * 移回同分区时落点线瞬时自然恢复，且避免 60Hz 遍历整个 DOM 树。
   */
  function setDragBlocked(blocked: boolean): void {
    if (blocked) {
      if (!document.body.hasAttribute('data-dcu-drag-blocked')) {
        document.body.setAttribute('data-dcu-drag-blocked', 'true')
      }
    } else {
      if (document.body.hasAttribute('data-dcu-drag-blocked')) {
        document.body.removeAttribute('data-dcu-drag-blocked')
      }
    }
  }

  function onWorkspaceDragStart(event: DragEvent): void {
    setDragBlocked(false)
    const target = event.target
    if (!(target instanceof Element)) return
    const row = target.closest<HTMLElement>('[data-row-key^="workspace:"]')
    if (row === null) return
    const key = row.getAttribute('data-row-key') ?? ''
    const workspaceId = key.slice('workspace:'.length)
    if (!workspaceId) return

    draggingWorkspaceId = workspaceId
    draggingSectionId = sectionOf(state, workspaceId)
    // 注意：不阻止 dragstart！保留宿主原生的同分区项目拖拽排序功能！
  }

  function onWorkspaceDragOver(event: DragEvent): void {
    if (draggingWorkspaceId === undefined || draggingSectionId === undefined) return
    const target = event.target
    if (!(target instanceof Element)) return

    // 1. 悬停在分区标题上：禁止作为落点。
    if (target.closest(`.${HEADER_CLASS}`) !== null) {
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
      setDragBlocked(true)
      event.stopPropagation()
      return
    }

    // 2. 识别目标工作区（直接命中项目行，或命中项目内部展开的会话/间隙）
    let targetWorkspaceId: string | undefined
    const targetRow = target.closest<HTMLElement>('[data-row-key^="workspace:"]')
    if (targetRow !== null) {
      const key = targetRow.getAttribute('data-row-key') ?? ''
      targetWorkspaceId = key.slice('workspace:'.length)
    } else {
      const groupSection = target.closest<HTMLElement>('[class*="groupSection"]')
      const rowInGroup = groupSection?.querySelector<HTMLElement>('[data-row-key^="workspace:"]')
      if (rowInGroup) {
        const key = rowInGroup.getAttribute('data-row-key') ?? ''
        targetWorkspaceId = key.slice('workspace:'.length)
      }
    }

    if (targetWorkspaceId !== undefined && targetWorkspaceId !== '') {
      const targetSectionId = sectionOf(state, targetWorkspaceId)
      if (targetSectionId !== draggingSectionId) {
        // 跨分区：禁止作为落点（跨分区移动全靠菜单操作）
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
        setDragBlocked(true)
        event.stopPropagation()
      } else {
        // 同分区合法排序区：主动 preventDefault 并设 move，彻底消灭怪异禁止图标 🚫！
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
        setDragBlocked(false)
      }
    }
  }

  function onWorkspaceDrop(event: DragEvent): void {
    setDragBlocked(false)
    if (draggingWorkspaceId === undefined || draggingSectionId === undefined) return
    const target = event.target
    if (!(target instanceof Element)) return

    // 落在分区标题上：直接丢弃拦截
    if (target.closest(`.${HEADER_CLASS}`) !== null) {
      event.preventDefault()
      event.stopPropagation()
      return
    }

    // 落在不同分区的项目行上：直接丢弃拦截
    const targetRow = target.closest<HTMLElement>('[data-row-key^="workspace:"]')
    if (targetRow !== null) {
      const key = targetRow.getAttribute('data-row-key') ?? ''
      const targetWorkspaceId = key.slice('workspace:'.length)
      const targetSectionId = sectionOf(state, targetWorkspaceId)
      if (targetSectionId !== draggingSectionId) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
  }

  function onWorkspaceDragEnd(): void {
    setDragBlocked(false)
    draggingWorkspaceId = undefined
    draggingSectionId = undefined
  }

  document.addEventListener('dragstart', onWorkspaceDragStart, true)
  document.addEventListener('dragover', onWorkspaceDragOver, true)
  document.addEventListener('drop', onWorkspaceDrop, true)
  document.addEventListener('dragend', onWorkspaceDragEnd, true)

  /* ── 项目菜单扩展 ── */

  /**
   * 对齐归档管理器规范：从行内操作区精准定位“···”操作菜单触发按钮。
   * 优先匹配 aria-haspopup="menu"，排除星标按钮与新建会话按钮，避免行内按钮顺序变化时误判。
   */
  function isStarButton(btn: HTMLButtonElement): boolean {
    const className = btn.getAttribute('class') ?? ''
    if (className.includes('dsham_rowStar') || className.includes('star')) return true
    if (typeof btn.closest === 'function' && Boolean(btn.closest('.dsham_starSlot'))) return true
    return false
  }

  /**
   * 语义不匹配就返回 null（与归档管理器的 `findRowMenuButton` 一致）：
   * 未分组伪工作区的行里 `rowActions` 只有「新建会话」，退回 `buttons[0]` 会把它当成
   * 菜单锚点，右键/点击时给一个不存在的菜单做注入准备。
   */
  function findRowMenuButton(row: Element): HTMLButtonElement | null {
    const actions = row.querySelector<HTMLElement>('[class*="rowActions"]')
    if (!actions) return null
    const buttons = Array.from(actions.querySelectorAll<HTMLButtonElement>('button'))
    if (buttons.length === 0) return null

    return buttons.find(btn => {
      if (isStarButton(btn)) return false
      if (btn.getAttribute('aria-haspopup') === 'menu') return true
      const label = (btn.getAttribute('aria-label') ?? btn.getAttribute('title') ?? '').toLowerCase()
      if (/new|create|新建|add|\+|созда/.test(label)) return false
      return /action|操作|действи|more|更多|选项|options|menu/.test(label)
    }) ?? null
  }

  function isRowMenuButton(button: HTMLButtonElement, row: Element): boolean {
    const menuBtn = findRowMenuButton(row)
    if (menuBtn === button) return true
    const label = (button.getAttribute('aria-label') ?? button.getAttribute('title') ?? '').toLowerCase()
    if (/new|create|新建|add|\+|созда/.test(label)) return false
    return /action|操作|действи|more|更多|选项|options|menu/.test(label)
  }

  /**
   * 从触发目标元素反查对应的工作区行节点，严格过滤会话行与菜单内部元素。
   */
  function projectRowOfMenuButton(target: Element): Element | null {
    const row = target.closest<HTMLElement>('[data-row-key]')
    if (row === null) return null
    const key = row.getAttribute('data-row-key') ?? ''
    if (!key.startsWith('workspace:')) return null

    const button = target.closest('button')
    if (button !== null) {
      // 若点击了按钮，必须是合法的操作菜单按钮（排除新建会话等功能按钮）
      return isRowMenuButton(button, row) ? row : null
    }
    return row
  }

  /**
   * 项目行 `···` 一按下就记下目标工作区。
   *
   * 宿主的菜单在 **pointerdown** 阶段就挂载（不是 click），等到 click 再注入必然晚一帧以上，
   * 用户看到的就是「菜单先出来，置顶/分区过一会儿才冒出来」。
   * 键盘回车没有 pointerdown，所以保留 click 兜底。
   */
  function prepareMenuInjection(target: Element): void {
    // 如果点击的是菜单内部（如在菜单里点击「分区」或「置顶」），保留当前工作区 ID，绝不清空！
    if (target.closest('[role="menu"]') !== null) return

    // 若点击的是会话行的操作按钮或其它非工作区元素，立刻清空目标，绝对不误注入会话菜单！
    if (target.closest('[data-row-key^="session:"]') !== null) {
      assigningWorkspaceId = undefined
      stopMenuObserver()
      return
    }
    const row = projectRowOfMenuButton(target)
    if (row === null) {
      // 点击处不是工作区操作按钮或工作区行，清空目标
      assigningWorkspaceId = undefined
      stopMenuObserver()
      return
    }
    const id = workspaceIdOfRow(row)
    if (id !== assigningWorkspaceId) stopMenuObserver()
    assigningWorkspaceId = id
    // 菜单可能已经挂上了（pointerdown 与 click 之间），立刻同步试一次；没有再按需开启短时菜单观察器。
    injectMenuEntry()
  }

  function onPointerdownToPrepareMenu(event: PointerEvent): void {
    if (event.target instanceof Element) prepareMenuInjection(event.target)
  }

  function onClickToPrepareMenu(event: MouseEvent): void {
    if (event.target instanceof Element) prepareMenuInjection(event.target)
  }

  /** 对齐归档管理器规范：支持在工作区行上右键直接唤起操作菜单与分区入口 */
  function onContextMenuToPrepareMenu(event: MouseEvent): void {
    const target = event.target as Element | null
    if (!target) return
    if (target.closest("input, textarea, [contenteditable='true']")) return

    const row = target.closest<HTMLElement>('[data-row-key^="workspace:"]')
    if (!row) return

    const clickedButton = target.closest<HTMLButtonElement>('button')
    if (clickedButton && !isRowMenuButton(clickedButton, row)) {
      return
    }

    const menuBtn = findRowMenuButton(row)
    if (!menuBtn) return

    const id = workspaceIdOfRow(row)
    if (id) {
      if (id !== assigningWorkspaceId) stopMenuObserver()
      assigningWorkspaceId = id
      injectMenuEntry()
    }
  }

  document.addEventListener('pointerdown', onPointerdownToPrepareMenu, true)
  document.addEventListener('click', onClickToPrepareMenu, true)
  document.addEventListener('click', onDocumentClickClearPending, true)
  document.addEventListener('keydown', onDocumentKeydownClearPending, true)
  document.addEventListener('contextmenu', onContextMenuToPrepareMenu, true)

  let unsubscribeDirectoryFlow: (() => void) | undefined
  try {
    if (typeof ctx.slots?.subscribe === 'function') {
      unsubscribeDirectoryFlow = ctx.slots.subscribe('sidebar.workspaces.directoryFlow', () => {
        if (disposed) return
        const available = isDirectoryFlowAvailable()
        if (!available) clearPendingTarget()
        for (const [id, header] of headers.entries()) {
          const rawName = state.sections.find(item => item.id === id)?.name ?? id
          syncHeaderAddButton(header, id, localizeBuiltinName(id, rawName, text), available)
        }
      })
    }
  } catch {
    unsubscribeDirectoryFlow = undefined
  }

  /**
   * 用宿主自己的图标组件渲染出静态 SVG。
   * 手绘图标在描边粗细、圆角与视觉重心上永远差一档，直接复用宿主原语才能和原生菜单项完全同源。
   */
  const iconCache = new Map<string, string>()
  function hostIconMarkup(name: string, size = 16): string {
    const cacheKey = `${name}:${size}`
    const cached = iconCache.get(cacheKey)
    if (cached !== undefined) return cached
    const Component = (primitives as unknown as Record<string, unknown>)[name]
    if (typeof Component !== 'function') {
      iconCache.set(cacheKey, '')
      return ''
    }
    let markup = ''
    const host = document.createElement('div')
    try {
      mountReactTree(host, createElement(Component as never, { size, 'aria-hidden': true } as never))
      markup = host.innerHTML
    } catch {
      markup = ''
    } finally {
      unmountReactTree(host)
    }
    iconCache.set(cacheKey, markup)
    return markup
  }

  /**
   * 图标全部取自宿主 primitives（RC 版本就有这些名字，别再自己画、也别依赖 sprite）：
   * `IconPinOutlineRegular` / `IconPinFillRegular` / `IconChecklistOutlineRegular` /
   * `IconCheckOutlineRegular` / `IconPlusOutlineRegular` / `IconEditOutlineRegular` /
   * `IconCloseOutlineRegular` / `IconChevronRightOutlineRegular`。
   */
  const iconPin = (): string => hostIconMarkup('IconPinOutlineRegular')
  const iconPinned = (): string => hostIconMarkup('IconPinFillRegular')
  const iconSection = (): string => hostIconMarkup('IconChecklistOutlineRegular')
  const iconPlus = (): string => hostIconMarkup('IconPlusOutlineRegular')
  const FALLBACK_PROJECT_ADD_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke-width="1.2">' +
    '<path d="M5.54492 2.06738C5.91034 2.06754 6.26318 2.20149 6.53711 2.44336L7.94043 3.68164V4.7998C7.71462 4.74105 7.50367 4.63139 7.32617 4.47461L5.87598 3.19238C5.78477 3.11185 5.66658 3.06754 5.54492 3.06738H2.94922C2.67322 3.06738 2.44946 3.29145 2.44922 3.56738V12.4326C2.44927 12.7087 2.67311 12.9326 2.94922 12.9326H12.9326C13.2086 12.9325 13.4326 12.7086 13.4326 12.4326V8.53613H14.4326V12.4326C14.4326 13.2609 13.7609 13.9325 12.9326 13.9326H2.94922C2.12083 13.9326 1.44927 13.261 1.44922 12.4326V3.56738C1.44946 2.73916 2.12094 2.06738 2.94922 2.06738H5.54492Z" fill="currentColor"/>' +
    '<path d="M9.75977 4.50208H14.5509" stroke="currentColor"/>' +
    '<path d="M12.1492 6.89758L12.1492 2.10642" stroke="currentColor"/>' +
    '</svg>'
  /** 宿主原生「添加工作区」图标（带加号的工作区轮廓）。 */
  const iconProjectAdd = (): string => {
    const markup = hostIconMarkup('IconProjectAddOutlineRegular', 16)
    return markup !== '' ? markup : FALLBACK_PROJECT_ADD_SVG
  }
  const FALLBACK_CHEVRON_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke-width="1.2">' +
    '<path d="M6 12L9.29289 8.70711C9.68342 8.31658 9.68342 7.68342 9.29289 7.29289L6 4" stroke="currentColor"/>' +
    '</svg>'
  /** 分区展开箭头：对齐原生细线折叠 Chevron 原语（IconChevronRightOutlineRegular），展开时旋转 90°。 */
  const iconChevron = (): string => {
    const markup = hostIconMarkup('IconChevronRightOutlineRegular', 14)
    return markup !== '' ? markup : FALLBACK_CHEVRON_SVG
  }
  const iconEdit = (): string => hostIconMarkup('IconEditOutlineRegular')
  const iconUp = (): string => hostIconMarkup('IconChevronUpOutlineRegular')
  const iconDown = (): string => hostIconMarkup('IconChevronDownOutlineRegular')
  const iconClose = (): string => hostIconMarkup('IconCloseOutlineRegular')

  /**
   * 按宿主菜单项的行结构复制一行，保证图标槽、字号、悬停与危险态样式完全一致。
   * 宿主一行是 `div > button[role=menuitem](span 图标 + span 文案)`，因此克隆整行最稳。
   */
  function buildMenuRow(
    reference: HTMLButtonElement | undefined,
    icon: string,
    label: string,
    attribute: string,
    template?: HTMLElement,
    tailIcon?: string,
  ): HTMLElement | null {
    const wrapper = template ?? reference?.parentElement
    if (wrapper === undefined || wrapper === null) return null
    const row = wrapper.cloneNode(true) as HTMLElement
    row.querySelectorAll('button').forEach(button => {
      if (button !== row.querySelector('button')) button.remove()
    })
    const button = row.querySelector('button')
    if (button === null) return null
    button.removeAttribute('disabled')
    button.style.opacity = ''
    button.style.cursor = ''
    if (attribute !== '') button.setAttribute(attribute, 'true')
    // 宿主菜单项若包含快捷键槽（如 [class*="shortcut"]），克隆时必须先移除，
    // 否则最后一个 span 会是快捷键槽（带 margin-left: auto），导致真正的文案残留变成“设置 [空白] 置顶”！
    button.querySelectorAll('[class*="shortcut"], [aria-keyshortcuts]').forEach(el => el.remove())
    const spans = Array.from(button.querySelectorAll(':scope > span'))
    const iconSlot = spans[0]
    // 优先取宿主标准的 itemLabel，不存在时退化取除 icon 外的文本 span
    const labelSlot =
      button.querySelector<HTMLElement>('[class*="itemLabel"], [class*="label"]') ??
      spans.slice(1).find(span => span.children.length === 0 || span.textContent !== '') ??
      spans[spans.length - 1]
    if (iconSlot === undefined || labelSlot === undefined || iconSlot === labelSlot) return null
    // 清理除 iconSlot 和 labelSlot 之外的任何多余 span 残留
    spans.forEach(span => {
      if (span !== iconSlot && span !== labelSlot) span.remove()
    })
    iconSlot.innerHTML = icon
    labelSlot.textContent = label
    if (tailIcon !== undefined && tailIcon !== '') {
      const tail = document.createElement('span')
      tail.style.marginLeft = 'auto'
      tail.style.opacity = '0.65'
      tail.style.display = 'inline-flex'
      tail.style.alignItems = 'center'
      tail.innerHTML = tailIcon
      button.appendChild(tail)
    }
    return row
  }

  function injectMenuEntry(attempt = 0): void {
    if (disposed) return
    if (assigningWorkspaceId === undefined) {
      stopMenuObserver()
      return
    }
    if (document.querySelector(`[${MENU_ITEM_ATTR}]`) !== null) {
      stopMenuObserver()
      return
    }
    // 任意一个已渲染出行的菜单都算候选；宿主把菜单外壳与菜单项分两拍挂上来，
    // 所以「外壳在、行还没渲染」也要能用缓存模板立刻注入，否则用户会看到菜单先出来、置顶晚到。
    const menus = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]')).filter(
      item => !isOwnPanel(item),
    )
    const rendered = menus.filter(menu => menu.querySelector('button[role="menuitem"]') !== null)
    const menu = rendered[rendered.length - 1] ?? (hostMenuRowTemplate === undefined ? undefined : menus[menus.length - 1])
    if (menu === undefined) {
      startMenuObserver()
      if (attempt < 6) {
        if (menuRetryTimer !== undefined) window.clearTimeout(menuRetryTimer)
        menuRetryTimer = window.setTimeout(() => {
          menuRetryTimer = undefined
          injectMenuEntry(attempt + 1)
        }, 20)
      }
      return
    }

    // 严密防线：优先读取宿主 0.2.3+ 原生 contextMenus.active 目标类型；若不可用（0.2.2 宿主或纯 DOM 场景），
    // 再检查菜单项文案，剔除工作区「归档所有会话」多语言文案后判定是否为会话菜单。此选项专属项目文件夹。
    let activeKind: string | undefined
    try {
      const menusService = (ctx as unknown as { get?: (name: string) => unknown }).get?.('contextMenus') as
        | { active?: { getSnapshot?: () => { kind?: string } | null } }
        | undefined
      const snapshot = menusService?.active?.getSnapshot?.()
      if (snapshot !== null && snapshot !== undefined && typeof snapshot.kind === 'string') {
        activeKind = snapshot.kind
      }
    } catch {
      // 旧版宿主或测试替身未提供 contextMenus.active 时回退下方的 DOM 文案判定。
    }
    if (activeKind !== undefined && activeKind !== 'workspace') {
      assigningWorkspaceId = undefined
      stopMenuObserver()
      return
    }
    if (activeKind !== 'workspace') {
      const menuItemsText = Array.from(menu.querySelectorAll('button[role="menuitem"]'))
        .map(b => (b.textContent ?? '').replace(/\s+/g, ' ').trim())
        .filter(label => !WORKSPACE_ARCHIVE_ALL_SESSIONS_LABELS.has(label))
        .join(' ')
      if (
        menuItemsText.includes('置顶会话') ||
        menuItemsText.includes('分叉会话') ||
        menuItemsText.includes('删除会话') ||
        menuItemsText.includes('Session ID') ||
        menuItemsText.includes('移动到工作区') ||
        /\b(session|fork|sitzung|séance|сесси|сеанс|sessão|sesión)\b/i.test(menuItemsText) ||
        menuItemsText.includes('セッション') ||
        menuItemsText.includes('сеанс') ||
        menuItemsText.includes('sesión')
      ) {
        assigningWorkspaceId = undefined
        stopMenuObserver()
        return
      }
    }
    const reference = Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')).find(
      button => button.closest('[role="menu"]') === menu,
    )
    // 有缓存模板时不必等当前菜单渲染出行：直接插到菜单内容容器顶部。
    const template = hostMenuRowTemplate
    let container: HTMLElement | null | undefined = reference?.parentElement?.parentElement
    if (container === undefined || container === null) {
      if (template === undefined) {
        startMenuObserver()
        return
      }
      container = (menu.firstElementChild as HTMLElement | null) ?? menu
    }
    if (reference !== undefined && template === undefined) {
      // 首次打开菜单：顺便把宿主菜单的模板记下来，后续就有了缓存。
      // 面板改用宿主 MenuSurface 原语渲染，这里只缓存行结构
    }
    if (reference !== undefined && hostMenuRowTemplate === undefined && !isOwnPanel(reference)) {
      hostMenuRowTemplate = reference.parentElement?.cloneNode(true) as HTMLElement | undefined
    }

    const workspaceId = assigningWorkspaceId
    if (workspaceId === undefined) {
      stopMenuObserver()
      return
    }
    const pinned = sectionOf(state, workspaceId) === PINNED_SECTION_ID

    const pinRow = buildMenuRow(reference, pinned ? iconPinned() : iconPin(), text(pinned ? 'sections.unpin' : 'sections.pin', pinned ? '取消置顶' : '置顶'), MENU_ITEM_ATTR, hostMenuRowTemplate)
    const sectionRow = buildMenuRow(reference, iconSection(), text('sections.menu', '分区'), MENU_ITEM_ATTR, hostMenuRowTemplate, '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 12L10 8L6 4"/></svg>')

    /**
     * 插到宿主菜单行所在的同一个父亲里、紧挨在第一条宿主行之前。
     *
     * 归档插件就是这么做的：先拿到宿主行的外层 wrapper，再把克隆行插进「wrapper 的父亲」。
     * 这样我们的行和宿主的行是亲兄弟，共用同一块菜单表面；换成自己猜容器的话，
     * 某些布局下（桌面端）拿到的会是外壳层，行就被渲染成一个独立浮层。
     */
    const hostWrap = reference?.parentElement ?? null
    const hostParent = hostWrap?.parentElement ?? container
    const insertBeforeNode = hostWrap !== null && hostWrap.parentElement === hostParent ? hostWrap : container.firstChild
    if (pinRow !== null) {
      const button = pinRow.querySelector('button')
      button?.addEventListener('click', event => {
        event.preventDefault()
        event.stopPropagation()
        closeMenusByEscape()
        commitExplicit(assignWorkspace(state, workspaceId, pinned ? DEFAULT_SECTION_ID : PINNED_SECTION_ID), [workspaceId])
      })
      hostParent.insertBefore(pinRow, insertBeforeNode)
    }
    if (sectionRow !== null) {
      const button = sectionRow.querySelector('button')
      const anchorButton = button
      if (anchorButton !== null) {
        // 宿主 MenuItemButton 不透传 aria-haspopup/aria-expanded，这里按等价语义补齐，
        // 让读屏知道这一行会展开二级菜单（与归档插件的做法一致）。
        anchorButton.setAttribute('aria-haspopup', 'menu')
        anchorButton.setAttribute('aria-expanded', assignExpanded ? 'true' : 'false')
        let hoverTimer: number | undefined
        const cancelHover = (): void => {
          if (hoverTimer === undefined) return
          window.clearTimeout(hoverTimer)
          hoverTimer = undefined
        }
        cancelAnchorLeave = cancelHover
        anchorButton.addEventListener('mouseenter', () => {
          cancelHover()
          // 指针从二级菜单移回本行：取消面板已排期的收起
          cancelPanelLeave?.()
          // 悬停即展开（和 Codex 的「移动到项目」一样），留 90ms 防误触。
          hoverTimer = window.setTimeout(() => {
            hoverTimer = undefined
            // 宿主可能自己把菜单摘掉（滚动/缩放/路由切换）：容器已脱离 DOM 时
            // 必须先清掉残留状态，否则这里的守卫会让二级菜单再也弹不出来。
            if (menuHost !== undefined && !menuHost.isConnected) closeSectionMenu()
            if (menuHost !== undefined && assignAnchor === anchorButton) return
            openAssignMenu(anchorButton, menu)
          }, 90)
        })
        anchorButton.addEventListener('mouseleave', () => {
          cancelHover()
          // 指针往右穿过空隙去二级菜单时不该收：留 180ms 宽限，二级菜单自己会续期。
          hoverTimer = window.setTimeout(() => {
            hoverTimer = undefined
            if (assignAnchor === anchorButton) closeSectionMenu()
          }, 180)
        })
        anchorButton.addEventListener('click', event => {
          event.preventDefault()
          event.stopPropagation()
          cancelHover()
          openAssignMenu(anchorButton, menu)
        })
      }
      // 插在「置顶」后面，保证顺序是 置顶 → 分区 → 宿主自己的项。
      hostParent.insertBefore(sectionRow, pinRow?.nextSibling ?? insertBeforeNode)
    }
    stopMenuObserver()
  }

  /** 让宿主菜单按它自己的 Escape 语义关闭，避免我们自己猜关闭逻辑。 */
  function closeMenusByEscape(): void {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  }

  let assigningWorkspaceId: string | undefined
  /** 宿主菜单表面与菜单行的克隆模板：分区菜单复用它们，样式才与原生一致。 */
  let hostMenuRowTemplate: HTMLElement | undefined
  /** 宿主菜单的外壳与内容容器：真正的底色/模糊画在 viewport 上，必须整层复用。 */
  let collapsed: Record<string, boolean> = readCollapsed()

  function openAssignMenu(anchor: HTMLElement, parentMenu?: HTMLElement): void {
    const workspaceId = assigningWorkspaceId
    if (workspaceId === undefined) return
    const current = sectionOf(state, workspaceId)
    /**
     * 只列「能移动过去」的目标：
     * - 当前所在的分区不列（移到自己那儿没意义）；
     * - 置顶也不列——父菜单里已经有独立的一行「置顶 / 取消置顶」，重复出现只会让人犹豫。
     */
    const items: Array<{ label: string; icon: string; onSelect: () => void }> = state.sections
      .filter(section => section.id !== current && section.id !== PINNED_SECTION_ID)
      .map(section => ({
        label: section.name,
        icon: iconSection(),
        onSelect: () => {
          closeSectionMenu()
          closeMenusByEscape()
          commitExplicit(assignWorkspace(state, workspaceId, section.id), [workspaceId])
        },
      }))
    items.push({
      label: text('sections.new', '新建分区'),
      icon: iconPlus(),
      onSelect: () => {
        closeSectionMenu()
        closeMenusByEscape()
        startCreateSection(undefined, workspaceId)
      },
    })
    openHostPanel(anchor, items, parentMenu)
    // 展开态在面板建立之后再落标记：openHostPanel 开头会 closeSectionMenu() 清标志，
    // 先设会被自己清掉（这也是菜单行重新注入后 aria-expanded 回退的原因）。
    if (menuHost !== undefined) {
      assignAnchor = anchor
      assignExpanded = true
      anchor.setAttribute('aria-expanded', 'true')
    }
  }

  /* ── 顺序同步 ── */

  /**
   * 消费正在等待中的新建工作区目标分区。
   * 只要 ids 中出现了 referenceState 尚未记录的新增工作区，且 pendingTargetSectionId 有效，
   * 即立刻消费并清除 pendingTargetSectionId（避免被后续写入吞掉或重复触发），同时自动展开目标分区。
   */
  function consumeTargetForNewIds(ids: readonly string[], referenceState: SectionsState): string | undefined {
    const target = pendingTargetSectionId
    if (target === undefined) return undefined
    const hasNew = ids.some(id => sectionOf(referenceState, id) === undefined)
    if (!hasNew) return undefined
    pendingTargetSectionId = undefined
    if (pendingTargetCleanupTimer !== undefined) {
      window.clearTimeout(pendingTargetCleanupTimer)
      pendingTargetCleanupTimer = undefined
    }
    if (collapsed[target] === true) {
      collapsed[target] = false
      persistCollapsed()
      const targetHeader = headers.get(target)
      if (targetHeader !== undefined) targetHeader.dataset.open = 'true'
    }
    return target
  }

  /** 新增项目进入指定或默认分区，删除项目及时裁剪；不改变既有成员的显式归属。 */
  function withHostWorkspaces(
    value: SectionsState,
    ids: readonly string[],
    fallbackSectionId: string = DEFAULT_SECTION_ID,
  ): SectionsState {
    let next = normalizeSections(value, ids)
    for (const id of ids) {
      if (sectionOf(next, id) === undefined) next = assignWorkspace(next, id, fallbackSectionId)
    }
    return next
  }

  /** 一次只执行一个确定的计划；请求未结束时绝不超时重发同一条写入。 */
  function startNextUpdate(): void {
    if (disposed || activeUpdate !== undefined) return
    const update = updates.shift()
    if (update === undefined) return
    const ids = knownIds()
    const original = new Set(flattenSections(update.next))
    const target = consumeTargetForNewIds(ids, update.next) ?? DEFAULT_SECTION_ID
    update.next = withHostWorkspaces(update.next, ids, target)
    const additions = ids.filter(id => !original.has(id))
    const movingIds =
      update.workspaceIds === undefined
        ? undefined
        : additions.length === 0
          ? update.workspaceIds
          : [...update.workspaceIds, ...additions]
    if (updates.length === 0) state = update.next
    activeUpdate = update
    if (list !== undefined && update.suppressMotion !== true) update.motion = new SectionLayoutMotion(list)
    const service = workspaces()
    const desired = flattenSections(update.next)
    const plannedMoves = planWorkspaceMoves(ids, desired, movingIds)
    if (update.suppressMotion === true && movingIds !== undefined && movingIds.length > 0 && plannedMoves.length > 0) {
      markRelocating(movingIds)
    }
    const write = async (): Promise<void> => {
      if (service === undefined) throw new Error('工作区服务未就绪')
      for (const move of plannedMoves) {
        if (disposed || activeUpdate !== update) return
        await insertWorkspace(service, move.workspaceId, move.beforeWorkspaceId)
      }
      if (disposed || activeUpdate !== update) return
      update.rpcDone = true
      syncNow(true)
    }
    void write().catch(() => {
      if (disposed || activeUpdate !== update) return
      // 不把失败意图保存，也不无限重试；后续菜单操作可从最后确认的归属重新开始。
      console.warn('[codex-ui:sections] 工作区移动失败，已撤销未确认的分区操作。')
      showAbortedNotice()
      updates.length = 0
      update.motion?.dispose()
      clearRelocating()
      activeUpdate = undefined
      state = committedState
      scheduleSync()
    })
    scheduleSync()
  }

  function scheduleSync(): void {
    if (disposed || rafId !== 0) return
    rafId = window.requestAnimationFrame(() => {
      rafId = 0
      syncNow()
    })
  }

  /** 缓存宿主菜单的表面类名与行结构，供分区菜单复用（任意宿主菜单都可以当模板）。 */
  /** 是不是我们自己画的面板（分区菜单）。宿主菜单模板绝不能取自它。 */
  function isOwnPanel(element: Element | null | undefined): boolean {
    return element instanceof Element && element.closest(`.${MENU_CLASS}`) !== null
  }

  function cacheHostMenuTemplate(): void {
    if (hostMenuRowTemplate !== undefined && hostMenuRowTemplate.isConnected) {
      // 已缓存的模板就是新鲜节点，不必重取。
      return
    }
    const menu = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]')).find(
      item =>
        item.querySelector('button[role="menuitem"]') !== null &&
        !isOwnPanel(item) &&
        item.closest('[data-shortcut-modal="settings"]') === null,
    )
    const reference = menu?.querySelector<HTMLButtonElement>('button[role="menuitem"]')
    const wrapper = reference?.parentElement
    if (menu === undefined || reference === undefined || wrapper === undefined || wrapper === null) return
    hostMenuRowTemplate = wrapper.cloneNode(true) as HTMLElement
  }

  function syncNow(allowRevealRelocating: boolean = true): void {
    if (disposed || syncing) return
    cacheHostMenuTemplate()
    if (!sectionsLoaded) return
    const next = findWorkspaceList(document)
    if (next === undefined) {
      detachHeaders()
      removeHostCreateSectionButton()
      disconnectRegionObserver()
      list = undefined
      ensureBootPolling()
      return
    }
    stopBootPolling()
    list = next
    attachRegionObserver(next)
    syncHostCreateSectionButton(next)
    if (!wired) {
      wired = true
      subscribeWorkspaces()
      startCollapseObserver()
    }
    syncing = true
    try {
      const order = domOrder()
      const ids = knownIds()
      const update = activeUpdate
      if (update !== undefined) {
        if (update.rpcDone && sameVisibleOrder(ids, order)) {
          const original = new Set(flattenSections(update.next))
          const target = consumeTargetForNewIds(ids, update.next) ?? DEFAULT_SECTION_ID
          const normalized = withHostWorkspaces(update.next, ids, target)
          if (!sameOrder(flattenSections(normalized), flattenSections(update.next))) {
            update.next = reconcileHostOrder(normalized, ids, target).state
            state = reconcileHostOrder(withHostWorkspaces(state, ids, target), ids, target).state
            update.motion?.dispose()
            update.motion = undefined
            update.layoutDone = false
            const additions = ids.filter(id => !original.has(id))
            const moves = planWorkspaceMoves(ids, flattenSections(update.next), additions)
            if (moves.length > 0) {
              const service = workspaces()
              if (service === undefined) throw new Error('工作区服务未就绪')
              update.rpcDone = false
              if (update.suppressMotion === true && additions.length > 0) markRelocating(additions)
              void (async () => {
                for (const move of moves) await insertWorkspace(service, move.workspaceId, move.beforeWorkspaceId)
                if (activeUpdate !== update || disposed) return
                update.rpcDone = true
                scheduleSync()
              })().catch(() => {
                console.warn('[codex-ui:sections] 同步新工作区顺序失败。')
                if (activeUpdate !== update || disposed) return
                updates.length = 0
                clearRelocating()
                activeUpdate = undefined
                state = committedState
                scheduleSync()
              })
              return
            }
          }
        }
        const desired = flattenSections(update.next)
        const idsSet = new Set(ids)
        const orderSet = new Set(order)
        const relocatingInDom = Array.from(relocatingIds).every(id => !idsSet.has(id) || orderSet.has(id))
        const settled =
          sameOrder(ids, desired) &&
          sameVisibleOrder(desired, order) &&
          relocatingInDom &&
          (relocatingIds.size === 0 || update.rpcDone)
        // 服务快照与 DOM 必须同时追平（且新插入节点已出现在 DOM 中）；
        // 在此期间若存在 relocatingIds，必须持续压制宿主 AnimatedRows 位移动画并维持标题忽略暂隐节点，
        // 避免 create() 的滞后流帧把「置顶」拖入「A 分组」导致全部分组闪跳。
        if (!settled) {
          if (relocatingIds.size > 0) {
            cancelHostRowAnimations(list)
            placeHeaders(collectProjectBlocks(list, list), update.next)
            recordHeaderOffsets()
          }
          return
        }
        // 仅在 DOM 提交完成后的路径（MutationObserver / rAF）解除暂隐并重排标题，
        // 绝不在 subscribeWorkspaces 的提交前微任务中解除，彻底杜绝 AnimatedRows 读到 (0, 0) 空矩形。
        if (relocatingIds.size > 0) {
          if (!allowRevealRelocating) return
          cancelHostRowAnimations(list)
          clearRelocating()
        }
        if (!update.layoutDone) {
          update.layoutDone = true
          const layout = (): void => {
            placeHeaders(collectProjectBlocks(list!, list), update.next)
            recordHeaderOffsets()
          }
          const finished = update.motion?.play(layout)
          if (finished === undefined) layout()
          void (finished ?? Promise.resolve()).then(() => {
            if (disposed || activeUpdate !== update) return
            update.motionDone = true
            syncNow(allowRevealRelocating)
          })
        }
        if (update.rpcDone && update.motionDone) {
          committedState = update.next
          state = update.next
          persist(committedState)
          activeUpdate = undefined
          startNextUpdate()
        }
        return
      }
      // React 还没提交快照对应的行时保持当前布局，等 MutationObserver 再来。
      if (!sameVisibleOrder(ids, order) || order.length === 0) return
      const before = serializeSections(state)
      state = normalizeSections(state, ids)
      if (!baselineSet) {
        baselineSet = true
        const target = consumeTargetForNewIds(ids, state) ?? DEFAULT_SECTION_ID
        for (const id of ids) {
          if (sectionOf(state, id) === undefined) state = assignWorkspace(state, id, target)
        }
        committedState = state
        if (!sameOrder(flattenSections(state), ids)) {
          commitExplicit(state)
          return
        }
      } else {
        // 空闲时先识别本轮新出现的工作区，再结合挂起的目标分区做归属校验。
        // 真实宿主（dsh-workspace）新建工作区会直接 prepend 到列表首位（即「置顶」之上）；
        // 因此只要新增导致平铺顺序与宿主不一致（含落在 DEFAULT_SECTION_ID 或全局新建），
        // 必须先发 RPC 将新增工作区物理移入归属分区，绝不能提前按未重排的 DOM 放置标题，更不能跳过 DEFAULT_SECTION_ID。
        const newIds = ids.filter(id => sectionOf(state, id) === undefined)
        const target = consumeTargetForNewIds(ids, state)
        const reconciled = reconcileHostOrder(state, ids, target ?? DEFAULT_SECTION_ID)
        state = reconciled.state
        if (newIds.length > 0) {
          committedState = state
          persist()
          if (!sameOrder(flattenSections(state), ids)) {
            // 方案 A：新工作区归位不叠插件 SectionLayoutMotion，避免与宿主 AnimatedRows 双动画打架造成二次闪烁
            commitExplicit(state, newIds, true)
            if (relocatingIds.size > 0) {
              cancelHostRowAnimations(list)
              placeHeaders(collectProjectBlocks(list, list), state)
              recordHeaderOffsets()
            }
            return
          }
        }
      }
      committedState = state
      if (serializeSections(state) !== before) persist()
      placeHeaders(collectProjectBlocks(list, list))
      if (relocatingIds.size === 0 && animatingSections.size === 0) {
        syncHeadersWithHostMotion(list)
      } else {
        recordHeaderOffsets()
      }
    } finally {
      syncing = false
    }
  }

  /** 可见行必须是快照的有序子集；未渲染的项目仍由完整快照维护。 */
  function sameVisibleOrder(all: readonly string[], visible: readonly string[]): boolean {
    const shown = new Set(visible)
    return shown.size === visible.length && sameOrder(all.filter(id => shown.has(id)), visible)
  }

  /** 两个顺序是否逐项一致。 */
  function sameOrder(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length && left.every((id, index) => id === right[index])
  }

  const MENU_OBSERVER_TIMEOUT_MS = 500

  function stopMenuObserver(): void {
    menuObserver?.disconnect()
    menuObserverActive = false
    if (menuObserverTimer !== undefined) {
      window.clearTimeout(menuObserverTimer)
      menuObserverTimer = undefined
    }
    if (menuRetryTimer !== undefined) {
      window.clearTimeout(menuRetryTimer)
      menuRetryTimer = undefined
    }
  }

  function startMenuObserver(): void {
    if (disposed || assigningWorkspaceId === undefined || menuObserverActive) return
    if (menuObserver === undefined) {
      menuObserver = new MutationObserver(mutations => {
        if (disposed || assigningWorkspaceId === undefined) {
          stopMenuObserver()
          return
        }
        // 仅在等待宿主菜单 portal 的短窗口内检查 addedNodes 是否出现菜单节点；
        // 命中后再调用 injectMenuEntry()，避免窗口内高频流式输出触发无意义的全树 querySelector。
        for (const mutation of mutations) {
          for (const node of Array.from(mutation.addedNodes)) {
            if (
              node instanceof Element &&
              (node.matches('[role="menu"], [role="menuitem"]') ||
                node.querySelector('[role="menu"], [role="menuitem"]') !== null)
            ) {
              injectMenuEntry()
              return
            }
          }
        }
      })
    }
    menuObserverActive = true
    menuObserver.observe(document.body, {
      childList: true,
      subtree: true,
    })
    menuObserverTimer = window.setTimeout(() => {
      menuObserverTimer = undefined
      stopMenuObserver()
    }, MENU_OBSERVER_TIMEOUT_MS)
  }

  /**
   * 沿与 isWorkspaceRegion 相同的 4 层启发式定位工作区区块容器，仅用于收敛 MutationObserver 观察面；
   * 绝不返回 document.body / document.documentElement，防止主对话区流式输出触发观察器回调。
   */
  function findWorkspaceRegionRoot(targetList: HTMLElement): HTMLElement {
    let node: HTMLElement | null = targetList.parentElement
    for (
      let level = 0;
      level < 4 && node !== null && node !== document.body && node !== document.documentElement;
      level += 1
    ) {
      const header = node.querySelector<HTMLElement>('[class*="sectionHeader"]')
      if (header !== null) {
        const actions = header.querySelector<HTMLElement>('[class*="headerActions"]')
        if (actions !== null && actions.querySelectorAll('button').length >= 1) return node
      }
      node = node.parentElement
    }
    const parent = targetList.parentElement
    if (parent !== null && parent !== document.body && parent !== document.documentElement) return parent
    return targetList
  }

  function collectRegionAncestors(region: HTMLElement): HTMLElement[] {
    const ancestors: HTMLElement[] = []
    let ancestor: HTMLElement | null = region.parentElement
    while (ancestor !== null) {
      ancestors.push(ancestor)
      if (ancestor === document.body) break
      ancestor = ancestor.parentElement
    }
    return ancestors
  }

  function sameElements(left: readonly HTMLElement[], right: readonly HTMLElement[]): boolean {
    return left.length === right.length && left.every((el, index) => el === right[index])
  }

  function isOwnSectionNode(node: Node): boolean {
    return (
      node instanceof Element &&
      (node.matches(`.${HEADER_CLASS}`) ||
        node.closest(`.${HEADER_CLASS}`) !== null ||
        node.matches(`button[data-dcu-action="${CREATE_SECTION_ACTION}"]`) ||
        node.closest(`button[data-dcu-action="${CREATE_SECTION_ACTION}"]`) !== null ||
        node.matches(`[${MENU_ITEM_ATTR}], [data-dcu-sections-wait]`) ||
        node.closest(`[${MENU_ITEM_ATTR}], [data-dcu-sections-wait]`) !== null)
    )
  }

  function isOwnSectionMutation(mutation: MutationRecord): boolean {
    if (mutation.target instanceof Element && isOwnSectionNode(mutation.target)) return true
    if (mutation.type !== 'childList') return false
    const total = mutation.addedNodes.length + mutation.removedNodes.length
    if (total === 0) return false
    for (const node of Array.from(mutation.addedNodes)) {
      if (!isOwnSectionNode(node)) return false
    }
    for (const node of Array.from(mutation.removedNodes)) {
      if (!isOwnSectionNode(node)) return false
    }
    return true
  }

  function disconnectRegionObserver(): void {
    regionObserver?.disconnect()
    ancestorObserver?.disconnect()
    observedRegion = undefined
    observedAncestors = []
  }

  function attachRegionObserver(targetList: HTMLElement): void {
    const region = findWorkspaceRegionRoot(targetList)
    const ancestors = collectRegionAncestors(region)
    const regionUnchanged = observedRegion === region && regionObserver !== undefined
    const ancestorsUnchanged = sameElements(observedAncestors, ancestors) && ancestorObserver !== undefined
    if (regionUnchanged && ancestorsUnchanged) return
    if (!regionUnchanged) {
      if (regionObserver === undefined) {
        regionObserver = new MutationObserver(mutations => {
          if (disposed) return
          let touched = false
          for (const mutation of mutations) {
            if (mutation.type !== 'childList') continue
            if (isOwnSectionMutation(mutation)) continue
            touched = true
            break
          }
          if (!touched) return
          // 新工作区归位/事务等待期间保持提交前即刻收敛，常规空闲变动统一合并到 rAF，
          // 不再在 MutationObserver 回调里同步调用 syncHeadersWithHostMotion 读取 offsetTop/offsetParent。
          if (activeUpdate !== undefined || knownIds().some(id => sectionOf(state, id) === undefined)) {
            syncNow(true)
          } else {
            scheduleSync()
          }
        })
      } else {
        regionObserver.disconnect()
      }
      observedRegion = region
      regionObserver.observe(region, {
        childList: true,
        subtree: true,
      })
    }
    if (!ancestorsUnchanged) {
      if (ancestorObserver === undefined) {
        ancestorObserver = new MutationObserver(() => {
          if (disposed) return
          // 仅在直接子节点变化导致 list 脱离文档或 region 祖先链变化（同步搬家）时触发同步；不开 subtree。
          if (
            list === undefined ||
            !list.isConnected ||
            observedRegion === undefined ||
            !sameElements(observedAncestors, collectRegionAncestors(observedRegion))
          ) {
            scheduleSync()
          }
        })
      } else {
        ancestorObserver.disconnect()
      }
      observedAncestors = ancestors
      for (const ancestor of ancestors) {
        ancestorObserver.observe(ancestor, { childList: true })
      }
    }
  }

  function startCollapseObserver(): void {
    if (collapseObserver !== undefined) return
    collapseObserver = new MutationObserver(() => {
      if (disposed) return
      scheduleSync()
    })
    collapseObserver.observe(document.body, {
      attributes: true,
      subtree: true,
      attributeFilter: ['data-sidebar-collapsed'],
    })
  }

  function stopBootPolling(): void {
    if (bootTimer !== undefined) {
      window.clearInterval(bootTimer)
      bootTimer = undefined
    }
  }

  function ensureBootPolling(): void {
    if (disposed || bootTimer !== undefined) return
    bootTimer = window.setInterval(() => {
      if (disposed) return
      if (findWorkspaceList(document) === undefined) return
      stopBootPolling()
      scheduleSync()
    }, 200)
  }

  function subscribeWorkspaces(): void {
    const service = workspaces()
    if (service === undefined) return
    try {
      unsubscribe = service.list.subscribe(() => {
        if (!disposed && knownIds().some(id => sectionOf(state, id) === undefined)) syncNow(false)
        else scheduleSync()
      })
    } catch {
      unsubscribe = undefined
    }
  }

  // 首轮：等宿主把树挂上来（可能晚于插件激活）。
  ensureBootPolling()
  void loadStateFromHost()
  scheduleSync()

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    if (activeInstance === dispose) activeInstance = undefined
    stopBootPolling()
    if (rafId !== 0) window.cancelAnimationFrame(rafId)
    if (pendingTargetCleanupTimer !== undefined) window.clearTimeout(pendingTargetCleanupTimer)
    clearRelocating()
    stopMenuObserver()
    disconnectRegionObserver()
    collapseObserver?.disconnect()
    clearWriteWait()
    updates.length = 0
    activeUpdate?.motion?.dispose()
    activeUpdate = undefined
    document.removeEventListener('dragstart', onWorkspaceDragStart, true)
    document.removeEventListener('dragover', onWorkspaceDragOver, true)
    document.removeEventListener('drop', onWorkspaceDrop, true)
    document.removeEventListener('dragend', onWorkspaceDragEnd, true)
    document.removeEventListener('keydown', onKeydownToCloseSectionMenu, true)
    document.removeEventListener('pointerdown', onPointerdownToCloseSectionMenu, true)
    document.removeEventListener('pointerdown', onPointerdownToPrepareMenu, true)
    document.removeEventListener('click', onClickToPrepareMenu, true)
    document.removeEventListener('click', onDocumentClickClearPending, true)
    document.removeEventListener('keydown', onDocumentKeydownClearPending, true)
    document.removeEventListener('contextmenu', onContextMenuToPrepareMenu, true)
    document.removeEventListener('scroll', onScrollForSticky, true)
    if (stickyRaf !== 0) window.cancelAnimationFrame(stickyRaf)
    unsubscribeDirectoryFlow?.()
    unsubscribe?.()

    if (activeCreatingRow !== null) {
      activeCreatingRow.remove()
      activeCreatingRow = null
    }
    removeHostCreateSectionButton()
    closeSectionMenu()
    void flushSectionsSave()
    for (const header of headers.values()) header.remove()
    headers.clear()
    document.body.removeAttribute('data-dcu-dragging-section-target')
    document.body.removeAttribute('data-dcu-drag-blocked')
    for (const block of Array.from(document.querySelectorAll<HTMLElement>('[data-dcu-section-member]'))) {
      block.removeAttribute('data-dcu-section-member')
      block.removeAttribute('data-dcu-section-hidden')
    }
  }
  activeInstance = dispose
  return dispose
}

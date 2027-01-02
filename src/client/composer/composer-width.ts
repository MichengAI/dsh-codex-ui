export const COMPOSER_MIN_WIDTH = 640
export const COMPOSER_EDGE_BUDGET = 176
const WIDTH_PREF_KEY = 'dsh.conversation.contentWidth'
const ABSOLUTE_PX_PATTERN = /^\d+(?:\.\d+)?px$/
/**
 * 新建页拖柄唯一允许写入的变量。
 *
 * 宿主宽度变量（`--dsh-chat-user-width` / `--dsh-chat-content-width`）由 DSH 自己发布：0.2.2-rc.5 发布到
 * 会话根节点，0.2.3-alpha.2 起改为只发布到正文节点并注册为不继承；未设置偏好时宿主会移除行内
 * `--dsh-chat-user-width`，由 CSS `clamp(...)` 计算自适应宽度（0.4.x 为 680px～880px）。
 * 插件若把值写进宿主变量，行内样式会盖住宿主之后的重算（Issue #115）；若未拖拽前打上
 * `data-dcu-hero-width` 标记，则会把新建页强行锁成兜底宽度（Issue #136）。
 * 因此未接管时这里只把宿主计算出的绝对 px 宽度只读镜像到私有变量供拖柄定位，
 * 仅在用户真实拖拽移动或键盘调整时才打上 `data-dcu-hero-width` 启用 `[data-phase=hero]` 映射规则。
 */
const HERO_WIDTH_VAR = '--dcu-hero-chat-width'

/** 仅接受正数绝对 px 长度，过滤 `initial`、`clamp(...)`、空串与 `0px` 占位值。 */
function parsePxLength(raw: string | null | undefined): string | undefined {
  const value = raw?.trim() ?? ''
  if (!ABSOLUTE_PX_PATTERN.test(value)) return undefined
  return Number.parseFloat(value) > 0 ? value : undefined
}

/** 新建页没有宿主 WidthHandle，补充同一宽度偏好的拖拽入口（启动时不写入宿主默认偏好）。 */
export function observeHeroWidthHandles(label: string): () => void {
  const mounted = new Map<HTMLElement, () => void>()
  const style = document.createElement('style')
  style.textContent = `[data-phase=hero]:has([data-conversation-scroll]){position:relative}[data-dcu-width-handle]{position:absolute;top:0;bottom:0;width:32px;padding:0;border:0;background:transparent;cursor:col-resize;touch-action:none;z-index:100;outline-offset:-5px}[data-dcu-width-handle=left]{right:calc(50% + var(--dcu-hero-chat-width, 640px) / 2 + 16px)}[data-dcu-width-handle=right]{left:calc(50% + var(--dcu-hero-chat-width, 640px) / 2 + 16px)}[data-dcu-width-handle]::after{content:'';position:absolute;top:calc(var(--dcu-pointer-y,50%) - 50px);height:100px;width:3px;left:14px;border-radius:3px;background:linear-gradient(transparent,var(--dsw-alias-scrollbar-hover-l1,#888),transparent);opacity:0}[data-dcu-width-handle]:hover::after,[data-dcu-width-handle]:focus-visible::after,[data-dcu-width-handle][data-dragging]::after{opacity:1}[data-phase=hero]:has([data-conversation-composer-overlay]) [data-dcu-width-handle]{display:none}`
  document.head.append(style)
  const sync = () => {
    for (const [root, dispose] of mounted) {
      if (!root.isConnected || root.dataset.phase !== 'hero') { dispose(); mounted.delete(root) }
    }
    for (const root of document.querySelectorAll<HTMLElement>('[data-phase=hero]')) {
      if (mounted.has(root) || !root.querySelector('[data-conversation-scroll]')) continue
      const body = root.querySelector<HTMLElement>('[class*="_body"]:has([data-conversation-scroll])') ?? root.querySelector<HTMLElement>('[class*="_body"]')
      const clamp = (value: number) => Math.min(Math.max(COMPOSER_MIN_WIDTH, value), Math.max(COMPOSER_MIN_WIDTH, root.clientWidth - COMPOSER_EDGE_BUDGET))
      const stored = () => {
        try { return localStorage.getItem(WIDTH_PREF_KEY) ?? undefined }
        catch { return undefined }
      }
      /** 读取宿主真实渲染宽度：优先 body（0.2.3+/0.4.x），再回退 root（兼容 0.2.2-rc.x）。 */
      const readHostPx = (): string | undefined => {
        const candidates = [
          body ? getComputedStyle(body).getPropertyValue('--dsh-chat-content-width') : '',
          body?.style.getPropertyValue('--dsh-chat-user-width') ?? '',
          root.style.getPropertyValue('--dsh-chat-user-width'),
          getComputedStyle(root).getPropertyValue('--dsh-chat-user-width'),
          getComputedStyle(root).getPropertyValue('--dsh-chat-content-width'),
        ]
        for (const candidate of candidates) {
          const parsed = parsePxLength(candidate)
          if (parsed !== undefined) return parsed
        }
        return undefined
      }
      let committedWidth: number | undefined
      let activeDrags = 0
      /** 未接管时只读同步宿主宽度供拖柄定位；已接管态下按视口上限夹紧并支持扩回恢复，绝不改写 localStorage。 */
      const syncHostHandleWidth = () => {
        if (root.hasAttribute('data-dcu-hero-width')) {
          if (activeDrags > 0 || root.clientWidth <= 0) return
          const own = root.style.getPropertyValue(HERO_WIDTH_VAR)
          const ownPx = Number.parseFloat(parsePxLength(own) ?? '')
          const base = committedWidth ?? (Number.isFinite(ownPx) ? ownPx : undefined)
          if (base === undefined) return
          const desired = `${clamp(base)}px`
          if (own !== desired) {
            root.style.setProperty(HERO_WIDTH_VAR, desired)
          }
          return
        }
        const hostWidth = readHostPx()
        if (hostWidth === undefined) {
          root.style.removeProperty(HERO_WIDTH_VAR)
          return
        }
        if (root.style.getPropertyValue(HERO_WIDTH_VAR) !== hostWidth) {
          root.style.setProperty(HERO_WIDTH_VAR, hostWidth)
        }
      }
      const current = () => {
        const own = root.style.getPropertyValue(HERO_WIDTH_VAR)
        // 已在本节点接管拖拽：沿用私有变量作为起点；否则优先读宿主真实渲染宽度，再回退 localStorage 与最小值。
        const raw = root.hasAttribute('data-dcu-hero-width')
          ? own || readHostPx() || stored()
          : readHostPx() || stored()
        return clamp(Number.parseFloat(raw ?? '') || COMPOSER_MIN_WIDTH)
      }
      const publish = (width: number, save: boolean) => {
        const value = clamp(width)
        // 先写值再打标记：标记一出现映射就生效，避免闪一帧没有有效值的中间态。
        root.style.setProperty(HERO_WIDTH_VAR, `${value}px`)
        root.dataset.dcuHeroWidth = ''
        if (save) {
          committedWidth = value
          try { localStorage.setItem(WIDTH_PREF_KEY, String(value)) }
          catch (error) { console.warn('[codex-ui] 无法保存输入区宽度。', error) }
        }
      }
      syncHostHandleWidth()
      // Electron 后台可能暂停 rAF：用 ResizeObserver + resize + 作用域内 style 变更监听同步拖柄位置。
      const resizeObserver = typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(syncHostHandleWidth)
        : undefined
      resizeObserver?.observe(root)
      if (body && body !== root) resizeObserver?.observe(body)
      const styleObserver = new MutationObserver(syncHostHandleWidth)
      styleObserver.observe(root, { attributes: true, attributeFilter: ['style'] })
      if (body && body !== root) styleObserver.observe(body, { attributes: true, attributeFilter: ['style'] })
      window.addEventListener('resize', syncHostHandleWidth)
      const abortDrags: Array<() => void> = []
      const handles = ['left', 'right'].map(side => {
        const handle = document.createElement('button')
        handle.type = 'button'
        handle.dataset.dcuWidthHandle = side
        handle.setAttribute('aria-label', label)
        let origin = 0
        let initial = COMPOSER_MIN_WIDTH
        let dragging = false
        let moved = false
        let hadTakeover = false
        let previousHeroVar = ''
        let pointerId: number | undefined
        // 最后一次真正拖到的宽度：窗口外松开时用它结算，而不是用「重新进窗」那一帧的坐标。
        let last = COMPOSER_MIN_WIDTH
        const delta = (event: PointerEvent) => initial + (event.clientX - origin) * (side === 'right' ? 2 : -2)
        // 拖拽期间 keydown 被忽略、预览不落盘，committedWidth 不会被修改，只需回滚接管标记与行内变量。
        const rollbackPreview = () => {
          if (hadTakeover) {
            if (previousHeroVar) root.style.setProperty(HERO_WIDTH_VAR, previousHeroVar)
            else root.style.removeProperty(HERO_WIDTH_VAR)
          } else {
            delete root.dataset.dcuHeroWidth
            syncHostHandleWidth()
          }
        }
        // 拖拽状态机放在 window 上：setPointerCapture 在部分宿主/窗口未聚焦时会抛错，
        // 只挂 handle 自己的 pointermove 会让拖拽彻底失灵（拖动无反应）。window 监听不依赖捕获。
        const onWindowMove = (event: PointerEvent) => {
          if (!dragging || event.pointerId !== pointerId) return
          // 在窗口外松开时 pointerup 不会被投递，只剩一串 buttons=0 的 move：
          // 这里按最后拖到的宽度结算（若最后停回原点则回滚，与窗内松开一致），不使用重新进窗坐标。
          if (event.buttons === 0) {
            if (moved) {
              if (last === initial) rollbackPreview()
              else publish(last, true)
            }
            finish()
            return
          }
          if (!moved && event.clientX === origin) return
          moved = true
          last = delta(event)
          publish(last, false)
        }
        const onWindowEnd = (event: PointerEvent) => {
          if (!dragging || event.pointerId !== pointerId) return
          // 纯按下未移动或拖出后精确回到原点：视为取消，不接管、不落盘（对齐宿主 ConversationWidthControls.tsx:118）。
          if (event.clientX === origin) {
            if (moved) rollbackPreview()
          } else {
            publish(delta(event), true)
          }
          finish()
        }
        const onWindowCancel = (event: PointerEvent) => {
          if (!dragging || event.pointerId !== pointerId) return
          if (moved) rollbackPreview()
          finish()
        }
        const finish = () => {
          if (dragging) {
            dragging = false
            activeDrags = Math.max(0, activeDrags - 1)
          }
          moved = false
          pointerId = undefined
          delete handle.dataset.dragging
          window.removeEventListener('pointermove', onWindowMove)
          window.removeEventListener('pointerup', onWindowEnd)
          window.removeEventListener('pointercancel', onWindowCancel)
        }
        abortDrags.push(finish)
        handle.addEventListener('pointerdown', event => {
          if (event.button !== 0 || dragging) return
          event.preventDefault()
          origin = event.clientX
          initial = current()
          last = initial
          moved = false
          hadTakeover = root.hasAttribute('data-dcu-hero-width')
          previousHeroVar = root.style.getPropertyValue(HERO_WIDTH_VAR)
          dragging = true
          activeDrags += 1
          pointerId = event.pointerId
          handle.dataset.dragging = ''
          try { handle.setPointerCapture(event.pointerId) } catch { /* 捕获失败不影响 window 监听 */ }
          window.addEventListener('pointermove', onWindowMove)
          window.addEventListener('pointerup', onWindowEnd)
          window.addEventListener('pointercancel', onWindowCancel)
        })
        handle.addEventListener('pointermove', event => {
          handle.style.setProperty('--dcu-pointer-y', `${event.clientY - handle.getBoundingClientRect().top}px`)
        })
        handle.addEventListener('lostpointercapture', event => {
          // 捕获被系统收回（窗口失焦、设备切换）时：已移动则按最后拖到的宽度落定，未移动则不接管不落盘。
          if (!dragging || event.pointerId !== pointerId) return
          if (moved) publish(last, true)
          finish()
        })
        handle.addEventListener('keydown', event => {
          // 拖拽进行中忽略键盘调宽，避免 localStorage / committedWidth 与 rollbackPreview 不一致。
          if (activeDrags > 0 || !['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) return
          event.preventDefault()
          const step = (event.key === 'ArrowRight' ? 1 : -1) * (side === 'right' ? 1 : -1) * 20
          publish(event.key === 'Home' ? COMPOSER_MIN_WIDTH : current() + step, true)
        })
        root.append(handle)
        return handle
      })
      mounted.set(root, () => {
        window.removeEventListener('resize', syncHostHandleWidth)
        resizeObserver?.disconnect()
        styleObserver.disconnect()
        abortDrags.forEach(stop => stop())
        handles.forEach(handle => handle.remove())
        root.style.removeProperty(HERO_WIDTH_VAR)
        delete root.dataset.dcuHeroWidth
      })
    }
  }
  const observer = new MutationObserver(sync)
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-phase'] })
  sync()
  return () => { observer.disconnect(); mounted.forEach(dispose => dispose()); mounted.clear(); style.remove() }
}

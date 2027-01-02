import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as composerWidth from '../src/client/composer/composer-width.ts'
import { observeHeroWidthHandles, COMPOSER_MIN_WIDTH, COMPOSER_EDGE_BUDGET } from '../src/client/composer/composer-width.ts'
import { observeComposerEnhancements } from '../src/client/composer/index.tsx'
import { setSubPluginEnabled } from '../src/client/composer/prediction-state.ts'

const WIDTH_PREF_KEY = 'dsh.conversation.contentWidth'
const originalFetch = globalThis.fetch
const originalResizeObserver = globalThis.ResizeObserver

/** 搭一个新建页骨架：新建页拖柄只认 `[data-phase=hero]` 且含会话滚动区。 */
function mountHero(): HTMLElement {
  document.body.innerHTML = '<main data-phase="hero"><div class="_body"><div data-conversation-scroll></div></div></main>'
  return document.querySelector<HTMLElement>('main')!
}

/** jsdom 的 MouseEvent 不带 pointerId，用同名只读属性补上。 */
function pointer(type: string, init: { x: number; buttons: number; id?: number }) {
  const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: init.x, buttons: init.buttons })
  Object.defineProperty(event, 'pointerId', { value: init.id ?? 1 })
  return event
}

function fakeComposerCtx(): any {
  return {
    locale: { bind: () => (key: string) => key },
    slots: {
      inject: () => () => {},
      register: () => () => {},
    },
    get: () => undefined,
    uiWorkspace: { pickDirectory: async () => null },
    workspaces: { create: async () => undefined },
  }
}

beforeEach(() => {
  localStorage.clear()
  document.body.innerHTML = ''
})

afterEach(() => {
  globalThis.fetch = originalFetch
  if (originalResizeObserver === undefined) {
    delete (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver
  } else {
    globalThis.ResizeObserver = originalResizeObserver
  }
  vi.restoreAllMocks()
  document.getElementById('dcu-composer-enhancements-style')?.remove()
  setSubPluginEnabled(true)
})

/** 宿主宽度变量归宿主所有；插件只能写自己的私有变量，未拖拽前不得抢占宿主默认宽度。 */
describe('新建页拖柄与宿主宽度变量的边界', () => {
  it('composer 激活流程不写入 dsh.conversation.contentWidth，且不再导出 initializeComposerWidth', () => {
    expect('initializeComposerWidth' in composerWidth).toBe(false)
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ enabled: true, prediction: true }),
    }) as unknown as typeof fetch

    const dispose = observeComposerEnhancements(fakeComposerCtx())
    try {
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()
    } finally {
      dispose()
    }
  })

  it('无偏好且无行内发布时，挂载不打 data-dcu-hero-width、不写入偏好，仅只读同步 body 计算宽度', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    // 模拟 0.4.x：root 重置为 initial，body 通过 CSS 公式算出 880px，且无行内 --dsh-chat-user-width
    root.style.setProperty('--dsh-chat-content-width', 'initial')
    body.style.setProperty('--dsh-chat-content-width', '880px')

    const stop = observeHeroWidthHandles('调整宽度')
    try {
      expect(root.querySelectorAll('[data-dcu-width-handle]')).toHaveLength(2)
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('880px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()
      expect(body.style.getPropertyValue('--dsh-chat-user-width')).toBe('')
      expect(root.style.getPropertyValue('--dsh-chat-user-width')).toBe('')
    } finally {
      stop()
    }
  })

  it('宿主宽度未解析为合法绝对 px 时删除私有变量而非回退写入 640px', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    root.style.setProperty('--dcu-hero-chat-width', '777px')
    body.style.setProperty('--dsh-chat-content-width', 'clamp(680px, 64vw, 880px)')
    const stop = observeHeroWidthHandles('调整宽度')
    try {
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()
      // 0px 属于 @property 初始占位值，也不得当作真实渲染宽度写入
      body.style.setProperty('--dsh-chat-content-width', '0px')
      window.dispatchEvent(new Event('resize'))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('')
    } finally {
      stop()
    }
  })

  it('未接管时窗口尺寸或 body 宽度变化会同步更新 --dcu-hero-chat-width', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    body.style.setProperty('--dsh-chat-content-width', '880px')

    const stop = observeHeroWidthHandles('调整宽度')
    try {
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('880px')
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)

      body.style.setProperty('--dsh-chat-content-width', '720px')
      window.dispatchEvent(new Event('resize'))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('720px')
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()
    } finally {
      stop()
    }
  })

  it('只写插件私有变量，绝不覆盖宿主宽度变量', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    localStorage.setItem(WIDTH_PREF_KEY, '900')
    const stop = observeHeroWidthHandles('调整宽度')
    try {
      expect(root.querySelectorAll('[data-dcu-width-handle]')).toHaveLength(2)
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      // jsdom 未加载宿主 CSS，未解析出 px 时不得塞入 640px
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('')
      for (const el of [root, body]) {
        expect(el.style.getPropertyValue('--dsh-chat-user-width')).toBe('')
        expect(el.style.getPropertyValue('--dsh-chat-content-width')).toBe('')
        expect(el.style.getPropertyValue('--dsh-conversation-column-width')).toBe('')
      }
    } finally {
      stop()
    }
  })

  it('注销时清掉插件私有变量与监听器，宿主变量始终保持未被占用', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    body.style.setProperty('--dsh-chat-content-width', '880px')
    const removeResizeSpy = vi.spyOn(window, 'removeEventListener')
    const stop = observeHeroWidthHandles('调整宽度')
    expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('880px')
    stop()
    expect(root.querySelectorAll('[data-dcu-width-handle]')).toHaveLength(0)
    expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
    expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('')
    expect(root.style.getPropertyValue('--dsh-chat-user-width')).toBe('')
    expect(body.style.getPropertyValue('--dsh-chat-user-width')).toBe('')
    expect(removeResizeSpy.mock.calls.some(call => call[0] === 'resize')).toBe(true)
  })

  it('离开 hero 相位时彻底清理拖柄、私有变量与接管标记', async () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    body.style.setProperty('--dsh-chat-content-width', '880px')
    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 540, buttons: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 540, buttons: 0 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('960px')

      root.dataset.phase = 'active'
      await Promise.resolve()
      expect(root.querySelectorAll('[data-dcu-width-handle]')).toHaveLength(0)
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('')
    } finally {
      stop()
    }
  })

  it('兼容 0.2.2-rc.x：仅在 root 发布宽度时只读同步定位并作为拖拽起点', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    root.style.setProperty('--dsh-chat-user-width', '1100px')
    const stop = observeHeroWidthHandles('调整宽度')
    try {
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('1100px')
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(body.style.getPropertyValue('--dsh-chat-user-width')).toBe('')

      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 520, buttons: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 520, buttons: 0 }))
      // 起点 1100 + 20 * 2 = 1140（未跳回 640）
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('1140px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('1140')
    } finally {
      stop()
    }
  })

  it('从自适应 880px 开始拖拽时起点为 880px，拖动时才接管并在松开时落盘 960', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    body.style.setProperty('--dsh-chat-content-width', '880px')
    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()

      window.dispatchEvent(pointer('pointermove', { x: 540, buttons: 1 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('960px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()

      window.dispatchEvent(pointer('pointerup', { x: 540, buttons: 0 }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('960px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('960')
      expect(body.style.getPropertyValue('--dsh-chat-user-width')).toBe('')
    } finally {
      stop()
    }
  })

  it('宿主行内发布宽度（如 640px）时，拖拽仍通过私有变量接管且不修改宿主行内变量（Issue #115 不回归）', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    localStorage.setItem(WIDTH_PREF_KEY, '900')
    body.style.setProperty('--dsh-chat-user-width', '640px')
    const stop = observeHeroWidthHandles('调整宽度')
    try {
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('640px')

      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 560, buttons: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 560, buttons: 0 }))

      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('760px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('760')
      expect(body.style.getPropertyValue('--dsh-chat-user-width')).toBe('640px')
      expect(body.style.getPropertyValue('--dsh-chat-content-width')).toBe('')
      expect(body.style.getPropertyValue('--dsh-conversation-column-width')).toBe('')
    } finally {
      stop()
    }
  })

  it('纯按下未移动或 pointercancel 不写入 localStorage 且不遗留接管', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    body.style.setProperty('--dsh-chat-content-width', '880px')
    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      // 1. 纯点击（down -> up 同坐标）
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 500, buttons: 0 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('880px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()

      // 2. 纯按下未移动后 lostpointercapture
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      handle.dispatchEvent(pointer('lostpointercapture', { x: 500, buttons: 0 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()

      // 3. 拖动过程中触发 pointercancel（撤销接管与预览）
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 540, buttons: 1 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('960px')
      window.dispatchEvent(pointer('pointercancel', { x: 540, buttons: 0 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('880px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()

      // 4. 已有接管时再次拖动并 pointercancel，恢复上一接管宽度
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 520, buttons: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 520, buttons: 0 }))
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('920')
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 550, buttons: 1 }))
      window.dispatchEvent(pointer('pointercancel', { x: 550, buttons: 0 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('920px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('920')
    } finally {
      stop()
    }
  })

  it('指针捕获被系统拒绝时仍能靠 window 监听完成拖拽', () => {
    const root = mountHero()
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    localStorage.setItem(WIDTH_PREF_KEY, '640')
    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      handle.setPointerCapture = () => { throw new Error('capture 不可用') }
      handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 500 }))
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 560, buttons: 1 }))
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 560, buttons: 0 }))
      // 右侧拖柄 1px 位移对应 2px 宽度：640 + (560 - 500) * 2
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('760px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('760')
    } finally {
      stop()
    }
  })

  it('在窗口外松开（只收到 buttons=0 的 move）时按最后拖到的宽度落盘，不跟随重新进窗的位置', () => {
    const root = mountHero()
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    localStorage.setItem(WIDTH_PREF_KEY, '640')
    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 560, buttons: 1 }))
      // 窗口外松开：pointerup 丢失，只来一个 buttons=0 的 move（坐标已经跑到 600）
      window.dispatchEvent(pointer('pointermove', { x: 600, buttons: 0 }))
      // 结算最后拖到的位置（x=560 → 760），不采用重新进窗的 x=600（840）
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('760px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('760')
      // 拖拽已结束：后续无按键的移动不得继续改宽
      window.dispatchEvent(pointer('pointermove', { x: 900, buttons: 0 }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('760px')
    } finally {
      stop()
    }
  })

  it('捕获被收回时按最后拖到的宽度落定，不采用收回事件的坐标', () => {
    const root = mountHero()
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    localStorage.setItem(WIDTH_PREF_KEY, '640')
    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 560, buttons: 1 }))
      handle.dispatchEvent(pointer('lostpointercapture', { x: 900, buttons: 0 }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('760px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('760')
    } finally {
      stop()
    }
  })

  it('第二个指针设备的 pointerup 或 pointercancel 不会提前结束拖拽', () => {
    const root = mountHero()
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    localStorage.setItem(WIDTH_PREF_KEY, '640')
    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1, id: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 560, buttons: 0, id: 2 }))
      window.dispatchEvent(pointer('pointercancel', { x: 560, buttons: 0, id: 2 }))
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('640')
      window.dispatchEvent(pointer('pointermove', { x: 560, buttons: 1, id: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 560, buttons: 0, id: 1 }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('760px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('760')
    } finally {
      stop()
    }
  })

  it('键盘 ArrowRight / ArrowLeft / Home 从真实宿主宽度起算并接管落盘', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    body.style.setProperty('--dsh-chat-content-width', '880px')
    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const right = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      const left = root.querySelector<HTMLElement>('[data-dcu-width-handle="left"]')!

      right.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('900px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('900')

      left.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('920px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('920')

      right.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('640px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('640')
    } finally {
      stop()
    }
  })

  it('不派发 window.resize 时，ResizeObserver 回调会同步更新 --dcu-hero-chat-width 并在注销时断开', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    let callback: ResizeObserverCallback | undefined
    const observed: Element[] = []
    let disconnected = false
    globalThis.ResizeObserver = class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) { callback = cb }
      observe(target: Element) { observed.push(target) }
      unobserve() {}
      disconnect() { disconnected = true }
    } as unknown as typeof ResizeObserver

    let computedBodyWidth = '880px'
    const origGetComputedStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const style = origGetComputedStyle(el, pseudo)
      if (el !== body) return style
      return {
        getPropertyValue: (prop: string) => prop === '--dsh-chat-content-width' ? computedBodyWidth : style.getPropertyValue(prop),
      } as CSSStyleDeclaration
    })

    const stop = observeHeroWidthHandles('调整宽度')
    try {
      expect(observed).toContain(root)
      expect(observed).toContain(body)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('880px')
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)

      // 不改 body.style、不派发 window.resize，仅触发 ResizeObserver 回调
      computedBodyWidth = '740px'
      callback?.([], {} as ResizeObserver)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('740px')
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()
    } finally {
      stop()
    }
    expect(disconnected).toBe(true)
  })

  it('不派发 window.resize 时，body.style 变更会触发 styleObserver 同步 --dcu-hero-chat-width', async () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    globalThis.ResizeObserver = class NoopResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver

    let derivedWidth = '880px'
    const origGetComputedStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const style = origGetComputedStyle(el, pseudo)
      if (el !== body) return style
      return {
        getPropertyValue: (prop: string) => {
          if (prop === '--dsh-chat-content-width') return derivedWidth
          return style.getPropertyValue(prop)
        },
      } as CSSStyleDeclaration
    })

    const stop = observeHeroWidthHandles('调整宽度')
    try {
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('880px')

      // 模拟宿主 ResizeObserver 仅改写 body.style 的 --dsh-conversation-column-width
      derivedWidth = '704px'
      body.style.setProperty('--dsh-conversation-column-width', '1100px')
      await Promise.resolve()
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('704px')
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()

      // 模拟宿主改写 body.style 的 --dsh-chat-user-width
      derivedWidth = ''
      body.style.setProperty('--dsh-chat-user-width', '780px')
      await Promise.resolve()
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('780px')
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()
    } finally {
      stop()
    }
  })

  it('已接管 960px 后缩窗到 900px 会视觉夹紧为 724px 且保留偏好 960，扩回 1400px 时恢复 960px', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    let clientWidth = 1400
    Object.defineProperty(root, 'clientWidth', { get: () => clientWidth, configurable: true })
    body.style.setProperty('--dsh-chat-content-width', '880px')

    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 540, buttons: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 540, buttons: 0 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('960px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('960')

      // 缩窗到 900px：上限 = 900 - 176 = 724px，不改 localStorage、不移除接管标记
      clientWidth = 900
      window.dispatchEvent(new Event('resize'))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('724px')
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('960')

      // 在缩窗态下发起拖拽后取消，仍保留原本 committedWidth = 960
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 490, buttons: 1 }))
      window.dispatchEvent(pointer('pointercancel', { x: 490, buttons: 0 }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('724px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('960')

      // 扩回 1400px：自动恢复到已提交偏好 960px
      clientWidth = 1400
      window.dispatchEvent(new Event('resize'))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('960px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('960')
    } finally {
      stop()
    }
  })

  it('拖出后精确拖回原点松开不接管不落盘，已接管状态下拖回原点松开恢复原接管值', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    let clientWidth = 1400
    Object.defineProperty(root, 'clientWidth', { get: () => clientWidth, configurable: true })
    body.style.setProperty('--dsh-chat-content-width', '880px')

    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      // 1. 未接管态：拖出后拖回原点松开
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 540, buttons: 1 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('960px')
      window.dispatchEvent(pointer('pointermove', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 500, buttons: 0 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('880px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()

      // 2. 已接管态（920px）：拖出后拖回原点松开，恢复原值与 committedWidth
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 520, buttons: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 520, buttons: 0 }))
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('920')

      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 550, buttons: 1 }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('1020px')
      window.dispatchEvent(pointer('pointerup', { x: 500, buttons: 0 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('920px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('920')

      clientWidth = 900
      window.dispatchEvent(new Event('resize'))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('724px')
      clientWidth = 1400
      window.dispatchEvent(new Event('resize'))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('920px')
    } finally {
      stop()
    }
  })

  it('拖拽中同拖柄收到第二个 pointerdown 时忽略，不覆盖当前指针会话', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    body.style.setProperty('--dsh-chat-content-width', '880px')

    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1, id: 1 }))
      // 第二个指针按在同一拖柄上，必须被忽略
      handle.dispatchEvent(pointer('pointerdown', { x: 700, buttons: 1, id: 2 }))
      window.dispatchEvent(pointer('pointermove', { x: 750, buttons: 1, id: 2 }))
      window.dispatchEvent(pointer('pointerup', { x: 750, buttons: 0, id: 2 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('880px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()

      // 原指针继续拖动并松开：仍基于 origin=500, initial=880 -> 960
      window.dispatchEvent(pointer('pointermove', { x: 540, buttons: 1, id: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 540, buttons: 0, id: 1 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('960px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('960')
    } finally {
      stop()
    }
  })

  it('拖拽预览期间 styleObserver 微任务不会用 committedWidth 回弹覆盖预览值', async () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    body.style.setProperty('--dsh-chat-content-width', '880px')

    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      // 先提交 committedWidth = 960
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 540, buttons: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 540, buttons: 0 }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('960px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('960')

      // 第二次拖拽产生预览值 1040px，等待 styleObserver 微任务执行后仍必须保持 1040px
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 540, buttons: 1 }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('1040px')
      await Promise.resolve()
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('1040px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('960')

      window.dispatchEvent(pointer('pointerup', { x: 540, buttons: 0 }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('1040px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('1040')
    } finally {
      stop()
    }
  })

  it('已接管 960px 后 root.clientWidth 为 0（隐藏/未布局）时保持 960px，不误夹紧为 640px', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    let clientWidth = 1400
    Object.defineProperty(root, 'clientWidth', { get: () => clientWidth, configurable: true })
    body.style.setProperty('--dsh-chat-content-width', '880px')

    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 540, buttons: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 540, buttons: 0 }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('960px')

      clientWidth = 0
      window.dispatchEvent(new Event('resize'))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('960px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('960')

      clientWidth = 1400
      window.dispatchEvent(new Event('resize'))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('960px')
    } finally {
      stop()
    }
  })

  it('接管 960px 后按 Home 回到 640px 并缩扩始终保持 640px；拖拽期间忽略 keydown', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    let clientWidth = 1400
    Object.defineProperty(root, 'clientWidth', { get: () => clientWidth, configurable: true })
    body.style.setProperty('--dsh-chat-content-width', '880px')

    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const right = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      const left = root.querySelector<HTMLElement>('[data-dcu-width-handle="left"]')!
      right.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 540, buttons: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 540, buttons: 0 }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('960px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('960')

      // 拖拽期间按键必须被忽略（同拖柄及另一侧拖柄），取消后与 localStorage 一致
      right.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 520, buttons: 1 }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('1000px')
      right.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
      right.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      left.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('1000px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('960')
      window.dispatchEvent(pointer('pointercancel', { x: 520, buttons: 0 }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('960px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('960')

      // 非拖拽态按 Home：committedWidth 与偏好均更新为 640，缩扩不弹回 960
      right.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('640px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('640')

      clientWidth = 900
      window.dispatchEvent(new Event('resize'))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('640px')
      clientWidth = 1400
      window.dispatchEvent(new Event('resize'))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('640px')
    } finally {
      stop()
    }
  })

  it('窗口外松开（buttons=0）且最后停回原点时回滚预览、不接管不落盘', () => {
    const root = mountHero()
    const body = root.querySelector<HTMLElement>('._body')!
    Object.defineProperty(root, 'clientWidth', { value: 1400, configurable: true })
    body.style.setProperty('--dsh-chat-content-width', '880px')

    const stop = observeHeroWidthHandles('调整宽度')
    try {
      const handle = root.querySelector<HTMLElement>('[data-dcu-width-handle="right"]')!
      // 1. 未接管态：拖出 -> 移回原点 -> 窗口外松开
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 540, buttons: 1 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      window.dispatchEvent(pointer('pointermove', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 620, buttons: 0 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(false)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('880px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBeNull()

      // 2. 已接管态（920px）：拖出 -> 移回原点 -> 窗口外松开
      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 520, buttons: 1 }))
      window.dispatchEvent(pointer('pointerup', { x: 520, buttons: 0 }))
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('920')

      handle.dispatchEvent(pointer('pointerdown', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 550, buttons: 1 }))
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('1020px')
      window.dispatchEvent(pointer('pointermove', { x: 500, buttons: 1 }))
      window.dispatchEvent(pointer('pointermove', { x: 620, buttons: 0 }))
      expect(root.hasAttribute('data-dcu-hero-width')).toBe(true)
      expect(root.style.getPropertyValue('--dcu-hero-chat-width')).toBe('920px')
      expect(localStorage.getItem(WIDTH_PREF_KEY)).toBe('920')
    } finally {
      stop()
    }
  })
})

it('宿主拖拽边界变更时明确失败，避免两套宽度规则漂移', () => {
  const host = readFileSync(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-client-ui-conversation/client'), 'utf8')
  expect(Number(host.match(/const CONTENT_MIN\s*=\s*(\d+);/)?.[1])).toBe(COMPOSER_MIN_WIDTH)
  expect(Number(host.match(/const CONTENT_EDGE_BUDGET\s*=\s*(\d+);/)?.[1])).toBe(COMPOSER_EDGE_BUDGET)
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import {
  ComposerPredictionOverlay,
  PREDICTION_PLACEHOLDER_HIDE_CSS,
  renderPredictionGhost,
  streamingCandidate,
} from '../src/client/composer/ComposerPredictionOverlay.tsx'
import {
  PREDICTION_STORAGE_KEY,
  getPredictionSettingsState,
  parseStoredMode,
  refreshPredictionSettingsSnapshot,
  setHostPredictionAllowed,
  setPredictionEnabled,
  setPredictionMode,
  setSubPluginEnabled,
} from '../src/client/composer/prediction-state.ts'

describe('composer: 流式预测预览', () => {
  it.each([
    ['续写指令分片', 'continue', 'Write only the cont', ''],
    ['续写提示词及标签后显示真正候选', 'continue', 'Write only the continuation text.\nDraft text ending at the caret: "请检查"\n请补充错误原因', '请补充错误原因'],
    ['无候选标记后的文本不预览', 'next', '- "NONE"\n我想继续', ''],
    ['不显示无候选标记的未完成分片', 'next', 'NON', ''],
    ['不误过滤开头相似的正常候选', 'continue', 'Write only the unit tests', 'Write only the unit tests'],
  ] as const)('%s', (_name, mode, text, expected) => {
    expect(streamingCandidate(text, mode)).toBe(expected)
  })

  it('真实浮层接到分片回声时不渲染，仍正常显示后续候选', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start: value => { controller = value } })
    const send = (event: { type: string; text?: string; items?: string[] }) =>
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, {
      headers: { 'content-type': 'text/event-stream' },
    }))
    const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.useFakeTimers()
    const card = document.createElement('div')
    card.setAttribute('data-composer-card', '')
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    editor.getBoundingClientRect = () => new DOMRect(0, 0, 300, 30)
    const slot = document.createElement('div')
    card.append(editor, slot)
    document.body.append(card)
    const root = createRoot(slot)
    const ghost = () => card.querySelector('[data-composer-prediction]')

    try {
      await act(async () => root.render(createElement(ComposerPredictionOverlay, {
        sessionId: 'stream-preview',
        t: (key: string) => key,
      })))
      await act(async () => { await vi.advanceTimersByTimeAsync(650) })
      expect(fetcher).toHaveBeenCalledOnce()

      await act(async () => send({ type: 'delta', text: 'Predict the user' }))
      expect(ghost()).toBeNull()
      await act(async () => send({ type: 'delta', text: "'s next message.\n继续核对结果" }))
      expect(ghost()?.textContent).toContain('继续核对结果')
      expect(ghost()?.textContent).not.toContain('Predict')
      await act(async () => send({ type: 'done', items: ['好的'] }))
      expect(ghost()?.textContent).toContain('好的')
      expect((ghost() as HTMLElement)?.style.zIndex).toBe('8')
    } finally {
      await act(async () => {
        root.unmount()
        controller.close()
      })
      card.remove()
      vi.useRealTimers()
      vi.unstubAllGlobals()
      visibility.mockRestore()
      fetcher.mockRestore()
    }
  })
})

describe('composer prediction-state: 三态滑动开关模式管理', () => {
  beforeEach(() => {
    localStorage.clear()
    setSubPluginEnabled(true)
    setHostPredictionAllowed(true)
    refreshPredictionSettingsSnapshot()
  })

  it('存储值解析与平滑向下兼容', () => {
    // 关闭态兼容
    expect(parseStoredMode('off')).toBe('off')
    expect(parseStoredMode('false')).toBe('off')
    expect(parseStoredMode('0')).toBe('off')

    // 仅续写
    expect(parseStoredMode('continue')).toBe('continue')

    // 推测+续写及历史开启兼容
    expect(parseStoredMode('all')).toBe('all')
    expect(parseStoredMode('on')).toBe('all')
    expect(parseStoredMode('true')).toBe('all')
    expect(parseStoredMode('1')).toBe('all')
    expect(parseStoredMode(null)).toBe('all')
    expect(parseStoredMode(undefined as any)).toBe('all')
  })

  it('切换到 continue 模式时：enabled 为 true，continueEnabled 为 true，nextEnabled 为 false', () => {
    setPredictionMode('continue')
    const state = getPredictionSettingsState()
    expect(state.mode).toBe('continue')
    expect(state.userEnabled).toBe(true)
    expect(state.enabled).toBe(true)
    expect(state.continueEnabled).toBe(true)
    expect(state.nextEnabled).toBe(false)
    expect(localStorage.getItem(PREDICTION_STORAGE_KEY)).toBe('continue')
  })

  it('切换到 off 模式时：enabled/continueEnabled/nextEnabled 全为 false', () => {
    setPredictionMode('off')
    const state = getPredictionSettingsState()
    expect(state.mode).toBe('off')
    expect(state.userEnabled).toBe(false)
    expect(state.enabled).toBe(false)
    expect(state.continueEnabled).toBe(false)
    expect(state.nextEnabled).toBe(false)
    expect(localStorage.getItem(PREDICTION_STORAGE_KEY)).toBe('off')
  })

  it('切换到 all 模式时：continueEnabled 与 nextEnabled 均为 true', () => {
    setPredictionMode('all')
    const state = getPredictionSettingsState()
    expect(state.mode).toBe('all')
    expect(state.userEnabled).toBe(true)
    expect(state.enabled).toBe(true)
    expect(state.continueEnabled).toBe(true)
    expect(state.nextEnabled).toBe(true)
    expect(localStorage.getItem(PREDICTION_STORAGE_KEY)).toBe('all')
  })

  it('兼容已有的 setPredictionEnabled 调用', () => {
    setPredictionEnabled(false)
    expect(getPredictionSettingsState().mode).toBe('off')
    setPredictionEnabled(true)
    expect(getPredictionSettingsState().mode).toBe('all')
  })

  it('Host 禁用或子插件未启用时，派生生效值全部置为 false', () => {
    setPredictionMode('all')
    setHostPredictionAllowed(false)
    let state = getPredictionSettingsState()
    expect(state.mode).toBe('all') // 用户偏好保留
    expect(state.enabled).toBe(false)
    expect(state.continueEnabled).toBe(false)
    expect(state.nextEnabled).toBe(false)

    setHostPredictionAllowed(true)
    setSubPluginEnabled(false)
    state = getPredictionSettingsState()
    expect(state.enabled).toBe(false)
    expect(state.continueEnabled).toBe(false)
    expect(state.nextEnabled).toBe(false)
  })

  it('Issue #87: 幽灵预测激活渲染时，必须在组件树中挂载 style 隐藏原生占位符（变异守护）', () => {
    // 1. 验证导出的 CSS 规则契约
    expect(PREDICTION_PLACEHOLDER_HIDE_CSS).toContain('[data-composer-card]:has([data-composer-prediction])')
    expect(PREDICTION_PLACEHOLDER_HIDE_CSS).toContain('[data-composer-placeholder]')
    expect(PREDICTION_PLACEHOLDER_HIDE_CSS).toContain('visibility:hidden !important')

    // 2. 真实渲染幽灵预测浮层，必须包含 <style> 标签且必须包含上述规则（若有人删除 style 注入必红）
    const html = renderToString(renderPredictionGhost({
      ghost: { mode: 'next', items: ['候选建议'], index: 0, active: false },
      box: { top: 10, left: 20, width: 200, height: 30 },
      current: '候选建议',
      t: (k: string) => k,
    }))
    expect(html).toContain('<style>')
    expect(html).toContain('[data-composer-card]:has([data-composer-prediction])')
    expect(html).toContain('[data-composer-placeholder]')
    expect(html).toContain('visibility:hidden !important')
  })

  it('Issue #87: ComposerPredictionOverlay 组件必须严密装配并返回 renderPredictionGhost', () => {
    // 杜绝组件内部整块删掉调用回退为 return anchor 的装配脱节风险
    const fnStr = ComposerPredictionOverlay.toString()
    expect(fnStr).toMatch(/return\s+renderPredictionGhost\s*\(/)
  })

  it('Issue #108: 幽灵预测浮层 zIndex 层级防护，next/continue 必须提升至 zIndex 8/9 避免被 composer 卡内层遮挡', () => {
    const nextElement = renderPredictionGhost({
      ghost: { mode: 'next', items: ['下一句建议'], index: 0, active: false },
      box: { top: 10, left: 20, width: 200, height: 30 },
      current: '下一句建议',
      t: (k: string) => k,
    })
    const continueElement = renderPredictionGhost({
      ghost: { mode: 'continue', items: ['继续编写'], index: 0, active: false },
      box: { top: 10, left: 20, width: 200, height: 30 },
      current: '继续编写',
      t: (k: string) => k,
    })

    const findGhostDiv = (el: any) => {
      const children = createElement('div', null, el.props.children).props.children
      const arr = Array.isArray(children) ? children : [children]
      return arr.find((child: any) => child?.props && child.props['data-composer-prediction'])
    }

    const nextGhost = findGhostDiv(nextElement)
    const continueGhost = findGhostDiv(continueElement)

    expect(nextGhost).toBeDefined()
    expect(nextGhost?.props.style.zIndex).toBe(8)

    expect(continueGhost).toBeDefined()
    expect(continueGhost?.props.style.zIndex).toBe(9)
  })

  it('幽灵提示层使用透明背景并与插入光标留出间距，避免遮挡闪烁光标', () => {
    const render = (mode: string) => {
      const element = renderPredictionGhost({
        ghost: { mode, items: ['建议'], index: 0, active: false },
        box: { top: 10, left: 20, width: 200, height: 30, maxWidth: 160 },
        current: '建议',
        t: (k: string) => k,
      })
      const children = createElement('div', null, element.props.children).props.children
      const ghost = (Array.isArray(children) ? children : [children]).find((child: any) => child?.props?.['data-composer-prediction'])
      return ghost.props.style
    }

    const next = render('next')
    expect(next.background).toBe('transparent')
    expect(next.paddingLeft).toBe('2px')
    expect(next.paddingRight).toBe('6px')
    expect(next.zIndex).toBe(8)
    // box 的定位与宽度仍然覆盖样式，不被间距方案影响
    expect(next.left).toBe(20)
    expect(next.width).toBe(200)

    const continuation = render('continue')
    expect(continuation.background).toBe('transparent')
    expect(continuation.paddingTop).toBe('0px')
    expect(continuation.paddingRight).toBe('4px')
    expect(continuation.paddingBottom).toBe('0px')
    expect(continuation.paddingLeft).toBe('3px')
    expect(continuation.zIndex).toBe(9)
    expect(continuation.maxWidth).toBe(160)
    expect(continuation.boxSizing).toBe('border-box')

    // 原生 placeholder 仍由独立样式隐藏，不依赖幽灵层实色背景
    expect(PREDICTION_PLACEHOLDER_HIDE_CSS).toContain('visibility:hidden !important')
  })

  it('Issue #133: Tab 键帽继承 UI 字体并保持匀称留白，next 模式右侧留白与左侧对称', () => {
    const findChild = (mode: string, tag: string) => {
      const element = renderPredictionGhost({
        ghost: { mode, items: ['第一条', '第二条'], index: 0, active: false },
        box: { top: 4, left: 14, right: 8, width: 300, height: 24, maxWidth: 160 },
        current: '建议文本',
        t: (k: string) => k,
      })
      const children = createElement('div', null, element.props.children).props.children
      const ghost = (Array.isArray(children) ? children : [children]).find((child: any) => child?.props?.['data-composer-prediction'])
      const ghostChildren = Array.isArray(ghost.props.children) ? ghost.props.children : [ghost.props.children]
      return {
        ghost,
        target: ghostChildren.find((child: any) => child?.type === tag),
      }
    }

    const next = findChild('next', 'kbd')
    expect(next.target).toBeDefined()
    expect(next.target.props.style.fontFamily).toBe('inherit')
    expect(next.target.props.style.fontWeight).toBe(400)
    expect(next.target.props.style.letterSpacing).toBe('0')
    expect(next.target.props.style.padding).toBe('0 6px')
    expect(next.ghost.props.style.paddingRight).toBe('6px')
    expect(next.ghost.props.style.paddingLeft).toBe('2px')

    // 对照组：continue 模式自身内外间距保持不变，Tab 键帽同样继承 UI 字体
    const continuation = findChild('continue', 'kbd')
    expect(continuation.target).toBeDefined()
    expect(continuation.target.props.style.fontFamily).toBe('inherit')
    expect(continuation.ghost.props.style.paddingLeft).toBe('3px')
    expect(continuation.ghost.props.style.paddingRight).toBe('4px')
  })
})

describe('composer: 真实 DOM 下的命令提示避让与 RTL 定位', () => {
  const CARD = { left: 0, top: 0, width: 400, height: 100 }
  const rangeProto = Range.prototype as any
  const originalRangeRect = rangeProto.getBoundingClientRect
  const originalRangeRects = rangeProto.getClientRects

  interface Harness {
    card: HTMLElement
    editor: HTMLElement
    ghost: () => HTMLElement | null
    send: (event: { type: string; items?: string[] }) => Promise<void>
    fetcher: ReturnType<typeof vi.spyOn>
    refresh: () => Promise<void>
    insertText: ReturnType<typeof vi.fn>
    focusEditor: () => void
    cleanup: () => Promise<void>
  }

  /** Mount the real overlay in a composer card with a caret at `caretLeft`. */
  async function mount(options: { mode: 'continue' | 'next'; draft: string; caretLeft?: number; direction?: string; hint?: string; cardDir?: string; emptyCaret?: { left: number; right: number }; lineRects?: { left: number; right: number }[] }): Promise<Harness> {
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start: value => { controller = value } })
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(body, {
      headers: { 'content-type': 'text/event-stream' },
    }))
    const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.useFakeTimers()

    const card = document.createElement('div')
    card.setAttribute('data-composer-card', '')
    if (options.cardDir !== undefined) card.setAttribute('dir', options.cardDir)
    card.getBoundingClientRect = () => new DOMRect(CARD.left, CARD.top, CARD.width, CARD.height)
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    editor.getBoundingClientRect = () => new DOMRect(0, 0, 300, 30)
    if (options.direction !== undefined) editor.style.direction = options.direction
    if (options.hint !== undefined) editor.style.setProperty('--dsh-composer-hint', options.hint)
    const paragraph = document.createElement('p')
    paragraph.textContent = options.draft
    editor.append(paragraph)
    const slot = document.createElement('div')
    card.append(editor, slot)
    document.body.append(card)

    if (options.mode === 'continue') {
      const selection = window.getSelection() as Selection
      selection.removeAllRanges()
      const range = document.createRange()
      range.setStart(paragraph.firstChild as Text, options.draft.length)
      range.collapse(true)
      selection.addRange(range)
      const empty = options.emptyCaret
      rangeProto.getBoundingClientRect = function (this: Range) {
        // 折叠光标矩形为空时，宿主回退到测量前一个字符。
        if (empty !== undefined) return this.collapsed ? new DOMRect(0, 0, 0, 0) : new DOMRect(empty.left, 10, empty.right - empty.left, 20)
        return new DOMRect(options.caretLeft ?? 100, 10, 0, 20)
      }
      rangeProto.getClientRects = function (this: Range) {
        if (this.collapsed) return []
        return (options.lineRects ?? []).map(rect => new DOMRect(rect.left, 10, rect.right - rect.left, 20))
      }
    }
    const insertText = vi.fn(() => true)

    const root = createRoot(slot)
    const element = createElement(ComposerPredictionOverlay, {
      sessionId: 'dom-regression',
      mode: options.mode === 'next' ? 'all' : 'continue',
      inputActions: { insertText, captureInsertion: () => ({}) },
      useInput: (select: (state: { draft: string }) => unknown) => select({ draft: options.mode === 'continue' ? options.draft : '' }),
      t: (key: string) => key,
    })
    await act(async () => root.render(element))
    await act(async () => { await vi.advanceTimersByTimeAsync(650) })

    return {
      card,
      editor,
      ghost: () => card.querySelector('[data-composer-prediction]') as HTMLElement | null,
      send: async event => {
        await act(async () => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)))
      },
      fetcher,
      insertText,
      // 聚焦会把选区重置到编辑器开头，需把光标放回草稿末尾。
      focusEditor: () => {
        editor.tabIndex = 0
        editor.focus()
        const selection = window.getSelection() as Selection
        selection.removeAllRanges()
        const range = document.createRange()
        range.setStart(paragraph.firstChild as Text, options.draft.length)
        range.collapse(true)
        selection.addRange(range)
      },
      // 宿主在草稿之外更新提示变量后，光标移动会触发重新测量。
      refresh: async () => {
        await act(async () => {
          document.dispatchEvent(new Event('selectionchange'))
          await vi.advanceTimersByTimeAsync(50)
        })
      },
      cleanup: async () => {
        await act(async () => {
          root.unmount()
          controller.close()
        })
        card.remove()
        window.getSelection()?.removeAllRanges()
        rangeProto.getBoundingClientRect = originalRangeRect
        rangeProto.getClientRects = originalRangeRects
        vi.useRealTimers()
        vi.unstubAllGlobals()
        visibility.mockRestore()
        fetcher.mockRestore()
      },
    }
  }

  it('LTR 续写层贴在光标右侧，使用右侧可用宽度与左间距', async () => {
    const harness = await mount({ mode: 'continue', draft: 'please check', caretLeft: 100 })
    try {
      expect(harness.fetcher).toHaveBeenCalledOnce()
      await harness.send({ type: 'done', items: ['the logs'] })
      const ghost = harness.ghost() as HTMLElement
      expect(ghost).not.toBeNull()
      expect(ghost.style.left).toBe('100px')
      expect(ghost.style.right).toBe('')
      expect(ghost.style.maxWidth).toBe('284px')
      expect(ghost.style.paddingLeft).toBe('3px')
      expect(ghost.style.paddingRight).toBe('4px')
      expect(ghost.style.direction).toBe('ltr')
    } finally {
      await harness.cleanup()
    }
  })

  it.each([
    ['草稿无强方向字符时回退到编辑器 direction: rtl', '12345', 'rtl'],
    ['草稿末词以 RTL 强字符收尾', 'שלום עולם', undefined],
    ['RTL 字符后紧跟中性数字标点仍按 RTL 处理', 'שלום42!', undefined],
  ] as const)('RTL 续写层锚定光标逻辑尾侧：%s', async (_name, draft, direction) => {
    const harness = await mount({ mode: 'continue', draft, caretLeft: 120, direction })
    try {
      expect(harness.fetcher).toHaveBeenCalledOnce()
      await harness.send({ type: 'done', items: ['המשך'] })
      const ghost = harness.ghost() as HTMLElement
      expect(ghost).not.toBeNull()
      // right = cardRect.right - caret.left = 400 - 120；maxWidth = caret.left - cardRect.left - 16
      expect(ghost.style.right).toBe('280px')
      expect(ghost.style.left).toBe('')
      expect(ghost.style.maxWidth).toBe('104px')
      expect(ghost.style.direction).toBe('rtl')
      expect(ghost.style.paddingLeft).toBe('4px')
      expect(ghost.style.paddingRight).toBe('3px')
    } finally {
      await harness.cleanup()
    }
  })

  it('以 LTR 强字符收尾的混排草稿仍按 LTR 定位', async () => {
    const harness = await mount({ mode: 'continue', draft: 'שלום hello', caretLeft: 100 })
    try {
      await harness.send({ type: 'done', items: ['world'] })
      const ghost = harness.ghost() as HTMLElement
      expect(ghost.style.left).toBe('100px')
      expect(ghost.style.right).toBe('')
      expect(ghost.style.direction).toBe('ltr')
    } finally {
      await harness.cleanup()
    }
  })

  it('RTL 下光标左侧空间不足 48px 时隐藏续写层', async () => {
    const harness = await mount({ mode: 'continue', draft: 'שלום עולם', caretLeft: 60 })
    try {
      await harness.send({ type: 'done', items: ['המשך'] })
      expect(harness.ghost()).toBeNull()
    } finally {
      await harness.cleanup()
    }
  })

  it('next 模式在编辑器 direction: rtl 时把间距让到右侧', async () => {
    const harness = await mount({ mode: 'next', draft: '', direction: 'rtl' })
    try {
      expect(harness.fetcher).toHaveBeenCalledOnce()
      await harness.send({ type: 'done', items: ['שלום'] })
      const ghost = harness.ghost() as HTMLElement
      expect(ghost).not.toBeNull()
      expect(ghost.style.paddingRight).toBe('2px')
      expect(ghost.style.paddingLeft).toBe('6px')
      expect(ghost.style.direction).toBe('rtl')
    } finally {
      await harness.cleanup()
    }
  })

  it('next 模式在 LTR 下保持左侧 2px 间距', async () => {
    const harness = await mount({ mode: 'next', draft: '' })
    try {
      await harness.send({ type: 'done', items: ['hello'] })
      const ghost = harness.ghost() as HTMLElement
      expect(ghost.style.paddingLeft).toBe('2px')
      expect(ghost.style.direction).toBe('ltr')
    } finally {
      await harness.cleanup()
    }
  })

  it.each([
    ['命令参数提示', '" <task>"'],
    ['带空白的参数提示', '  "<objective>"  '],
  ])('续写在 --dsh-composer-hint 非空时不发请求：%s', async (_name, hint) => {
    const harness = await mount({ mode: 'continue', draft: '/goal fix', caretLeft: 100, hint })
    try {
      // `/goal fix` 以 `/` 命令开头但末词不是触发 token，宿主仍显示参数提示。
      expect(harness.fetcher).not.toHaveBeenCalled()
      expect(harness.ghost()).toBeNull()
    } finally {
      await harness.cleanup()
    }
  })

  it.each([['none'], ['""'], ["''"], ['']])('空提示值 %j 不影响续写预测', async hint => {
    const harness = await mount({ mode: 'continue', draft: 'please check', caretLeft: 100, hint })
    try {
      expect(harness.fetcher).toHaveBeenCalledOnce()
      await harness.send({ type: 'done', items: ['the logs'] })
      expect(harness.ghost()).not.toBeNull()
    } finally {
      await harness.cleanup()
    }
  })

  it('续写层显示期间宿主出现参数提示时，下一次测量会隐藏它', async () => {
    const harness = await mount({ mode: 'continue', draft: 'please check', caretLeft: 100 })
    try {
      await harness.send({ type: 'done', items: ['the logs'] })
      expect(harness.ghost()).not.toBeNull()
      // 仅属性变化（无 selectionchange）也必须触发重新测量。
      harness.editor.style.setProperty('--dsh-composer-hint', '" <task>"')
      await act(async () => { await vi.advanceTimersByTimeAsync(50) })
      expect(harness.ghost()).toBeNull()
    } finally {
      await harness.cleanup()
    }
  })

  it('光标矩形为空时，RTL 前字符回退测量取其左边缘，续写框不覆盖末字', async () => {
    const harness = await mount({ mode: 'continue', draft: 'שלום עולם', emptyCaret: { left: 100, right: 112 } })
    try {
      await harness.send({ type: 'done', items: ['המשך'] })
      const ghost = harness.ghost() as HTMLElement
      expect(ghost).not.toBeNull()
      // right = 400 - 100（左边缘），而不是 400 - 112
      expect(ghost.style.right).toBe('300px')
      expect(ghost.style.maxWidth).toBe('84px')
      expect(ghost.style.direction).toBe('rtl')
    } finally {
      await harness.cleanup()
    }
  })

  it('光标矩形为空时，LTR 前字符回退测量仍取其右边缘', async () => {
    const harness = await mount({ mode: 'continue', draft: 'please check', emptyCaret: { left: 100, right: 112 } })
    try {
      await harness.send({ type: 'done', items: ['the logs'] })
      const ghost = harness.ghost() as HTMLElement
      expect(ghost.style.left).toBe('112px')
      expect(ghost.style.right).toBe('')
    } finally {
      await harness.cleanup()
    }
  })

  it('最后一个强方向字符优先于编辑器 direction：LTR 草稿在 rtl 编辑器里仍按 LTR 定位', async () => {
    const harness = await mount({ mode: 'continue', draft: 'please check', caretLeft: 100, direction: 'rtl' })
    try {
      await harness.send({ type: 'done', items: ['the logs'] })
      const ghost = harness.ghost() as HTMLElement
      expect(ghost.style.left).toBe('100px')
      expect(ghost.style.direction).toBe('ltr')
    } finally {
      await harness.cleanup()
    }
  })

  it('双向混排：RTL 展开方向已被同行草稿占用时隐藏，不覆盖已有文字', async () => {
    const draft = 'Please translate שלום'
    const lineRects = [{ left: 0, right: 80 }, { left: 80, right: 120 }]
    const blocked = await mount({ mode: 'continue', draft, caretLeft: 80, lineRects })
    try {
      await blocked.send({ type: 'done', items: ['עולם'] })
      expect(blocked.ghost()).toBeNull()
    } finally {
      await blocked.cleanup()
    }
    // 对照：没有同行文字占位时同一光标位置可以显示。
    const free = await mount({ mode: 'continue', draft, caretLeft: 80 })
    try {
      await free.send({ type: 'done', items: ['עולם'] })
      expect(free.ghost()).not.toBeNull()
    } finally {
      await free.cleanup()
    }
  })

  it('LTR 展开方向右侧已有同行草稿时按净空收窄或隐藏', async () => {
    const tight = await mount({ mode: 'continue', draft: 'please check', caretLeft: 100, lineRects: [{ left: 130, right: 200 }] })
    try {
      await tight.send({ type: 'done', items: ['the logs'] })
      expect(tight.ghost()).toBeNull()
    } finally {
      await tight.cleanup()
    }
    const roomy = await mount({ mode: 'continue', draft: 'please check', caretLeft: 100, lineRects: [{ left: 220, right: 300 }] })
    try {
      await roomy.send({ type: 'done', items: ['the logs'] })
      const ghost = roomy.ghost() as HTMLElement
      expect(ghost.style.maxWidth).toBe('104px')
    } finally {
      await roomy.cleanup()
    }
  })

  it('预测已显示后宿主才激活命令提示：Tab 不接受预测也不被拦截', async () => {
    const harness = await mount({ mode: 'continue', draft: 'please check', caretLeft: 100 })
    try {
      await harness.send({ type: 'done', items: ['the logs'] })
      expect(harness.ghost()).not.toBeNull()
      harness.focusEditor()

      // 观察者回调尚未重新测量时直接按 Tab（提示刚出现的竞态窗口）。
      harness.editor.style.setProperty('--dsh-composer-hint', '" <task>"')
      const raced = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      await act(async () => { harness.editor.dispatchEvent(raced) })
      expect(raced.defaultPrevented).toBe(false)
      expect(harness.insertText).not.toHaveBeenCalled()
      expect(harness.ghost()).toBeNull()
    } finally {
      await harness.cleanup()
    }
  })

  it('没有命令提示时 Tab 仍然接受预测', async () => {
    const harness = await mount({ mode: 'continue', draft: 'please check', caretLeft: 100 })
    try {
      await harness.send({ type: 'done', items: ['the logs'] })
      harness.focusEditor()
      const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      await act(async () => { harness.editor.dispatchEvent(event) })
      expect(event.defaultPrevented).toBe(true)
      expect(harness.insertText).toHaveBeenCalledOnce()
    } finally {
      await harness.cleanup()
    }
  })

  it('阿拉伯数字（AN）不是强 RTL：abc١٢ 判为 LTR，空光标回退对 ٢ 取右边缘', async () => {
    const draft = 'abc\u0661\u0662'
    const visible = await mount({ mode: 'continue', draft, caretLeft: 100 })
    try {
      await visible.send({ type: 'done', items: ['def'] })
      const ghost = visible.ghost() as HTMLElement
      expect(ghost.style.left).toBe('100px')
      expect(ghost.style.right).toBe('')
      expect(ghost.style.direction).toBe('ltr')
    } finally {
      await visible.cleanup()
    }

    const fallback = await mount({ mode: 'continue', draft, emptyCaret: { left: 100, right: 112 } })
    try {
      await fallback.send({ type: 'done', items: ['def'] })
      const ghost = fallback.ghost() as HTMLElement
      expect(ghost.style.left).toBe('112px')
      expect(ghost.style.right).toBe('')
    } finally {
      await fallback.cleanup()
    }
  })

  it('纯阿拉伯数字草稿没有强方向字符，回退到编辑器 direction', async () => {
    const harness = await mount({ mode: 'continue', draft: '\u0661\u0662\u0663', caretLeft: 120, direction: 'rtl' })
    try {
      await harness.send({ type: 'done', items: ['x'] })
      const ghost = harness.ghost() as HTMLElement
      expect(ghost.style.right).toBe('280px')
      expect(ghost.style.direction).toBe('rtl')
    } finally {
      await harness.cleanup()
    }
  })

  it.each([
    ['U+08A0（Arabic Extended-A 字母）', 'abc \u08A0'],
    ['U+1E900 Adlam 代理对', 'abc \u{1E900}\u{1E901}'],
    ['显式 RLM', 'abc \u200F'],
  ])('强 RTL 字符结尾判为 RTL，空光标回退取左边缘：%s', async (_name, draft) => {
    const harness = await mount({ mode: 'continue', draft, emptyCaret: { left: 100, right: 112 } })
    try {
      await harness.send({ type: 'done', items: ['x'] })
      const ghost = harness.ghost() as HTMLElement
      expect(ghost).not.toBeNull()
      expect(ghost.style.right).toBe('300px')
      expect(ghost.style.left).toBe('')
      expect(ghost.style.direction).toBe('rtl')
    } finally {
      await harness.cleanup()
    }
  })

  it('dir=rtl 卡片内的英文续写显式输出 direction: ltr', async () => {
    const harness = await mount({ mode: 'continue', draft: 'please check', caretLeft: 100, cardDir: 'rtl', direction: 'rtl' })
    try {
      await harness.send({ type: 'done', items: ['the logs'] })
      const ghost = harness.ghost() as HTMLElement
      expect(harness.card.getAttribute('dir')).toBe('rtl')
      expect(ghost.style.direction).toBe('ltr')
      expect(ghost.style.left).toBe('100px')
    } finally {
      await harness.cleanup()
    }
  })

  it('renderPredictionGhost 对 next 与 continue 都显式声明方向', () => {
    const directionOf = (mode: string, box: Record<string, any>) => {
      const element = renderPredictionGhost({
        ghost: { mode, items: ['x'], index: 0, active: false },
        box: { top: 0, height: 20, ...box },
        current: 'x',
        t: (k: string) => k,
      })
      const children = createElement('div', null, element.props.children).props.children
      const ghost = (Array.isArray(children) ? children : [children]).find((child: any) => child?.props?.['data-composer-prediction'])
      return ghost.props.style.direction
    }
    expect(directionOf('next', { left: 0, right: 8 })).toBe('ltr')
    expect(directionOf('continue', { left: 0, maxWidth: 100 })).toBe('ltr')
    expect(directionOf('next', { left: 0, right: 8, direction: 'rtl' })).toBe('rtl')
    expect(directionOf('continue', { right: 0, maxWidth: 100, direction: 'rtl' })).toBe('rtl')
  })

  it('CSS 兜底：预测显示时清除宿主 p:last-child::after 的命令提示内容', () => {
    expect(PREDICTION_PLACEHOLDER_HIDE_CSS).toContain(
      '[data-composer-card]:has([data-composer-prediction]) [contenteditable="true"] p:last-child::after,'
      + '[data-composer-card]:has([data-composer-prediction]) [role="textbox"] p:last-child::after{content:none !important;}',
    )
    const html = renderToString(renderPredictionGhost({
      ghost: { mode: 'continue', items: ['x'], index: 0, active: false },
      box: { top: 0, left: 0, maxWidth: 200, height: 20 },
      current: 'x',
      t: (k: string) => k,
    }))
    expect(html).toContain('p:last-child::after')
    expect(html).toContain('content:none !important')
  })

  it('在 continue 与 next 间重渲染切换时保留各边 padding 且不产生 React 样式冲突警告', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const errors: string[] = []
    const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: any[]) => {
      errors.push(args.map(String).join(' '))
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      const render = (element: React.ReactElement) => act(async () => { root.render(element) })
      const ghost = () => container.querySelector('[data-composer-prediction]') as HTMLElement

      // 1. 先进入 continue(LTR)，再直接切回 next(LTR)：旧版简/长写混用会把 DOM 的 paddingLeft 清空为 ''。
      await render(renderPredictionGhost({
        ghost: { mode: 'continue', items: ['the logs'], index: 0, active: false },
        box: { top: 0, left: 100, maxWidth: 200, height: 20 },
        current: 'the logs',
        t: (k: string) => k,
      }))
      expect(ghost().style.paddingLeft).toBe('3px')
      expect(ghost().style.paddingRight).toBe('4px')

      await render(renderPredictionGhost({
        ghost: { mode: 'next', items: ['next'], index: 0, active: false },
        box: { top: 0, left: 14, right: 8, height: 20 },
        current: 'next',
        t: (k: string) => k,
      }))
      expect(ghost().style.paddingLeft).toBe('2px')
      expect(ghost().style.paddingRight).toBe('6px')

      // 2. 再切换到 continue(RTL) 并切回 next(LTR)，确认四边内边距与方向均正确还原。
      await render(renderPredictionGhost({
        ghost: { mode: 'continue', items: ['המשך'], index: 0, active: false },
        box: { top: 0, right: 100, maxWidth: 200, height: 20, paddingTop: '0px', paddingRight: '3px', paddingBottom: '0px', paddingLeft: '4px', direction: 'rtl' },
        current: 'המשך',
        t: (k: string) => k,
      }))
      expect(ghost().style.paddingLeft).toBe('4px')
      expect(ghost().style.paddingRight).toBe('3px')

      await render(renderPredictionGhost({
        ghost: { mode: 'next', items: ['next'], index: 0, active: false },
        box: { top: 0, left: 14, right: 8, height: 20 },
        current: 'next',
        t: (k: string) => k,
      }))
      expect(ghost().style.paddingLeft).toBe('2px')
      expect(ghost().style.paddingRight).toBe('6px')

      const styleConflictWarnings = errors.filter(message => /padding|conflicting/i.test(message))
      expect(styleConflictWarnings).toEqual([])
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
      errorSpy.mockRestore()
      vi.unstubAllGlobals()
    }
  })
})

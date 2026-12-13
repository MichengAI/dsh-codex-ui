import React, { act, createElement, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SidebarNav } from '../src/client/sidebar/SidebarNav.tsx'
import { observeSidebarNav, checkSidebarEnabled } from '../src/client/sidebar/index.ts'
import { SIDEBAR_ACTIVE_ATTR, SIDEBAR_CSS, SIDEBAR_STYLES_ID } from '../src/client/sidebar/styles.ts'
import { getNewSessionDropHandler, getSessionActionDeclared, registerNewSessionDropHandler } from '../src/client/sidebar/state.ts'
import { SIDEBAR_LAYOUT_KEY, type SidebarLayout } from '../src/client/sidebar/layout.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('SidebarNav 组件与交互测试', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    localStorage.clear()
  })

  afterEach(() => {
    container.remove()
    localStorage.clear()
    vi.restoreAllMocks()
  })

  const createMockCtx = (overrides?: Record<string, unknown>) => {
    const panels = [
      { options: { id: 'plugins', label: '插件管理', order: 10 }, component: () => createElement('span', null, 'IconPlugins') },
      { options: { id: 'skills', label: '技能管理', order: 20 }, component: () => createElement('span', null, 'IconSkills') },
      { options: { id: 'im', label: 'IM助理', order: 30 }, component: () => createElement('span', null, 'IconIM') },
    ]
    const selectPanel = vi.fn()
    const startSession = vi.fn()

    const ctx = {
      slots: {
        entriesOfSlot: vi.fn((slot: string) => (slot === 'sidebar.panellist' ? panels : [])),
        subscribe: vi.fn(() => vi.fn()),
      },
      locale: {
        bind: vi.fn(() => (key: string) => key),
        subscribe: vi.fn(() => vi.fn()),
      },
      layout: {
        selectPanel,
        panelInfo: {
          getSnapshot: vi.fn(() => ({ activePanelId: 'plugins' })),
          subscribe: vi.fn(() => vi.fn()),
        },
      },
      uiWorkspace: {
        startSession,
      },
      get: vi.fn((name: string) => {
        if (name === 'layout') return ctx.layout
        if (name === 'uiWorkspace') return ctx.uiWorkspace
        return undefined
      }),
      ...overrides,
    }
    return { ctx, selectPanel, startSession }
  }

  it('渲染新会话按钮、默认常驻的可拖动插件项与收入更多的项', async () => {
    const { ctx } = createMockCtx()
    const root = createRoot(container)

    await act(async () => {
      root.render(createElement(SidebarNav, { ctx: ctx as never }))
    })

    // 新会话按钮
    const newSessionBtn = container.querySelector('.dcu-sb-new-session-row')
    expect(newSessionBtn).not.toBeNull()
    expect(newSessionBtn?.getAttribute('aria-label')).toBe('新会话')

    // 插件默认常驻，允许用户拖走。
    const pinnedSection = container.querySelector('[data-zone="pinned"]')
    expect(pinnedSection).not.toBeNull()
    const pluginsBtn = pinnedSection?.querySelector('[aria-label="插件管理"]') as HTMLElement
    expect(pluginsBtn).not.toBeNull()
    expect(pluginsBtn.draggable).toBe(true)

    // 更多区
    const moreTrigger = container.querySelector('.dcu-sb-more-trigger') as HTMLElement
    expect(moreTrigger).not.toBeNull()
    expect(moreTrigger.getAttribute('aria-expanded')).toBe('false')

    root.unmount()
  })

  it('插件可收入更多，重新打开侧栏后能拖回空的常驻区', async () => {
    const { ctx, selectPanel } = createMockCtx()
    const root = createRoot(container)
    const panel = (zone: string) => container.querySelector<HTMLButtonElement>(`[data-zone="${zone}"] [data-dcu-panel-id="plugins"]`)
    const more = () => container.querySelector<HTMLButtonElement>('.dcu-sb-more-trigger')!
    const drag = async (source: HTMLElement, target: () => Element | null) => {
      const dataTransfer = { setData: vi.fn(), getData: () => 'plugins', effectAllowed: 'move' }
      const dispatch = (node: Element, type: string) => {
        node.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer }))
      }
      await act(async () => dispatch(source, 'dragstart'))
      const destination = target()
      expect(destination).not.toBeNull()
      await act(async () => {
        dispatch(destination!, 'dragover')
        dispatch(destination!, 'drop')
      })
    }

    try {
      await act(async () => root.render(createElement(SidebarNav, { ctx: ctx as never })))
      await drag(panel('pinned')!, more)
      expect(panel('pinned')).toBeNull()
      expect(panel('more')).not.toBeNull()
      await act(async () => root.render(null))
      await act(async () => root.render(createElement(SidebarNav, { ctx: ctx as never })))
      expect(panel('pinned')).toBeNull()
      expect(more().getAttribute('aria-expanded')).toBe('false')
      await act(async () => more().click())
      await act(async () => panel('more')!.click())
      expect(selectPanel).toHaveBeenCalledWith('plugins')
      const hint = () => container.querySelector('[data-zone="pinned"] .dcu-sb-empty-drop-hint')
      expect(hint()).toBeNull()
      await drag(panel('more')!, hint)
      expect(hint()).toBeNull()
      expect(panel('pinned')).not.toBeNull()
      expect(panel('more')).toBeNull()
      expect(JSON.parse(localStorage.getItem(SIDEBAR_LAYOUT_KEY)!)).toEqual({ pinned: ['plugins'], more: ['skills', 'im'] })
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('拖回空常驻区时落点借用更多按钮的位置，取消后恢复按钮和原布局', async () => {
    const { ctx } = createMockCtx()
    const root = createRoot(container)
    const style = document.createElement('style')
    style.textContent = SIDEBAR_CSS
    document.head.appendChild(style)
    try {
      const initialLayout = { pinned: [], more: ['plugins', 'skills', 'im'] }
      await act(async () => root.render(createElement(SidebarNav, { ctx: ctx as never, initialLayout })))
      const more = container.querySelector<HTMLButtonElement>('.dcu-sb-more-trigger')!
      await act(async () => more.click())
      const source = container.querySelector<HTMLElement>('[data-zone="more"] [data-dcu-panel-id="plugins"]')!
      await act(async () => { source.dispatchEvent(new Event('dragstart', { bubbles: true })) })
      expect(getComputedStyle(more).display).toBe('none')
      await act(async () => { source.dispatchEvent(new Event('dragend', { bubbles: true })) })
      expect(getComputedStyle(more).display).not.toBe('none')
      expect(container.querySelector('.dcu-sb-empty-drop-hint')).toBeNull()
      expect(container.querySelector('[data-zone="more"] [data-dcu-panel-id="plugins"]')).toBe(source)
      expect(localStorage.getItem(SIDEBAR_LAYOUT_KEY)).toBeNull()
    } finally {
      await act(async () => root.unmount())
      style.remove()
    }
  })

  it.each([
    { action: '等待加载', drag: false, pinned: ['im'], more: ['plugins', 'skills'] },
    { action: '先拖动技能', drag: true, pinned: ['im', 'skills'], more: ['plugins'] },
  ])('插件入口晚于侧栏注册时仍按已保存的位置显示（$action）', async ({ drag, pinned, more }) => {
    const { ctx } = createMockCtx()
    const panels = ctx.slots.entriesOfSlot('sidebar.panellist')
    const plugins = panels.shift()!
    let syncPanels: (() => void) | undefined
    const slots = {
      ...ctx.slots,
      subscribe: (_slot: string, listener: () => void) => {
        syncPanels = listener
        return vi.fn()
      },
    }
    localStorage.setItem(SIDEBAR_LAYOUT_KEY, JSON.stringify({ pinned: ['im'], more: ['plugins', 'skills'] }))
    const root = createRoot(container)
    const onLayoutChange = vi.fn()
    const props = { ctx: { ...ctx, slots } as never, onLayoutChange }
    const ids = (zone: string) => [...container.querySelectorAll<HTMLElement>(`[data-zone="${zone}"] [data-dcu-panel-id]`)]
      .map(item => item.dataset.dcuPanelId)
    try {
      await act(async () => root.render(createElement(SidebarNav, props)))
      expect(container.querySelector('[data-dcu-panel-id="plugins"]')).toBeNull()
      if (drag) {
        await act(async () => container.querySelector<HTMLButtonElement>('.dcu-sb-more-trigger')!.click())
        const dataTransfer = { setData: vi.fn(), getData: () => 'skills', effectAllowed: 'move' }
        const dispatch = (selector: string, type: string) => {
          const event = new Event(type, { bubbles: true, cancelable: true })
          container.querySelector(selector)!.dispatchEvent(Object.assign(event, { dataTransfer }))
        }
        await act(async () => dispatch('[data-dcu-panel-id="skills"]', 'dragstart'))
        await act(async () => dispatch('[data-zone="pinned"]', 'drop'))
        expect(ids('pinned')).toEqual(pinned)
        expect(ids('more')).toEqual([])
        expect(JSON.parse(localStorage.getItem(SIDEBAR_LAYOUT_KEY)!)).toEqual({ pinned, more })
        expect(onLayoutChange).toHaveBeenCalledWith({ pinned, more })
      }
      panels.push(plugins)
      await act(async () => syncPanels!())
      expect(ids('more')).toEqual(more)
      await act(async () => root.render(null))
      await act(async () => root.render(createElement(SidebarNav, props)))
      expect(ids('pinned')).toEqual(pinned)
      expect(ids('more')).toEqual(more)
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('点击更多可展开与收缩折叠面板', async () => {
    const { ctx } = createMockCtx()
    const root = createRoot(container)

    await act(async () => {
      root.render(createElement(SidebarNav, { ctx: ctx as never }))
    })

    const moreTrigger = container.querySelector('.dcu-sb-more-trigger') as HTMLElement
    const accordion = container.querySelector('.dcu-sb-accordion') as HTMLDivElement

    expect(accordion.classList.contains('dcu-sb-accordion-open')).toBe(false)
    expect(accordion.getAttribute('aria-hidden')).toBe('true')

    // 点击展开
    await act(async () => {
      moreTrigger.click()
    })

    expect(accordion.classList.contains('dcu-sb-accordion-open')).toBe(true)
    expect(accordion.getAttribute('aria-hidden')).toBe('false')

    // 展开后内部按钮可访问，且包含官方底部操作项
    const skillBtn = accordion.querySelector('[aria-label="技能管理"]') as HTMLElement
    expect(skillBtn).not.toBeNull()
    expect(skillBtn.tabIndex).toBe(0)

    const browseBtn = accordion.querySelector('[aria-label="浏览更多插件"]') as HTMLElement
    expect(browseBtn).not.toBeNull()
    const createBtn = accordion.querySelector('[aria-label="创建你的插件"]') as HTMLElement
    expect(createBtn).not.toBeNull()

    // 再次点击收起
    await act(async () => {
      moreTrigger.click()
    })

    expect(accordion.classList.contains('dcu-sb-accordion-open')).toBe(false)
    expect(accordion.getAttribute('aria-hidden')).toBe('true')

    root.unmount()
  })

  it('Issue #117：Claude Style 的搜索入口从已保存的更多区恢复至常驻区，并保留搜索操作', async () => {
    const { ctx, selectPanel } = createMockCtx()
    const searchId = 'dsh-claude-style.search'
    const openSearch = vi.fn((event: Event) => event.stopImmediatePropagation())
    const panels = ctx.slots.entriesOfSlot('sidebar.panellist')
    panels.push({
      options: { id: searchId, label: '搜索', order: -1 },
      component: () => createElement('span', {
        ref: (icon: HTMLSpanElement | null) => icon?.closest('button')?.addEventListener('click', openSearch, true),
      }),
    })
    localStorage.setItem(SIDEBAR_LAYOUT_KEY, JSON.stringify({ pinned: [], more: [searchId] }))
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(createElement(SidebarNav, { ctx: ctx as never }))
      })
      const pinnedIds = [...container.querySelectorAll('[data-zone="pinned"] [data-dcu-panel-id]')].map(
        el => el.getAttribute('data-dcu-panel-id'),
      )
      expect(pinnedIds).toEqual([searchId, 'plugins'])
      expect(container.querySelector(`[data-zone="more"] [data-dcu-panel-id="${searchId}"]`)).toBeNull()
      const searchButton = container.querySelector<HTMLButtonElement>(`[data-zone="pinned"] [data-dcu-panel-id="${searchId}"]`)
      expect(searchButton).not.toBeNull()
      searchButton?.click()
      expect(openSearch).toHaveBeenCalledTimes(1)
      expect(selectPanel).not.toHaveBeenCalled()
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('点击入口调用 layout.selectPanel，点击新会话调用 uiWorkspace.startSession', async () => {
    const { ctx, selectPanel, startSession } = createMockCtx()
    const root = createRoot(container)

    await act(async () => {
      root.render(createElement(SidebarNav, { ctx: ctx as never }))
    })

    // 点击新会话
    const newSessionBtn = container.querySelector('.dcu-sb-new-session-row') as HTMLElement
    await act(async () => {
      newSessionBtn.click()
    })
    expect(startSession).toHaveBeenCalledTimes(1)

    // 点击面板项
    const pluginsBtn = container.querySelector('[aria-label="插件管理"]') as HTMLElement
    await act(async () => {
      pluginsBtn.click()
    })
    expect(selectPanel).toHaveBeenCalledWith('plugins')

    root.unmount()
  })

  it('拖拽排序：从更多区拖动到常驻区并持久化', async () => {
    const { ctx } = createMockCtx()
    let savedLayout: SidebarLayout | undefined
    const onLayoutChange = vi.fn((layout: SidebarLayout) => {
      savedLayout = layout
    })

    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(SidebarNav, {
        ctx: ctx as never,
        onLayoutChange,
        initialLayout: { pinned: [], more: ['skills', 'im'] },
      }))
    })

    // 展开更多
    const moreTrigger = container.querySelector('.dcu-sb-more-trigger') as HTMLElement
    await act(async () => {
      moreTrigger.click()
    })

    const skillBtn = container.querySelector('[aria-label="技能管理"]') as HTMLElement
    const pinnedZone = container.querySelector('[data-zone="pinned"]') as HTMLDivElement

    // 模拟从更多拖拽 skills 到常驻区 drop
    await act(async () => {
      const dragStartEvent = new Event('dragstart', { bubbles: true })
      Object.defineProperty(dragStartEvent, 'dataTransfer', {
        value: {
          setData: vi.fn(),
          getData: vi.fn((t: string) => (t === 'text/plain' ? 'skills' : '')),
          effectAllowed: 'move',
        },
      })
      skillBtn.dispatchEvent(dragStartEvent)

      const dropEvent = new Event('drop', { bubbles: true })
      Object.defineProperty(dropEvent, 'dataTransfer', {
        value: {
          getData: vi.fn((t: string) => (t === 'text/plain' ? 'skills' : '')),
        },
      })
      pinnedZone.dispatchEvent(dropEvent)
    })

    expect(onLayoutChange).toHaveBeenCalled()
    expect(savedLayout?.pinned).toContain('skills')
    expect(savedLayout?.more).not.toContain('skills')
    expect(localStorage.getItem(SIDEBAR_LAYOUT_KEY)).toContain('skills')

    root.unmount()
  })

  it('全部从更多拖出来后，更多触发器仍然保留，支持拖回收纳', async () => {
    const { ctx } = createMockCtx()
    let savedLayout: SidebarLayout | undefined
    const onLayoutChange = vi.fn((layout: SidebarLayout) => {
      savedLayout = layout
    })

    const root = createRoot(container)
    await act(async () => {
      // 模拟所有项都已放入常驻区，更多为空
      root.render(createElement(SidebarNav, {
        ctx: ctx as never,
        onLayoutChange,
        initialLayout: { pinned: ['skills', 'im'], more: [] },
      }))
    })

    // 更多触发器依然存在，绝不消失
    const moreTrigger = container.querySelector('.dcu-sb-more-trigger') as HTMLElement
    expect(moreTrigger).not.toBeNull()

    // 展开更多，展示空收纳引导提示
    await act(async () => {
      moreTrigger.click()
    })
    const emptyHint = container.querySelector('.dcu-sb-empty-drop-hint')
    expect(emptyHint).not.toBeNull()
    expect(emptyHint?.textContent).toContain('拖至此处收入更多')

    // 模拟将常驻项 skills 拖回更多触发器
    const skillBtn = container.querySelector('[aria-label="技能管理"]') as HTMLElement
    await act(async () => {
      const dragStartEvent = new Event('dragstart', { bubbles: true })
      Object.defineProperty(dragStartEvent, 'dataTransfer', {
        value: {
          setData: vi.fn(),
          getData: vi.fn((t: string) => (t === 'text/plain' ? 'skills' : '')),
          effectAllowed: 'move',
        },
      })
      skillBtn.dispatchEvent(dragStartEvent)

      const dropEvent = new Event('drop', { bubbles: true })
      Object.defineProperty(dropEvent, 'dataTransfer', {
        value: {
          getData: vi.fn((t: string) => (t === 'text/plain' ? 'skills' : '')),
        },
      })
      moreTrigger.dispatchEvent(dropEvent)
    })

    expect(onLayoutChange).toHaveBeenCalled()
    expect(savedLayout?.more).toContain('skills')
    expect(savedLayout?.pinned).not.toContain('skills')

    root.unmount()
  })

  it('同区域向下拖拽排序落点精确对齐，不发生错位', async () => {
    const { ctx } = createMockCtx({
      slots: {
        entriesOfSlot: vi.fn(() => [
          { options: { id: 'plugins', label: '插件管理' } },
          { options: { id: 'a', label: '面板A' } },
          { options: { id: 'b', label: '面板B' } },
          { options: { id: 'c', label: '面板C' } },
        ]),
        subscribe: vi.fn(() => vi.fn()),
      },
    })
    let savedLayout: SidebarLayout | undefined
    const onLayoutChange = vi.fn((layout: SidebarLayout) => {
      savedLayout = layout
    })

    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(SidebarNav, {
        ctx: ctx as never,
        onLayoutChange,
        initialLayout: { pinned: ['a', 'b', 'c'], more: [] },
      }))
    })

    const rowA = container.querySelector('[data-dcu-panel-id="a"]') as HTMLElement
    const rowB = container.querySelector('[data-dcu-panel-id="b"]') as HTMLElement
    rowB.getBoundingClientRect = () => ({
      top: 100,
      bottom: 136,
      height: 36,
      left: 14,
      right: 266,
      width: 252,
      x: 14,
      y: 100,
      toJSON: () => ({}),
    })

    // 把 A 拖放到 B 后面 (向下拖拽)
    await act(async () => {
      const dragStartEvent = new Event('dragstart', { bubbles: true })
      Object.defineProperty(dragStartEvent, 'dataTransfer', {
        value: { setData: vi.fn(), getData: () => 'a', effectAllowed: 'move' },
      })
      rowA.dispatchEvent(dragStartEvent)

      // y = 125 > 100 + 18 -> position: 'after'
      const dragOverEvent = new Event('dragover', { bubbles: true })
      Object.defineProperty(dragOverEvent, 'clientY', { value: 125 })
      Object.defineProperty(dragOverEvent, 'dataTransfer', { value: { dropEffect: 'move' } })
      rowB.dispatchEvent(dragOverEvent)

      const dropEvent = new Event('drop', { bubbles: true })
      Object.defineProperty(dropEvent, 'dataTransfer', { value: { getData: () => 'a' } })
      rowB.dispatchEvent(dropEvent)
    })

    // A 移到 B 后，插件仍在原位置。
    expect(savedLayout?.pinned).toEqual(['plugins', 'b', 'a', 'c'])

    root.unmount()
  })

  it('在相邻两项之间移动鼠标时，指示线位置绝对唯一且稳定，绝不出现双落点或上下跳动', async () => {
    const { ctx } = createMockCtx({
      slots: {
        entriesOfSlot: vi.fn(() => [
          { options: { id: 'plugins', label: '插件管理' } },
          { options: { id: 'a', label: '面板A' } },
          { options: { id: 'b', label: '面板B' } },
          { options: { id: 'c', label: '面板C' } },
        ]),
        subscribe: vi.fn(() => vi.fn()),
      },
    })

    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(SidebarNav, {
        ctx: ctx as never,
        initialLayout: { pinned: ['a', 'b', 'c'], more: [] },
      }))
    })

    const rowA = container.querySelector('[data-dcu-panel-id="a"]') as HTMLElement
    const rowB = container.querySelector('[data-dcu-panel-id="b"]') as HTMLElement
    const rowC = container.querySelector('[data-dcu-panel-id="c"]') as HTMLElement

    rowB.getBoundingClientRect = () => ({
      top: 100,
      bottom: 136,
      height: 36,
      left: 14,
      right: 266,
      width: 252,
      x: 14,
      y: 100,
      toJSON: () => ({}),
    })
    rowC.getBoundingClientRect = () => ({
      top: 138,
      bottom: 174,
      height: 36,
      left: 14,
      right: 266,
      width: 252,
      x: 14,
      y: 138,
      toJSON: () => ({}),
    })

    // 起拖 A
    await act(async () => {
      const dragStartEvent = new Event('dragstart', { bubbles: true })
      Object.defineProperty(dragStartEvent, 'dataTransfer', {
        value: { setData: vi.fn(), getData: () => 'a', effectAllowed: 'move' },
      })
      rowA.dispatchEvent(dragStartEvent)
    })

    // 1. 鼠标位于 B 项下半区 (y = 125, aiming below B -> into C)
    await act(async () => {
      const dragOverEvent = new Event('dragover', { bubbles: true })
      Object.defineProperty(dragOverEvent, 'clientY', { value: 125 })
      Object.defineProperty(dragOverEvent, 'dataTransfer', { value: { dropEffect: 'move' } })
      rowB.dispatchEvent(dragOverEvent)
    })

    // 指示线应稳固地出现在 C 的顶部 (data-drag-over="before")，B 绝不能同时显示 after
    expect(rowB.getAttribute('data-drag-over')).toBeNull()
    expect(rowC.getAttribute('data-drag-over')).toBe('before')
    expect(container.querySelectorAll('[data-drag-over]')).toHaveLength(1)

    // 2. 鼠标微移至 C 项上半区 (y = 145, aiming above C -> still between B and C)
    await act(async () => {
      const dragOverEvent = new Event('dragover', { bubbles: true })
      Object.defineProperty(dragOverEvent, 'clientY', { value: 145 })
      Object.defineProperty(dragOverEvent, 'dataTransfer', { value: { dropEffect: 'move' } })
      rowC.dispatchEvent(dragOverEvent)
    })

    // 指示线位置完全相同（仍在 C 顶部），全区域仅有唯一落点，不产生跳动或双落点
    expect(rowB.getAttribute('data-drag-over')).toBeNull()
    expect(rowC.getAttribute('data-drag-over')).toBe('before')
    expect(container.querySelectorAll('[data-drag-over]')).toHaveLength(1)

    root.unmount()
  })

  it('拖拽首项向上至固定搜索或其自身上半区时，指示线保持在最上方，绝不跳到下方', async () => {
    const { ctx } = createMockCtx({
      slots: {
        entriesOfSlot: vi.fn(() => [
          { options: { id: 'dsh-claude-style.search', label: '搜索' } },
          { options: { id: 'archive', label: '归档会话' } },
          { options: { id: 'expert', label: '专家' } },
          { options: { id: 'im', label: 'IM助理' } },
        ]),
        subscribe: vi.fn(() => vi.fn()),
      },
    })

    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(SidebarNav, {
        ctx: ctx as never,
        initialLayout: { pinned: ['archive', 'expert', 'im'], more: [] },
      }))
    })

    const searchBtn = container.querySelector('[data-dcu-panel-id="dsh-claude-style.search"]') as HTMLElement
    expect(searchBtn.draggable).toBe(false)
    const archiveBtn = container.querySelector('[data-dcu-panel-id="archive"]') as HTMLElement
    const expertBtn = container.querySelector('[data-dcu-panel-id="expert"]') as HTMLElement

    archiveBtn.getBoundingClientRect = () => ({
      top: 100, bottom: 136, height: 36, left: 14, right: 266, width: 252, x: 14, y: 100, toJSON: () => ({}),
    })

    // 起拖首项 archive
    await act(async () => {
      const dragStartEvent = new Event('dragstart', { bubbles: true })
      Object.defineProperty(dragStartEvent, 'dataTransfer', {
        value: { setData: vi.fn(), getData: () => 'archive', effectAllowed: 'move' },
      })
      archiveBtn.dispatchEvent(dragStartEvent)
    })

    // 1. 悬停在固定搜索行上
    await act(async () => {
      const dragOverEvent = new Event('dragover', { bubbles: true })
      Object.defineProperty(dragOverEvent, 'dataTransfer', { value: { dropEffect: 'move' } })
      searchBtn.dispatchEvent(dragOverEvent)
    })

    // 指示线必须在 archive 顶部，绝不能跳到下方的 expert
    expect(archiveBtn.getAttribute('data-drag-over')).toBe('before')
    expect(expertBtn.getAttribute('data-drag-over')).toBeNull()

    // 2. 悬停在 archive 自身上半区 (y = 110)
    await act(async () => {
      const dragOverEvent = new Event('dragover', { bubbles: true })
      Object.defineProperty(dragOverEvent, 'clientY', { value: 110 })
      Object.defineProperty(dragOverEvent, 'dataTransfer', { value: { dropEffect: 'move' } })
      archiveBtn.dispatchEvent(dragOverEvent)
    })

    // 指示线仍必须在 archive 顶部
    expect(archiveBtn.getAttribute('data-drag-over')).toBe('before')
    expect(expertBtn.getAttribute('data-drag-over')).toBeNull()

    root.unmount()
  })

  it('支持 React.memo 图标及函数式图标正常渲染，隔离 Hooks 状态', async () => {
    const MemoIcon = React.memo(() => createElement('span', null, 'MemoIcon'))
    const HookIcon = () => {
      const [count] = useState(0)
      return createElement('span', null, `HookIcon:${count}`)
    }
    const { ctx } = createMockCtx({
      slots: {
        entriesOfSlot: vi.fn(() => [
          { options: { id: 'plugins', label: '插件管理' }, component: MemoIcon },
          { options: { id: 'skills', label: '技能管理' }, component: HookIcon },
        ]),
        subscribe: vi.fn(() => vi.fn()),
      },
    })
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(SidebarNav, { ctx: ctx as never }))
    })
    expect(container.textContent).toContain('MemoIcon')
    expect(container.textContent).toContain('HookIcon:0')
    root.unmount()
  })

  it('侧栏根容器为 nav 且所有菜单项均为 button[type="button"]，满足官方生态选择器契约', async () => {
    const { ctx } = createMockCtx({
      slots: {
        entriesOfSlot: vi.fn(() => [
          { options: { id: 'plugins', label: '插件管理' } },
          { options: { id: 'schedules', label: '自动化任务' } },
        ]),
        subscribe: vi.fn(() => vi.fn()),
      },
    })
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(SidebarNav, { ctx: ctx as never }))
    })

    // 根容器必须为语义化 nav
    const navRoot = container.querySelector('nav.dcu-sb-root')
    expect(navRoot).not.toBeNull()

    // 验证所有菜单行均为原生 button[type="button"]
    const rows = container.querySelectorAll('.dcu-sb-row')
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      expect(row.tagName).toBe('BUTTON')
      expect(row.getAttribute('type')).toBe('button')
    }

    // 验证满足生态插件形如 nav button[aria-label="..."] 的选择器契约
    const officialScheduleSelector = 'nav button[aria-label="自动化任务"]'
    const scheduleBtn = container.querySelector(officialScheduleSelector)
    expect(scheduleBtn).not.toBeNull()

    root.unmount()
  })

  it('新会话按钮支持提取快捷键并在展开时呈现快捷键提示', async () => {
    // 模拟原生存在带有 aria-keyshortcuts 的按钮
    const hostBtn = document.createElement('button')
    hostBtn.className = 'host_newSession'
    hostBtn.setAttribute('aria-keyshortcuts', 'Control+Alt+N')
    document.body.appendChild(hostBtn)

    const { ctx } = createMockCtx()
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(SidebarNav, { ctx: ctx as never }))
    })

    const newBtn = container.querySelector('.dcu-sb-new-session-row') as HTMLElement
    expect(newBtn).not.toBeNull()
    expect(newBtn.getAttribute('aria-keyshortcuts')).toBe('Control+Alt+N')

    hostBtn.remove()
    root.unmount()
  })

  it('侧栏菜单行光标样式对齐宿主原生 pointer，仅在拖拽中（data-dragging）展示 grabbing', () => {
    // 基础行样式包含 cursor: pointer
    expect(SIDEBAR_CSS).toMatch(/\.dcu-sb-row\s*\{[^}]*cursor:\s*pointer;/s)
    // 不外显 grab 到静态 [draggable="true"] 或 :active
    expect(SIDEBAR_CSS).not.toMatch(/\.dcu-sb-row\[draggable="true"\]\s*\{[^}]*cursor:\s*grab;/s)
    expect(SIDEBAR_CSS).not.toMatch(/\.dcu-sb-row\[draggable="true"\]:active\s*\{[^}]*cursor:\s*grabbing;/s)
    // 仅在真实拖拽中 [data-dragging="true"] 呈现 grabbing
    expect(SIDEBAR_CSS).toMatch(/\.dcu-sb-row\[data-dragging="true"\]\s*\{[^}]*cursor:\s*grabbing/s)
  })
})

describe('observeSidebarNav 挂载与回退生命周期', () => {
  let sidebarRoot: HTMLDivElement
  let nativeNewSession: HTMLButtonElement
  let nativePanelList: HTMLElement

  beforeEach(() => {
    document.body.innerHTML = ''
    sidebarRoot = document.createElement('div')
    sidebarRoot.className = 'host_root'

    nativeNewSession = document.createElement('button')
    nativeNewSession.className = 'host_newSession'
    nativeNewSession.textContent = '原生新会话'

    nativePanelList = document.createElement('nav')
    nativePanelList.className = 'host_panelList'
    nativePanelList.textContent = '原生面板'

    sidebarRoot.append(nativeNewSession, nativePanelList)
    document.body.appendChild(sidebarRoot)
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('探活关闭或失败时保持原生侧栏不变', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 404,
    } as Response)

    const enabled = await checkSidebarEnabled()
    expect(enabled).toBe(false)

    const ctx = {
      slots: { entriesOfSlot: () => [], subscribe: () => vi.fn() },
      locale: { bind: () => (k: string) => k, subscribe: () => vi.fn() },
      effect: vi.fn(),
    }

    const dispose = observeSidebarNav(ctx as never)
    await act(async () => {
      await new Promise(r => setTimeout(r, 20))
    })

    // 不应挂载自定义容器
    expect(document.querySelector('.dcu-sidebar-nav-root')).toBeNull()
    expect(sidebarRoot.hasAttribute(SIDEBAR_ACTIVE_ATTR)).toBe(false)

    dispose()
  })

  it('探活成功时无损挂载并在卸载时完全复原原生侧栏', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ enabled: true }),
    } as Response)

    const ctx = {
      slots: { entriesOfSlot: () => [], subscribe: () => vi.fn() },
      locale: { bind: () => (k: string) => k, subscribe: () => vi.fn() },
      effect: vi.fn(),
    }

    const dispose = observeSidebarNav(ctx as never)
    await act(async () => {
      await new Promise(r => setTimeout(r, 40))
    })

    // 应该挂载自定义容器并打上激活标记
    const managedContainer = document.querySelector('.dcu-sidebar-nav-root')
    expect(managedContainer).not.toBeNull()
    expect(sidebarRoot.getAttribute(SIDEBAR_ACTIVE_ATTR)).toBe('true')

    // 卸载
    await act(async () => {
      dispose()
    })

    // 容器移除，激活标记清空，原生侧栏完好
    expect(document.querySelector('.dcu-sidebar-nav-root')).toBeNull()
    expect(sidebarRoot.hasAttribute(SIDEBAR_ACTIVE_ATTR)).toBe(false)
    expect(document.contains(nativeNewSession)).toBe(true)
    expect(document.contains(nativePanelList)).toBe(true)
  })

  it('子插件运行时状态切换：开启后停用自动卸载并复原，重新启用自动挂载', async () => {
    let enabled = true
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
      ok: true,
      json: async () => ({ enabled }),
    } as Response))

    const ctx = {
      slots: { entriesOfSlot: () => [], subscribe: () => vi.fn() },
      locale: { bind: () => (k: string) => k, subscribe: () => vi.fn() },
      effect: vi.fn(),
    }

    const dispose = observeSidebarNav(ctx as never)
    await act(async () => {
      await new Promise(r => setTimeout(r, 40))
    })
    expect(document.querySelector('.dcu-sidebar-nav-root')).not.toBeNull()

    // 模拟在设置中停用子插件并切回窗口聚焦
    enabled = false
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await new Promise(r => setTimeout(r, 40))
    })
    expect(document.querySelector('.dcu-sidebar-nav-root')).toBeNull()
    expect(sidebarRoot.hasAttribute(SIDEBAR_ACTIVE_ATTR)).toBe(false)

    // 重新启用并获焦
    enabled = true
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await new Promise(r => setTimeout(r, 40))
    })
    expect(document.querySelector('.dcu-sidebar-nav-root')).not.toBeNull()
    expect(sidebarRoot.getAttribute(SIDEBAR_ACTIVE_ATTR)).toBe('true')

    dispose()
  })

  it('宿主侧栏 DOM 被替换时，先释放旧 React 树再挂载新容器', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ enabled: true }),
    } as Response)

    let subCount = 0
    const ctx = {
      slots: { entriesOfSlot: () => [], subscribe: () => { subCount++; return () => subCount-- } },
      locale: { bind: () => (k: string) => k, subscribe: () => vi.fn() },
      effect: vi.fn(),
    }

    const dispose = observeSidebarNav(ctx as never)
    await act(async () => {
      await new Promise(r => setTimeout(r, 40))
    })
    expect(subCount).toBe(1)

    // 宿主替换侧栏 DOM
    await act(async () => {
      sidebarRoot.remove()
      const newRoot = document.createElement('div')
      newRoot.className = 'host_root'
      const newBtn = document.createElement('button')
      newBtn.className = 'host_newSession'
      newRoot.appendChild(newBtn)
      document.body.appendChild(newRoot)
      await new Promise(r => setTimeout(r, 60))
    })

    // 旧树释放，新树挂载，订阅计数依然为 1，不出现翻倍泄漏
    expect(subCount).toBe(1)
    expect(document.querySelectorAll('.dcu-sidebar-nav-root')).toHaveLength(1)

    dispose()
  })

  it('兼容 DSH 0.2.2-rc.3：原生新建会话按钮包裹在 newSessionRow 容器中时正常挂载', async () => {
    // 模拟 DSH 0.2.2-rc.3 DOM 结构：nativeNewSession 包装在 newSessionRow 内
    sidebarRoot.innerHTML = ''
    const newSessionRow = document.createElement('div')
    newSessionRow.className = 'host_newSessionRow'
    newSessionRow.appendChild(nativeNewSession)
    sidebarRoot.append(newSessionRow, nativePanelList)

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ enabled: true }),
    } as Response)

    const ctx = {
      slots: { entriesOfSlot: () => [], subscribe: () => vi.fn() },
      locale: { bind: () => (k: string) => k, subscribe: () => vi.fn() },
      effect: vi.fn(),
    }

    const dispose = observeSidebarNav(ctx as never)
    await act(async () => {
      await new Promise(r => setTimeout(r, 40))
    })

    const managedContainer = document.querySelector('.dcu-sidebar-nav-root')
    expect(managedContainer).not.toBeNull()
    expect(sidebarRoot.getAttribute(SIDEBAR_ACTIVE_ATTR)).toBe('true')
    // 容器应正确插入在 newSessionRow 的位置（作为 sidebarRoot 的直接子节点且在 newSessionRow 之前）
    expect(managedContainer?.parentElement).toBe(sidebarRoot)
    expect(managedContainer?.nextElementSibling).toBe(newSessionRow)

    dispose()
  })

  it('挂载抛出未知异常时触发回退保障：移除激活标记，确保不隐藏原生侧栏入口', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ enabled: true }),
    } as Response)

    vi.spyOn(sidebarRoot, 'insertBefore').mockImplementation(() => {
      throw new Error('Simulated DOM NotFoundError')
    })

    const ctx = {
      slots: { entriesOfSlot: () => [], subscribe: () => vi.fn() },
      locale: { bind: () => (k: string) => k, subscribe: () => vi.fn() },
      effect: vi.fn(),
    }

    const dispose = observeSidebarNav(ctx as never)
    await act(async () => {
      await new Promise(r => setTimeout(r, 40))
    })

    // 自定义容器未成功挂载，且激活标记被撤销，原生入口不被强制隐藏
    expect(document.querySelector('.dcu-sidebar-nav-root')).toBeNull()
    expect(sidebarRoot.hasAttribute(SIDEBAR_ACTIVE_ATTR)).toBe(false)

    dispose()
  })

  it('方案 A（Issue #116）：声明 sidebar.session.action 时原位接管新会话按钮、保留同行会话导入按钮并统一样式', async () => {
    sidebarRoot.innerHTML = ''
    const newSessionRow = document.createElement('div')
    newSessionRow.className = 'host_newSessionRow'
    const scrollRegion = document.createElement('div')
    scrollRegion.className = 'host_scrollRegion'
    scrollRegion.appendChild(nativePanelList)
    sidebarRoot.append(newSessionRow, scrollRegion)

    let enabled = true
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
      ok: true,
      json: async () => ({ enabled }),
    } as Response))

    const startSession = vi.fn()
    const core = new SlotCore()
    core.register(
      {
        name: 'root',
        children: {
          'sidebar.session.action': { kind: 'hoc', scope: 'root' },
        },
      } as never,
      () => null,
    )

    const panelEntries = [
      { options: { id: 'plugins', label: '插件管理', order: 10 }, component: () => createElement('span', null, 'IconPlugins') },
      { options: { id: 'skills', label: '技能管理', order: 20 }, component: () => createElement('span', null, 'IconSkills') },
      { options: { id: 'im', label: 'IM助理', order: 30 }, component: () => createElement('span', null, 'IconIM') },
    ]
    const ctx = {
      slots: {
        entriesOfSlot: (slot: string) => (slot === 'sidebar.panellist' ? panelEntries : core.entriesOfSlot(slot)),
        subscribe: core.subscribe.bind(core),
        inject: (key: string, factory: () => unknown) => {
          if (!core.specDynamic(key)) return vi.fn()
          return factory()
        },
        register: core.register.bind(core),
      },
      locale: { bind: () => (k: string) => (k === 'sidebar.newSession' ? '新会话' : k), subscribe: () => vi.fn() },
      uiWorkspace: { startSession },
      get: (name: string) => (name === 'uiWorkspace' ? { startSession } : undefined),
      effect: vi.fn(),
    }

    // 模拟官方「DeepSeek会话导入」插件（order: 0）在真实 SlotCore 上注册外层 HOC
    const ImportHoc: React.FC<{ wide: boolean; children: ReactNode }> = ({ children }) =>
      createElement(
        React.Fragment,
        null,
        children,
        createElement('button', { type: 'button', className: 'official_importBtn', 'aria-label': '导入 DeepSeek 会话' }, '↑'),
      )
    core.register({ name: 'sidebar.session.action', id: 'official-chat-import', order: 0 } as never, ImportHoc as never)

    const dispose = observeSidebarNav(ctx as never)
    await act(async () => {
      await new Promise(r => setTimeout(r, 40))
    })

    // 1. 导航容器挂载在 newSessionRow 之后，且不再重复绘制 .dcu-sb-new-session-row
    const managedContainer = document.querySelector('.dcu-sidebar-nav-root')
    expect(managedContainer).not.toBeNull()
    expect(managedContainer?.previousElementSibling).toBe(newSessionRow)
    expect(managedContainer?.nextElementSibling).toBe(scrollRegion)
    expect(managedContainer?.querySelector('.dcu-sb-new-session-row')).toBeNull()

    // 2. 从真实 SlotCore 读出 hocLayers 并按 ui-renderer 规则（order 升序外层包内层，复刻 composeHocLayers）组合
    const sortedLayers = [...core.entriesOfSlot('sidebar.session.action')].sort(
      (a, b) => (a.options.order ?? 0) - (b.options.order ?? 0),
    )
    expect(sortedLayers).toHaveLength(2)
    expect(sortedLayers[1]?.options.id).toBe('codex-ui')
    const nativeStartSession = vi.fn()
    const renderRow = (wide?: boolean) =>
      sortedLayers.reduceRight<ReactNode>(
        (inner, layer) =>
          createElement(layer.component as React.FC<{ wide?: boolean; children: ReactNode }>, { wide, children: inner }),
        createElement('button', {
          type: 'button', className: 'host_newSession', 'aria-keyshortcuts': 'Control+Alt+N', onClick: nativeStartSession,
        }, '原生新会话'),
      )

    const rowRoot = createRoot(newSessionRow)
    await act(async () => {
      rowRoot.render(renderRow(true))
    })

    // Issue #117：切换主题无需重挂侧栏，Claude Style 启用时保留原生行与点击行为。
    try {
      await act(async () => { document.body.setAttribute('data-dsh-claude-style', '') })
      const nativeButton = newSessionRow.querySelector<HTMLButtonElement>('button.host_newSession')
      expect(nativeButton).not.toBeNull()
      expect(newSessionRow.querySelector('.dcu-sb-new-session-row')).toBeNull()
      expect(newSessionRow.querySelector('button.official_importBtn')).not.toBeNull()
      nativeButton?.click()
      expect(nativeStartSession).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => { document.body.removeAttribute('data-dsh-claude-style') })
    }

    // 展开态下：原生按钮被替换为 Codex 风格按钮，导入按钮并排保留在同一行
    expect(newSessionRow.querySelector('button.host_newSession')).toBeNull()
    const codexNewBtn = newSessionRow.querySelector('button.dcu-sb-new-session-row') as HTMLButtonElement | null
    const importBtn = newSessionRow.querySelector('button.official_importBtn') as HTMLButtonElement | null
    expect(codexNewBtn).not.toBeNull()
    expect(codexNewBtn?.getAttribute('aria-label')).toBe('新会话')
    expect(codexNewBtn?.getAttribute('aria-keyshortcuts')).toBe('Control+Alt+N')
    expect(importBtn).not.toBeNull()

    await act(async () => {
      codexNewBtn?.click()
    })
    expect(startSession).toHaveBeenCalledTimes(1)

    // P2-3：在接管模式下，从「更多」拖动入口到 newSessionRow 内的 Codex 新会话按钮上，应精准置顶到 pinned[0]
    const moreTrigger = managedContainer?.querySelector('.dcu-sb-more-trigger') as HTMLButtonElement | null
    await act(async () => {
      moreTrigger?.click()
    })
    const imBtn = managedContainer?.querySelector('[data-dcu-panel-id="im"]') as HTMLButtonElement | null
    expect(imBtn).not.toBeNull()
    await act(async () => {
      const dragStart = new Event('dragstart', { bubbles: true })
      Object.defineProperty(dragStart, 'dataTransfer', {
        value: { setData: vi.fn(), getData: () => 'im', effectAllowed: 'move' },
      })
      imBtn?.dispatchEvent(dragStart)

      const dragOver = new Event('dragover', { bubbles: true, cancelable: true })
      Object.defineProperty(dragOver, 'dataTransfer', { value: { dropEffect: 'none' } })
      codexNewBtn?.dispatchEvent(dragOver)

      const drop = new Event('drop', { bubbles: true, cancelable: true })
      Object.defineProperty(drop, 'dataTransfer', {
        value: { getData: (type: string) => (type === 'application/x-dsh-panel-id' ? 'im' : '') },
      })
      codexNewBtn?.dispatchEvent(drop)
    })
    const pinnedBtns = [...(managedContainer?.querySelectorAll('[data-zone="pinned"] [data-dcu-panel-id]') ?? [])].map(
      el => el.getAttribute('data-dcu-panel-id'),
    )
    expect(pinnedBtns).toEqual(['im', 'plugins'])

    // 非侧栏面板拖拽时，外部 drop 事件不得被 NewSessionButton 拦截
    const externalDrop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(externalDrop, 'dataTransfer', {
      value: { getData: () => 'file.txt' },
    })
    codexNewBtn?.dispatchEvent(externalDrop)
    expect(externalDrop.defaultPrevented).toBe(false)

    // registerNewSessionDropHandler 卸载守卫：旧挂载释放不得误清较新挂载的处理器
    const latestHandler = getNewSessionDropHandler()
    const staleHandler = { isDragging: () => false, onDragOver: vi.fn(), onDrop: vi.fn() }
    const freshHandler = { isDragging: () => false, onDragOver: vi.fn(), onDrop: vi.fn() }
    const cleanupStale = registerNewSessionDropHandler(staleHandler)
    const cleanupFresh = registerNewSessionDropHandler(freshHandler)
    cleanupStale()
    expect(getNewSessionDropHandler()).toBe(freshHandler)
    cleanupFresh()
    if (latestHandler) registerNewSessionDropHandler(latestHandler)

    // 折叠态（wide = false）及缺省 wide（undefined）下：原样透传原生 newSession 按钮与导入按钮
    await act(async () => {
      rowRoot.render(renderRow(false))
    })
    expect(newSessionRow.querySelector('button.host_newSession')).not.toBeNull()
    expect(newSessionRow.querySelector('button.dcu-sb-new-session-row')).toBeNull()
    expect(newSessionRow.querySelector('button.official_importBtn')).not.toBeNull()

    await act(async () => {
      rowRoot.render(renderRow(undefined))
    })
    expect(newSessionRow.querySelector('button.host_newSession')).not.toBeNull()
    expect(newSessionRow.querySelector('button.dcu-sb-new-session-row')).toBeNull()

    // 恢复展开态后切为停用子插件：HOC 立即复原原生按钮并移除样式表
    await act(async () => {
      rowRoot.render(renderRow(true))
    })
    expect(newSessionRow.querySelector('button.dcu-sb-new-session-row')).not.toBeNull()
    expect(document.getElementById(SIDEBAR_STYLES_ID)).not.toBeNull()

    enabled = false
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await new Promise(r => setTimeout(r, 40))
    })
    expect(newSessionRow.querySelector('button.host_newSession')).not.toBeNull()
    expect(newSessionRow.querySelector('button.dcu-sb-new-session-row')).toBeNull()
    expect(document.getElementById(SIDEBAR_STYLES_ID)).toBeNull()

    // 验证 CSS：仅在 .dcu-sidebar-nav-root 渲染了降级行时才隐藏 newSessionRow / newSession，接管时同行扩展按钮扁平化对齐
    expect(SIDEBAR_CSS).toContain(':has(.dcu-sidebar-nav-root .dcu-sb-new-session-row) [class*="newSessionRow"]')
    expect(SIDEBAR_CSS).toContain(':has(.dcu-sidebar-nav-root .dcu-sb-new-session-row) button[class*="newSession"]')
    expect(SIDEBAR_CSS).toContain('[class*="newSessionRow"]:has(.dcu-sb-new-session-row) button:not(.dcu-sb-new-session-row):not([class*="newSession"])')

    await act(async () => {
      rowRoot.unmount()
    })
    dispose()
  })

  it('P1/P2/P3 健壮性：无 startSession 时透传原生按钮、提前注样式、支持声明撤回复位与 shortcuts.catalog', async () => {
    // 宿主侧栏尚未渲染到 DOM，但探活已开启：样式应随 sync() 提前注入
    sidebarRoot.innerHTML = ''
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ enabled: true }),
    } as Response)

    let catalogRows = [{ id: 'session.new', aria: 'Meta+N', keys: ['⌘', 'N'] }]
    let catalogListener: (() => void) | undefined
    let innerCleanup: (() => void) | undefined
    let registeredLayer: React.FC<{ wide?: boolean; children: ReactNode }> | undefined

    const ctx = {
      slots: {
        entriesOfSlot: () => [],
        subscribe: () => vi.fn(),
        inject: (key: string, factory: () => unknown) => {
          if (key === 'sidebar.session.action') {
            innerCleanup = factory() as (() => void) | undefined
          }
          return vi.fn()
        },
        register: (_opts: unknown, component: React.FC<{ wide?: boolean; children: ReactNode }>) => {
          registeredLayer = component
          return vi.fn()
        },
      },
      locale: { bind: () => (k: string) => (k === 'sidebar.newSession' ? '新会话' : k), subscribe: () => vi.fn() },
      get: ((name: string) => {
        if (name === 'shortcuts') {
          return {
            catalog: {
              getSnapshot: () => catalogRows,
              subscribe: (fn: () => void) => {
                catalogListener = fn
                return () => {
                  catalogListener = undefined
                }
              },
            },
          }
        }
        // 故意不提供 uiWorkspace.startSession
        return undefined
      }) as (name: string) => unknown,
      effect: vi.fn(),
    }

    const dispose = observeSidebarNav(ctx as never)
    await act(async () => {
      await new Promise(r => setTimeout(r, 40))
    })

    // P1-3：即使 DOM 尚未挂载容器，SIDEBAR_CSS 已注入
    expect(document.getElementById(SIDEBAR_STYLES_ID)).not.toBeNull()
    expect(getSessionActionDeclared()).toBe(true)

    // P1-2：无 uiWorkspace.startSession 时 HOC 透传原生按钮而不替换为无响应按钮
    const probeContainer = document.createElement('div')
    document.body.appendChild(probeContainer)
    const probeRoot = createRoot(probeContainer)
    await act(async () => {
      probeRoot.render(
        createElement(registeredLayer!, {
          wide: true,
          children: createElement('button', { type: 'button', className: 'host_newSession' }, '原生新会话'),
        }),
      )
    })
    expect(probeContainer.querySelector('button.host_newSession')).not.toBeNull()
    expect(probeContainer.querySelector('button.dcu-sb-new-session-row')).toBeNull()

    // 补全 uiWorkspace.startSession 后，校验 shortcuts.catalog 读取与订阅更新
    const startSession = vi.fn()
    ctx.get = (name: string) => {
      if (name === 'uiWorkspace') return { startSession }
      if (name === 'shortcuts') {
        return {
          catalog: {
            getSnapshot: () => catalogRows,
            subscribe: (fn: () => void) => {
              catalogListener = fn
              return () => {
                catalogListener = undefined
              }
            },
          },
        }
      }
      return undefined
    }
    await act(async () => {
      probeRoot.render(
        createElement(registeredLayer!, {
          wide: true,
          children: createElement('button', { type: 'button', className: 'host_newSession', 'aria-keyshortcuts': 'Control+Alt+N' }, '原生新会话'),
        }),
      )
    })
    expect(probeContainer.querySelector('button.dcu-sb-new-session-row')?.getAttribute('aria-keyshortcuts')).toBe('Meta+N')

    // shortcuts.catalog 变更后自动刷新，catalog 清空时回退到 ariaHint
    catalogRows = []
    await act(async () => {
      catalogListener?.()
    })
    expect(probeContainer.querySelector('button.dcu-sb-new-session-row')?.getAttribute('aria-keyshortcuts')).toBe('Control+Alt+N')

    // P2-4：模拟宿主动态撤回 sidebar.session.action 声明时，内层清理函数同步复位状态
    await act(async () => {
      innerCleanup?.()
    })
    expect(getSessionActionDeclared()).toBe(false)

    await act(async () => {
      probeRoot.unmount()
    })
    probeContainer.remove()
    dispose()
  })
})

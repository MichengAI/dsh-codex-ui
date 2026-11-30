import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { observeSessionUnread } from '../src/client/sidebar/session-unread/index.tsx'
import {
  canMarkSession,
  isSessionArchived,
  isSessionBusy,
  isSessionOpenInMainView,
  shouldShowSessionUnreadAction,
  unreadSetOf,
  writeSessionUnread,
} from '../src/client/sidebar/session-unread/model.ts'

const t = (key: string): string => {
  const dictionary: Record<string, string> = {
    'session.markUnread': '标记为未读',
    'session.markRead': '标记为已读',
  }
  return dictionary[key] ?? key
}

afterEach(() => {
  document.body.innerHTML = ''
  window.getSelection()?.removeAllRanges()
  vi.restoreAllMocks()
})

describe('会话未读：宿主状态读写边界', () => {
  const createHost = () => {
    const completionUnread = new Set<string>()
    const publishStatus = vi.fn()
    return { completionUnread, publishStatus, service: { completionUnread, publishStatus } }
  }

  it('标记未读会写入宿主集合并立即广播；重复标记不重复广播', () => {
    const host = createHost()
    expect(host.completionUnread.has('s1')).toBe(false)
    expect(writeSessionUnread(host.service, 's1', true)).toBe(true)
    expect(host.completionUnread.has('s1')).toBe(true)
    expect(host.publishStatus).toHaveBeenCalledTimes(1)

    expect(writeSessionUnread(host.service, 's1', true)).toBe(true)
    expect(host.publishStatus).toHaveBeenCalledTimes(1)
  })

  it('标记已读只删除目标会话，其它会话的未读保持不变', () => {
    const host = createHost()
    host.completionUnread.add('s1')
    host.completionUnread.add('s2')
    expect(writeSessionUnread(host.service, 's1', false)).toBe(true)
    expect(host.completionUnread.has('s1')).toBe(false)
    expect(host.completionUnread.has('s2')).toBe(true)
    expect(host.publishStatus).toHaveBeenCalledTimes(1)
  })

  it('宿主契约漂移（字段不是 Set / 没有 publishStatus）时 fail-closed，绝不抛错', () => {
    expect(writeSessionUnread(undefined, 's1', true)).toBe(false)
    expect(writeSessionUnread({ completionUnread: ['s1'] }, 's1', true)).toBe(false)
    expect(writeSessionUnread({ completionUnread: new Set() }, 's1', true)).toBe(false)
    expect(writeSessionUnread({ publishStatus: () => {} }, 's1', true)).toBe(false)
    expect(writeSessionUnread({ completionUnread: [], publishStatus: () => {} }, 's1', false)).toBe(false)
  })

  it('广播失败时回滚集合，避免内存状态与宿主渲染分叉', () => {
    const completionUnread = new Set<string>()
    const service = {
      completionUnread,
      publishStatus: () => {
        throw new Error('host publish failed')
      },
    }
    expect(writeSessionUnread(service, 's1', true)).toBe(false)
    expect(completionUnread.has('s1')).toBe(false)
  })
})

describe('会话未读：0.2.2+ 原生 contextMenus 装配', () => {
  it('contextMenus 服务缺失时安静降级，不抛错', () => {
    const stop = observeSessionUnread({ get: () => undefined } as never)
    expect(typeof stop).toBe('function')
    stop()
  })

  it('宿主提供原生 contextMenus 服务时，通过 contextMenus 注册 order 150 菜单项与图标插槽', () => {
    const nativeRegistrations: any[] = []
    const iconRegistrations: any[] = []
    const unregNative = vi.fn()
    const completionUnread = new Set<string>()
    const publishStatus = vi.fn()

    const ctx = {
      slots: {
        inject: vi.fn((name: string, callback: () => unknown) => callback()),
        register: vi.fn((options: any) => {
          if (options.name === 'contextMenu.icon') {
            iconRegistrations.push(options)
          }
          return vi.fn()
        }),
      },
      locale: {
        bind: vi.fn(() => t),
      },
      get: vi.fn((name: string) => {
        if (name === 'contextMenus') {
          return {
            open: () => {},
            register: vi.fn((spec: any) => {
              nativeRegistrations.push(spec)
              return unregNative
            }),
          }
        }
        if (name === 'uiSession') {
          return {
            completionUnread,
            publishStatus,
            sessionStatus: {
              getSnapshot: () =>
                new Map([
                  ['busy-1', { running: false, pendingInteraction: { type: 'approval' } }],
                  ['running-1', { running: true }],
                ]),
              subscribe: vi.fn(),
            },
          }
        }
        if (name === 'workspaces') return { list: { getSnapshot: () => ({ archivedSessionIds: ['archived-1'] }) } }
        if (name === 'sessions') return { list: { getSnapshot: () => ({ byId: { 'open-1': { retainedBy: { mainView: 1 } } } }) } }
        return undefined
      }),
    }

    const stop = observeSessionUnread(ctx as never)
    expect(nativeRegistrations).toHaveLength(1)
    expect(nativeRegistrations[0]).toMatchObject({
      id: 'codex-ui:session-unread',
      target: 'session',
      order: 150,
    })
    expect(iconRegistrations).toHaveLength(2)

    // 已读普通会话
    const unreadItem = nativeRegistrations[0].resolve({ sessionId: 's1' })
    expect(unreadItem).toHaveLength(1)
    expect(unreadItem[0]).toMatchObject({
      id: 'mark-unread',
      label: '标记为未读',
    })
    unreadItem[0].run()
    expect(completionUnread.has('s1')).toBe(true)
    expect(publishStatus).toHaveBeenCalledTimes(1)

    // 未读普通会话
    const readItem = nativeRegistrations[0].resolve({ sessionId: 's1' })
    expect(readItem).toHaveLength(1)
    expect(readItem[0]).toMatchObject({
      id: 'mark-read',
      label: '标记为已读',
    })
    readItem[0].run()
    expect(completionUnread.has('s1')).toBe(false)

    // 已归档与主视图打开会话过滤，以及通过 sessionStatus 检查的忙碌/等待交互会话过滤
    expect(nativeRegistrations[0].resolve({ sessionId: 'archived-1' })).toHaveLength(0)
    expect(nativeRegistrations[0].resolve({ sessionId: 'open-1' })).toHaveLength(0)
    expect(nativeRegistrations[0].resolve({ sessionId: 'busy-1' })).toHaveLength(0)
    expect(nativeRegistrations[0].resolve({ sessionId: 'running-1' })).toHaveLength(0)

    stop()
    expect(unregNative).toHaveBeenCalledTimes(1)
  })

  it('宿主契约漂移时（无法写入）原生 contextMenus 坚决 fail-closed 返回空数组，杜绝静默无效选项', () => {
    const nativeRegistrations: any[] = []
    const ctx = {
      slots: { inject: vi.fn(), register: vi.fn() },
      locale: { bind: vi.fn(() => t) },
      get: vi.fn((name: string) => {
        if (name === 'contextMenus') {
          return {
            register: vi.fn((spec: any) => {
              nativeRegistrations.push(spec)
              return vi.fn()
            }),
          }
        }
        // uiSession 缺失或内部字段不是 Set
        if (name === 'uiSession') return { completionUnread: [] }
        return undefined
      }),
    }

    const stop = observeSessionUnread(ctx as never)
    expect(nativeRegistrations).toHaveLength(1)
    // 契约异常时，对任何会话均应返回空数组
    expect(nativeRegistrations[0].resolve({ sessionId: 's1' })).toHaveLength(0)
    stop()
  })

  it('模型层 shouldShowSessionUnreadAction 统一多维度条件判定', () => {
    // 无法写入时恒为 false
    expect(
      shouldShowSessionUnreadAction({
        canWrite: false,
        isUnread: false,
        isArchived: false,
        isOpenInMainView: false,
        isBusy: false,
      }),
    ).toBe(false)

    // 已归档时恒为 false
    expect(
      shouldShowSessionUnreadAction({
        canWrite: true,
        isUnread: false,
        isArchived: true,
        isOpenInMainView: false,
        isBusy: false,
      }),
    ).toBe(false)

    // 当前未读时，即使忙碌或在主视图也应允许「标记为已读」
    expect(
      shouldShowSessionUnreadAction({
        canWrite: true,
        isUnread: true,
        isArchived: false,
        isOpenInMainView: true,
        isBusy: true,
      }),
    ).toBe(true)

    // 当前已读时，主视图打开或运行中不应展示「标记为未读」
    expect(
      shouldShowSessionUnreadAction({
        canWrite: true,
        isUnread: false,
        isArchived: false,
        isOpenInMainView: true,
        isBusy: false,
      }),
    ).toBe(false)
    expect(
      shouldShowSessionUnreadAction({
        canWrite: true,
        isUnread: false,
        isArchived: false,
        isOpenInMainView: false,
        isBusy: true,
      }),
    ).toBe(false)

    // 正常已读会话展示「标记为未读」
    expect(
      shouldShowSessionUnreadAction({
        canWrite: true,
        isUnread: false,
        isArchived: false,
        isOpenInMainView: false,
        isBusy: false,
      }),
    ).toBe(true)
  })
})

describe('会话未读：真实 Cordis 代理与 0.2.3+ 子服务隔离回归 (Issue #119)', () => {
  it('0.2.3+ 宿主已先启用 uiSession.sessionStatus（带 mark）且未声明 inject 时，跳过注册菜单与图标插槽且不抛错', async () => {
    const root = new Context()
    const nativeRegistrations: any[] = []
    const iconRegistrations: any[] = []

    class UiSessionStub extends Service {
      constructor(ctx: Context) {
        super(ctx, 'uiSession')
      }
    }
    class UiSessionStatusStub extends Service {
      readonly getSnapshot = () => new Map([['s1', { running: false, completionUnread: false }]])
      readonly subscribe = vi.fn(() => () => {})
      readonly mark = vi.fn(async () => {})
      constructor(ctx: Context) {
        super(ctx, 'uiSession.sessionStatus')
      }
    }

    root.provide('slots', {
      inject: vi.fn((_name: string, cb: () => unknown) => cb()),
      register: vi.fn((opts: any) => {
        iconRegistrations.push(opts)
        return () => {}
      }),
    })
    root.provide('locale', { bind: vi.fn(() => t), subscribe: vi.fn(() => () => {}) })
    root.provide('sessions', { list: { getSnapshot: () => ({ byId: { s1: { id: 's1', running: false } } }) } })
    root.provide('conversation', {})
    root.provide('inputTriggers', {})
    root.provide('layout', {})
    root.provide('uiWorkspace', {})
    root.provide('workspaces', { list: { getSnapshot: () => ({ archivedSessionIds: [] }) } })
    root.provide('remote', {})
    root.provide('contextMenus', {
      register: vi.fn((spec: any) => {
        nativeRegistrations.push(spec)
        return () => {}
      }),
    })
    await root.plugin(UiSessionStub)
    await root.plugin(UiSessionStatusStub)

    let stop: (() => void) | undefined
    await root.plugin({
      inject: ['slots', 'locale', 'sessions', 'conversation', 'inputTriggers', 'layout', 'uiWorkspace', 'workspaces', 'remote'],
      apply(ctx: Context) {
        stop = observeSessionUnread(ctx)
      },
    })

    expect(nativeRegistrations).toHaveLength(0)
    expect(iconRegistrations).toHaveLength(0)
    stop?.()
  })

  it('0.2.3+ 晚加载场景（uiSession.sessionStatus 后挂载）与纯能力门控（即使并存 completionUnread）均让位并回收图标插槽', async () => {
    const root = new Context()
    const nativeRegistrations: any[] = []
    const disposeIcon = vi.fn()
    const unregNative = vi.fn()
    const completionUnread = new Set<string>()
    const publishStatus = vi.fn()

    class MixedUiSessionStub extends Service {
      readonly completionUnread = completionUnread
      readonly publishStatus = publishStatus
      constructor(ctx: Context) {
        super(ctx, 'uiSession')
      }
    }
    class LateSessionStatusStub extends Service {
      readonly getSnapshot = () => new Map([['s1', { running: false, completionUnread: false }]])
      readonly subscribe = vi.fn(() => () => {})
      readonly mark = vi.fn(async () => {})
      constructor(ctx: Context) {
        super(ctx, 'uiSession.sessionStatus')
      }
    }

    root.provide('slots', {
      inject: vi.fn((_name: string, cb: () => unknown) => cb()),
      register: vi.fn(() => disposeIcon),
    })
    root.provide('locale', { bind: vi.fn(() => t), subscribe: vi.fn(() => () => {}) })
    root.provide('sessions', { list: { getSnapshot: () => ({ byId: { s1: { id: 's1', running: false } } }) } })
    root.provide('conversation', {})
    root.provide('inputTriggers', {})
    root.provide('layout', {})
    root.provide('uiWorkspace', {})
    root.provide('workspaces', { list: { getSnapshot: () => ({ archivedSessionIds: [] }) } })
    root.provide('remote', {})
    root.provide('contextMenus', {
      register: vi.fn((spec: any) => {
        nativeRegistrations.push(spec)
        return unregNative
      }),
    })
    await root.plugin(MixedUiSessionStub)

    let stop: (() => void) | undefined
    await root.plugin({
      inject: ['slots', 'locale', 'sessions', 'conversation', 'inputTriggers', 'layout', 'uiWorkspace', 'workspaces', 'remote'],
      apply(ctx: Context) {
        stop = observeSessionUnread(ctx)
      },
    })

    // 初始时尚未加载 uiSession.sessionStatus，先完成注册；随后宿主挂载子服务
    expect(nativeRegistrations).toHaveLength(1)
    expect(disposeIcon).not.toHaveBeenCalled()

    await root.plugin(LateSessionStatusStub)

    const entry = nativeRegistrations[0]
    expect(entry.observe({ sessionId: 's1' })).toHaveLength(0)
    expect(disposeIcon).toHaveBeenCalledTimes(2)
    // 即使 uiSession 仍带有 completionUnread，纯能力门控仅凭 mark 即让位
    expect(entry.resolve({ sessionId: 's1' })).toHaveLength(0)

    stop?.()
    expect(unregNative).toHaveBeenCalledTimes(1)
    expect(disposeIcon).toHaveBeenCalledTimes(2)
  })

  it('0.2.2-rc.x 宿主在 uiSession 本体提供 completionUnread 与 sessionStatus 时，真实 Cordis 下仍正常工作', async () => {
    const root = new Context()
    const nativeRegistrations: any[] = []
    const completionUnread = new Set<string>()
    const publishStatus = vi.fn()
    const sessionStatus = {
      getSnapshot: () => new Map([['busy-1', { running: true }]]),
      subscribe: vi.fn(() => () => {}),
    }

    class LegacyUiSessionStub extends Service {
      readonly completionUnread = completionUnread
      readonly publishStatus = publishStatus
      readonly sessionStatus = sessionStatus
      constructor(ctx: Context) {
        super(ctx, 'uiSession')
      }
    }

    root.provide('slots', { inject: vi.fn(), register: vi.fn(() => () => {}) })
    root.provide('locale', { bind: vi.fn(() => t), subscribe: vi.fn(() => () => {}) })
    root.provide('sessions', { list: { getSnapshot: () => ({ byId: { s1: { id: 's1', running: false } } }) } })
    root.provide('conversation', {})
    root.provide('inputTriggers', {})
    root.provide('layout', {})
    root.provide('uiWorkspace', {})
    root.provide('workspaces', { list: { getSnapshot: () => ({ archivedSessionIds: [] }) } })
    root.provide('remote', {})
    root.provide('contextMenus', {
      register: vi.fn((spec: any) => {
        nativeRegistrations.push(spec)
        return () => {}
      }),
    })
    await root.plugin(LegacyUiSessionStub)

    let stop: (() => void) | undefined
    await root.plugin({
      inject: ['slots', 'locale', 'sessions', 'conversation', 'inputTriggers', 'layout', 'uiWorkspace', 'workspaces', 'remote'],
      apply(ctx: Context) {
        stop = observeSessionUnread(ctx)
      },
    })

    expect(nativeRegistrations).toHaveLength(1)
    const entry = nativeRegistrations[0]
    const inputs = entry.observe({ sessionId: 's1' })
    expect(inputs).toHaveLength(2)
    expect(entry.resolve({ sessionId: 'busy-1' })).toHaveLength(0)

    const items = entry.resolve({ sessionId: 's1' })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ id: 'mark-unread', label: '标记为未读' })
    items[0].run()
    expect(completionUnread.has('s1')).toBe(true)
    expect(publishStatus).toHaveBeenCalledTimes(1)

    stop?.()
  })

  it('混合场景：uiSession 可写且未注入 uiSession.sessionStatus 子服务时，通过 ctx.get 直查或降级均不抛错', async () => {
    const root = new Context()
    const nativeRegistrations: any[] = []
    const completionUnread = new Set<string>()
    const publishStatus = vi.fn()

    class WritableUiSessionStub extends Service {
      readonly completionUnread = completionUnread
      readonly publishStatus = publishStatus
      constructor(ctx: Context) {
        super(ctx, 'uiSession')
      }
    }
    class UiSessionStatusStub extends Service {
      readonly getSnapshot = () => new Map([['status-busy', { running: true }]])
      readonly subscribe = vi.fn(() => () => {})
      constructor(ctx: Context) {
        super(ctx, 'uiSession.sessionStatus')
      }
    }

    root.provide('slots', { inject: vi.fn(), register: vi.fn(() => () => {}) })
    root.provide('locale', { bind: vi.fn(() => t), subscribe: vi.fn(() => () => {}) })
    root.provide('sessions', {
      list: {
        getSnapshot: () => ({
          byId: {
            s1: { id: 's1', running: false },
            'running-item': { id: 'running-item', running: true },
          },
        }),
      },
    })
    root.provide('conversation', {})
    root.provide('inputTriggers', {})
    root.provide('layout', {})
    root.provide('uiWorkspace', {})
    root.provide('workspaces', { list: { getSnapshot: () => ({ archivedSessionIds: [] }) } })
    root.provide('remote', {})
    root.provide('contextMenus', {
      register: vi.fn((spec: any) => {
        nativeRegistrations.push(spec)
        return () => {}
      }),
    })
    await root.plugin(WritableUiSessionStub)
    await root.plugin(UiSessionStatusStub)

    let stop: (() => void) | undefined
    await root.plugin({
      inject: ['slots', 'locale', 'sessions', 'conversation', 'inputTriggers', 'layout', 'uiWorkspace', 'workspaces', 'remote'],
      apply(ctx: Context) {
        stop = observeSessionUnread(ctx)
      },
    })

    const entry = nativeRegistrations[0]
    const inputs = entry.observe({ sessionId: 's1' })
    expect(inputs).toHaveLength(2)
    expect(entry.resolve({ sessionId: 'running-item' })).toHaveLength(0)
    expect(entry.resolve({ sessionId: 'status-busy' })).toHaveLength(0)
    expect(entry.resolve({ sessionId: 's1' })).toHaveLength(1)

    stop?.()
  })

  it('防御边界：locale 缺失/抛错与宿主属性 getter 抛错时，observe、resolve 与 writeSessionUnread 均 fail-closed 不抛错', () => {
    const throwingHost = {
      get completionUnread(): unknown {
        throw new Error('cannot get property "uiSession.completionUnread" without inject')
      },
      publishStatus: vi.fn(),
    } as never

    expect(unreadSetOf(throwingHost)).toBeUndefined()
    expect(canMarkSession(throwingHost)).toBe(false)
    expect(writeSessionUnread(throwingHost, 's1', true)).toBe(false)

    const nativeRegistrations: any[] = []
    const throwingSessionStatusHost = {
      completionUnread: new Set<string>(),
      publishStatus: vi.fn(),
      get sessionStatus(): unknown {
        throw new Error('cannot get property "uiSession.sessionStatus" without inject')
      },
    }

    const ctxWithThrowingLocaleAndStatus = {
      slots: { inject: vi.fn(), register: vi.fn() },
      get locale(): unknown {
        throw new Error('locale getter failed')
      },
      get: vi.fn((name: string) => {
        if (name === 'contextMenus') {
          return {
            register: vi.fn((spec: any) => {
              nativeRegistrations.push(spec)
              return () => {}
            }),
          }
        }
        if (name === 'uiSession') return throwingSessionStatusHost
        return undefined
      }),
    }

    const stop1 = observeSessionUnread(ctxWithThrowingLocaleAndStatus as never)
    expect(nativeRegistrations).toHaveLength(1)
    expect(nativeRegistrations[0].observe({ sessionId: 's1' })).toHaveLength(0)
    const items = nativeRegistrations[0].resolve({ sessionId: 's1' })
    expect(items).toHaveLength(1)
    expect(items[0].label).toBe('session.markUnread')
    stop1()

    // locale 无 subscribe 时 observe 跳过 locale，不返回无效项；completionUnread getter 抛错时 resolve 返回 []
    const nativeRegs2: any[] = []
    const ctxThrowingUnread = {
      slots: { inject: vi.fn(), register: vi.fn() },
      locale: { bind: vi.fn(() => t) },
      get: vi.fn((name: string) => {
        if (name === 'contextMenus') {
          return {
            register: vi.fn((spec: any) => {
              nativeRegs2.push(spec)
              return () => {}
            }),
          }
        }
        if (name === 'uiSession') return throwingHost
        return undefined
      }),
    }
    const stop2 = observeSessionUnread(ctxThrowingUnread as never)
    expect(nativeRegs2[0].observe({ sessionId: 's1' })).toHaveLength(0)
    expect(nativeRegs2[0].resolve({ sessionId: 's1' })).toHaveLength(0)
    stop2()
  })
})

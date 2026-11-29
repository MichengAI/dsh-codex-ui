import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

describe('react-mount (React 18 / React 19 兼容挂载辅助)', () => {
  afterEach(() => {
    vi.doUnmock('react-dom/client')
    vi.doUnmock('react-dom')
    vi.restoreAllMocks()
    vi.resetModules()
    document.body.innerHTML = ''
  })

  it('同步挂载、更新与幂等卸载独立 React 树', async () => {
    const { mountReactTree, unmountReactTree } = await import('../src/client/react-mount.ts')
    const host = document.createElement('div')
    document.body.appendChild(host)

    mountReactTree(host, React.createElement('span', { 'data-testid': 'v' }, 'first'))
    expect(host.querySelector('[data-testid="v"]')?.textContent).toBe('first')

    mountReactTree(host, React.createElement('span', { 'data-testid': 'v' }, 'second'))
    expect(host.querySelector('[data-testid="v"]')?.textContent).toBe('second')

    unmountReactTree(host)
    expect(host.innerHTML).toBe('')
    expect(() => unmountReactTree(host)).not.toThrow()
  })

  it('捕获 React 19 onUncaughtError 回调错误并同步重新抛出，保证挂载容错回退生效', async () => {
    const unmountSpy = vi.fn()
    vi.doMock('react-dom/client', () => ({
      createRoot: (_container: Element, options?: { onUncaughtError?: (err: unknown) => void }) => ({
        render: () => {
          options?.onUncaughtError?.(new Error('react-19-render-boom'))
        },
        unmount: unmountSpy,
      }),
    }))
    vi.doMock('react-dom', async (importOriginal) => {
      const actual = await importOriginal<typeof import('react-dom')>()
      return {
        ...actual,
        flushSync: (fn: () => void) => fn(),
      }
    })

    const { mountReactTree, unmountReactTree } = await import('../src/client/react-mount.ts')
    const host = document.createElement('div')
    expect(() => mountReactTree(host, React.createElement('div'))).toThrow('react-19-render-boom')
    expect(unmountSpy).toHaveBeenCalledTimes(1)
    expect(() => unmountReactTree(host)).not.toThrow()
  })

  it('复用同一 Root 重渲染时仍能同步捕获 React 19 onUncaughtError 而不落入闭包过期', async () => {
    let renderCount = 0
    vi.doMock('react-dom/client', () => ({
      createRoot: (_container: Element, options?: { onUncaughtError?: (err: unknown) => void }) => ({
        render: () => {
          renderCount += 1
          if (renderCount === 2) {
            options?.onUncaughtError?.(new Error('react-19-rerender-boom'))
          }
        },
        unmount: () => {},
      }),
    }))
    vi.doMock('react-dom', async (importOriginal) => {
      const actual = await importOriginal<typeof import('react-dom')>()
      return {
        ...actual,
        flushSync: (fn: () => void) => fn(),
      }
    })

    const { mountReactTree, unmountReactTree } = await import('../src/client/react-mount.ts')
    const host = document.createElement('div')
    expect(() => mountReactTree(host, React.createElement('div'))).not.toThrow()
    expect(() => mountReactTree(host, React.createElement('div'))).toThrow('react-19-rerender-boom')
    unmountReactTree(host)
  })

  it('真实 React 18 首次同步渲染抛错时清理 WeakMap 与根容器并允许后续重建挂载', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { mountReactTree, unmountReactTree } = await import('../src/client/react-mount.ts')
    const host = document.createElement('div')
    document.body.appendChild(host)

    function Boom(): React.ReactNode {
      throw new Error('react-18-mount-boom')
    }

    expect(() => mountReactTree(host, React.createElement(Boom))).toThrow('react-18-mount-boom')
    expect(host.innerHTML).toBe('')
    expect(() => unmountReactTree(host)).not.toThrow()

    mountReactTree(host, React.createElement('span', { 'data-testid': 'recovered' }, 'ok'))
    expect(host.querySelector('[data-testid="recovered"]')?.textContent).toBe('ok')
    unmountReactTree(host)
  })

  it('真实 React 18 复用同一 Root 同步重渲染抛错时重抛原始错误且可继续恢复更新', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { mountReactTree, unmountReactTree } = await import('../src/client/react-mount.ts')
    const host = document.createElement('div')
    document.body.appendChild(host)

    function Boom(): React.ReactNode {
      throw new Error('react-18-rerender-boom')
    }

    mountReactTree(host, React.createElement('span', { 'data-testid': 'v' }, 'initial'))
    expect(() => mountReactTree(host, React.createElement(Boom))).toThrow('react-18-rerender-boom')

    mountReactTree(host, React.createElement('span', { 'data-testid': 'v' }, 'after-error'))
    expect(host.querySelector('[data-testid="v"]')?.textContent).toBe('after-error')
    unmountReactTree(host)
  })

  it('挂载周期外触发 onUncaughtError 时优先调用 reportError，缺失时通过 queueMicrotask 抛出而不静默吞错', async () => {
    let capturedOptions: { onUncaughtError?: (err: unknown) => void } | undefined
    vi.doMock('react-dom/client', () => ({
      createRoot: (_container: Element, options?: { onUncaughtError?: (err: unknown) => void }) => {
        capturedOptions = options
        return {
          render: () => {},
          unmount: () => {},
        }
      },
    }))
    vi.doMock('react-dom', async (importOriginal) => {
      const actual = await importOriginal<typeof import('react-dom')>()
      return {
        ...actual,
        flushSync: (fn: () => void) => fn(),
      }
    })

    const { mountReactTree, unmountReactTree } = await import('../src/client/react-mount.ts')
    const host = document.createElement('div')
    mountReactTree(host, React.createElement('div'))

    const reportErrorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'reportError')
    const microtaskQueue: Array<VoidFunction> = []
    vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(cb => {
      microtaskQueue.push(cb)
    })

    try {
      const reportSpy = vi.fn()
      Object.defineProperty(globalThis, 'reportError', { value: reportSpy, configurable: true, writable: true })
      const err1 = new Error('async-with-report-error')
      capturedOptions?.onUncaughtError?.(err1)
      expect(reportSpy).toHaveBeenCalledTimes(1)
      expect(reportSpy).toHaveBeenCalledWith(err1)
      expect(microtaskQueue).toHaveLength(0)

      Object.defineProperty(globalThis, 'reportError', { value: undefined, configurable: true, writable: true })
      const err2 = new Error('async-without-report-error')
      capturedOptions?.onUncaughtError?.(err2)
      expect(microtaskQueue).toHaveLength(1)
      expect(() => microtaskQueue[0]()).toThrow('async-without-report-error')
    } finally {
      if (reportErrorDescriptor) {
        Object.defineProperty(globalThis, 'reportError', reportErrorDescriptor)
      } else {
        delete (globalThis as { reportError?: unknown }).reportError
      }
      unmountReactTree(host)
    }
  })
})

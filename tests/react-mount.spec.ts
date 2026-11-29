import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

describe('react-mount (React 18 / React 19 兼容挂载辅助)', () => {
  afterEach(() => {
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
    vi.doMock('react-dom/client', () => ({
      createRoot: (_container: Element, options?: { onUncaughtError?: (err: unknown) => void }) => ({
        render: () => {
          options?.onUncaughtError?.(new Error('react-19-render-boom'))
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
    expect(() => mountReactTree(host, React.createElement('div'))).toThrow('react-19-render-boom')
    unmountReactTree(host)
  })
})

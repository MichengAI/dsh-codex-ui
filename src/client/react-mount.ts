import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'

const mountedRoots = new WeakMap<Element, Root>()

/**
 * 在指定 DOM 容器中同步挂载或更新独立 React 树，兼容 React 18 与 React 19（DSH 0.2.3-alpha.3+）：
 * - 通过 `react-dom/client` 的 `createRoot` + `flushSync` 保证挂载后立即可测量真实 DOM 尺寸并触发容错边界；
 * - 通过 `onUncaughtError`（React 19）与同步 `try/catch`（React 18）统一捕获首帧渲染异常并向调用方抛出，
 *   避免 React 19 将未捕获渲染错误转为异步 `reportError` 而绕过挂载回退逻辑。
 */
export function mountReactTree(container: Element, node: ReactNode): Root {
  const captured: unknown[] = []
  let capturing = true
  let root = mountedRoots.get(container)
  if (root === undefined) {
    root = createRoot(container, {
      onUncaughtError: (error: unknown) => {
        if (capturing) captured.push(error)
        else globalThis.reportError?.(error)
      },
    } as Parameters<typeof createRoot>[1])
    mountedRoots.set(container, root)
  }

  try {
    flushSync(() => {
      root.render(node)
    })
  } catch (error) {
    captured.unshift(error)
  } finally {
    capturing = false
  }

  if (captured.length > 0) {
    throw captured.length === 1
      ? captured[0]
      : new AggregateError(captured, 'codex-ui: React root mount failed')
  }

  return root
}

/**
 * 卸载由 {@link mountReactTree} 挂载到指定容器的独立 React 树并清理缓存句柄。
 */
export function unmountReactTree(container: Element): void {
  const root = mountedRoots.get(container)
  if (root === undefined) return
  mountedRoots.delete(container)
  root.unmount()
}

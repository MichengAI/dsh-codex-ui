import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'

interface MountedEntry {
  root: Root
  capture: unknown[] | null
}

const mountedRoots = new WeakMap<Element, MountedEntry>()

/**
 * 在指定 DOM 容器中同步挂载或更新独立 React 树，兼容 React 18 与 React 19（DSH 0.2.3-alpha.3+）：
 * - 通过 `react-dom/client` 的 `createRoot` + `flushSync` 保证挂载后立即可测量真实 DOM 尺寸并触发容错边界；
 * - 通过共享 `MountedEntry.capture` 槽位接收 React 19 `onUncaughtError` 回调错误，结合同步 `try/catch`（React 18）
 *   捕获首帧与复用更新时的渲染异常并向调用方抛出，避免复用同一 `Root` 时闭包过期或落入异步 `reportError`；
 * - 首次创建即失败时主动卸载新 `Root` 并从缓存移除，防止调用方未清理时残留无效句柄。
 */
export function mountReactTree(container: Element, node: ReactNode): Root {
  const captured: unknown[] = []
  let entry = mountedRoots.get(container)
  const isNewRoot = entry === undefined
  if (entry === undefined) {
    const newEntry: MountedEntry = {
      root: null as unknown as Root,
      capture: null,
    }
    newEntry.root = createRoot(container, {
      onUncaughtError: (error: unknown) => {
        if (newEntry.capture !== null) {
          newEntry.capture.push(error)
          return
        }
        if (typeof globalThis.reportError === 'function') {
          globalThis.reportError(error)
          return
        }
        queueMicrotask(() => {
          throw error
        })
      },
    } as Parameters<typeof createRoot>[1])
    entry = newEntry
    mountedRoots.set(container, entry)
  }

  const target = entry
  target.capture = captured
  try {
    flushSync(() => {
      target.root.render(node)
    })
  } catch (error) {
    captured.unshift(error)
  } finally {
    target.capture = null
  }

  if (captured.length > 0) {
    if (isNewRoot) {
      mountedRoots.delete(container)
      try {
        target.root.unmount()
      } catch {
        // 忽略失败根的二次卸载异常，保留原始渲染错误
      }
    }
    throw captured.length === 1
      ? captured[0]
      : new AggregateError(captured, 'codex-ui: React root mount failed')
  }

  return target.root
}

/**
 * 卸载由 {@link mountReactTree} 挂载到指定容器的独立 React 树并清理缓存句柄。
 */
export function unmountReactTree(container: Element): void {
  const entry = mountedRoots.get(container)
  if (entry === undefined) return
  mountedRoots.delete(container)
  entry.root.unmount()
}

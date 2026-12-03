import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { applyGlassSettings, disposeGlassMode } from '../src/client/theme/glass.ts'
import { startGlassSeamStamper } from '../src/client/theme/glass-seams.ts'

let stopStamper: (() => void) | undefined

beforeEach(() => {
  document.documentElement.removeAttribute('data-dsh-glass')
  document.documentElement.removeAttribute('data-dsh-glass-float')
  document.documentElement.removeAttribute('data-dsh-glass-compat')
  document.body.removeAttribute('data-dsh-glass-settings')
  document.body.removeAttribute('data-ds-dark-theme')
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.useRealTimers()
  if (stopStamper) {
    stopStamper()
    stopStamper = undefined
  }
  disposeGlassMode()
  document.body.innerHTML = ''
})

test('防御 1（Issue #102）：即使页面存在直接挂在 body 下的 dialog，seam stamper 也绝不得把 data-dsh-glass-settings 打在 body 上', () => {
  // 模拟第三方插件或特定模态框直接 portalled 到 document.body
  const directDialog = document.createElement('div')
  directDialog.setAttribute('role', 'dialog')
  directDialog.setAttribute('aria-modal', 'true')
  directDialog.textContent = 'Portal Dialog'
  document.body.appendChild(directDialog)

  stopStamper = startGlassSeamStamper()

  // body 绝对不能被打上 data-dsh-glass-settings
  expect(document.body.hasAttribute('data-dsh-glass-settings')).toBe(false)
})

test('防御 2（Issue #102）：在浅色模式下，即使 body 意外携带 data-dsh-glass-settings，--dsw-alias-bg-layer-2 也必须使用亮色 token，绝不得回退至暗色 bluish-850', () => {
  // 浅色模式（body 无 data-ds-dark-theme）
  applyGlassSettings({ enabled: true, mode: 'mica', preset: 'standard' })

  // 极端场景：人为给 body 打上属性
  document.body.setAttribute('data-dsh-glass-settings', '')

  const bgVar = getComputedStyle(document.body).getPropertyValue('--dsw-alias-bg-layer-2')

  // 修复前：包含暗色 neutral-bluish-850
  // 修复后：必须匹配亮色 neutral-bluish-00
  expect(bgVar).toContain('var(--dsw-static-neutral-bluish-00)')
  expect(bgVar).not.toContain('var(--dsw-static-neutral-bluish-850)')
})

test('防御 3（Issue #129）：第三方插件页面根或窄屏侧栏抽屉挂载 [role="dialog"][aria-modal="true"] 时，不得被打上 data-dsh-glass-settings', () => {
  // 1. 第三方插件（如 dsh-super-kanban）的页面根直接包含抽屉或模态层，外层不是 [role="presentation"]
  const pluginPage = document.createElement('div')
  pluginPage.className = 'sk-page sk-tier-wide'
  pluginPage.setAttribute('data-super-kanban', 'page')
  const drawer = document.createElement('aside')
  drawer.className = 'sk-drawer sk-drawer-v3'
  drawer.setAttribute('role', 'dialog')
  drawer.setAttribute('aria-modal', 'true')
  pluginPage.appendChild(drawer)

  // 2. 窄屏下宿主真实结构为三层：layoutFrame (.pI_x6G_frame) > sidebarCol (.pI_x6G_sidebarCol) > SidebarRoot ([role="dialog"][aria-modal="true"])，
  //    旧选择器 :has(> [role="dialog"][aria-modal="true"]) 真正误标的是中间层 sidebarCol（均非 [role="presentation"]）
  const layoutFrame = document.createElement('div')
  layoutFrame.className = 'pI_x6G_frame'
  const sidebarCol = document.createElement('div')
  sidebarCol.className = 'pI_x6G_sidebarCol'
  const sidebarRoot = document.createElement('div')
  sidebarRoot.setAttribute('role', 'dialog')
  sidebarRoot.setAttribute('data-shortcut-modal', 'sidebar')
  sidebarRoot.setAttribute('aria-modal', 'true')
  sidebarCol.appendChild(sidebarRoot)
  layoutFrame.appendChild(sidebarCol)

  document.body.append(pluginPage, layoutFrame)
  stopStamper = startGlassSeamStamper()

  expect(pluginPage.hasAttribute('data-dsh-glass-settings')).toBe(false)
  expect(layoutFrame.hasAttribute('data-dsh-glass-settings')).toBe(false)
  expect(sidebarCol.hasAttribute('data-dsh-glass-settings')).toBe(false)
})

test('对照（Issue #129）：宿主设置壳与标准 Modal（[role="presentation"] > [role="dialog"][aria-modal="true"]）必须正常打上 data-dsh-glass-settings', () => {
  const settingsOverlay = document.createElement('div')
  settingsOverlay.className = 'VOzbGW_overlay'
  settingsOverlay.setAttribute('role', 'presentation')
  const settingsPanel = document.createElement('div')
  settingsPanel.setAttribute('data-shortcut-modal', 'settings')
  settingsPanel.setAttribute('role', 'dialog')
  settingsPanel.setAttribute('aria-modal', 'true')
  settingsOverlay.appendChild(settingsPanel)

  const modalOverlay = document.createElement('div')
  modalOverlay.className = '_7dXmda_root'
  modalOverlay.setAttribute('role', 'presentation')
  const modalDialog = document.createElement('div')
  modalDialog.setAttribute('role', 'dialog')
  modalDialog.setAttribute('aria-modal', 'true')
  modalOverlay.appendChild(modalDialog)

  document.body.append(settingsOverlay, modalOverlay)
  stopStamper = startGlassSeamStamper()

  expect(settingsOverlay.hasAttribute('data-dsh-glass-settings')).toBe(true)
  expect(modalOverlay.hasAttribute('data-dsh-glass-settings')).toBe(true)
})

test('防御 4（Issue #129）：[role="presentation"] 包装层中的 dialog 移除后，stamper 应清理残留的 data-dsh-glass-settings', async () => {
  vi.useFakeTimers()

  const persistentOverlay = document.createElement('div')
  persistentOverlay.setAttribute('role', 'presentation')
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  persistentOverlay.appendChild(dialog)
  document.body.appendChild(persistentOverlay)

  stopStamper = startGlassSeamStamper()
  expect(persistentOverlay.hasAttribute('data-dsh-glass-settings')).toBe(true)

  // 关闭弹窗但外层容器仍挂载在 DOM 中
  dialog.remove()
  await vi.advanceTimersByTimeAsync(200)

  expect(persistentOverlay.hasAttribute('data-dsh-glass-settings')).toBe(false)
})

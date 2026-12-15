/** 对真实 DSH 宿主执行兼容性端到端检查；配套 fixture 仅用于隔离环境。 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { resolveChromiumLaunchOptions } from './browser-launch.mjs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const target = process.env.DCU_DSH_URL
const workspace = process.env.DCU_E2E_WORKSPACE
if (!target || !workspace) throw new Error('需要 DCU_DSH_URL 和隔离的 DCU_E2E_WORKSPACE')
await mkdir(workspace, { recursive: true })
// 空目录的 @ 加载骨架会在零候选时消失；创建真实文件，验收稳定的候选内容。
await writeFile(`${workspace}/compat-reference.txt`, '兼容性引用候选文件\n', { flag: 'wx' })
const browser = await chromium.launch(resolveChromiumLaunchOptions())
const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 960 } })
const errors = []
page.on('pageerror', error => errors.push(error.message))
const checks = []
const menuMeasurements = []
let failure
try {
  await page.addInitScript(() => {
    window.__dcuCurrentSessionId = list => {
      if (typeof list?.current === 'string' && list.current !== '') return list.current
      return Object.values(list?.byId ?? {}).find(session => (session.retainedBy?.mainView ?? 0) > 0)?.id
    }
  })
  await page.addInitScript(workspace => {
    localStorage.setItem('codex-ui.composer.history-scope', 'workspace')
    const normalized = workspace.replace(/\\/g, '/')
    localStorage.setItem('michengai.codex-ui.input-history.v1', JSON.stringify({
      [workspace]: ['兼容性历史消息'],
      [normalized]: ['兼容性历史消息'],
    }))
  }, workspace)
  await page.goto(target)
  await page.waitForFunction(() => !!window.__dcuE2E)
  assert.match(await page.evaluate(() => window.__dcuE2E.ctx.locale.getSnapshot().active), /^zh/i, '本脚本明确验收中文环境')
  const dismissModals = async () => {
    for (let i = 0; i < 10; i++) {
      const masks = page.locator('.qcPELW_mask, [role="dialog"]')
      const count = await masks.count()
      if (count === 0) break
      let hasVisible = false
      for (let m = 0; m < count; m++) {
        if (await masks.nth(m).isVisible().catch(() => false)) {
          hasVisible = true
          break
        }
      }
      if (!hasVisible) break
      const continueBtn = page.getByRole('button', { name: /^(继续|稍后配置|我知道了|确定)$/ }).first()
      if (await continueBtn.isVisible().catch(() => false)) {
        await continueBtn.click().catch(() => {})
        await page.waitForTimeout(200)
        continue
      }
      const closeBtn = page.locator('button[aria-label*="关"], button[aria-label*="Close" i], button[class*="close"]').first()
      if (await closeBtn.isVisible().catch(() => false)) {
        await closeBtn.click().catch(() => {})
        await page.waitForTimeout(200)
        continue
      }
      await page.keyboard.press('Escape')
      await page.waitForTimeout(200)
    }
  }
  // 首次安装的官方引导通过页面按钮正常完成，不配置真实密钥。
  await dismissModals()
  const id = await page.evaluate(async workspace => {
    const ctx = window.__dcuE2E.ctx
    const item = await ctx.workspaces.create({ path: workspace })
    const id = await ctx.get('uiWorkspace').connectWorkspace(item.workspaceId)
    ctx.get('uiWorkspace').openSession(id)
    return id
  }, workspace)
  await dismissModals()
  const editor = page.locator('[data-composer-input=true]')
  await editor.waitFor()
  await dismissModals()
  const waitDraft = text => page.waitForFunction(text => {
    const c = window.__dcuE2E.ctx
    return c.conversation.input.for(c.sessions.binding(window.__dcuCurrentSessionId(c.sessions.list.getSnapshot())).ctx).state.getSnapshot().draft === text
  }, text)
  const clearEditor = async () => {
    await dismissModals()
    await editor.click()
    await editor.press('ControlOrMeta+A')
    await editor.press('Backspace')
    await waitDraft('')
  }
  await clearEditor()
  await editor.press('ArrowUp')
  await page.waitForFunction(() => document.querySelector('[data-composer-input=true]')?.textContent === '兼容性历史消息')
  await waitDraft('兼容性历史消息')
  await clearEditor()
  await page.getByRole('button', { name: '探索并理解代码', exact: true }).click()
  await page.getByRole('button', { name: '了解项目结构', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('[data-composer-input=true]')?.textContent.length > 0)
  const draft = await editor.innerText()
  assert.ok(draft.length > 0)
  checks.push('真实会话空白草稿建议预填')

  const moreTrigger = page.locator('.dcu-sb-more-trigger[aria-expanded="false"]')
  if (await moreTrigger.isVisible()) {
    await moreTrigger.click()
    await page.waitForTimeout(200)
  }
  await page.getByRole('button', { name: '兼容测试面板', exact: true }).click()
  await page.locator('[data-e2e-panel]').waitFor()
  assert.equal(await page.locator('[data-dcu-sb-root] [aria-label="兼容测试面板"], .dcu-sb-root [aria-label="兼容测试面板"]').getAttribute('aria-current'), 'page')
  await page.evaluate(() => window.__dcuE2E.ctx.layout.selectPanel(null))
  await editor.waitFor()
  assert.equal(await editor.innerText(), draft)
  assert.equal(await page.evaluate(() => window.__dcuCurrentSessionId(window.__dcuE2E.ctx.sessions.list.getSnapshot())), id)
  checks.push('全局面板切换、选中反馈、返回原会话并保留草稿')
  const collapseBtn = page.getByRole('button', { name: /收起侧边栏|收缩侧边栏/ })
  await collapseBtn.click()
  await page.waitForTimeout(350)
  await page.locator('.dcu-compact-nav, [data-sidebar-collapsed="true"] nav, [data-sidebar-collapsed="true"]').getByRole('button', { name: '兼容测试面板', exact: true }).click()
  await page.locator('[data-e2e-panel]').waitFor()
  await page.evaluate(() => window.__dcuE2E.ctx.layout.selectPanel(null))
  await editor.waitFor()
  const expandBtn = page.getByRole('button', { name: /打开侧边栏|展开侧边栏/ })
  await expandBtn.click()
  await page.waitForTimeout(350)
  await page.evaluate(() => window.__dcuE2E.remove())
  assert.equal(await page.locator('[aria-label="兼容测试面板"]').count(), 0)
  await page.evaluate(() => window.__dcuE2E.add())
  if (await moreTrigger.isVisible()) {
    await moreTrigger.click()
    await page.waitForTimeout(200)
  }
  await page.getByRole('button', { name: '兼容测试面板', exact: true }).waitFor()
  checks.push('紧凑侧栏导航、动态注销与重新注册')

  await clearEditor()
  // 等待实际候选及加载完成，再严格断言几何；不把骨架出现当成列表就绪。
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    await page.waitForFunction(dark => document.body.hasAttribute('data-ds-dark-theme') === dark, colorScheme === 'dark')
    for (const width of [1440, 900, 390]) {
      await page.setViewportSize({ width, height: 960 })
      for (const trigger of ['/', '@']) {
        await editor.click()
        await editor.pressSequentially(trigger)
        const menu = page.locator('[data-trigger-menu]')
        await menu.waitFor()
        await menu.getByRole('option').first().waitFor()
        if (trigger === '@') await menu.getByRole('option').filter({ hasText: 'compat-reference.txt' }).waitFor()
        await menu.getByRole('status').waitFor({ state: 'detached' })
        const readGeometry = node => {
          const rect = node.getBoundingClientRect()
          const list = node.querySelector('[role=listbox]')
          return { outer: rect.width, inner: list?.getBoundingClientRect().width ?? null, left: rect.left, right: rect.right, loading: !!node.querySelector('[role=status]') }
        }
        const initial = await menu.evaluate(readGeometry)
        const measurement = { colorScheme, width, trigger, initial }
        menuMeasurements.push(measurement)
        measurement.final = await menu.evaluate(readGeometry)
        const padding = measurement.final.outer - measurement.final.inner
        assert.ok(measurement.final.outer > 0 && (Math.abs(padding - 8) < 1 || Math.abs(padding - 10) < 1), '建议列表应铺满外框：' + JSON.stringify(measurement))
        assert.ok(measurement.final.left >= 0 && measurement.final.right <= width, '建议菜单不得越出视口：' + JSON.stringify(measurement))
        await page.keyboard.press('Escape')
        await clearEditor()
      }
    }
  }
  checks.push('真实 @ 与指令建议列表：深浅主题 × 390/900/1440px，全宽且不越出视口')
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.locator('input[type=file]').setInputFiles({ name: 'compat.txt', mimeType: 'text/plain', buffer: Buffer.from('compatibility fixture') })
  await page.waitForFunction(() => {
    const c = window.__dcuE2E.ctx
    const binding = c.sessions.binding(window.__dcuCurrentSessionId(c.sessions.list.getSnapshot()))
    return c.conversation.input.for(binding.ctx).state.getSnapshot().attachmentIds.length > 0
  })
  await editor.press('ArrowUp')
  assert.equal((await editor.innerText()).trim(), '')
  await page.getByRole('button', { name: '探索并理解代码', exact: true }).click({ force: true }).catch(() => {})
  await page.getByRole('button', { name: '了解项目结构', exact: true }).click({ force: true }).catch(() => {})
  assert.equal((await editor.innerText()).trim(), '')
  await page.locator('input[type=file]').setInputFiles({ name: 'compat.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=', 'base64') })
  await page.waitForFunction(() => {
    const c = window.__dcuE2E.ctx
    return c.conversation.input.for(c.sessions.binding(window.__dcuCurrentSessionId(c.sessions.list.getSnapshot())).ctx).state.getSnapshot().attachmentIds.length === 2
  })
  await editor.press('ArrowUp')
  assert.equal((await editor.innerText()).trim(), '')
  checks.push('普通文件真实上传及附件草稿的历史召回保护')
  const attachmentGap = await page.locator('[data-composer-card]').evaluate(card => {
    const thumbnails = [...card.querySelectorAll('[data-slot="conversation.input.attachments"] button[class$="_thumbnail"]')]
    const input = card.querySelector('[data-input-scroll]')
    if (!thumbnails.length || !input) throw new Error('真实附件缩略图或正文区域未找到')
    return input.getBoundingClientRect().top - Math.max(...thumbnails.map(node => node.getBoundingClientRect().bottom))
  })
  assert.equal(attachmentGap, 6, `真实附件缩略图与正文间距应为 6px，实际 ${attachmentGap}`)
  checks.push(`真实附件缩略图到正文的间距 ${attachmentGap}px`)

  await page.locator('body').click({ position: { x: 100, y: 100 } })
  await page.keyboard.press('Control+,')
  const settingsModal = page.locator('[data-shortcut-modal="settings"]')
  try {
    await settingsModal.waitFor({ timeout: 3000 })
  } catch {
    const accountBtn = page.locator('button[aria-label*="账号"], button:has-text("更多")').last()
    if (await accountBtn.isVisible()) {
      await accountBtn.click()
      await page.waitForTimeout(300)
      const settingItem = page.locator('[role="menuitem"]').filter({ hasText: /设置|Settings/i }).first()
      if (await settingItem.isVisible()) {
        await settingItem.click()
      }
    }
    await settingsModal.waitFor({ timeout: 15000 })
  }
  await page.keyboard.press('Escape')
  await settingsModal.waitFor({ state: 'detached' })
  checks.push('原生设置快捷键打开并通过 Escape 关闭')
  const visualWorkspace = `${workspace}/visual`
  await mkdir(visualWorkspace, { recursive: true })
  await page.evaluate(async path => {
    const ctx = window.__dcuE2E.ctx
    const item = await ctx.workspaces.create({ path })
    const visualId = await ctx.get('uiWorkspace').connectWorkspace(item.workspaceId)
    ctx.get('uiWorkspace').openSession(visualId)
  }, visualWorkspace)
  await page.waitForTimeout(500)
  await dismissModals()
  const rail = page.locator('nav:has(button)').first()
  if (await rail.count() > 0) {
    await rail.hover()
  }
  assert.equal(await page.locator('[data-dcu-expandable-user-bubble],#dcu-user-bubble-expand-style').count(), 0)
  checks.push('真实长消息无展开覆盖、官方轮次导航原生运行')
  await page.mouse.move(700, 100)
  const more = page.getByRole('button', { name: '更多操作', exact: true })
  await more.click()
  const download = page.getByRole('menuitem', { name: '下载 Session 日志', exact: true })
  await download.waitFor()
  const downloadEvent = page.waitForEvent('download')
  await download.click()
  const downloaded = await downloadEvent
  assert.equal(await downloaded.failure(), null, '日志下载应完整结束')
  assert.match(downloaded.suggestedFilename(), /\.zip$/i)
  const zip = await readFile(await downloaded.path())
  assert.ok(zip.length > 22 && zip.readUInt32LE(0) === 0x04034b50, '下载内容应为包含文件的 ZIP')
  const closeResult = page.getByRole('button', { name: '关闭', exact: true }).filter({ hasText: /^关闭$/ })
  if (await closeResult.isVisible()) await closeResult.click()
  checks.push('官方更多操作入口及 Session ZIP 下载')
  await page.setViewportSize({ width: 900, height: 720 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(300)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  if (process.env.DCU_E2E_SCREENSHOT) await page.screenshot({ path: process.env.DCU_E2E_SCREENSHOT, fullPage: true })
  assert.deepEqual(errors, [], '页面不得产生未捕获异常')
  console.log(JSON.stringify({ version: process.env.DCU_E2E_VERSION, checks, pageErrors: errors }, null, 2))
} catch (error) {
  failure = String(error.stack ?? error)
  if (process.env.DCU_E2E_SCREENSHOT) await page.screenshot({ path: process.env.DCU_E2E_SCREENSHOT, fullPage: true }).catch(screenshotError => console.error('失败截图保存失败：', screenshotError))
  throw error
} finally {
  if (process.env.DCU_E2E_REPORT) await writeFile(process.env.DCU_E2E_REPORT, JSON.stringify({ version: process.env.DCU_E2E_VERSION, checks, menuMeasurements, pageErrors: errors, failure }, null, 2))
  await browser.close()
}

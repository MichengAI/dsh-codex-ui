/** 验证新建页无偏好自适应（不抢占宿主宽度）、缩窗夹紧与扩回恢复、有偏好行内发布（Issue #115 不回归）。 */
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { resolveChromiumLaunchOptions } from './browser-launch.mjs'
import { tsImport } from 'tsx/esm/api'
import ts from 'typescript'

const { NEW_CONVERSATION_STYLE } = await tsImport('../src/client/composer/new-conversation-style.ts', import.meta.url)
const source = readFileSync('src/client/composer/composer-width.ts', 'utf8').replaceAll('export ', '')
const script = ts.transpileModule(source + '\nwindow.startHandles=observeHeroWidthHandles;', {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText

const browser = await chromium.launch(resolveChromiumLaunchOptions())
try {
  // 场景 1：无偏好自适应（0.4.x 宿主：无 inline --dsh-chat-user-width，走 CSS clamp 公式）
  {
    const page = await browser.newPage({ viewport: { width: 1400, height: 800 } })
    await page.route('http://width-adaptive.test/', route => route.fulfill({
      contentType: 'text/html',
      body: `<style>
        @property --dsh-chat-user-width { syntax: '*'; inherits: false; }
        @property --dsh-chat-content-width-resolved { syntax: '<length>'; inherits: false; initial-value: 0px; }
        body{margin:0}
        main{position:relative;width:100%;height:800px;--dsh-chat-content-width:initial}
        main[data-phase=hero] .wSkVaW_body{
          --dsh-chat-content-width-resolved:var(--dsh-chat-user-width, clamp(680px, calc(var(--dsh-conversation-column-width) * 0.64), 880px));
          --dsh-chat-content-width:var(--dsh-chat-content-width-resolved);
        }
        #input{position:absolute;bottom:32px;left:50%;transform:translateX(-50%);width:calc(var(--dsh-chat-content-width) + 32px);height:92px;background:#ddd}
      </style><main data-phase="hero"><div class="wSkVaW_body"><div data-conversation-scroll><div id="input"></div></div></div></main>
      <script>
        const main = document.querySelector('main')
        const body = document.querySelector('.wSkVaW_body')
        const publish = () => {
          body.style.setProperty('--dsh-conversation-column-width', body.offsetWidth + 'px')
          const raw = localStorage.getItem('dsh.conversation.contentWidth')
          if (raw === null) body.style.removeProperty('--dsh-chat-user-width')
          else body.style.setProperty('--dsh-chat-user-width', Number(raw) + 'px')
        }
        new ResizeObserver(publish).observe(body)
        new MutationObserver(publish).observe(main, { attributes: true, attributeFilter: ['data-phase'] })
        publish()
      </script>`,
    }))
    await page.goto('http://width-adaptive.test/')
    await page.addStyleTag({ content: NEW_CONVERSATION_STYLE })
    await page.addScriptTag({ content: script })
    await page.evaluate(() => { window.stopHandles = window.startHandles('调整宽度') })

    const inputWidth = () => page.locator('#input').evaluate(el => el.getBoundingClientRect().width)
    const saved = () => page.evaluate(() => localStorage.getItem('dsh.conversation.contentWidth'))
    const hasTakeover = () => page.locator('main').evaluate(el => el.hasAttribute('data-dcu-hero-width'))
    const privateWidth = () => page.locator('main').evaluate(el => el.style.getPropertyValue('--dcu-hero-chat-width'))
    const hostInline = () => page.locator('.wSkVaW_body').evaluate(el => [el.style.getPropertyValue('--dsh-chat-user-width'), el.style.getPropertyValue('--dsh-chat-content-width')])

    // 1400 * 0.64 = 896 -> clamp 上限 880；输入卡片 = 880 + 32 = 912
    assert.equal(await saved(), null)
    assert.equal(await hasTakeover(), false)
    assert.deepEqual(await hostInline(), ['', ''])
    assert.equal(await privateWidth(), '880px')
    assert.equal(await inputWidth(), 912)

    // 手柄位置须贴合自适应列宽（880px 对应输入框 912px 左右边缘）
    const inputBox = await page.locator('#input').boundingBox()
    const leftHandle = await page.locator('[data-dcu-width-handle=left]').boundingBox()
    const rightHandle = await page.locator('[data-dcu-width-handle=right]').boundingBox()
    assert.ok(Math.abs((leftHandle.x + leftHandle.width) - inputBox.x) < 1, `左拖柄未贴合输入框左缘: ${leftHandle.x + leftHandle.width} vs ${inputBox.x}`)
    assert.ok(Math.abs(rightHandle.x - (inputBox.x + inputBox.width)) < 1, `右拖柄未贴合输入框右缘: ${rightHandle.x} vs ${inputBox.x + inputBox.width}`)

    // 窗口缩小到 1100px（1100 * 0.64 = 704px）：未接管时自适应跟随且手柄贴合
    await page.setViewportSize({ width: 1100, height: 800 })
    await page.waitForFunction(() => document.querySelector('main').style.getPropertyValue('--dcu-hero-chat-width') === '704px')
    assert.equal(await hasTakeover(), false)
    assert.equal(await saved(), null)
    assert.equal(await inputWidth(), 736)

    // 恢复 1400px，纯点击拖柄不得写入偏好或接管
    await page.setViewportSize({ width: 1400, height: 800 })
    await page.waitForFunction(() => document.querySelector('main').style.getPropertyValue('--dcu-hero-chat-width') === '880px')
    const clickBox = await page.locator('[data-dcu-width-handle=right]').boundingBox()
    await page.mouse.move(clickBox.x + clickBox.width / 2, 400)
    await page.mouse.down()
    await page.mouse.up()
    assert.equal(await hasTakeover(), false)
    assert.equal(await saved(), null)

    // 从自适应 880px 右拖 +40px -> 960px（此时才打 data-dcu-hero-width 并落盘 960）
    await page.mouse.move(clickBox.x + clickBox.width / 2, 400)
    await page.mouse.down()
    await page.mouse.move(clickBox.x + clickBox.width / 2 + 40, 400, { steps: 5 })
    await page.mouse.up()
    assert.equal(await hasTakeover(), true)
    assert.equal(await privateWidth(), '960px')
    assert.equal(await inputWidth(), 992)
    assert.equal(await saved(), '960')
    assert.deepEqual(await hostInline(), ['', ''])

    // 已接管 960px 后缩窗到 900px：视觉夹紧为 724px（卡片 756px，无横向溢出），但保留偏好 960
    await page.setViewportSize({ width: 900, height: 800 })
    await page.waitForFunction(() => document.querySelector('main').style.getPropertyValue('--dcu-hero-chat-width') === '724px')
    const shrunkInputBox = await page.locator('#input').boundingBox()
    const shrunkOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    assert.equal(await hasTakeover(), true)
    assert.equal(await saved(), '960')
    assert.equal(shrunkInputBox.width, 756)
    assert.ok(shrunkInputBox.x >= 0 && shrunkInputBox.x + shrunkInputBox.width <= 900, `缩窗后输入卡片越界: ${JSON.stringify(shrunkInputBox)}`)
    assert.equal(shrunkOverflow, false)

    // 窗口拉回 1400px：自动恢复到已提交偏好 960px（卡片 992px）
    await page.setViewportSize({ width: 1400, height: 800 })
    await page.waitForFunction(() => document.querySelector('main').style.getPropertyValue('--dcu-hero-chat-width') === '960px')
    assert.equal(await inputWidth(), 992)
    assert.equal(await saved(), '960')

    await page.evaluate(() => window.stopHandles())
    assert.equal(await page.locator('[data-dcu-width-handle]').count(), 0)
    await page.close()
  }

  // 场景 2：有偏好行内发布（Issue #115 不回归）
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    await page.route('http://width.test/', route => route.fulfill({
      contentType: 'text/html',
      body: `<style>
        body{margin:0}
        main{position:relative;width:100%;height:800px}
        main[data-phase=hero] .wSkVaW_body{--dsh-chat-content-width:var(--dsh-chat-user-width,640px)}
        #input{position:absolute;bottom:32px;left:50%;transform:translateX(-50%);width:calc(var(--dsh-chat-content-width) + 32px);height:92px;background:#ddd}
      </style><main data-phase="hero"><div class="wSkVaW_body" style="--dsh-chat-user-width:640px"><div data-conversation-scroll><div id="input"></div></div></div></main>
      <script>
        // 宿主行为：相位切回新建页时按保存的偏好重新行内发布，插件不得依赖「宿主不发布」这个前提。
        const main = document.querySelector('main'); const body = document.querySelector('.wSkVaW_body')
        const publish = () => body.style.setProperty('--dsh-chat-user-width', Number(localStorage.getItem('dsh.conversation.contentWidth') ?? 640) + 'px')
        new MutationObserver(() => publish()).observe(main, { attributes: true, attributeFilter: ['data-phase'] })
      </script>`,
    }))
    await page.goto('http://width.test/')
    await page.addStyleTag({ content: NEW_CONVERSATION_STYLE })
    await page.addScriptTag({ content: script })
    await page.evaluate(() => { window.stopHandles = window.startHandles('调整宽度') })
    const width = () => page.locator('#input').evaluate(el => el.getBoundingClientRect().width)
    const saved = () => page.evaluate(() => localStorage.getItem('dsh.conversation.contentWidth'))
    const bodyWidth = () => page.locator('.wSkVaW_body').evaluate(el => getComputedStyle(el).getPropertyValue('--dsh-chat-user-width').trim())
    /** 正文节点的宽度变量只属于宿主，插件不得改写行内声明。 */
    const hostInline = () => page.locator('.wSkVaW_body').evaluate(el => [el.style.getPropertyValue('--dsh-chat-user-width'), el.style.getPropertyValue('--dsh-chat-content-width')])
    const privateWidth = () => page.locator('main').evaluate(el => el.style.getPropertyValue('--dcu-hero-chat-width'))
    const hasTakeover = () => page.locator('main').evaluate(el => el.hasAttribute('data-dcu-hero-width'))
    const drag = async (side, dx) => {
      const box = await page.locator(`[data-dcu-width-handle=${side}]`).boundingBox()
      await page.mouse.move(box.x + box.width / 2, 400)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width / 2 + dx, 400, { steps: 5 })
      await page.mouse.up()
    }
    assert.equal(await width(), 672)
    assert.equal(await bodyWidth(), '640px')
    assert.equal(await privateWidth(), '640px')
    assert.equal(await hasTakeover(), false)
    await drag('right', 60)
    // 宿主行内仍是 640px，但插件映射必须压过它 —— 这是 Issue #115 修复后的关键不变量。
    assert.equal(await hasTakeover(), true)
    assert.deepEqual(await hostInline(), ['640px', ''])
    assert.equal(await privateWidth(), '760px')
    assert.equal(await bodyWidth(), '760px')
    assert.equal(await width(), 792)
    assert.equal(await saved(), '760')
    await drag('left', -40)
    assert.equal(await bodyWidth(), '840px')
    assert.equal(await width(), 872)
    assert.equal(await saved(), '840')
    await drag('right', -300)
    assert.equal(await bodyWidth(), '640px')
    assert.equal(await width(), 672)
    await page.locator('[data-dcu-width-handle=right]').focus()
    await page.keyboard.press('ArrowRight')
    assert.equal(await saved(), '660')
    assert.equal(await bodyWidth(), '660px')
    await page.locator('main').evaluate(el => { el.dataset.phase = 'active' })
    await page.waitForFunction(() => !document.querySelector('[data-dcu-width-handle]'))
    // 离开新建页：插件私有变量与标记必须消失，正文回到宿主自己的行内发布（Issue #115 的残留根因）。
    await page.waitForFunction(() => !document.querySelector('main').style.getPropertyValue('--dcu-hero-chat-width'))
    assert.equal(await hasTakeover(), false)
    assert.deepEqual(await hostInline(), ['660px', ''])
    await page.locator('main').evaluate(el => { el.dataset.phase = 'hero' })
    await page.waitForFunction(() => document.querySelectorAll('[data-dcu-width-handle]').length === 2)
    assert.equal(await width(), 692)
    assert.equal(await hasTakeover(), false)
    await page.evaluate(() => window.stopHandles())
    assert.equal(await page.locator('[data-dcu-width-handle]').count(), 0)
    await page.close()
  }

  console.log('新建页调宽：无偏好自适应不抢占与拖柄跟随、纯点击不落盘、宿主行内发布下仍生效（Issue #115 不回归）、左右拖拽、最小宽度、偏好保存、键盘操作及页面切换清理通过。')
} finally {
  await browser.close()
}

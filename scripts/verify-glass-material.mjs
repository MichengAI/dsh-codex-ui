/**
 * 玻璃材质「计算样式」校验：在真实 Chromium 里把样式注入 fixture 页面，
 * 读取 dock 伪元素 / 输入卡片伪元素 / 顶栏的实际 backdrop-filter。
 *
 * 为什么需要它：单测里对 GLASS_CSS_TEXT 的字符串包含断言只能证明「规则还在」，
 * 证明不了「规则命中了正确的模式」。曾经就出现过 12px 模糊下限的选择器写成
 * [data-dsh-glass]（两种模式都命中），把 compat + clear 预设本该是 0 的模糊
 * 悄悄抬到 12px —— 这套断言就是为这类「范围泄漏」兜底的。
 */
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { resolveChromiumLaunchOptions } from './browser-launch.mjs'
import ts from 'typescript'

/** 把 TS 源码里的常量取出来（去掉 import，避免依赖其它模块），返回可在页面里 eval 的脚本 */
function moduleToScript(path, extraExports = '') {
  const source = readFileSync(path, 'utf8')
    .replace(/^import[\s\S]*?from .*$/gm, '')
    .replaceAll('export ', '')
  const script = ts.transpileModule(source + '\n' + extraExports, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.None,
      removeComments: false,
    },
  }).outputText
  return script
}

const seamScript = moduleToScript('src/client/theme/glass-seams.ts')
const glassScript = moduleToScript(
  'src/client/theme/glass.ts',
  'window.__glass = { applyGlassSettings };',
)
const genScript = moduleToScript(
  'src/client/theme/glass-css.gen.ts',
  'window.__gen = { GLASS_CSS_TEXT };',
)
const headerWidthScript = moduleToScript(
  'src/client/theme/header-width.ts',
  'window.__headerWidth = { startGlassHeaderWidthTracker };',
)

const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; height: 100vh; }
  [data-phase] { position: relative; height: 100vh; }
  [data-dsh-glass-inputbar] { position: absolute; bottom: 0; left: 0; right: 0; height: 80px; }
  .dock { position: relative; height: 40px; }
  header { height: 85px; margin: 12px 46px 0; }
  [data-composer-card] { position: relative; height: 60px; margin: 0 46px; }
  .lc-pulse-card { margin: 0 46px; height: 40px; }
  header.lc-pulse-header { height: 32px; margin: 6px 0; }
  /* 两条伪元素：宿主顶栏的 ::after 由基线规则 display:none，dsh-context 用 .lc-pulse-header::after 画底线 */
  header::after { content: 'x'; display: block; height: 2px; }
  header.lc-pulse-header::after { content: ''; display: block; height: 2px; background: red; }
  [data-conversation-scroll] { position: relative; height: 120px; }
  .msg-bubble { height: 24px; }
</style></head><body>
<div data-phase="active">
  <header><span>标题</span></header>
  <div data-composer-card><div contenteditable="true" role="textbox"><span id="selection-editor">输入</span></div></div>
  <div data-dsh-glass-inputbar><div class="dock"><span>统计</span></div></div>
  <div class="lc-pulse-card">
    <header class="lc-pulse-header"><span>编队</span></header>
  </div>
  <div data-conversation-scroll>
    <div class="msg-bubble"><span>正文气泡</span><code id="selection-code">代码</code></div>
    <div class="msg-bubble" role="tooltip"><span>复制</span></div>
  </div>
</div>
</body></html>`

const browser = await chromium.launch(resolveChromiumLaunchOptions())
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.route('http://glass.test/', route =>
    route.fulfill({ contentType: 'text/html', body: FIXTURE }),
  )
  await page.goto('http://glass.test/')
  await page.addScriptTag({ content: genScript })
  await page.addScriptTag({ content: seamScript })
  await page.addScriptTag({ content: headerWidthScript })
  await page.addScriptTag({ content: glassScript })

  /** 按模式 + 预设渲染，并读回三段计算样式 */
  const render = (mode, preset) =>
    page.evaluate(({ mode, preset }) => {
      const { applyGlassSettings } = window.__glass
      document.body.setAttribute('data-ds-dark-theme', '')
      applyGlassSettings({ enabled: true, mode, preset })
      const filterOf = (selector, pseudo) => {
        const el = document.querySelector(selector)
        if (el === null) return 'MISSING'
        return getComputedStyle(el, pseudo).backdropFilter
      }
      return {
        dock: filterOf('.dock', '::before'),
        card: filterOf('[data-dcu-glass-composer-surface]', null),
        header: filterOf('header', null),
        fadeCss: /\[data-dsh-glass-fade\]/.test(window.__gen.GLASS_CSS_TEXT),
      }
    }, { mode, preset })

  const rows = []
  const check = (label, actual, predicate, expectation) => {
    rows.push({ label, actual, ok: predicate(actual) })
    assert.ok(predicate(actual), `${label}：期望 ${expectation}，实际 ${actual}`)
  }

  // Issue #121：只在 body 声明选中色，不能让整页后代参与规则匹配。
  const selection = await page.evaluate(() => {
    const { applyGlassSettings } = window.__glass
    const { body, head } = document
    const token = '--dsw-alias-brand-primary-new-colorprimary-new-color'
    const theme = head.appendChild(document.createElement('style'))
    const swatch = body.appendChild(document.createElement('i'))
    const targets = [body, document.querySelector('#selection-editor'), document.querySelector('#selection-code')]
    const colors = () => targets.map(node => getComputedStyle(node, '::selection').backgroundColor)
    const results = []
    for (const mode of ['mica', 'compat']) {
      for (const [dark, native, custom] of [
        [false, '#3366cc', ''], [true, '#5686fe', ''],
        [false, '#3366cc', '#a45334'], [true, '#5686fe', '#cba6f7'],
      ]) {
        body.toggleAttribute('data-ds-dark-theme', dark)
        // 宿主把变量声明在 body；自定义主题则用 body 的内联值覆盖。
        theme.textContent = `body { ${token}: ${native}; }`
        if (custom) body.style.setProperty(token, custom)
        else body.style.removeProperty(token)
        swatch.style.backgroundColor = `color-mix(in srgb, ${custom || native} 35%, transparent)`
        applyGlassSettings({ enabled: true, mode })
        results.push({ mode, dark, custom: !!custom, actual: colors(), expected: getComputedStyle(swatch).backgroundColor })
      }
    }
    const selectors = [...document.getElementById('dsh-codex-ui-glass-style').sheet.cssRules]
      .map(rule => rule.selectorText)
      .filter(selector => selector?.includes('::selection'))
    applyGlassSettings({ enabled: false })
    const off = colors()
    body.style.removeProperty(token)
    theme.remove()
    swatch.remove()
    return { selectors, results, off }
  })
  assert.deepEqual(selection.selectors, ['html[data-dsh-glass] > body::selection'], '玻璃选中样式不得匹配所有后代')
  for (const { mode, dark, custom, actual, expected } of selection.results) {
    const label = `${mode}·${custom ? '自定义' : '原生'}${dark ? '深色' : '浅色'}选区`
    check(label, actual, values => values.every(value => value === expected), expected)
  }
  check('关闭玻璃后不再染色', selection.off, values => values.every(value => value === 'rgba(0, 0, 0, 0)'), '透明')

  // Issue #128：macOS Desktop 宿主在 html[data-platform=darwin] body 声明了 background: transparent（特异性 0,1,2）。
  // 即使宿主静态样式在插件 <style> 之后仍存在，云母浮动模式（mica）下的 body 底色渐变也必须胜出；
  // 同时 compat 模式在 darwin 下保留透明 body 以维持原生侧栏 vibrancy，非 darwin 下仍铺设底色。
  const darwinGround = await page.evaluate(() => {
    const { applyGlassSettings } = window.__glass
    const { body, documentElement: html, head } = document
    const hostStyle = document.createElement('style')
    hostStyle.textContent = [
      'body { background: var(--dsw-alias-bg-base, #fff); }',
      'html[data-platform=darwin], html[data-platform=darwin] body { background: transparent; }',
    ].join('\n')
    const tokens = {
      '--dsw-alias-bg-base': '#ffffff',
      '--dsw-alias-bg-layer-1': '#ffffff',
      '--dsw-alias-brand-primary-new-colorprimary-new-color': '#0169cc',
      '--dsw-alias-state-success-tertiary': '#00a240',
    }
    const readBodyBg = () => {
      const cs = getComputedStyle(body)
      return { color: cs.backgroundColor, image: cs.backgroundImage }
    }
    const setDark = (dark) => {
      body.toggleAttribute('data-ds-dark-theme', dark)
      body.style.setProperty('--dsw-alias-bg-base', dark ? '#0a0a0c' : '#ffffff')
      body.style.setProperty('--dsw-alias-bg-layer-1', dark ? '#18181b' : '#ffffff')
    }
    try {
      for (const [key, val] of Object.entries(tokens)) body.style.setProperty(key, val)
      html.setAttribute('data-platform', 'darwin')

      // 故意在 applyGlassSettings 之后再把宿主样式追加到 head 末尾，证明靠特异性胜出而非注入顺序
      setDark(false)
      applyGlassSettings({ enabled: true, mode: 'mica', preset: 'standard', glow: false })
      head.appendChild(hostStyle)
      const darwinMicaLight = readBodyBg()

      setDark(true)
      const darwinMicaDark = readBodyBg()

      setDark(false)
      applyGlassSettings({ enabled: true, mode: 'compat', preset: 'standard', glow: false })
      const darwinCompat = readBodyBg()

      html.removeAttribute('data-platform')
      const webCompat = readBodyBg()

      html.setAttribute('data-platform', 'darwin')
      applyGlassSettings({ enabled: false })
      const darwinOff = readBodyBg()

      return { darwinMicaLight, darwinMicaDark, darwinCompat, webCompat, darwinOff }
    } finally {
      html.removeAttribute('data-platform')
      body.removeAttribute('data-ds-dark-theme')
      for (const key of Object.keys(tokens)) body.style.removeProperty(key)
      hostStyle.remove()
    }
  })
  check('darwin·云母浅色 body 绘制渐变底色', darwinGround.darwinMicaLight.image, v => v.includes('linear-gradient('), '包含 linear-gradient')
  check('darwin·云母深色 body 绘制渐变底色', darwinGround.darwinMicaDark.image, v => v.includes('linear-gradient('), '包含 linear-gradient')
  check(
    'darwin·compat 保留 body 透明以维持原生侧栏透视',
    `${darwinGround.darwinCompat.color} / ${darwinGround.darwinCompat.image}`,
    v => v === 'rgba(0, 0, 0, 0) / none',
    'rgba(0, 0, 0, 0) / none',
  )
  check('非 darwin·compat 正常绘制 body 渐变底色', darwinGround.webCompat.image, v => v.includes('linear-gradient('), '包含 linear-gradient')
  check(
    'darwin·关闭玻璃后 body 恢复原生透明',
    `${darwinGround.darwinOff.color} / ${darwinGround.darwinOff.image}`,
    v => v === 'rgba(0, 0, 0, 0) / none',
    'rgba(0, 0, 0, 0) / none',
  )

  // 1. 云母 + standard(14px)：三处都应等于预设值（12px 下限不改变 14px）
  const micaStandard = await render('mica', 'standard')
  check('云母·standard dock 模糊', micaStandard.dock, v => v === 'blur(14px)', 'blur(14px)')
  check('云母·standard 卡片模糊', micaStandard.card, v => v === 'blur(14px)', 'blur(14px)')
  check('云母·standard 顶栏模糊', micaStandard.header, v => v === 'blur(14px)', 'blur(14px)')

  // 2. 云母 + frosted(20px)：预设更高时不得被下限压回去
  const micaFrosted = await render('mica', 'frosted')
  check('云母·frosted dock 模糊', micaFrosted.dock, v => v === 'blur(20px)', 'blur(20px)')
  check('云母·frosted 顶栏模糊', micaFrosted.header, v => v === 'blur(20px)', 'blur(20px)')

  // 3. 云母 + clear(0px)：下限兜底生效（这正是「防漏字」的意图）
  const micaClear = await render('mica', 'clear')
  check('云母·clear dock 下限', micaClear.dock, v => v === 'blur(12px)', 'blur(12px)')
  check('云母·clear 卡片下限', micaClear.card, v => v === 'blur(12px)', 'blur(12px)')
  check('云母·clear 顶栏下限', micaClear.header, v => v === 'blur(12px)', 'blur(12px)')

  // 4. compat + clear(0px)：模糊必须交还上游，绝不能被下限抬到 12px（回归守卫）
  const compatClear = await render('compat', 'clear')
  check(
    'compat·clear dock 不得被下限抬高',
    compatClear.dock,
    v => v === 'none' || v === 'blur(0px)',
    'none 或 blur(0px)',
  )
  check('compat·clear 卡片沿用上游 12px', compatClear.card, v => v === 'blur(12px)', 'blur(12px)')
  check('compat·clear 顶栏不得加模糊下限', compatClear.header, v => v === 'none', 'none')

  // 5. compat + frosted(20px)：卡片仍是上游固定的 12px（不被预设带成 20px）
  const compatFrosted = await render('compat', 'frosted')
  check('compat·frosted 卡片固定 12px', compatFrosted.card, v => v === 'blur(12px)', 'blur(12px)')
  check(
    'compat·frosted dock 跟随上游预设',
    compatFrosted.dock,
    v => v === 'blur(20px)',
    'blur(20px)',
  )

  /**
   * Issue #113：编队卡片 header 与操作栏 Tooltip 的隔离必须限定在云母浮动模式。
   * 这里读的是**计算样式**：字符串哨兵只能证明规则存在，证明不了它命中了正确元素、
   * 也没有把宿主真正的浮动顶栏一起打掉。
   */
  const isolation = await page.evaluate(() => {
    const read = (mode) => {
      window.__glass.applyGlassSettings({ enabled: true, mode, preset: 'standard' })
      const lc = getComputedStyle(document.querySelector('header.lc-pulse-header'))
      const host = getComputedStyle(document.querySelector('[data-phase] header'))
      const tip = getComputedStyle(document.querySelector('[data-conversation-scroll] [role="tooltip"]'))
      return {
        lc: { position: lc.position, z: lc.zIndex, marginTop: lc.marginTop, maxWidth: lc.maxWidth, radius: lc.borderTopLeftRadius },
        host: { maxWidth: host.maxWidth, radius: host.borderTopLeftRadius, z: host.zIndex },
        tip: { background: tip.backgroundColor, color: tip.color, radius: tip.borderTopLeftRadius },
        after: {
          lc: getComputedStyle(document.querySelector('header.lc-pulse-header'), '::after').display,
          host: getComputedStyle(document.querySelector('[data-phase] header'), '::after').display,
        },
      }
    }
    return { float: read('mica'), compat: read('compat') }
  })

  // 浮动模式：第三方卡片退回自己的流式布局，宿主顶栏保持浮动卡片形态
  check('浮动·编队 header 定位', isolation.float.lc.position, v => v === 'relative', 'relative')
  check('浮动·编队 header 层级', isolation.float.lc.z, v => v === '1', '1')
  check('浮动·编队 header 边距归零', isolation.float.lc.marginTop, v => v === '0px', '0px')
  check('浮动·编队 header 不带最大宽度截断', isolation.float.lc.maxWidth, v => v === 'none', 'none')
  check('浮动·编队 header 不套 20px 圆角', isolation.float.lc.radius, v => v !== '20px', '≠ 20px')
  // dsh-context 用 .lc-pulse-header::after 画 2px 渐变底线；基线的「header:after{display:none}」必须被排除，
  // 否则这条线会凭空消失（这是「不篡改第三方伪元素」这条约束的可执行证据）。
  check('浮动·编队 header 的 ::after 底线未被隐藏', isolation.float.after.lc, v => v !== 'none', '≠ none')
  check('浮动·宿主顶栏 ::after 仍按基线隐藏', isolation.float.after.host, v => v === 'none', 'none')
  check('浮动·宿主顶栏仍带最大宽度', isolation.float.host.maxWidth, v => v !== 'none', '≠ none')
  check('浮动·宿主顶栏仍是 20px 圆角', isolation.float.host.radius, v => v === '20px', '20px')

  // 浮动模式：操作栏 Tooltip 恢复深色底板 + 纯白文字 + 8px 圆角
  const alphaOf = value => {
    const matched = /rgba?\(([^)]+)\)/.exec(value)
    if (matched === null) return 1
    const parts = matched[1].split(',').map(part => Number.parseFloat(part))
    return parts.length > 3 ? parts[3] : 1
  }
  check('浮动·Tooltip 底板不透明', alphaOf(isolation.float.tip.background), v => v === 1, '1')
  check('浮动·Tooltip 文字纯白', isolation.float.tip.color, v => v === 'rgb(255, 255, 255)', 'rgb(255, 255, 255)')
  check('浮动·Tooltip 圆角 8px', isolation.float.tip.radius, v => v === '8px', '8px')

  // 平铺（compat）模式：两条重置都不得触发，证明隔离没有越界
  check('compat·编队 header 层级不被重置', isolation.compat.lc.z, v => v === 'auto', 'auto')
  check('compat·编队 header 边距不被改写', isolation.compat.lc.marginTop, v => v === '6px', '6px')
  check('compat·Tooltip 底板不被强改', isolation.compat.tip.background, v => v === 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)')
  check('compat·宿主顶栏 ::after 不被隐藏', isolation.compat.after.host, v => v !== 'none', '≠ none')

  // 模拟任意外扩装饰，而不是针对某个皮肤写特判。
  await page.addStyleTag({ content: `
    body { --dsw-alias-bg-layer-1: #203050; }
    body[data-test-decoration] [data-composer-card]::before {
      content: ''; position: absolute; inset: -20px -14px -18px; z-index: 1;
      border: 3px solid red;
    }
    [data-composer-card]::after { content: ''; position: absolute; inset: 0; border: 1px dashed blue; }
  ` })
  await page.evaluate(() => document.body.setAttribute('data-test-decoration', ''))
  for (const mode of ['mica', 'compat']) {
    for (const preset of ['clear', 'standard', 'frosted']) {
      const state = await page.evaluate(({ mode, preset }) => {
        window.__glass.applyGlassSettings({ enabled: true, mode, preset })
        const card = document.querySelector('[data-composer-card]')
        const before = getComputedStyle(card, '::before')
        const after = getComputedStyle(card, '::after')
        const surface = card.querySelector('[data-dcu-glass-composer-surface]')
        const glass = getComputedStyle(surface)
        const bounds = card.getBoundingClientRect()
        const layer = surface.getBoundingClientRect()
        return {
          before: { background: before.backgroundColor, filter: before.backdropFilter, inset: before.inset, z: before.zIndex, border: before.borderTopStyle },
          after: after.borderTopStyle,
          surface: { filter: glass.backdropFilter, background: glass.backgroundColor, z: glass.zIndex, pointer: glass.pointerEvents, width: layer.width, height: layer.height },
          card: { width: bounds.width, height: bounds.height },
        }
      }, { mode, preset })
      assert.equal(state.before.background, 'rgba(0, 0, 0, 0)', `${mode}/${preset} 装饰不得被玻璃底色覆盖`)
      assert.equal(state.before.filter, 'none', `${mode}/${preset} 装饰不得被磨砂覆盖`)
      assert.equal(state.before.inset, '-20px -14px -18px')
      assert.equal(state.before.z, '1')
      assert.equal(state.before.border, 'solid')
      assert.equal(state.after, 'dashed')
      assert.equal(state.surface.filter, mode === 'compat' ? 'blur(12px)' : preset === 'frosted' ? 'blur(20px)' : preset === 'standard' ? 'blur(14px)' : 'blur(12px)')
      assert.notEqual(state.surface.background, 'rgba(0, 0, 0, 0)')
      assert.equal(state.surface.z, '-1')
      assert.equal(state.surface.pointer, 'none')
      assert.ok(Math.abs(state.surface.width - state.card.width) <= 2)
      assert.ok(Math.abs(state.surface.height - state.card.height) <= 2)
    }
  }

  // Issue #102 防御校验：亮色主题下设置卡片底色防变灰 + seam 防溢出至 body
  const lightSettingsCheck = await page.evaluate(() => {
    document.body.removeAttribute('data-ds-dark-theme')
    document.documentElement.style.setProperty('--dsw-static-neutral-bluish-850', '#2c2c2e')
    document.documentElement.style.setProperty('--dsw-static-neutral-bluish-00', '#ffffff')
    document.documentElement.style.setProperty('--dsw-static-neutral-bluish-60', '#f0f2f5')
    document.body.style.setProperty('--dsw-alias-bg-layer-2', '#ffffff')
    document.body.style.setProperty('--dsw-alias-settings-card-fill', 'var(--dsw-alias-bg-layer-2)')

    // 1. 测试直接子节点 dialog 不会导致 body 被盖戳
    const dummyDialog = document.createElement('div')
    dummyDialog.setAttribute('role', 'dialog')
    dummyDialog.setAttribute('aria-modal', 'true')
    document.body.appendChild(dummyDialog)
    window.__glass.applyGlassSettings({ enabled: true, mode: 'mica', preset: 'standard' })
    const bodyHasSettingsAttr = document.body.hasAttribute('data-dsh-glass-settings')
    dummyDialog.remove()

    // 2. 模拟设置卡片与极端 body 盖戳
    const card = document.createElement('div')
    card.setAttribute('data-test-settings-card', '')
    card.style.background = 'var(--dsw-alias-settings-card-fill)'
    card.style.width = '100px'
    card.style.height = '100px'
    document.body.appendChild(card)

    // 人为挂载属性模拟极端脏状态
    document.body.setAttribute('data-dsh-glass-settings', '')
    const cardBg = getComputedStyle(card).backgroundColor
    const layer2Var = getComputedStyle(document.body).getPropertyValue('--dsw-alias-bg-layer-2')
    card.remove()
    document.body.removeAttribute('data-dsh-glass-settings')

    return {
      bodyHasSettingsAttr,
      cardBg,
      layer2Var,
    }
  })
  assert.equal(lightSettingsCheck.bodyHasSettingsAttr, false, 'body 不得被赋上 data-dsh-glass-settings')
  assert.notEqual(lightSettingsCheck.cardBg, 'rgb(128, 128, 129)', '卡片不得呈现 #808081 暗灰色')
  assert.ok(
    lightSettingsCheck.cardBg === 'rgb(255, 255, 255)' ||
    lightSettingsCheck.cardBg.startsWith('color(srgb 1 1 1') ||
    lightSettingsCheck.cardBg.includes('rgba(255, 255, 255'),
    `卡片背景必须为白色或半透白，实际: ${lightSettingsCheck.cardBg}`
  )
  console.log('Issue #102 亮色设置卡片防御校验：通过（卡片底色保持纯白，未被暗色规则污染）')

  // Issue #129：第三方插件页面根挂载 [role="dialog"][aria-modal="true"] 不得被误标为 data-dsh-glass-settings，
  // 也不得把 --dsw-alias-bg-layer-1 覆盖成 45% 半透明；仅 [role="presentation"] 包装层命中且在移除 dialog 后同步清理。
  const pluginDrawerCheck = await page.evaluate(async () => {
    window.__glass.applyGlassSettings({ enabled: false })
    document.documentElement.style.setProperty('--dsw-static-neutral-bluish-850', '#2c2c2e')
    document.documentElement.style.setProperty('--dsw-static-neutral-bluish-00', '#ffffff')
    const tokenStyle = document.createElement('style')
    tokenStyle.textContent = `
      body { --dsw-alias-bg-layer-1: #ffffff; }
      body[data-ds-dark-theme] { --dsw-alias-bg-layer-1: #18181b; }
      .sk-drawer { background: var(--dsw-alias-bg-layer-1); width: 120px; height: 120px; }
    `
    document.head.appendChild(tokenStyle)

    const skPage = document.createElement('div')
    skPage.className = 'sk-page'
    const drawer = document.createElement('aside')
    drawer.className = 'sk-drawer'
    drawer.setAttribute('role', 'dialog')
    drawer.setAttribute('aria-modal', 'true')
    skPage.appendChild(drawer)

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

    const overlay = document.createElement('div')
    overlay.setAttribute('role', 'presentation')
    const settingsDialog = document.createElement('div')
    settingsDialog.setAttribute('role', 'dialog')
    settingsDialog.setAttribute('aria-modal', 'true')
    settingsDialog.setAttribute('data-shortcut-modal', 'settings')
    overlay.appendChild(settingsDialog)

    document.body.append(skPage, layoutFrame, overlay)

    const measure = (dark) => {
      document.body.toggleAttribute('data-ds-dark-theme', dark)
      window.__glass.applyGlassSettings({ enabled: true, mode: 'mica', preset: 'standard' })
      return {
        skPageHasAttr: skPage.hasAttribute('data-dsh-glass-settings'),
        frameHasAttr: layoutFrame.hasAttribute('data-dsh-glass-settings'),
        sidebarHasAttr: sidebarCol.hasAttribute('data-dsh-glass-settings'),
        overlayHasAttr: overlay.hasAttribute('data-dsh-glass-settings'),
        drawerBg: getComputedStyle(drawer).backgroundColor,
      }
    }

    const dark = measure(true)
    const light = measure(false)

    settingsDialog.remove()
    await new Promise(resolve => setTimeout(resolve, 220))
    const overlayHasAttrAfterClose = overlay.hasAttribute('data-dsh-glass-settings')

    skPage.remove()
    layoutFrame.remove()
    overlay.remove()
    tokenStyle.remove()
    document.body.setAttribute('data-ds-dark-theme', '')

    return { dark, light, overlayHasAttrAfterClose }
  })
  assert.equal(pluginDrawerCheck.dark.skPageHasAttr, false, '深色模式第三方插件页根不得被打上 data-dsh-glass-settings')
  assert.equal(pluginDrawerCheck.light.skPageHasAttr, false, '浅色模式第三方插件页根不得被打上 data-dsh-glass-settings')
  assert.equal(pluginDrawerCheck.dark.frameHasAttr, false, '深色模式窄屏侧栏抽屉外层 frame 不得被打上 data-dsh-glass-settings')
  assert.equal(pluginDrawerCheck.light.frameHasAttr, false, '浅色模式窄屏侧栏抽屉外层 frame 不得被打上 data-dsh-glass-settings')
  assert.equal(pluginDrawerCheck.dark.sidebarHasAttr, false, '深色模式窄屏侧栏列 sidebarCol 不得被打上 data-dsh-glass-settings')
  assert.equal(pluginDrawerCheck.light.sidebarHasAttr, false, '浅色模式窄屏侧栏列 sidebarCol 不得被打上 data-dsh-glass-settings')
  assert.equal(pluginDrawerCheck.dark.drawerBg, 'rgb(24, 24, 27)', '深色模式第三方抽屉必须保持实底 #18181b')
  assert.equal(pluginDrawerCheck.light.drawerBg, 'rgb(255, 255, 255)', '浅色模式第三方抽屉必须保持实底 #ffffff')
  assert.equal(pluginDrawerCheck.dark.overlayHasAttr, true, '深色模式设置遮罩 [role="presentation"] 必须命中 data-dsh-glass-settings')
  assert.equal(pluginDrawerCheck.light.overlayHasAttr, true, '浅色模式设置遮罩 [role="presentation"] 必须命中 data-dsh-glass-settings')
  assert.equal(pluginDrawerCheck.overlayHasAttrAfterClose, false, '弹窗移除后 [role="presentation"] 必须清理 data-dsh-glass-settings')
  console.log('Issue #129 第三方插件抽屉防误伤校验：通过（抽屉保持实底、设置壳正常命中且关闭后自动清理）')

  // Issue #104：同一浮层内部的类名前缀不能被当成独立材质表面；嵌套原生菜单仍走自己的通道。
  const popupPage = await browser.newPage()
  await popupPage.setContent(`<!doctype html><html><head><style>
    body { --dsw-alias-bg-layer-1: #242428; --dsw-alias-label-primary: #eeeeee;
      --dsw-alias-brand-primary-new-colorprimary-new-color: #388bff;
      --dsw-specific-menu: #303136; --dsw-menu-backdrop-filter: blur(40px) saturate(150%); }
    .sample-material, .sample-card { background: var(--dsw-specific-menu); backdrop-filter: var(--dsw-menu-backdrop-filter); }
    .sample-note { background: rgba(255,255,255,.08); }
    .sample-avatar { border: 2px solid var(--dsw-specific-menu); }
  </style></head><body>
    <div class="sample-popover" id="popover"><div class="sample-popover-title" id="title">标题</div>
      <button class="sample-popover-option" id="option"><span class="sample-popover-option-label" id="label">选项</span></button>
      <div class="sample-popover-note sample-note" id="note">提示</div>
      <div class="sample-dropdown" id="mixed-child">浮层内部组件</div>
      <div role="menu" id="legacy-submenu"><button role="menuitem">子菜单</button></div>
      <div data-menu-material="translucent" id="native-submenu"><div class="sample-material" id="native-material"></div></div>
    </div>
    <div class="sample-dropdown" id="dropdown"><span class="sample-dropdown-label" id="dropdown-label">下拉文字</span></div>
    <div data-menu-material="translucent"><span class="sample-popover-label" id="native-label">原生菜单内部文字</span></div>
    <div class="sample-card" id="card">非目标常驻卡片</div><img class="sample-avatar" id="avatar">
  </body></html>`)
  await popupPage.addScriptTag({ content: genScript })
  await popupPage.addScriptTag({ content: seamScript })
  await popupPage.addScriptTag({ content: headerWidthScript })
  await popupPage.addScriptTag({ content: glassScript })
  for (const dark of [false, true]) {
    for (const preset of ['clear', 'standard', 'frosted']) {
      const sample = await popupPage.evaluate(({ dark, preset }) => {
        window.__glass.applyGlassSettings({ enabled: false })
        document.body.toggleAttribute('data-ds-dark-theme', dark)
        const snapshot = () => Object.fromEntries(
          ['popover', 'title', 'option', 'label', 'note', 'mixed-child', 'legacy-submenu', 'native-material', 'dropdown', 'dropdown-label', 'native-label', 'card', 'avatar'].map(id => {
            const style = getComputedStyle(document.getElementById(id))
            return [id, { background: style.backgroundColor, filter: style.backdropFilter, outline: style.outlineStyle, border: style.borderTopColor }]
          }),
        )
        const before = snapshot()
        window.__glass.applyGlassSettings({ enabled: true, mode: 'compat', preset })
        const compat = snapshot()
        document.getElementById('option').focus()
        const focusVisible = document.getElementById('option').matches(':focus-visible')
        const focusOutline = getComputedStyle(document.getElementById('option')).outlineStyle
        window.__glass.applyGlassSettings({ enabled: false })
        document.getElementById('option').blur()
        const disabled = snapshot()
        window.__glass.applyGlassSettings({ enabled: true, mode: 'mica', preset })
        const mica = snapshot()
        window.__glass.applyGlassSettings({ enabled: false })
        return { before, compat, disabled, mica, focusVisible, focusOutline }
      }, { dark, preset })
      const name = `${dark ? '深色' : '浅色'}/${preset}`
      for (const id of ['title', 'option', 'label', 'note', 'mixed-child', 'dropdown-label', 'native-label', 'card', 'avatar']) {
        assert.deepEqual(sample.compat[id], sample.before[id], `${name}/${id} 不得被玻璃兜底规则污染`)
      }
      for (const id of ['popover', 'dropdown', 'legacy-submenu', 'native-material']) {
        assert.equal(sample.compat[id].filter, 'blur(12px)', `${name}/${id} 应保留独立磨砂`)
        assert.notEqual(sample.compat[id].background, 'rgba(0, 0, 0, 0)', `${name}/${id} 应保留材质背景`)
      }
      assert.equal(sample.compat.popover.outline, 'solid', `${name} 保留外壳描边`)
      assert.deepEqual(sample.disabled, sample.before, `${name} 关闭后应恢复原样`)
      assert.deepEqual(sample.mica.title, sample.before.title, `${name} 不影响云母模式的普通文字`)
      if (sample.focusVisible) assert.equal(sample.focusOutline, 'solid', `${name} 保留键盘焦点描边`)
    }
  }
  await popupPage.close()
  console.log('Issue #104：深浅主题 × 三档预设，浮层外壳、内部隔离、混合前缀、嵌套菜单、非目标样式及关闭恢复检查通过')

  /**
   * Issue #115（顶栏跟随）：新宿主把内容宽度注册为不继承、只写在正文节点上。
   * 这里在真实 Chromium 里验证浮动顶栏读的是提升到会话根的宽度，并且折叠侧栏仍走通栏规则。
   */
  const widthPage = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await widthPage.route('http://glass-width.test/', route => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html><head><meta charset="utf-8"><style>
      body { margin: 0; }
      [data-phase] { position: relative; height: 600px; }
      header { height: 60px; margin: 12px 46px 0; }
    </style></head><body>
      <div data-dsh-glass-frame><div data-phase="active">
        <header><span>标题</span></header>
        <div data-conversation-content style="--dsh-chat-content-width: 900px"></div>
      </div></div>
    </body></html>`,
  }))
  await widthPage.goto('http://glass-width.test/')
  await widthPage.addScriptTag({ content: genScript })
  await widthPage.addScriptTag({ content: seamScript })
  await widthPage.addScriptTag({ content: headerWidthScript })
  await widthPage.addScriptTag({ content: glassScript })
  const follow = await widthPage.evaluate(async () => {
    const wait = () => new Promise(resolve => setTimeout(resolve, 80))
    window.__glass.applyGlassSettings({ enabled: true, mode: 'mica', preset: 'standard' })
    const stop = window.__headerWidth.startGlassHeaderWidthTracker()
    const frame = document.querySelector('[data-dsh-glass-frame]')
    const root = document.querySelector('[data-phase]')
    const header = root.querySelector('header')
    const body = root.querySelector('[data-conversation-content]')
    const width = () => Math.round(header.getBoundingClientRect().width)
    const before = width()
    // 平铺（compat）模式没有浮动顶栏卡片，宽度跟随规则必须完全不介入。
    window.__glass.applyGlassSettings({ enabled: true, mode: 'compat', preset: 'standard' })
    await wait()
    const compat = { width: width(), maxWidth: getComputedStyle(header).maxWidth }
    window.__glass.applyGlassSettings({ enabled: true, mode: 'mica', preset: 'standard' })
    await wait()
    body.style.setProperty('--dsh-chat-content-width', '1100px')
    await wait()
    const after = width()
    const published = root.style.getPropertyValue('--dcu-chat-content-width')
    frame.setAttribute('data-sidebar-collapsed', '')
    await wait()
    const collapsed = width()
    frame.removeAttribute('data-sidebar-collapsed')
    body.style.setProperty('--dsh-chat-content-width', 'calc(50%)')
    await wait()
    const unresolved = root.style.getPropertyValue('--dcu-chat-content-width')
    stop()
    return { before, after, published, collapsed, unresolved, compat, cleaned: root.style.getPropertyValue('--dcu-chat-content-width') }
  })
  // content-box：头栏宽度 = 内容宽度 + 32（max-width 上限）+ 32（左右各 16px 内边距）
  check('浮动·顶栏初始跟随正文内容宽度', follow.before, v => v === 964, '964')
  check('浮动·拖宽后顶栏跟着变宽', follow.after, v => v === 1164, '1164')
  check('浮动·提升的是正文宽度且写插件变量', follow.published, v => v === '1100px', '1100px')
  check('浮动·折叠侧栏仍走通栏（不被跟随规则压窄）', follow.collapsed, v => v > 1200, '> 1200')
  check('浮动·未解析宽度不写入', follow.unresolved, v => v === '', '空')
  check('平铺·顶栏不被宽度跟随规则夹窄', follow.compat.maxWidth, v => v === 'none', 'none')
  check('平铺·顶栏保持原生宽度', follow.compat.width, v => v > 1100, '> 1100')
  check('浮动·注销后不残留变量', follow.cleaned, v => v === '', '空')
  await widthPage.close()

  /**
   * PR #126（云母浮动会话面板高度）：浮动模式给 [data-conversation-scroll] 加了 padding-top: 107px，
   * 会话面板必须在输入框上方留出 12px 间隙且底部操作可直接命中，同时不误伤 compat 与非滚动容器面板。
   */
  const panelPage = await browser.newPage({ viewport: { width: 1264, height: 805 } })
  await panelPage.route('http://glass-session-panel.test/', route => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html><head><meta charset="utf-8"><style>
      html, body, [data-dsh-glass-frame] { margin: 0; height: 100%; }
      [data-phase] { display: flex; flex-direction: column; height: 100%; overflow: hidden; }
      header { flex: none; box-sizing: border-box; height: 85px; margin: 12px 46px 0; }
      [data-conversation-content] { display: flex; flex: 1; flex-direction: column; min-height: 0; }
      [data-conversation-scroll] { display: flex; flex: 1; flex-direction: column; min-height: 0; overflow-y: auto; }
      .view-area { flex: 1 0 auto; position: relative; }
      [data-chat-aside] { position: sticky; top: 0; right: 0; left: 0; z-index: 9; height: 0; pointer-events: none; }
      [data-session-panel] {
        position: absolute; top: 12px; right: 8px; width: 300px; box-sizing: border-box;
        max-height: calc(var(--dsh-conversation-viewport-height, 100dvh) - var(--dsh-composer-height, 152px) - 24px);
        overflow-y: auto; pointer-events: auto;
      }
      [data-session-panel='overlay'] { width: 280px; }
      .panel-row { height: 28px; display: flex; align-items: center; }
      .panel-btn { width: 100%; height: 28px; }
      .transcript-msg { height: 80px; }
      [data-composer-seat] { position: sticky; bottom: 0; z-index: 9; flex: none; height: 200px; background: transparent; }
      [data-composer-card] { height: 100%; }
      .embedded-panel-host { position: absolute; inset: 0; pointer-events: none; visibility: hidden; height: 729px; --dsh-conversation-viewport-height: 729px; --dsh-composer-height: 200px; }
    </style></head><body>
      <div data-dsh-glass-frame><div data-phase="active">
        <header><span>标题</span></header>
        <div data-conversation-content>
          <div data-conversation-scroll>
            <div class="view-area">
              <div data-chat-aside>
                <aside data-session-panel="docked" id="main-panel">
                  ${Array.from({ length: 24 }, (_, i) => `<div class="panel-row">任务 ${i + 1}</div>`).join('')}
                  <div class="panel-row"><button type="button" id="panel-clear" class="panel-btn">清空</button></div>
                </aside>
              </div>
              <div class="transcript">${Array.from({ length: 20 }, (_, i) => `<div class="transcript-msg">消息 ${i + 1}</div>`).join('')}</div>
            </div>
            <div data-composer-seat><div data-composer-card>输入框</div></div>
          </div>
        </div>
        <div class="embedded-panel-host">
          <aside data-session-panel="docked" id="embedded-panel"><div class="panel-row">独立面板</div></aside>
        </div>
      </div></div>
    </body></html>`,
  }))
  await panelPage.goto('http://glass-session-panel.test/')
  await panelPage.addScriptTag({ content: genScript })
  await panelPage.addScriptTag({ content: seamScript })
  await panelPage.addScriptTag({ content: headerWidthScript })
  await panelPage.addScriptTag({ content: glassScript })

  const probeSessionPanel = async (mode, variant, scrollTop, viewport) => {
    await panelPage.setViewportSize(viewport)
    return await panelPage.evaluate(({ mode, variant, scrollTop }) => {
      window.__glass.applyGlassSettings({ enabled: true, mode, preset: 'standard' })
      const scroller = document.querySelector('[data-conversation-scroll]')
      const seat = document.querySelector('[data-composer-seat]')
      const header = document.querySelector('header')
      const panel = document.querySelector('#main-panel')
      const embedded = document.querySelector('#embedded-panel')
      const clearBtn = document.querySelector('#panel-clear')
      panel.setAttribute('data-session-panel', variant)
      scroller.style.setProperty('--dsh-composer-height', `${seat.offsetHeight}px`)
      scroller.style.setProperty('--dsh-conversation-viewport-height', `${scroller.clientHeight}px`)
      scroller.scrollTop = scrollTop
      panel.scrollTop = panel.scrollHeight
      const pRect = panel.getBoundingClientRect()
      const sRect = seat.getBoundingClientRect()
      const hRect = header.getBoundingClientRect()
      const bRect = clearBtn.getBoundingClientRect()
      const hit = document.elementFromPoint(bRect.left + bRect.width / 2, bRect.top + bRect.height / 2)
      return {
        gapToSeat: Math.round(sRect.top - pRect.bottom),
        gapToHeader: Math.round(pRect.top - hRect.bottom),
        panelHeight: Math.round(pRect.height),
        panelMaxHeight: getComputedStyle(panel).maxHeight,
        expectedHostMaxHeight: `${scroller.clientHeight - seat.offsetHeight - 24}px`,
        embeddedMaxHeight: getComputedStyle(embedded).maxHeight,
        clearBtnHit: hit === clearBtn || clearBtn.contains(hit),
      }
    }, { mode, variant, scrollTop })
  }

  const micaDockedTop = await probeSessionPanel('mica', 'docked', 0, { width: 1264, height: 805 })
  check('浮动·会话面板(停靠/顶部)距输入框留白 12..14px', micaDockedTop.gapToSeat, v => v >= 12 && v <= 14, '12..14')
  check('浮动·会话面板(停靠/顶部)位于顶栏下方 >= 12px', micaDockedTop.gapToHeader, v => v >= 12, '>= 12')
  check('浮动·会话面板(停靠/顶部)底部操作可点击命中', micaDockedTop.clearBtnHit, v => v === true, 'true')
  check('浮动·非滚动容器独立面板不被多扣 107px', micaDockedTop.embeddedMaxHeight, v => v === '505px', '505px')

  const micaDockedScrolled = await probeSessionPanel('mica', 'docked', 400, { width: 1264, height: 805 })
  check('浮动·会话面板(停靠/滚动中)距输入框留白 12..14px', micaDockedScrolled.gapToSeat, v => v >= 12 && v <= 14, '12..14')
  check('浮动·会话面板(停靠/滚动中)位于顶栏下方 >= 12px', micaDockedScrolled.gapToHeader, v => v >= 12, '>= 12')
  check('浮动·会话面板(停靠/滚动中)底部操作可点击命中', micaDockedScrolled.clearBtnHit, v => v === true, 'true')

  const micaOverlay = await probeSessionPanel('mica', 'overlay', 0, { width: 900, height: 700 })
  check('浮动·会话面板(浮层)距输入框留白 12..14px', micaOverlay.gapToSeat, v => v >= 12 && v <= 14, '12..14')
  check('浮动·会话面板(浮层)底部操作可点击命中', micaOverlay.clearBtnHit, v => v === true, 'true')

  const compatDocked = await probeSessionPanel('compat', 'docked', 0, { width: 1264, height: 805 })
  check('平铺·会话面板保持宿主原版 max-height', compatDocked.panelMaxHeight === compatDocked.expectedHostMaxHeight, v => v === true, `true (${compatDocked.expectedHostMaxHeight})`)
  check('平铺·会话面板底部操作可点击命中', compatDocked.clearBtnHit, v => v === true, 'true')

  const shortMicaPanel = await panelPage.evaluate(() => {
    window.__glass.applyGlassSettings({ enabled: true, mode: 'mica', preset: 'standard' })
    const rows = [...document.querySelectorAll('#main-panel .panel-row')]
    rows.slice(1, -1).forEach(el => { el.style.display = 'none' })
    const panel = document.querySelector('#main-panel')
    return {
      height: Math.round(panel.getBoundingClientRect().height),
      maxHeight: Number.parseFloat(getComputedStyle(panel).maxHeight),
    }
  })
  check('浮动·短列表会话面板保持自适应高度不被撑大', shortMicaPanel.height < shortMicaPanel.maxHeight, v => v === true, 'true')
  await panelPage.close()

  console.log('通用外扩装饰与玻璃层共存：两种模式、三种预设均通过')
  console.log('玻璃材质计算样式校验：')
  for (const row of rows) {
    console.log(`  ${row.ok ? '✓' : '×'} ${row.label} = ${row.actual}`)
  }
  console.log(`共 ${rows.length} 项断言通过`)
} finally {
  await browser.close()
}

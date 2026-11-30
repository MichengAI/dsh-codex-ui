import { afterEach, expect, test, vi } from 'vitest'
import {
  checkSettingsSkinEnabled,
  refreshSettingsSkinCache,
  installSettingsSkin,
  uninstallSettingsSkin,
  observeSettingsSkin,
  decorateSettingsNav,
  getHostSidebarExpandedWidth,
  DEFAULT_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  isHostSidebarCollapsed,
  SETTINGS_SKIN_CSS,
  SETTINGS_SKIN_STYLE_ID,
} from '../src/client/settings-skin/index.ts'
import { classifySettingsButton } from '../src/client/settings-skin/model.ts'
import { setNavSearchQuery } from '../src/client/settings-skin/SettingsNavHeader.tsx'
import { readFileSync, existsSync } from 'node:fs'

const removeSkin: Array<() => void> = []
afterEach(() => { removeSkin.splice(0).forEach(remove => remove()) })

test('主侧栏宽度探测与安全回退机制', () => {
  // 1. 无 AppFrame 时安全回退至官方标准 280px
  expect(getHostSidebarExpandedWidth(document)).toBe(DEFAULT_SIDEBAR_WIDTH)

  // 2. 存在 AppFrame gridTemplateColumns 时精确解析展开宽度
  const frame = document.createElement('div')
  frame.style.gridTemplateColumns = '320px minmax(400px, 1fr) 0px'
  document.body.append(frame)
  try {
    expect(getHostSidebarExpandedWidth(document)).toBe(320)

    // 3. 当侧栏折叠为 56px 窄轨时，不使用 56px，安全回退至 280px 展开基准
    frame.style.gridTemplateColumns = '56px minmax(400px, 1fr) 0px'
    expect(getHostSidebarExpandedWidth(document)).toBe(DEFAULT_SIDEBAR_WIDTH)
  } finally {
    frame.remove()
  }
})

test('设置侧栏装饰器动态将宿主侧栏宽度注入到 CSS 变量', () => {
  const frame = document.createElement('div')
  frame.style.gridTemplateColumns = '310px minmax(400px, 1fr) 0px'
  document.body.append(frame)

  const panel = document.createElement('div')
  panel.setAttribute('data-shortcut-modal', 'settings')
  const navTitle = document.createElement('div')
  navTitle.className = 'navTitle'
  const nav = document.createElement('nav')
  const navList = document.createElement('div')
  navList.className = 'navList'
  nav.append(navList)
  panel.append(navTitle, nav)
  document.body.append(panel)

  try {
    const cleanup = decorateSettingsNav(panel)
    expect(panel.style.getPropertyValue('--dcu-settings-nav-width')).toBe('310px')
    cleanup()
  } finally {
    frame.remove()
    panel.remove()
  }
})

test('设置皮肤只创建一个可清理的样式节点，且支持热更新与 uninstallSettingsSkin 彻底卸载', () => {
  const first = installSettingsSkin(document)
  removeSkin.push(first)
  const style = document.getElementById(SETTINGS_SKIN_STYLE_ID)
  expect(style?.textContent).toContain('[data-shortcut-modal="settings"]')

  // 再次调用不会创建重复节点，且支持内容同步
  installSettingsSkin(document)
  expect(document.querySelectorAll(`#${SETTINGS_SKIN_STYLE_ID}`)).toHaveLength(1)
  const second = installSettingsSkin(document)
  removeSkin.push(second)
  expect(document.querySelectorAll(`#${SETTINGS_SKIN_STYLE_ID}`)).toHaveLength(1)
  uninstallSettingsSkin(document)
  expect(document.getElementById(SETTINGS_SKIN_STYLE_ID)).toBeNull()
})

test('设置皮肤样式遵循 1:1 Codex 全屏工作台与定宽居中规范', () => {
  expect(SETTINGS_SKIN_CSS).toContain('width: 100vw !important')
  expect(SETTINGS_SKIN_CSS).toContain('height: 100vh !important')
  expect(SETTINGS_SKIN_CSS).toContain('border-radius: 0 !important')
  expect(SETTINGS_SKIN_CSS).toContain('max-width: 800px !important')
  expect(SETTINGS_SKIN_CSS).toContain('margin-inline: auto !important')
  expect(SETTINGS_SKIN_CSS).toContain('#18181b')
  expect(SETTINGS_SKIN_CSS).toContain('var(--dcu-settings-nav-width, 280px)')
  expect(SETTINGS_SKIN_CSS).toContain('var(--dsw-specific-sidebar-fill')
})

test('设置菜单无侵入已知项分组模型：仅置顶个人与记录，其余不指定全部自动归入集成组', () => {
  expect(classifySettingsButton('账号与余额')).toBe('personal')
  expect(classifySettingsButton('通用设置')).toBe('personal')
  expect(classifySettingsButton('侧边卡片')).toBe('integrations')
  expect(classifySettingsButton('模型')).toBe('integrations')
  expect(classifySettingsButton('智能体预设')).toBe('integrations')
  expect(classifySettingsButton('插件管理')).toBe('integrations')
  expect(classifySettingsButton('内置插件')).toBe('integrations')
  expect(classifySettingsButton('任意新安装的第三方生态工具')).toBe('integrations')
  expect(classifySettingsButton('归档会话')).toBe('records')
  expect(classifySettingsButton('关于 Codex UI')).toBe('records')
})

test('动态导航装饰器：宿主原生生成按钮自动添加 order 分组，且搜索过滤联动', () => {
  const panel = document.createElement('div')
  panel.setAttribute('data-shortcut-modal', 'settings')
  const navTitle = document.createElement('div')
  navTitle.className = 'navTitle'
  const nav = document.createElement('nav')
  const navList = document.createElement('div')
  navList.className = 'navList'

  // 宿主原生生成 3 个按钮（不写死，纯由宿主追加）
  const btn1 = document.createElement('button')
  btn1.innerHTML = '<span>通用</span>'
  const btn2 = document.createElement('button')
  btn2.innerHTML = '<span>模型服务</span>'
  const btn3 = document.createElement('button')
  btn3.innerHTML = '<span>归档记录</span>'
  navList.append(btn1, btn2, btn3)
  nav.append(navList)
  panel.append(navTitle, nav)
  document.body.append(panel)

  const cleanup = decorateSettingsNav(panel)
  try {
    // 检查是否自动注入了 3 个分组标题
    const headers = navList.querySelectorAll('.dcu-settings-nav-group-header')
    expect(headers).toHaveLength(3)

    // 检查宿主按钮是否被分类且赋予 CSS order
    expect(btn1.getAttribute('data-dcu-group')).toBe('personal')
    expect(btn2.getAttribute('data-dcu-group')).toBe('integrations')
    expect(btn3.getAttribute('data-dcu-group')).toBe('records')
    expect(Number(btn1.style.order)).toBeLessThan(Number(btn2.style.order))
    expect(Number(btn2.style.order)).toBeLessThan(Number(btn3.style.order))

    // 搜索过滤：输入 "模型"
    setNavSearchQuery('模型')
    expect(btn1.style.display).toBe('none')
    expect(btn2.style.display).not.toBe('none')
    expect(btn3.style.display).toBe('none')

    // 检查分组标题：仅集成组可见
    const personalHeader = navList.querySelector('[data-dcu-group-header="personal"]') as HTMLElement
    const integrationsHeader = navList.querySelector('[data-dcu-group-header="integrations"]') as HTMLElement
    expect(personalHeader.style.display).toBe('none')
    expect(integrationsHeader.style.display).toBe('')

    // 清空搜索
    setNavSearchQuery('')
    expect(btn1.style.display).toBe('')
    expect(btn2.style.display).toBe('')
    expect(personalHeader.style.display).toBe('')
  } finally {
    cleanup()
    panel.remove()
  }
})

test('桌面端顶栏避让：声明顶栏位移且不得存在遮挡顶部操作栏的 ::after 伪元素', () => {
  expect(SETTINGS_SKIN_CSS).toContain('html[data-windows-titlebar]:not([data-fullscreen])')
  expect(SETTINGS_SKIN_CSS).toContain('var(--dsh-windows-titlebar-height')
  expect(SETTINGS_SKIN_CSS).not.toContain('[data-shortcut-modal="settings"]::after')
})

test('全屏工作台遮罩选择器只命中有设置面板的那一层，不得污染其它模态窗', () => {
  // 宿主所有 Modal（确认框、插件弹窗等）的 root 都是 body 直属的 role="presentation"；
  // 旧写法 body:has(> [role="presentation"] > [data-shortcut-modal="settings"]) > [role="presentation"]
  // 会把同时打开的其它模态窗也改成 align-items: stretch，卡片被拉到左上角。
  expect(SETTINGS_SKIN_CSS).not.toContain('body:has(> [role="presentation"]')
  expect(SETTINGS_SKIN_CSS).toContain('body > [role="presentation"]:has(> [data-shortcut-modal="settings"])')
  expect(SETTINGS_SKIN_CSS).toContain(
    'html[data-dsh-glass-float] body > [role="presentation"]:has(> [data-shortcut-modal="settings"])',
  )
})

test('移动端布局声明 iOS 安全区并收缩对齐官方首页 56px 导轨，防止刘海遮挡与内容挤压 (#61)', () => {
  expect(SETTINGS_SKIN_CSS).toContain('@media (max-width: 768px)')
  expect(SETTINGS_SKIN_CSS).toContain('padding-top: env(safe-area-inset-top, 0px) !important')
  expect(SETTINGS_SKIN_CSS).toContain('padding-bottom: env(safe-area-inset-bottom, 0px) !important')
  expect(SETTINGS_SKIN_CSS).toContain('grid-template-columns: 56px minmax(0, 1fr) !important')
  expect(SETTINGS_SKIN_CSS).toContain('width: 56px !important')
})

test('设置顶部搜索框对齐宿主原生 Input 规范与拉平布局', () => {
  // 不得手绘清除按钮
  expect(SETTINGS_SKIN_CSS).not.toContain('.dcu-settings-search-clear')
  // 标题栏不得内缩 2px，必须拉平基线
  expect(SETTINGS_SKIN_CSS).toContain('.dcu-settings-nav-header-top {\n  display: flex !important;\n  align-items: center !important;\n  gap: 10px !important;\n  height: 28px !important;\n  padding: 0 !important;\n  width: 100% !important;\n}')
  // 必须使用宿主原生 Input 的圆角 token
  expect(SETTINGS_SKIN_CSS).toContain('var(--dsw-radius-md')
})

test('同包独立子组件契约：cordis.patch.yml 与 package.json 声明 settings-skin', () => {
  const patch = readFileSync('cordis.patch.yml', 'utf8')
  expect(patch).toMatch(/id:\s*codex-ui-settings-skin\s+name:\s*'@michengai\/dsh-codex-ui\/settings-skin'/)
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  expect(pkg.exports['./settings-skin']).toBeDefined()
  expect(pkg.exports['./settings-skin/locale/*.json']).toBeDefined()
  expect(existsSync('locale/settings-skin/zh.json')).toBe(true)
  expect(existsSync('locale/settings-skin/en.json')).toBe(true)
  expect(existsSync('src/settings-skin-plugin.ts')).toBe(true)
})

test('子组件启用状态检测 checkSettingsSkinEnabled 支持服务端探测与停用响应', async () => {
  const originalFetch = globalThis.fetch
  try {
    refreshSettingsSkinCache()
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ enabled: true }),
    }) as unknown as typeof fetch
    expect(await checkSettingsSkinEnabled()).toBe(true)

    refreshSettingsSkinCache()
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
    }) as unknown as typeof fetch
    expect(await checkSettingsSkinEnabled()).toBe(false)

    refreshSettingsSkinCache()
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('Network offline or disabled'))
    expect(await checkSettingsSkinEnabled()).toBe(false)
  } finally {
    refreshSettingsSkinCache()
    globalThis.fetch = originalFetch
  }
})

test('设置皮肤仅在启用且弹层存在时加载，并在关闭后移除', async () => {
  uninstallSettingsSkin(document)
  expect(document.getElementById(SETTINGS_SKIN_STYLE_ID)).toBeNull()

  const macDialogStyle = () => Array.from(document.querySelectorAll('style')).find(style =>
    style.textContent?.includes('html[data-platform="darwin"] body > [role="presentation"]:not(#root)') &&
    style.textContent.includes('-webkit-app-region: initial'),
  )
  const originalFetch = globalThis.fetch
  const panel = document.createElement('div')
  panel.setAttribute('data-shortcut-modal', 'settings')
  try {
    // 模拟启用态
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ enabled: true }),
    })
    refreshSettingsSkinCache()

    const dispose = observeSettingsSkin()
    try {
      await checkSettingsSkinEnabled(true)
      expect(document.getElementById(SETTINGS_SKIN_STYLE_ID)).toBeNull()
      expect(macDialogStyle()).toBeDefined()
      for (let cycle = 0; cycle < 2; cycle++) {
        document.body.append(panel)
        await vi.waitFor(() => expect(document.querySelectorAll(`#${SETTINGS_SKIN_STYLE_ID}`)).toHaveLength(1))
        panel.remove()
        await vi.waitFor(() => expect(document.getElementById(SETTINGS_SKIN_STYLE_ID)).toBeNull())
        expect(macDialogStyle()).toBeDefined()
      }
    } finally {
      dispose()
    }
    expect(macDialogStyle()).toBeUndefined()

    // 模拟停用态
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ enabled: false }),
    })
    refreshSettingsSkinCache()
    await checkSettingsSkinEnabled(true)
    uninstallSettingsSkin(document)

    const disposeDisabled = observeSettingsSkin()
    try {
      document.body.append(panel)
      await checkSettingsSkinEnabled(true)
      expect(document.getElementById(SETTINGS_SKIN_STYLE_ID)).toBeNull()
      expect(macDialogStyle()).toBeUndefined()
    } finally {
      disposeDisabled()
    }
  } finally {
    panel.remove()
    globalThis.fetch = originalFetch
    refreshSettingsSkinCache()
    uninstallSettingsSkin(document)
  }
})

test('observeSettingsSkin 重复初始化时不累积 macOS 拖拽区样式节点', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ enabled: true }),
  }))
  refreshSettingsSkinCache()
  const macDialogStyles = () => Array.from(document.querySelectorAll('style')).filter(style =>
    style.textContent?.includes('html[data-platform="darwin"] body > [role="presentation"]:not(#root)') &&
    style.textContent.includes('-webkit-app-region: initial'),
  )
  const disposeFirst = observeSettingsSkin()
  const disposeSecond = observeSettingsSkin()
  try {
    await vi.waitFor(() => expect(macDialogStyles()).toHaveLength(1))
    expect(macDialogStyles()[0]?.id).toBe('dcu-macos-dialog-chrome')
  } finally {
    disposeSecond()
    disposeFirst()
    refreshSettingsSkinCache()
    vi.unstubAllGlobals()
  }
})

test('设置弹层先于导航挂载时仍装饰后续出现和替换的导航', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ enabled: true }),
  }))
  refreshSettingsSkinCache()
  const panel = document.createElement('div')
  panel.setAttribute('data-shortcut-modal', 'settings')
  const dispose = observeSettingsSkin()
  try {
    document.body.append(panel)
    await vi.waitFor(() => expect(document.getElementById(SETTINGS_SKIN_STYLE_ID)).not.toBeNull())

    panel.innerHTML = '<div class="navTitle">设置</div><nav><div class="navList"><button>通用设置</button></div></nav>'
    await vi.waitFor(() => {
      expect(panel.querySelectorAll('input[type="search"]')).toHaveLength(1)
      expect(panel.querySelector('nav button')?.getAttribute('data-dcu-group')).toBe('personal')
    })

    const originalNav = panel.querySelector('nav')!
    const replacement = document.createElement('nav')
    replacement.innerHTML = '<div class="navList"><button>模型</button></div>'
    originalNav.replaceWith(replacement)
    await vi.waitFor(() => {
      expect(panel.querySelectorAll('input[type="search"]')).toHaveLength(1)
      expect(replacement.querySelector('button')?.getAttribute('data-dcu-group')).toBe('integrations')
      expect(originalNav.querySelector('button')?.hasAttribute('data-dcu-group')).toBe(false)
    })
    dispose()
    expect(panel.querySelector('.navTitle')?.textContent).toBe('设置')
  } finally {
    dispose()
    panel.remove()
    refreshSettingsSkinCache()
    vi.unstubAllGlobals()
  }
})

test('浅色模式下设置工作台背景与按钮高对比度规则兜底', () => {
  expect(SETTINGS_SKIN_CSS).toContain('body:not([data-ds-dark-theme]) [data-shortcut-modal="settings"]')
  expect(SETTINGS_SKIN_CSS).toContain('body:not([data-ds-dark-theme]) [data-shortcut-modal="settings"]:has(> [class*="options"]) > [class*="options"]')
})

test('decorateSettingsNav 兼容新版宿主平铺 4 块结构（navTitle 与 nav 为同级直属子节点）', () => {
  const panel = document.createElement('div')
  panel.setAttribute('data-shortcut-modal', 'settings')

  // 新版宿主结构：navTitle 是 panel 直属子元素，nav 内部只有 navList
  const navTitle = document.createElement('div')
  navTitle.className = 'VOzbGW_navTitle'
  navTitle.innerHTML = '<span>设置</span>'

  const nav = document.createElement('nav')
  nav.className = 'VOzbGW_nav'
  const navList = document.createElement('div')
  navList.className = 'VOzbGW_navList'

  const btn1 = document.createElement('button')
  btn1.innerHTML = '<span>账号与余额</span>'
  const btn2 = document.createElement('button')
  btn2.innerHTML = '<span>模型</span>'
  navList.append(btn1, btn2)
  nav.append(navList)

  const header = document.createElement('div')
  header.className = 'VOzbGW_header'

  const options = document.createElement('div')
  options.className = 'VOzbGW_options'

  panel.append(navTitle, nav, header, options)
  document.body.append(panel)

  try {
    const cleanup = decorateSettingsNav(panel)

    // 验证新版结构下成功挂载了搜索 Header 到 navTitle
    expect(navTitle.querySelector('.dcu-settings-nav-header-root')).not.toBeNull()

    // 验证成功注入了分组 Header 到 navList
    expect(navList.querySelectorAll('.dcu-settings-nav-group-header').length).toBeGreaterThan(0)

    // 验证按钮已被分类
    expect(btn1.getAttribute('data-dcu-group')).toBe('personal')
    expect(btn2.getAttribute('data-dcu-group')).toBe('integrations')

    cleanup()
  } finally {
    panel.remove()
  }
})

test('SETTINGS_SKIN_CSS 包含新版平铺 Grid 4 块布局映射规则，杜绝 4 列横向撕裂', () => {
  expect(SETTINGS_SKIN_CSS).toContain('[data-shortcut-modal=\"settings\"]:has(> [class*=\"options\"])')
  expect(SETTINGS_SKIN_CSS).toContain('grid-template-columns')
  expect(SETTINGS_SKIN_CSS).toContain('> [class*=\"navTitle\"]')
  expect(SETTINGS_SKIN_CSS).toContain('> [class*=\"header\"]')
  expect(SETTINGS_SKIN_CSS).toContain('> [class*=\"options\"]')
  // 守护规则：平铺 Grid 宿主下绝对定位 Header 的偏移必须为 left: 0，杜绝与第二列产生 80px 错位
  expect(SETTINGS_SKIN_CSS).toContain('left: 0 !important;\n  right: 0 !important;')
  // 守护规则：折叠与平铺 Grid 宿主下收起态 navTitle 尺寸与对齐守护
  expect(SETTINGS_SKIN_CSS).toContain('[data-shortcut-modal="settings"][data-sidebar-collapsed]:has(> [class*="options"]) > [class*="navTitle"]')
  expect(SETTINGS_SKIN_CSS).toContain('[data-shortcut-modal="settings"] > [class*="navTitle"]')
  // 守护规则：普通模式（非云母）下收起态严格平铺，仅在开启云母悬浮模式下才启用悬浮双岛与外层边距
  expect(SETTINGS_SKIN_CSS).toContain('html:not([data-dsh-glass-float]) [data-shortcut-modal="settings"][data-sidebar-collapsed]:has(> [class*="options"])')
  expect(SETTINGS_SKIN_CSS).toContain('html[data-dsh-glass-float] [data-shortcut-modal="settings"][data-sidebar-collapsed]:has(> [class*="options"]) > [class*="navTitle"]')
  expect(SETTINGS_SKIN_CSS).toContain('html[data-dsh-glass-float] [data-shortcut-modal="settings"][data-sidebar-collapsed]:has(> [class*="options"])')
  // 守护规则：56px 导轨内部绝不残留横向分割线（消除收起态 navTitle 的 border-bottom，含普通模式与 ≤768px 媒体块）
  const navTitleFlatRule = SETTINGS_SKIN_CSS
    .slice(SETTINGS_SKIN_CSS.indexOf('html:not([data-dsh-glass-float]) [data-shortcut-modal="settings"][data-sidebar-collapsed]:has(> [class*="options"]) > [class*="navTitle"]'))
    .split('}')[0]!
  expect(navTitleFlatRule).toContain('border-bottom: none !important;')
  expect(navTitleFlatRule).not.toContain('border-bottom: 1px')

  const mediaIndex = SETTINGS_SKIN_CSS.indexOf('@media (max-width: 768px)')
  const mediaSub = SETTINGS_SKIN_CSS.slice(mediaIndex)
  const mediaNavTitleIndex = mediaSub.indexOf('[class*="navTitle"]')
  const mediaNavTitleRule = mediaSub.slice(mediaNavTitleIndex).split('}')[0]!
  expect(mediaNavTitleRule).toContain('border-bottom: none !important;')
  expect(mediaNavTitleRule).not.toContain('border-bottom: 1px')
})

test('isHostSidebarCollapsed 准确探测宿主首页侧栏折叠状态', () => {
  const container = document.createElement('div')
  document.body.append(container)

  try {
    // 默认未折叠态
    expect(isHostSidebarCollapsed(document)).toBe(false)

    // 1. 模拟现代宿主 data-sidebar-collapsed="true"
    const hostSidebar = document.createElement('aside')
    hostSidebar.setAttribute('data-sidebar-collapsed', 'true')
    container.append(hostSidebar)
    expect(isHostSidebarCollapsed(document)).toBe(true)
    hostSidebar.remove()

    // 3. 模拟收缩为 56px / <=64px 的侧栏容器（用 getBoundingClientRect 模拟真实渲染尺寸）
    const railSidebar = document.createElement('div')
    railSidebar.setAttribute('data-slot', 'sidebar')
    railSidebar.getBoundingClientRect = () => ({ width: 56, height: 800, top: 0, left: 0, bottom: 800, right: 56, x: 0, y: 0, toJSON: () => {} })
    container.append(railSidebar)
    expect(isHostSidebarCollapsed(document)).toBe(true)
  } finally {
    container.remove()
  }
})

test('installSettingsSkin 支持动态刷新已存在 style 标签的内容（HMR防锁死）', () => {
  const testStyleId = SETTINGS_SKIN_STYLE_ID
  const existing = document.getElementById(testStyleId)
  if (existing) existing.remove()

  try {
    // 预先插入一个旧版本内容的 style 标签
    const oldStyle = document.createElement('style')
    oldStyle.id = testStyleId
    oldStyle.textContent = '/* old-content */'
    document.head.append(oldStyle)

    // 执行安装，断言旧 style 节点的内容被就地刷新为最新 SETTINGS_SKIN_CSS
    installSettingsSkin(document)
    expect(oldStyle.textContent).toBe(SETTINGS_SKIN_CSS)
    expect(oldStyle.textContent).not.toBe('/* old-content */')
  } finally {
    uninstallSettingsSkin(document)
  }
})

test('双版本宿主 DOM 结构兼容：准确识别新版 navIcon + navLabel 按钮并正确归组', () => {
  const panel = document.createElement('div')
  panel.setAttribute('data-shortcut-modal', 'settings')
  const nav = document.createElement('nav')
  const navList = document.createElement('div')
  navList.className = 'navList'

  // 新版宿主（0.2.2-rc.1+）：第一个 span 是 navIcon (内部无文字)，第二个 span 是 navLabel
  const btnPersonal = document.createElement('button')
  btnPersonal.innerHTML = '<span class="navIcon" aria-hidden="true"><svg></svg></span><span class="navLabel">通用设置</span>'

  const btnIntegration = document.createElement('button')
  btnIntegration.innerHTML = '<span class="navIcon" aria-hidden="true"><svg></svg></span><span class="navLabel">模型服务</span>'

  const btnRecords = document.createElement('button')
  btnRecords.innerHTML = '<span class="navIcon" aria-hidden="true"><svg></svg></span><span class="navLabel">Codex UI</span>'

  navList.append(btnPersonal, btnIntegration, btnRecords)
  nav.append(navList)
  panel.append(nav)
  document.body.append(panel)

  const cleanup = decorateSettingsNav(panel)
  try {
    expect(btnPersonal.getAttribute('data-dcu-group')).toBe('personal')
    expect(btnIntegration.getAttribute('data-dcu-group')).toBe('integrations')
    expect(btnRecords.getAttribute('data-dcu-group')).toBe('records')
    expect(Number(btnPersonal.style.order)).toBeLessThan(Number(btnIntegration.style.order))
    expect(Number(btnIntegration.style.order)).toBeLessThan(Number(btnRecords.style.order))
  } finally {
    cleanup()
    panel.remove()
  }
})

test('设置导航智能隐藏无成员的分组小标题，杜绝孤立悬空显示', () => {
  const panel = document.createElement('div')
  panel.setAttribute('data-shortcut-modal', 'settings')
  const nav = document.createElement('nav')
  const navList = document.createElement('div')
  navList.className = 'navList'

  // 仅有集成组按钮，无个人与记录组按钮
  const btn = document.createElement('button')
  btn.innerHTML = '<span class="navIcon"><svg></svg></span><span class="navLabel">自定义扩展</span>'
  navList.append(btn)
  nav.append(navList)
  panel.append(nav)
  document.body.append(panel)

  const cleanup = decorateSettingsNav(panel)
  try {
    const personalHeader = navList.querySelector<HTMLElement>('[data-dcu-group-header="personal"]')
    const integrationsHeader = navList.querySelector<HTMLElement>('[data-dcu-group-header="integrations"]')
    const recordsHeader = navList.querySelector<HTMLElement>('[data-dcu-group-header="records"]')

    expect(integrationsHeader?.style.display).toBe('')
    expect(personalHeader?.style.display).toBe('none')
    expect(recordsHeader?.style.display).toBe('none')
  } finally {
    cleanup()
    panel.remove()
  }
})

test('设置侧栏选择器严格收紧至直接子代 > nav，杜绝误伤右侧第三方插件内容的 nav 容器', () => {
  // 1. 禁止在设置模态框下出现对任意深层 nav 的后代选择器
  expect(SETTINGS_SKIN_CSS).not.toMatch(/\[data-shortcut-modal="settings"\](?:\s+|\[[^\]]+\]\s+)nav\b/)
  // 2. 核心导航项规则必须为直接子代 > nav
  expect(SETTINGS_SKIN_CSS).toContain('[data-shortcut-modal="settings"] > nav button')
  expect(SETTINGS_SKIN_CSS).toContain('[data-shortcut-modal="settings"][data-sidebar-collapsed] > nav button')
})

test('decorateSettingsNav 在头部 React 组件挂载失败时不隐藏原生 Header 且不遗留空白节点', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.resetModules()
  vi.doMock('../src/client/settings-skin/SettingsNavHeader.tsx', async importOriginal => {
    const actual = await importOriginal<typeof import('../src/client/settings-skin/SettingsNavHeader.tsx')>()
    return {
      ...actual,
      SettingsNavHeader: () => {
        throw new Error('settings-nav-header-boom')
      },
    }
  })

  try {
    const { decorateSettingsNav: decorateWithBrokenHeader } = await import('../src/client/settings-skin/index.ts')
    const panel = document.createElement('div')
    panel.setAttribute('data-shortcut-modal', 'settings')
    const navHeader = document.createElement('div')
    navHeader.className = 'navTitle'
    const backButton = document.createElement('button')
    backButton.type = 'button'
    backButton.textContent = '返回'
    const titleText = document.createTextNode('设置')
    navHeader.append(backButton, titleText)

    const nav = document.createElement('nav')
    const navList = document.createElement('div')
    navList.className = 'navList'
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.innerHTML = '<span class="navLabel">通用</span>'
    navList.append(btn)
    nav.append(navList)
    panel.append(navHeader, nav)
    document.body.append(panel)

    const cleanup = decorateWithBrokenHeader(panel)
    const cleanupSecond = decorateWithBrokenHeader(panel)
    try {
      // 挂载失败时保留宿主原生 Header 可见，且不附加空白 headerRoot 容器
      expect(backButton.style.display).toBe('')
      expect(titleText.textContent).toBe('设置')
      expect(navHeader.querySelector('.dcu-settings-nav-header-root')).toBeNull()
      expect(warnSpy).toHaveBeenCalledTimes(1)
      // 分组装饰仍正常完成
      expect(navList.querySelector('[data-dcu-group-header="personal"]')).not.toBeNull()
    } finally {
      cleanupSecond()
      cleanup()
      panel.remove()
    }
  } finally {
    vi.doUnmock('../src/client/settings-skin/SettingsNavHeader.tsx')
    vi.resetModules()
    vi.restoreAllMocks()
  }
})

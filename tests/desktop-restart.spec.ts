import assert from 'node:assert/strict'
import { test, describe, afterAll } from 'vitest'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { spawn as realSpawn } from 'node:child_process'
import { CODEX_UI_RESTART_HEADER } from '../src/business-api.ts'
import { buildPlan, defaultPaths, detectApp, helperSource, spawnHelper } from '../src/restart.ts'
import {
  createDesktopMenuHandler,
  hostIsLoopback,
  tokenMatches,
  type RouteRequest,
  type RouteResponse,
} from '../src/desktop-menu-route.ts'

/** 测试中默认放行的认证桩。 */
const allowAuth = () => true

/** 测试创建的临时目录集合，跑完测试后集中清理干净。 */
const createdTestDirs = new Set<string>()

afterAll(() => {
  for (const dir of createdTestDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
  }
  createdTestDirs.clear()
})

/** 造一个只会记录结果的假响应。 */
function fakeResponse(): RouteResponse & { status?: number; body?: string } {
  const response = {
    status: undefined as number | undefined,
    body: undefined as string | undefined,
    writeHead(status: number) { response.status = status; return response },
    end(body?: string) { response.body = body; return response },
  }
  return response
}

function request(overrides: Partial<RouteRequest> = {}): RouteRequest {
  return {
    method: 'GET',
    url: '/api/michengai/dsh-codex-ui/desktop-menu',
    headers: { host: '127.0.0.1:4584' },
    ...overrides,
  }
}

/** 测试用的临时路径：不存在的状态文件 → 路由读不到阶段。 */
function testPaths() {
  const dir = join(tmpdir(), `dcu-route-test-${Math.random().toString(36).slice(2)}`)
  createdTestDirs.add(dir)
  return { logPath: join(dir, 'restart.log'), statePath: join(dir, 'state.json') }
}

describe('restart: 平台识别', () => {
  test('Windows 打包后的 exe 可以重启，node.exe 不行', () => {
    const app = detectApp({ platform: 'win32', execPath: 'C:\\Tools\\DeepSeek Harness\\DeepSeek Harness.exe', env: {} })
    assert.equal(app.kind, 'win')
    assert.equal(app.canRestart, true)
    assert.equal(app.imageName, 'DeepSeek Harness.exe')

    const cli = detectApp({ platform: 'win32', execPath: 'C:\\Program Files\\nodejs\\node.exe', env: {} })
    assert.equal(cli.kind, 'node')
    assert.equal(cli.canRestart, false)
  })

  test('macOS 从 .app 路径反推应用位置', () => {
    const app = detectApp({
      platform: 'darwin',
      execPath: '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
      env: {},
    })
    assert.equal(app.kind, 'mac')
    assert.equal(app.appPath, '/Applications/DeepSeek Harness.app')
    assert.equal(app.canRestart, true)
  })

  test('Linux 优先用 AppImage 路径，纯 node 视为不可重启', () => {
    const appImage = detectApp({
      platform: 'linux',
      execPath: '/tmp/.mount_x/dsh',
      env: { APPIMAGE: '/home/u/dsh.AppImage' },
    })
    assert.equal(appImage.kind, 'linux')
    assert.equal(appImage.appPath, '/home/u/dsh.AppImage')

    const cli = detectApp({ platform: 'linux', execPath: '/usr/bin/node', env: {} })
    assert.equal(cli.kind, 'node')
    assert.equal(cli.canRestart, false)
  })
})

describe('restart: 计划与助手脚本', () => {
  const paths = testPaths()

  test('macOS 的进程匹配只认这个 .app，避免误伤别的应用', () => {
    const app = detectApp({
      platform: 'darwin',
      execPath: '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
      env: {},
    })
    const plan = buildPlan(app, paths)
    assert.equal(plan.match, '/Applications/DeepSeek Harness.app/Contents/')
    assert.equal(plan.appId, 'com.deepseek.dsh')

    const withIds = buildPlan(app, { ...paths, mainPid: 4242, bootId: 'boot-1' })
    assert.equal(withIds.mainPid, 4242, 'Windows 要靠 mainPid 结束主进程')
    assert.equal(withIds.bootId, 'boot-1', '状态文件要能被按启动轮次过滤')
  })

  test('助手脚本按平台退出：Windows 结束主进程，macOS/Linux 优雅退出', () => {
    // 安装版宿主的 window.on('close') 是无条件 preventDefault + 隐藏到托盘，
    // 所以 Windows 只能结束 Electron 主进程；WM_CLOSE 永远退不了应用。
    const win = helperSource(buildPlan(detectApp({ platform: 'win32', execPath: 'C:\\a\\DeepSeek Harness.exe', env: {} }), paths))
    assert.match(win, /taskkill/, 'Windows 必须结束主进程')
    assert.match(win, /'\/PID'/, '必须按 PID 结束，不能按映像名（会连坐助手自己）')
    assert.doesNotMatch(win, /'\/T'/, '不能带 /T：会连坐刚起的助手进程')
    assert.doesNotMatch(win, /CloseMainWindow\(/, 'WM_CLOSE 只会把窗口收进托盘，必须不再调用')

    const mac = helperSource(buildPlan(detectApp({ platform: 'darwin', execPath: '/A/DeepSeek Harness.app/Contents/MacOS/x', env: {} }), paths))
    assert.match(mac, /osascript/, 'macOS 必须走 AppleScript quit')

    const linux = helperSource(buildPlan(detectApp({ platform: 'linux', execPath: '/opt/dsh', env: {} }), paths))
    assert.match(linux, /SIGTERM/, 'Linux 必须发 SIGTERM')
  })

  test('生成的助手脚本语法合法（模板拼错会让重启静默失败）', () => {
    const cases = [
      detectApp({ platform: 'win32', execPath: 'C:\\a\\DeepSeek Harness.exe', env: {} }),
      detectApp({ platform: 'darwin', execPath: '/A/DeepSeek Harness.app/Contents/MacOS/x', env: {} }),
      detectApp({ platform: 'linux', execPath: '/opt/dsh', env: {} }),
    ]
    for (const app of cases) {
      const source = helperSource(buildPlan(app, paths))
      assert.doesNotThrow(() => new Function(source), `${app.platform} 助手脚本必须能通过语法解析`)
      assert.match(source, /indexOf\('ELECTRON_'\)/, '必须摘掉 ELECTRON_* 环境变量，否则新实例只有进程没有窗口')
      assert.match(source, /pid !== SELF/, '扫描进程时必须排除助手自己，否则永远等不到「已退出」')
      assert.match(source, /cancelled/, '应用没退出时必须报告 cancelled 而不是补刀')
    }
  })
})

describe('restart: 路由鉴权', () => {
  test('只认严格环回 Host 头', () => {
    assert.equal(hostIsLoopback('127.0.0.1:4584'), true)
    assert.equal(hostIsLoopback('localhost:4584'), true)
    assert.equal(hostIsLoopback('[::1]:4584'), true)
    assert.equal(hostIsLoopback('127.0.0.1'), true)
    assert.equal(hostIsLoopback('10.0.0.5:4584'), false)
    assert.equal(hostIsLoopback('127.0.0.1:80@evil.com'), false)
    assert.equal(hostIsLoopback('[::1]evil.com:80'), false)
    assert.equal(hostIsLoopback('localhost:abc'), false)
    assert.equal(hostIsLoopback('localhost:99999'), false)
    assert.equal(hostIsLoopback('localhost/path'), false)
    assert.equal(hostIsLoopback(undefined), false)
  })

  test('令牌必须是等长常数时间比较', () => {
    assert.equal(tokenMatches('abcdef', 'abcdef'), true)
    assert.equal(tokenMatches('abcdef', 'abcde'), false)
    assert.equal(tokenMatches('abcdef', ''), false)
    assert.equal(tokenMatches('abcdef', undefined), false)
  })

  test('非环回请求一律 403', async () => {
    const handler = createDesktopMenuHandler({ isDisabled: () => false, paths: testPaths() })
    const response = fakeResponse()
    await handler(request({ headers: { host: 'evil.example:80' } }), response)
    assert.equal(response.status, 403)
  })

  test('无 action 时保持旧契约 { enabled }，仅允许 GET/HEAD 且 HEAD 无响应体', async () => {
    const handler = createDesktopMenuHandler({ isDisabled: () => true, paths: testPaths() })
    const getRes = fakeResponse()
    await handler(request(), getRes)
    assert.equal(getRes.status, 200)
    assert.deepEqual(JSON.parse(String(getRes.body)), { enabled: false })

    const headRes = fakeResponse()
    await handler(request({ method: 'HEAD' }), headRes)
    assert.equal(headRes.status, 200)
    assert.equal(headRes.body, undefined, 'HEAD 响应不得携带正文')

    const postRes = fakeResponse()
    await handler(request({ method: 'POST' }), postRes)
    assert.equal(postRes.status, 405)
  })

  test('子路径请求返回 404，不通过 prefix 匹配穿透', async () => {
    const handler = createDesktopMenuHandler({ isDisabled: () => false, authenticate: allowAuth, paths: testPaths() })
    const response = fakeResponse()
    await handler(request({ url: '/api/michengai/dsh-codex-ui/desktop-menu/sub/path?action=status' }), response)
    assert.equal(response.status, 404)
  })

  test('HEAD ?action=status 不返回响应体', async () => {
    const handler = createDesktopMenuHandler({
      isDisabled: () => false,
      authenticate: allowAuth,
      token: 'T0KEN',
      platform: 'win32',
      execPath: 'C:\\Tools\\DeepSeek Harness.exe',
      paths: testPaths(),
    })
    const response = fakeResponse()
    await handler(request({ method: 'HEAD', url: '/api/michengai/dsh-codex-ui/desktop-menu?action=status' }), response)
    assert.equal(response.status, 200)
    assert.equal(response.body, undefined, 'HEAD ?action=status 不得携带正文')
  })

  test('status 返回能力与令牌，且不泄露 appPath', async () => {
    const handler = createDesktopMenuHandler({
      isDisabled: () => false,
      authenticate: allowAuth,
      token: 'T0KEN',
      platform: 'win32',
      execPath: 'C:\\Tools\\DeepSeek Harness.exe',
      paths: testPaths(),
    })
    const response = fakeResponse()
    await handler(request({ url: '/api/michengai/dsh-codex-ui/desktop-menu?action=status' }), response)
    const payload = JSON.parse(String(response.body))
    assert.equal(response.status, 200)
    assert.equal(payload.canRestart, true)
    assert.equal(payload.token, 'T0KEN')
    assert.equal(payload.kind, 'win')
    assert.equal('appPath' in payload, false, 'status 不得向客户端泄露本地 appPath')
  })

  test('未提供 authenticate 时对 status/restart 默认 fail-closed 返回 503', async () => {
    let spawned = 0
    const handler = createDesktopMenuHandler({
      isDisabled: () => false,
      token: 'T0KEN',
      platform: 'win32',
      execPath: 'C:\\Tools\\DeepSeek Harness.exe',
      paths: testPaths(),
      spawn: () => { spawned += 1; return { ok: true } },
    })

    const status = fakeResponse()
    await handler(request({ url: '/api/michengai/dsh-codex-ui/desktop-menu?action=status' }), status)
    assert.equal(status.status, 503)
    assert.equal(JSON.parse(String(status.body)).token, undefined)

    const restart = fakeResponse()
    await handler(request({
      method: 'POST',
      url: '/api/michengai/dsh-codex-ui/desktop-menu?action=restart',
      headers: { host: '127.0.0.1:4584', [CODEX_UI_RESTART_HEADER]: 'T0KEN' },
    }), restart)
    assert.equal(restart.status, 503)
    assert.equal(spawned, 0)
  })

  test('authenticate 拒绝时拦截 status/restart 并透传 peer', async () => {
    let spawned = 0
    const seenPeers: unknown[] = []
    const handler = createDesktopMenuHandler({
      isDisabled: () => false,
      authenticate: (_req, res, peer) => {
        seenPeers.push(peer)
        if (peer) return true
        res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'unauthorized' }))
        return false
      },
      token: 'T0KEN',
      platform: 'win32',
      execPath: 'C:\\Tools\\DeepSeek Harness.exe',
      paths: testPaths(),
      spawn: () => { spawned += 1; return { ok: true } },
    })

    const status = fakeResponse()
    await handler(request({ url: '/api/michengai/dsh-codex-ui/desktop-menu?action=status' }), status)
    assert.equal(status.status, 401)
    assert.equal(JSON.parse(String(status.body)).token, undefined)

    const restart = fakeResponse()
    await handler(request({
      method: 'POST',
      url: '/api/michengai/dsh-codex-ui/desktop-menu?action=restart',
      headers: { host: '127.0.0.1:4584', [CODEX_UI_RESTART_HEADER]: 'T0KEN' },
    }), restart)
    assert.equal(restart.status, 401)
    assert.equal(spawned, 0)

    const peer = { principal: { kind: 'owner' } }
    const admittedStatus = fakeResponse()
    await handler(request({ url: '/api/michengai/dsh-codex-ui/desktop-menu?action=status' }), admittedStatus, peer)
    assert.equal(admittedStatus.status, 200)
    assert.equal(seenPeers.at(-1), peer)
  })

  test('不带令牌或令牌错误的 restart 被拒绝，且不会真的排程', async () => {
    let spawned = 0
    const handler = createDesktopMenuHandler({
      isDisabled: () => false,
      authenticate: allowAuth,
      token: 'T0KEN',
      platform: 'win32',
      execPath: 'C:\\Tools\\DeepSeek Harness.exe',
      paths: testPaths(),
      spawn: () => { spawned += 1; return { ok: true } },
    })

    const noToken = fakeResponse()
    await handler(request({ method: 'POST', url: '/api/michengai/dsh-codex-ui/desktop-menu?action=restart' }), noToken)
    assert.equal(noToken.status, 403)

    const wrong = fakeResponse()
    await handler(request({
      method: 'POST',
      url: '/api/michengai/dsh-codex-ui/desktop-menu?action=restart',
      headers: { host: '127.0.0.1:4584', [CODEX_UI_RESTART_HEADER]: 'nope' },
    }), wrong)
    assert.equal(wrong.status, 403)
    assert.equal(spawned, 0)
  })

  test('排程前会把状态/日志目录建出来（否则 ENOENT 被静默吞掉）', async () => {
    const paths = testPaths()
    createDesktopMenuHandler({
      isDisabled: () => false,
      authenticate: allowAuth,
      token: 'T0KEN',
      platform: 'win32',
      execPath: 'C:\\Tools\\DeepSeek Harness.exe',
      paths,
      spawn: () => ({ ok: true }),
    })
    assert.equal(existsSync(paths.statePath), false)
    assert.notEqual(existsSync(paths.statePath.replace(/state\.json$/, '')), false,
      '状态目录必须存在')
  })

  test('上次运行留下的状态不会再被当成这次的结果', async () => {
    const { writeFileSync } = await import('node:fs')
    const paths = testPaths()
    const handler = createDesktopMenuHandler({
      isDisabled: () => false,
      authenticate: allowAuth,
      token: 'T0KEN',
      platform: 'win32',
      execPath: 'C:\\Tools\\DeepSeek Harness.exe',
      paths,
    })
    // 伪造一份「别的启动轮次」写的 relaunched
    writeFileSync(paths.statePath, JSON.stringify({ phase: 'relaunched', bootId: 'some-old-boot' }), 'utf8')
    const response = fakeResponse()
    await handler(request({ url: '/api/michengai/dsh-codex-ui/desktop-menu?action=status' }), response)
    assert.equal(JSON.parse(String(response.body)).phase, undefined, '陈旧状态必须被丢弃')
  })

  test('合法请求只排程一次，重复请求返回 busy；成功后令牌立即轮换失效', async () => {
    let spawned = 0
    let clock = 1_000_000
    const handler = createDesktopMenuHandler({
      isDisabled: () => false,
      authenticate: allowAuth,
      token: 'T0KEN',
      platform: 'win32',
      execPath: 'C:\\Tools\\DeepSeek Harness.exe',
      paths: testPaths(),
      now: () => clock,
      spawn: () => { spawned += 1; return { ok: true } },
    })
    const headers = { host: '127.0.0.1:4584', [CODEX_UI_RESTART_HEADER]: 'T0KEN' }
    const url = '/api/michengai/dsh-codex-ui/desktop-menu?action=restart'

    const first = fakeResponse()
    await handler(request({ method: 'POST', url, headers }), first)
    assert.equal(first.status, 200)
    assert.equal(spawned, 1)

    // 成功后立即用旧令牌请求，无论是否超过冷却期，都应因令牌失效返回 403
    const statusAfter = fakeResponse()
    await handler(request({ url: '/api/michengai/dsh-codex-ui/desktop-menu?action=status' }), statusAfter)
    const nextToken = JSON.parse(String(statusAfter.body)).token as string
    assert.ok(typeof nextToken === 'string' && nextToken !== '' && nextToken !== 'T0KEN', '成功排程后必须轮换重启令牌')

    // 冷却窗口内带新令牌请求仍返回 busy（精确测试 119_999ms 与 120_000ms 边界）
    clock += 119_999
    const stillBusy = fakeResponse()
    await handler(request({
      method: 'POST',
      url,
      headers: { host: '127.0.0.1:4584', [CODEX_UI_RESTART_HEADER]: nextToken },
    }), stillBusy)
    assert.equal(stillBusy.status, 409)
    assert.equal(JSON.parse(String(stillBusy.body)).error, 'busy')

    // 推进到恰好 120s：旧令牌仍必须被拒绝，新令牌允许再次排程
    clock += 1
    const replayOld = fakeResponse()
    await handler(request({ method: 'POST', url, headers }), replayOld)
    assert.equal(replayOld.status, 403)
    assert.equal(JSON.parse(String(replayOld.body)).error, 'bad-token')
    assert.equal(spawned, 1)

    const retryWithNew = fakeResponse()
    await handler(request({
      method: 'POST',
      url,
      headers: { host: '127.0.0.1:4584', [CODEX_UI_RESTART_HEADER]: nextToken },
    }), retryWithNew)
    assert.equal(retryWithNew.status, 200)
    assert.equal(spawned, 2)
  })

  test('spawn 同步失败不轮换令牌、复位冷却锁且不泄露底层路径原文', async () => {
    let attempts = 0
    const logged: Error[] = []
    const handler = createDesktopMenuHandler({
      isDisabled: () => false,
      authenticate: allowAuth,
      token: 'T0KEN',
      platform: 'win32',
      execPath: 'C:\\Tools\\DeepSeek Harness.exe',
      paths: testPaths(),
      onError: (err) => { logged.push(err) },
      spawn: () => {
        attempts += 1
        return attempts === 1 ? { ok: false, error: 'ENOENT C:\\secret\\path boom' } : { ok: true }
      },
    })
    const headers = { host: '127.0.0.1:4584', [CODEX_UI_RESTART_HEADER]: 'T0KEN' }
    const url = '/api/michengai/dsh-codex-ui/desktop-menu?action=restart'

    const first = fakeResponse()
    await handler(request({ method: 'POST', url, headers }), first)
    assert.equal(first.status, 500)
    const body = JSON.parse(String(first.body))
    assert.equal(body.error, 'spawn-failed')
    assert.equal('detail' in body, false, '不得把底层系统路径原文返回给客户端')
    assert.equal(logged.length, 1)

    // 同步失败不得锁定冷却期也不得轮换令牌，立即可用原令牌重试
    const second = fakeResponse()
    await handler(request({ method: 'POST', url, headers }), second)
    assert.equal(second.status, 200)
    assert.equal(attempts, 2)
  })

  test('spawn 异步 error 回调释放冷却锁并记日志', async () => {
    let onSpawnError: ((error: Error) => void) | undefined
    const logged: Error[] = []
    let attempts = 0
    const handler = createDesktopMenuHandler({
      isDisabled: () => false,
      authenticate: allowAuth,
      token: 'T0KEN',
      platform: 'win32',
      execPath: 'C:\\Tools\\DeepSeek Harness.exe',
      paths: testPaths(),
      now: () => 0,
      onError: (err) => { logged.push(err) },
      spawn: (_plan, onError) => {
        attempts += 1
        onSpawnError = onError
        return { ok: true }
      },
    })
    const url = '/api/michengai/dsh-codex-ui/desktop-menu?action=restart'
    const first = fakeResponse()
    await handler(request({ method: 'POST', url, headers: { host: '127.0.0.1:4584', [CODEX_UI_RESTART_HEADER]: 'T0KEN' } }), first)
    assert.equal(first.status, 200)

    const statusAfter = fakeResponse()
    await handler(request({ url: '/api/michengai/dsh-codex-ui/desktop-menu?action=status' }), statusAfter)
    const nextToken = JSON.parse(String(statusAfter.body)).token as string

    // now: () => 0 也不得绕过冷却锁
    const busy = fakeResponse()
    await handler(request({ method: 'POST', url, headers: { host: '127.0.0.1:4584', [CODEX_UI_RESTART_HEADER]: nextToken } }), busy)
    assert.equal(busy.status, 409)

    assert.ok(onSpawnError, '路由必须向 spawn 传递异步 error 回调')
    onSpawnError!(new Error('async spawn failed'))
    assert.equal(logged.length, 1)

    // 异步失败释放冷却锁后可立即重试
    const retry = fakeResponse()
    await handler(request({ method: 'POST', url, headers: { host: '127.0.0.1:4584', [CODEX_UI_RESTART_HEADER]: nextToken } }), retry)
    assert.equal(retry.status, 200)
    assert.equal(attempts, 2)
  })

  test('未显式传 paths 时，仅查询 status 不提前创建空临时目录', async () => {
    const captured: Array<{ statePath: string; logPath: string }> = []
    const handler = createDesktopMenuHandler({
      isDisabled: () => false,
      authenticate: allowAuth,
      token: 'T0KEN',
      platform: 'win32',
      execPath: 'C:\\Tools\\DeepSeek Harness.exe',
      spawn: (plan) => { captured.push({ statePath: plan.statePath, logPath: plan.logPath }); return { ok: true } },
    })
    const status = fakeResponse()
    await handler(request({ url: '/api/michengai/dsh-codex-ui/desktop-menu?action=status' }), status)
    assert.equal(status.status, 200)
    assert.equal(captured.length, 0)

    const restart = fakeResponse()
    await handler(request({
      method: 'POST',
      url: '/api/michengai/dsh-codex-ui/desktop-menu?action=restart',
      headers: { host: '127.0.0.1:4584', [CODEX_UI_RESTART_HEADER]: 'T0KEN' },
    }), restart)
    assert.equal(restart.status, 200)
    assert.equal(captured.length, 1)
    const createdDir = dirname(captured[0]!.statePath)
    createdTestDirs.add(createdDir)
    assert.equal(existsSync(createdDir), true, '真正排程重启时必须按需创建私有目录')
  })

  test('主进程死后会清理遗留 Host，避免新实例抢不到端口', () => {
    const local = testPaths()
    const source = helperSource(buildPlan(
      detectApp({ platform: 'win32', execPath: 'C:\\a\\DeepSeek Harness.exe', env: {} }),
      { ...local, mainPid: 111, hostPid: 222 },
    ))
    assert.match(source, /plan\.hostPid/, '助手必须知道旧 Host 的 PID')
    assert.match(source, /兜底清理|自退出/, '主进程退出后要等待自退或兜底结束孤儿 Host')
  })

  test('排程时把 mainPid/hostPid 交给助手', async () => {
    let seen: { mainPid?: number; hostPid?: number; bootId?: string } | undefined
    const handler = createDesktopMenuHandler({
      isDisabled: () => false,
      authenticate: allowAuth,
      token: 'T0KEN',
      platform: 'win32',
      execPath: 'C:\\Tools\\DeepSeek Harness.exe',
      paths: testPaths(),
      mainPid: 4321,
      hostPid: 8765,
      spawn: (plan) => { seen = plan; return { ok: true } },
    })
    const response = fakeResponse()
    await handler(request({
      method: 'POST',
      url: '/api/michengai/dsh-codex-ui/desktop-menu?action=restart',
      headers: { host: '127.0.0.1:4584', [CODEX_UI_RESTART_HEADER]: 'T0KEN' },
    }), response)
    assert.equal(response.status, 200)
    assert.equal(seen?.mainPid, 4321)
    assert.equal(seen?.hostPid, 8765)
    assert.ok(typeof seen?.bootId === 'string' && seen.bootId.length > 0, '状态文件要带上本次启动标识')
  })

  test('非桌面环境（node 运行时）报告不可重启', async () => {
    let spawned = 0
    const handler = createDesktopMenuHandler({
      isDisabled: () => false,
      authenticate: allowAuth,
      token: 'T0KEN',
      platform: 'linux',
      execPath: '/usr/bin/node',
      paths: testPaths(),
      spawn: () => { spawned += 1; return { ok: true } },
    })
    const status = fakeResponse()
    await handler(request({ url: '/api/michengai/dsh-codex-ui/desktop-menu?action=status', headers: { host: '127.0.0.1:4584' } }), status)
    const payload = JSON.parse(String(status.body))
    assert.equal(payload.canRestart, false)
    assert.equal(payload.reason, 'missing-app', '不可重启时回机器码，文案由客户端翻译')

    const restart = fakeResponse()
    await handler(request({
      method: 'POST',
      url: '/api/michengai/dsh-codex-ui/desktop-menu?action=restart',
      headers: { host: '127.0.0.1:4584', [CODEX_UI_RESTART_HEADER]: 'T0KEN' },
    }), restart)
    assert.equal(restart.status, 409)
    assert.equal(spawned, 0)
  })
})

describe('restart: 临时目录隔离与权限加固', () => {
  test('defaultPaths 创建独立私有目录而非固定共享路径', () => {
    const first = defaultPaths()
    const second = defaultPaths()
    const firstDir = dirname(first.statePath)
    const secondDir = dirname(second.statePath)
    createdTestDirs.add(firstDir)
    createdTestDirs.add(secondDir)

    assert.notEqual(firstDir, secondDir, '每次调用应创建独立的临时目录')
    assert.notEqual(basename(firstDir), 'dsh-codex-ui-restart', '不得使用固定可预测目录名')
    assert.equal(existsSync(firstDir), true)
    if (process.platform !== 'win32') {
      assert.equal(statSync(firstDir).mode & 0o777, 0o700, 'POSIX 下私有目录权限应为 0700')
    }
  })

  test('spawnHelper 在私有子目录写入助手脚本，使用 tmpdir 为 cwd，并处理同步/异步失败清理', async () => {
    const paths = testPaths()
    const plan = buildPlan(detectApp({ platform: 'win32', execPath: 'C:\\Tools\\DeepSeek Harness.exe', env: {} }), paths)
    let capturedPath = ''
    let capturedCwd = ''
    const result = spawnHelper(plan, ((_cmd: string, args: string[], options: { cwd?: string }) => {
      capturedPath = args[0] ?? ''
      capturedCwd = options?.cwd ?? ''
      return { once: () => {}, unref: () => {} }
    }) as never)
    assert.equal(result.ok, true)
    assert.ok(result.scriptPath)
    const helperDir = dirname(result.scriptPath!)
    createdTestDirs.add(helperDir)

    assert.notEqual(helperDir, tmpdir(), '助手脚本必须放在独立私有子目录，不得直接写在 tmpdir 根目录')
    assert.equal(capturedCwd, tmpdir(), 'Windows 下 cwd 不能指向 helperDir 自身，否则 finally rmdirSync 必败')
    assert.equal(capturedPath, result.scriptPath)
    const source = readFileSync(result.scriptPath!, 'utf8')
    assert.match(source, /appendFileSync\([^\n]*mode:\s*0o600/, 'log() 的 appendFileSync 必须显式指定 0600 权限')
    assert.match(source, /writeFileSync\([\s\S]*?mode:\s*0o600/, 'writeState() 的 writeFileSync 必须显式指定 0600 权限')
    assert.match(source, /rmdirSync/, '助手退出时应清理私有子目录')
    if (process.platform !== 'win32') {
      assert.equal(statSync(helperDir).mode & 0o777, 0o700)
      assert.equal(statSync(result.scriptPath!).mode & 0o777, 0o600)
    }

    // 同步抛错清理
    let failedDir = ''
    const failed = spawnHelper(plan, ((_cmd: string, args: string[]) => {
      failedDir = dirname(args[0] ?? '')
      throw new Error('spawn boom')
    }) as never)
    assert.equal(failed.ok, false)
    assert.ok(failedDir !== '')
    assert.equal(existsSync(failedDir), false, 'spawn 同步失败时必须清理新建的私有临时目录')

    // 异步 error 事件清理与回调
    const fakeChild = Object.assign(new EventEmitter(), { unref: () => {} })
    let asyncDir = ''
    let notified: Error | undefined
    const asyncOutcome = spawnHelper(
      plan,
      ((_cmd: string, args: string[]) => {
        asyncDir = dirname(args[0] ?? '')
        return fakeChild
      }) as never,
      (err) => { notified = err },
    )
    assert.equal(asyncOutcome.ok, true)
    assert.equal(existsSync(asyncDir), true)
    fakeChild.emit('error', new Error('async boom'))
    assert.equal(existsSync(asyncDir), false, 'spawn 异步 error 必须清理新建的私有临时目录')
    assert.equal(notified?.message, 'async boom', 'spawn 异步 error 必须通知回调')
  })

  test('真实执行 helper.cjs 退出后，脚本与私有子目录在 Windows/POSIX 下均被清理干净', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dcu-helper-e2e-'))
    const stateDir = mkdtempSync(join(tmpdir(), 'dcu-state-e2e-'))
    createdTestDirs.add(dir)
    createdTestDirs.add(stateDir)
    const scriptPath = join(dir, 'helper.cjs')
    const plan = buildPlan(
      detectApp({ platform: 'win32', execPath: 'C:\\Tools\\DeepSeek Harness.exe', env: {} }),
      {
        logPath: join(stateDir, 'restart.log'),
        statePath: join(stateDir, 'state.json'),
        mainPid: 0,
        hostPid: 0,
        bootId: 'e2e-boot',
        quitTimeoutMs: 1,
        openDelayMs: 0,
      },
    )
    // 通过 pre-stub 拦截 process.kill(0, 0) 避免触及真实进程组，其余路径完全真实执行。
    const stubbed = `process.kill = () => true;\n${helperSource(plan)}`
    writeFileSync(scriptPath, stubbed, { encoding: 'utf8', flag: 'wx', mode: 0o600 })

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const child = realSpawn(process.execPath, [scriptPath], {
        cwd: tmpdir(),
        stdio: 'ignore',
        windowsHide: true,
      })
      child.once('error', reject)
      child.once('exit', code => resolve(code))
    })
    assert.equal(exitCode, 0)
    assert.equal(existsSync(scriptPath), false, 'helper.cjs 退出后必须自删')
    assert.equal(existsSync(dir), false, 'helper.cjs 退出后私有子目录必须一并删除（不得被 cwd 占住）')
    const state = JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8')) as { phase?: string; bootId?: string }
    assert.equal(state.phase, 'cancelled')
    assert.equal(state.bootId, 'e2e-boot')
  })
})

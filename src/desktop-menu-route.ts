/**
 * 桌面端窗口菜单的 Host 路由。
 *
 * 三条通道，同一个端点：
 *   GET  ?action=status   → 状态文档（含一次性重启令牌与当前重启阶段）
 *   POST ?action=restart  → 请求重启（必须带 status 文档里的令牌）
 *   GET  （无 action）     → 兼容旧调用方，仅返回 { enabled }
 *
 * 安全：
 *   1. 只接受环回调用（Host 头必须是本机）；
 *   2. ?action=status 与 ?action=restart 必须通过宿主认证（默认 fail-closed 返回 503）；
 *   3. ?action=restart 必须带 status 文档里的一次性令牌，成功排程后立即轮换失效。
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { CODEX_UI_API_ENDPOINTS, CODEX_UI_RESTART_HEADER } from './business-api.ts'
import { detectApp, buildPlan, defaultPaths, spawnHelper, type RestartKind } from './restart.ts'

/** 路由依赖；全部可注入，便于单测绕开真实进程。 */
export interface DesktopMenuRouteDeps {
  /** 子插件在 profile 里是否被显式停用。 */
  readonly isDisabled: () => boolean
  /** 宿主请求认证函数（未提供时对 status/restart 默认 fail-closed 返回 503）。 */
  readonly authenticate?: (request: RouteRequest, response: RouteResponse, peer?: unknown) => boolean
  /** 覆盖初始令牌（测试用）；缺省每次 Host 启动随机生成，成功重启排程后自动轮换。 */
  readonly token?: string
  /** 当前时间戳函数（测试用）。 */
  readonly now?: () => number
  readonly platform?: string
  readonly execPath?: string
  readonly env?: Record<string, string | undefined>
  readonly paths?: { logPath: string; statePath: string }
  /** Host 的父进程（Electron 主进程）PID；Windows 上被结束的就是它。 */
  readonly mainPid?: number
  /** Host 自身 PID（主进程死后可能变孤儿，需要清理）。 */
  readonly hostPid?: number
  readonly spawn?: (plan: ReturnType<typeof buildPlan>, onError?: (error: Error) => void) => { ok: boolean; error?: string }
  /** 记录重启错误（同步/异步 spawn 失败），避免将底层路径原文直接返回给客户端。 */
  readonly onError?: (error: Error) => void
}

/** 请求/响应的最小形状，避免把 node:http 的具体类型绑到测试里。 */
export interface RouteRequest {
  readonly method?: string
  readonly url?: string
  readonly headers: Record<string, string | string[] | undefined>
}
export interface RouteResponse {
  writeHead: (status: number, headers?: Record<string, string>) => unknown
  end: (body?: string) => unknown
}

/** 读到的一次重启阶段（由助手写、界面轮询）。 */
interface HelperState {
  phase?: string
  detail?: string
  at?: number
  bootId?: string
}

function headerValue(headers: RouteRequest['headers'], key: string): string | undefined {
  const value = headers[key]
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return undefined
}

/** `Host` 头是否严格指向本机裸 authority（拒绝 userinfo、路径、非法端口等畸形值）。 */
export function hostIsLoopback(host: string | undefined): boolean {
  if (typeof host !== 'string' || host === '') return false
  const value = host.trim().toLowerCase()
  if (value === '' || /[\s@/?#\\]/.test(value)) return false
  let parsed: URL
  try {
    parsed = new URL(`http://${value}`)
  } catch {
    return false
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    return false
  }
  const hostname = parsed.hostname
  if (hostname !== '127.0.0.1' && hostname !== 'localhost' && hostname !== '[::1]') {
    return false
  }
  // 校验显式端口段（若存在），拒绝 `:abc`、`:`、前导零或越界端口。
  const afterHost = value.startsWith('[') ? value.slice(value.indexOf(']') + 1) : value.slice(hostname.length)
  if (afterHost !== '') {
    const portMatch = /^:(\d+)$/.exec(afterHost)
    if (portMatch === null) return false
    const port = Number(portMatch[1])
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false
  }
  return true
}

/** 常数时间比较两个令牌。 */
export function tokenMatches(expected: string, provided: string | undefined): boolean {
  if (typeof provided !== 'string' || provided === '') return false
  const a = Buffer.from(expected)
  const b = Buffer.from(provided)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function sendJson(response: RouteResponse, status: number, payload: unknown, headOnly = false): void {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(body)),
    'cache-control': 'no-store',
  })
  response.end(headOnly ? undefined : body)
}

/**
 * 创建路由处理器。
 * @param deps - 子插件状态、平台信息与可注入的副作用。
 */
export function createDesktopMenuHandler(
  deps: DesktopMenuRouteDeps,
): (request: RouteRequest, response: RouteResponse, peer?: unknown) => Promise<void> {
  let token = deps.token ?? randomBytes(16).toString('hex')
  const now = deps.now ?? Date.now
  /** 本次 Host 启动的标识：只认自己这一轮写出的状态，丢掉上次运行留下的结果。 */
  const bootId = randomBytes(8).toString('hex')
  // 显式注入 paths 时保持启动即建目录；未注入时延迟到真正排程重启，避免每次启动留下空临时目录。
  let paths = deps.paths
  const spawnPlan: NonNullable<DesktopMenuRouteDeps['spawn']> = deps.spawn ?? ((plan, onError) => spawnHelper(plan, undefined, onError))
  /** 已排程的重启时间戳；null 表示空闲（避免 0 哨兵在测试时钟为 0 时失效）。 */
  let scheduledAt: number | null = null
  const scheduleTimeoutMs = 120_000

  const ensurePathDirs = (targetPaths: { logPath: string; statePath: string }): void => {
    try {
      mkdirSync(dirname(targetPaths.statePath), { recursive: true, mode: 0o700 })
      mkdirSync(dirname(targetPaths.logPath), { recursive: true, mode: 0o700 })
    } catch { /* 目录不可写时下面的写入会静默失败，界面退化为超时提示 */ }
  }

  // 状态与日志要写进这个目录；不先建好，助手里的 try{}catch{} 会把 ENOENT 吞掉，
  // 界面永远读不到 cancelled / launch-failed 这些结局。
  if (paths !== undefined) {
    ensurePathDirs(paths)
  }

  const getOrCreatePaths = (): { logPath: string; statePath: string } => {
    if (paths === undefined) {
      paths = defaultPaths()
    }
    ensurePathDirs(paths)
    return paths
  }

  const target = () => detectApp({ platform: deps.platform, execPath: deps.execPath, env: deps.env })

  const readState = (): HelperState => {
    if (paths === undefined) return {}
    try {
      const state = JSON.parse(readFileSync(paths.statePath, 'utf8')) as HelperState
      // 必须严格匹配本次启动生成的 bootId：缺少 bootId 或属于其他轮次的旧状态一律丢弃，
      // 避免界面把上一轮的 relaunched 误报成这次的结果。
      if (state.bootId !== bootId) return {}
      return state
    } catch {
      return {}
    }
  }

  const statusView = () => {
    const app = target()
    const state = readState()
    return {
      enabled: !deps.isDisabled(),
      canRestart: app.canRestart,
      reason: app.canRestart ? undefined : unsupportedReason(app.platform, app.kind),
      platform: app.platform,
      kind: app.kind as RestartKind,
      token,
      phase: state.phase,
      detail: state.detail,
    }
  }

  const authorize = (request: RouteRequest, response: RouteResponse, peer?: unknown): boolean => {
    if (typeof deps.authenticate !== 'function') {
      sendJson(response, 503, { ok: false, error: 'auth-unavailable' })
      return false
    }
    return deps.authenticate(request, response, peer)
  }

  return async (request, response, peer?: unknown) => {
    const rawUrl = typeof request.url === 'string' ? request.url : '/'
    let url: URL
    try {
      url = new URL(rawUrl, 'http://dsh.internal')
    } catch {
      sendJson(response, 400, { ok: false, error: 'bad-url' })
      return
    }

    if (!hostIsLoopback(headerValue(request.headers, 'host'))) {
      sendJson(response, 403, { ok: false, error: 'forbidden' })
      return
    }

    if (url.pathname !== CODEX_UI_API_ENDPOINTS.desktopMenu) {
      sendJson(response, 404, { ok: false, error: 'not-found' })
      return
    }

    const action = url.searchParams.get('action')

    if (action === null) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        sendJson(response, 405, { ok: false, error: 'method' })
        return
      }
      // 兼容旧调用方：只回答子插件是否启用。
      sendJson(response, 200, { enabled: !deps.isDisabled() }, request.method === 'HEAD')
      return
    }

    if (action === 'status') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        sendJson(response, 405, { ok: false, error: 'method' })
        return
      }
      if (!authorize(request, response, peer)) return
      sendJson(response, 200, statusView(), request.method === 'HEAD')
      return
    }

    if (action === 'restart') {
      if (request.method !== 'POST') {
        sendJson(response, 405, { ok: false, error: 'method' })
        return
      }
      if (!authorize(request, response, peer)) return
      if (!tokenMatches(token, headerValue(request.headers, CODEX_UI_RESTART_HEADER))) {
        sendJson(response, 403, { ok: false, error: 'bad-token' })
        return
      }
      const app = target()
      if (!app.canRestart) {
        sendJson(response, 409, {
          ok: false,
          error: 'unsupported',
          reason: unsupportedReason(app.platform, app.kind),
        })
        return
      }
      const currentTime = now()
      if (scheduledAt !== null && currentTime - scheduledAt < scheduleTimeoutMs) {
        sendJson(response, 409, { ok: false, error: 'busy' })
        return
      }
      const attemptAt = currentTime
      scheduledAt = attemptAt
      const activePaths = getOrCreatePaths()
      const outcome = spawnPlan(buildPlan(app, {
        ...activePaths,
        mainPid: deps.mainPid ?? process.ppid,
        hostPid: deps.hostPid ?? process.pid,
        bootId,
      }), (error) => {
        if (scheduledAt === attemptAt) scheduledAt = null
        deps.onError?.(error)
      })
      if (!outcome.ok) {
        scheduledAt = null
        deps.onError?.(new Error(outcome.error ?? 'spawn-failed'))
        sendJson(response, 500, { ok: false, error: 'spawn-failed' })
        return
      }
      // 成功排程后立即轮换令牌，确保旧令牌无法在冷却期结束后被重放。
      token = randomBytes(16).toString('hex')
      sendJson(response, 200, { ok: true, phase: 'starting' })
      return
    }

    sendJson(response, 404, { ok: false, error: 'not-found' })
  }
}

/**
 * 不可重启的原因代码。
 * 只回机器码，文案由客户端按当前语言翻——Host 不知道用户界面是哪种语言。
 */
export type UnsupportedReason = 'desktop-only' | 'missing-app'

/** @returns 不能重启时的原因代码；能重启时为 undefined。 */
export function unsupportedReason(platform: string, kind: RestartKind): UnsupportedReason | undefined {
  if (kind !== 'node') return undefined
  if (platform === 'win32' || platform === 'darwin' || platform === 'linux') return 'missing-app'
  return 'desktop-only'
}

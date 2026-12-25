import { Context } from '@deepseek-ai/cordis'
import * as connectionHost from '@deepseek-ai/dsh-client-connection'
import { describe, expect, it } from 'vitest'
import * as desktopMenuPlugin from '../src/desktop-menu-plugin.ts'
import { CODEX_UI_API_ENDPOINTS, CODEX_UI_RESTART_HEADER } from '../src/business-api.ts'

type Route = {
  kind: 'exact' | 'prefix'
  path: string
  auth?: 'anonymous' | 'required' | 'deny'
  handler: (
    request: { method: string; url: string; headers: Record<string, string> },
    response: { writeHead: (status: number, headers?: Record<string, string>) => void; end: (body?: string) => void },
    peer?: unknown,
  ) => Promise<void> | void
}

describe('desktop-menu-plugin 真实 Cordis 认证接线', () => {
  it('宿主连接未就绪/就绪/注销/重载、非 owner peer 及桌面代理剥离 Origin 场景', async () => {
    const host = new Context()
    const routes = new Map<string, Route>()
    const warnings: string[] = []
    host.logger.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
    host.provide('webServer', {
      register(route: Route) {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    })

    const invoke = async (options: {
      method?: string
      url?: string
      headers?: Record<string, string>
      peer?: unknown
    } = {}) => {
      const route = routes.get(CODEX_UI_API_ENDPOINTS.desktopMenu)
      expect(route).toBeDefined()
      let status: number | undefined
      let body: string | undefined
      await route!.handler({
        method: options.method ?? 'GET',
        url: options.url ?? CODEX_UI_API_ENDPOINTS.desktopMenu,
        headers: {
          host: '127.0.0.1:3080',
          'sec-fetch-site': 'same-origin',
          ...options.headers,
        },
      }, {
        writeHead: (code) => { status = code },
        end: (chunk) => { body = chunk },
      }, options.peer)
      return { status, body, json: body ? JSON.parse(body) as Record<string, unknown> : undefined }
    }

    const mountAuth = () => {
      const peer = new connectionHost.Peer(host, { principal: { kind: 'owner' } })
      host['connection:authentication'].register({
        authenticate: (request) => {
          const headers = request.headers
          const token = headers instanceof Headers ? headers.get('x-fixture-auth') : headers?.['x-fixture-auth']
          return token === 'yes' ? peer : undefined
        },
      })
      return peer
    }

    try {
      await host.plugin(desktopMenuPlugin)
      const registered = routes.get(CODEX_UI_API_ENDPOINTS.desktopMenu)
      expect(registered?.auth).toBe('anonymous')

      // 1) 无 connection 服务：探测返回 200；status/restart 默认 fail-closed 503
      expect((await invoke()).status).toBe(200)
      expect((await invoke({ url: `${CODEX_UI_API_ENDPOINTS.desktopMenu}?action=status` })).status).toBe(503)
      expect((await invoke({
        method: 'POST',
        url: `${CODEX_UI_API_ENDPOINTS.desktopMenu}?action=restart`,
        headers: { [CODEX_UI_RESTART_HEADER]: 'any' },
      })).status).toBe(503)

      // 2) 子路径不得通过 prefix 注册穿透
      expect((await invoke({ url: `${CODEX_UI_API_ENDPOINTS.desktopMenu}/sub/path?action=status` })).status).toBe(404)

      // 3) 挂载真实 HostConnectionService
      const connection = host.plugin(connectionHost)
      await connection
      const ownerPeer = mountAuth()

      // 未登录 401；跨站 403；已登录同源 200（无 appPath）；桌面代理剥离 Origin/sec-fetch-site 后 200
      expect((await invoke({ url: `${CODEX_UI_API_ENDPOINTS.desktopMenu}?action=status` })).status).toBe(401)
      expect((await invoke({
        url: `${CODEX_UI_API_ENDPOINTS.desktopMenu}?action=status`,
        headers: { 'x-fixture-auth': 'yes', 'sec-fetch-site': 'cross-site' },
      })).status).toBe(403)
      expect((await invoke({
        url: `${CODEX_UI_API_ENDPOINTS.desktopMenu}?action=status`,
        headers: { 'x-fixture-auth': 'yes', origin: 'dsh-app://app' },
      })).status).toBe(403)

      const okStatus = await invoke({
        url: `${CODEX_UI_API_ENDPOINTS.desktopMenu}?action=status`,
        headers: { 'x-fixture-auth': 'yes' },
      })
      expect(okStatus.status).toBe(200)
      expect(typeof okStatus.json?.token).toBe('string')
      expect('appPath' in (okStatus.json ?? {})).toBe(false)

      // 模拟桌面端 main.js forwardWebRequest：删除 origin 和 sec-fetch-site，仅保留环回 host 与凭证
      const desktopProxied = await invoke({
        url: `${CODEX_UI_API_ENDPOINTS.desktopMenu}?action=status`,
        headers: { host: '127.0.0.1:3080', 'x-fixture-auth': 'yes' },
      })
      expect(desktopProxied.status).toBe(200)

      // 4) peer 旁路收紧：非 owner / 非对象 / 已中止信号必须返回 403；owner 正常放行
      for (const badPeer of [
        'truthy-string',
        123,
        {},
        { principal: { kind: 'guest' } },
        { principal: { kind: 'owner' }, signal: { aborted: true } },
      ]) {
        const res = await invoke({
          url: `${CODEX_UI_API_ENDPOINTS.desktopMenu}?action=status`,
          peer: badPeer,
        })
        expect(res.status).toBe(403)
        expect(res.json?.token).toBeUndefined()
      }
      expect((await invoke({
        url: `${CODEX_UI_API_ENDPOINTS.desktopMenu}?action=status`,
        peer: ownerPeer,
      })).status).toBe(200)

      // 5) connection 注销后回落 503，重载后恢复可用
      await connection.dispose()
      expect((await invoke({
        url: `${CODEX_UI_API_ENDPOINTS.desktopMenu}?action=status`,
        headers: { 'x-fixture-auth': 'yes' },
      })).status).toBe(503)

      const reloaded = host.plugin(connectionHost)
      await reloaded
      mountAuth()
      expect((await invoke({
        url: `${CODEX_UI_API_ENDPOINTS.desktopMenu}?action=status`,
        headers: { 'x-fixture-auth': 'yes' },
      })).status).toBe(200)
      expect((await invoke({
        url: `${CODEX_UI_API_ENDPOINTS.desktopMenu}?action=status`,
      })).status).toBe(401)
    } finally {
      await host.fiber.dispose()
    }
  })
})

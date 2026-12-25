import type { Context } from '@deepseek-ai/cordis'

export type HostRequest = {
  method?: string
  url?: string
  /** Node 原生请求头（小写键名），用于跨站请求判定。 */
  headers?: Record<string, string | string[] | undefined>
  [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array | string>
}
export type HostResponse = {
  writeHead: (status: number, headers?: Record<string, string>) => void
  end: (body?: string) => void
}

type AuthenticationStatus = 401 | 403 | 503
type AuthenticationErrorBody = (status: AuthenticationStatus, message: string) => Record<string, unknown>

export type ConnectionServiceLike = {
  requestRejection?: (request: { headers?: HostRequest['headers'] }) => 401 | 403 | undefined
  admit?: (request: { headers?: HostRequest['headers'] }) => { rejection?: 401 | 403 | 503; peer?: unknown } | undefined
}

/**
 * 解析可用于校验业务请求的连接服务。
 *
 * @internal 仅供用例直接验收宿主契约，不属于本包的公开 API。
 */
export function resolveConnectionService(ctx: Context, injectedConn?: ConnectionServiceLike): ConnectionServiceLike | undefined {
  // 新宿主的 admit 经代理访问关联认证服务，必须保留具备该依赖的调用作用域。
  if (injectedConn && (typeof injectedConn.admit === 'function' || typeof injectedConn.requestRejection === 'function')) {
    return injectedConn
  }
  const connection = ctx.get?.('connection') as ConnectionServiceLike | undefined
  if (connection && (typeof connection.admit === 'function' || typeof connection.requestRejection === 'function')) {
    return connection
  }
}

/** 校验宿主已准入的 Peer 确为未中止的 owner 身份。 */
function isAdmittedOwnerPeer(peer: unknown): boolean {
  if (typeof peer !== 'object' || peer === null) return false
  const candidate = peer as { principal?: { kind?: unknown }; signal?: { aborted?: unknown } }
  if (candidate.signal?.aborted === true) return false
  return candidate.principal?.kind === 'owner'
}

/**
 * 所有业务 REST 依赖 connection >=0.1.2-rc.1 的 Host/Origin/Fetch Metadata 与登录检查。
 * 必须在读取请求体及执行副作用前调用；不得将 undefined 以外的拒绝结果当作放行。
 * 发布包信任边界由 tests/business-rest-auth.assert.ts 的真实宿主契约用例验证。
 *
 * @internal 仅供用例直接验收宿主契约，不属于本包的公开 API。
 */
export function authenticateBusinessRequest(
  ctx: Context,
  request: HostRequest,
  response: HostResponse,
  errorBody: AuthenticationErrorBody = (_status, message) => ({ error: message }),
  peer?: unknown,
  localConnection?: ConnectionServiceLike,
): boolean {
  const reject = (status: AuthenticationStatus, message: string): false => {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    response.end(JSON.stringify(errorBody(status, message)))
    return false
  }
  if (peer !== undefined) {
    if (isAdmittedOwnerPeer(peer)) return true
    return reject(403, '已拒绝不可信或跨站请求。')
  }
  try {
    const connection = resolveConnectionService(ctx, localConnection)
    if (!connection || (typeof connection.requestRejection !== 'function' && typeof connection.admit !== 'function')) {
      ctx.logger.warn('Codex UI 业务 REST 认证不可用：缺少 connection 认证接口。')
      return reject(503, '宿主认证服务暂不可用。')
    }
    let rejection: 401 | 403 | 503 | undefined
    if (typeof connection.admit === 'function') {
      const admission = connection.admit(request)
      if (admission && typeof admission === 'object') {
        if ('rejection' in admission && admission.rejection !== undefined) {
          rejection = admission.rejection
        } else if (!('peer' in admission) || !admission.peer) {
          rejection = 403
        }
      } else {
        rejection = 503
      }
    } else if (typeof connection.requestRejection === 'function') {
      rejection = connection.requestRejection(request)
    }
    if (rejection !== undefined) {
      const message = rejection === 401
        ? '请先登录 DSH。'
        : rejection === 503
          ? '宿主认证服务暂不可用。'
          : '已拒绝不可信或跨站请求。'
      return reject(rejection, message)
    }
    return true
  } catch (error) {
    const reason = error instanceof Error ? `${error.name}: ${error.message}` : typeof error
    ctx.logger.warn('Codex UI 业务 REST 认证调用失败：%s', reason)
    return reject(503, '宿主认证服务暂不可用。')
  }
}

/** 新宿主的 admit 会访问关联认证服务；仅此子作用域依赖它，旧宿主不受启动门控。 */
export function captureScopedConnection(ctx: Context): () => ConnectionServiceLike | undefined {
  let connection: ConnectionServiceLike | undefined
  ctx.inject?.(['connection', 'connection.authentication'], (authCtx) => {
    authCtx.effect(() => {
      connection = authCtx.get('connection') as ConnectionServiceLike | undefined
      return () => { connection = undefined }
    })
  })
  return () => connection
}

type HostServices = {
  webServer: { register: (route: { kind: 'exact'; path: string; auth?: 'anonymous' | 'required' | 'deny'; handler: (request: HostRequest, response: HostResponse, peer?: unknown) => Promise<void> }) => () => void }
}

function requireService<T extends object>(ctx: Context, key: string, method: keyof T): T {
  const service = ctx.get(key) as unknown
  if (service === null || typeof service !== 'object' || typeof (service as Record<string, unknown>)[method as string] !== 'function') {
    throw new Error(`michengai-codex-ui 需要宿主服务 “${key}.${String(method)}”`)
  }
  return service as T
}

/** 在唯一的宿主边界校验服务能力；宿主 API 变更时立即失败，不会静默返回 503。 */
export function hostServices(ctx: Context): HostServices {
  return {
    webServer: requireService<HostServices['webServer']>(ctx, 'webServer', 'register'),
  }
}

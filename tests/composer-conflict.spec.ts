import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToString } from 'react-dom/server'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots'
import { CODEX_UI_API_ENDPOINTS } from '../src/business-api.ts'
import { apply as applyComposer, resolvePredictionDecision } from '../src/composer-plugin.ts'
import { detectExternalPredictionPlugin } from '../src/profile-resolver.ts'
import { ComposerSettingsCard } from '../src/client/composer/ComposerSettingsCard.tsx'
import { fetchComposerStatus, observeComposerEnhancements } from '../src/client/composer/index.tsx'
import {
  getPredictionSettingsState,
  refreshPredictionSettingsSnapshot,
  setHostPredictionAllowed,
  setPredictionEnabled,
  setSubPluginEnabled,
} from '../src/client/composer/prediction-state.ts'

describe('codex-ui-composer 与 dsh-composer-predictions 冲突检测与避让', () => {
  let homeDir: string
  let profileDir: string
  const originalEnv = { ...process.env }

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'dcu-conflict-'))
    profileDir = join(homeDir, 'profiles', 'qa')
    mkdirSync(profileDir, { recursive: true })
    delete process.env.DSH_PROFILE
    delete process.env.DSH_PROFILE_DIR
  })

  afterEach(() => {
    process.env = { ...originalEnv }
    rmSync(homeDir, { recursive: true, force: true })
  })

  const makeCtx = (routes: Array<{ path: string; handler: any }>) => ({
    get: (key: string) => {
      if (key === 'profileContext') return { name: 'qa', dir: profileDir }
      if (key === 'webServer') {
        return {
          register: (route: { path: string; handler: any }) => {
            routes.push(route)
            return () => {}
          },
        }
      }
      return undefined
    },
    effect: (fn: () => unknown) => fn(),
  }) as any

  it('当 profile bundles 启用了 dsh-composer-predictions 且未被 disabled 时，检测返回冲突包名', () => {
    writeFileSync(
      join(profileDir, 'package.json'),
      JSON.stringify({ dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-composer-predictions'] } } }),
      'utf8',
    )
    const ctx = makeCtx([])
    expect(detectExternalPredictionPlugin(homeDir, ctx)).toBe('dsh-composer-predictions')
  })

  it('当 dsh-composer-predictions 在 cordis.patch.yml 中被 disabled: true 停用时，不视为冲突', () => {
    writeFileSync(
      join(profileDir, 'package.json'),
      JSON.stringify({ dsh: { profile: { bundles: ['dsh-composer-predictions'] } } }),
      'utf8',
    )
    writeFileSync(
      join(profileDir, 'cordis.patch.yml'),
      '- id: composer-predictions\n  disabled: true\n',
      'utf8',
    )
    const ctx = makeCtx([])
    expect(detectExternalPredictionPlugin(homeDir, ctx)).toBeUndefined()
  })

  it('存在冲突且未显式配 prediction: true 时，Host 跳过注册预测路由并返回 conflictWith', () => {
    writeFileSync(
      join(profileDir, 'package.json'),
      JSON.stringify({ dsh: { profile: { bundles: ['dsh-composer-predictions'] } } }),
      'utf8',
    )
    const routes: Array<{ path: string; handler: any }> = []
    const ctx = makeCtx(routes)

    expect(resolvePredictionDecision(undefined, ctx)).toEqual({
      allowed: false,
      conflictWith: 'dsh-composer-predictions',
    })

    applyComposer(ctx)
    expect(routes.map(r => r.path)).toContain(CODEX_UI_API_ENDPOINTS.composer)
    expect(routes.map(r => r.path)).toContain(CODEX_UI_API_ENDPOINTS.composerModels)
    expect(routes.map(r => r.path)).not.toContain(CODEX_UI_API_ENDPOINTS.composerPrediction)
    expect(routes.map(r => r.path)).not.toContain(CODEX_UI_API_ENDPOINTS.composerPredictionStream)

    const statusRoute = routes.find(r => r.path === CODEX_UI_API_ENDPOINTS.composer)!
    let body = ''
    statusRoute.handler({}, { writeHead: () => {}, end: (chunk: string) => { body = chunk } })
    expect(JSON.parse(body)).toEqual({
      enabled: true,
      prediction: false,
      conflictWith: 'dsh-composer-predictions',
    })
  })

  it('存在冲突但用户显式配置 prediction: true 时，仍尊重用户覆盖注册预测引擎', () => {
    writeFileSync(
      join(profileDir, 'package.json'),
      JSON.stringify({ dsh: { profile: { bundles: ['dsh-composer-predictions'] } } }),
      'utf8',
    )
    const routes: Array<{ path: string; handler: any }> = []
    const ctx = makeCtx(routes)

    expect(resolvePredictionDecision({ prediction: true }, ctx)).toEqual({
      allowed: true,
      conflictWith: undefined,
    })

    applyComposer(ctx, { prediction: true })
    expect(routes.map(r => r.path)).toContain(CODEX_UI_API_ENDPOINTS.composerPrediction)
    expect(routes.map(r => r.path)).toContain(CODEX_UI_API_ENDPOINTS.composerPredictionStream)
  })

  it('home 级与 overlay (--patch) 停用 composer-predictions 时也解除冲突', () => {
    writeFileSync(
      join(profileDir, 'package.json'),
      JSON.stringify({ dsh: { profile: { bundles: ['dsh-composer-predictions'] } } }),
      'utf8',
    )
    const overlayPatch = join(homeDir, 'cli-disable.yml')
    writeFileSync(overlayPatch, '- id: composer-predictions\n  disabled: true\n', 'utf8')

    const overlayCtx = {
      get: (key: string) =>
        key === 'profileContext'
          ? { name: 'qa', dir: profileDir, home: homeDir, overlayPaths: [overlayPatch] }
          : undefined,
    } as any
    expect(detectExternalPredictionPlugin(undefined, overlayCtx)).toBeUndefined()

    writeFileSync(join(homeDir, 'cordis.patch.yml'), '- id: composer-predictions\n  disabled: true\n', 'utf8')
    const homePatchCtx = {
      get: (key: string) =>
        key === 'profileContext'
          ? { name: 'qa', dir: profileDir, home: homeDir }
          : undefined,
    } as any
    expect(detectExternalPredictionPlugin(undefined, homePatchCtx)).toBeUndefined()
  })

  it('运行期解除或重新触发冲突时，状态端点与预测引擎路由保持双向一致', async () => {
    writeFileSync(
      join(profileDir, 'package.json'),
      JSON.stringify({ dsh: { profile: { bundles: ['dsh-composer-predictions'] } } }),
      'utf8',
    )
    const ctx = new Context()
    const handlers = new Map<string, (req: unknown, res: any) => unknown>()
    ctx.provide('profileContext', {
      name: 'qa',
      dir: profileDir,
      home: homeDir,
      patchPath: join(profileDir, 'cordis.patch.yml'),
    } as never)
    ctx.provide('webServer', {
      register: (route: { path: string; handler: any }) => {
        handlers.set(route.path, route.handler)
        return () => {
          handlers.delete(route.path)
        }
      },
    } as never)
    ctx.provide('llm', { prepareCall: vi.fn(), resolveModelInfo: vi.fn() } as never)
    ctx.provide('sessions', { get: vi.fn(() => undefined) } as never)
    ctx.provide('connection', { admit: vi.fn(() => ({ peer: { principal: { kind: 'owner' } } })) } as never)

    const readStatus = () => {
      let body = ''
      handlers.get(CODEX_UI_API_ENDPOINTS.composer)!({}, { writeHead: () => {}, end: (chunk: string) => { body = chunk } })
      return JSON.parse(body)
    }

    // 1. 启动时存在冲突 -> 不注册预测路由
    applyComposer(ctx)
    expect(readStatus()).toEqual({ enabled: true, prediction: false, conflictWith: 'dsh-composer-predictions' })
    expect(handlers.has(CODEX_UI_API_ENDPOINTS.composerPrediction)).toBe(false)
    expect(handlers.has(CODEX_UI_API_ENDPOINTS.composerPredictionStream)).toBe(false)

    // 2. 运行期停用外部插件并轮询 /composer -> 动态补齐注册预测引擎与路由
    writeFileSync(join(profileDir, 'cordis.patch.yml'), '- id: composer-predictions\n  disabled: true\n', 'utf8')
    expect(readStatus()).toEqual({ enabled: true, prediction: true })
    expect(handlers.has(CODEX_UI_API_ENDPOINTS.composerPrediction)).toBe(true)
    expect(handlers.has(CODEX_UI_API_ENDPOINTS.composerPredictionStream)).toBe(true)

    let predStatus = 0
    await handlers.get(CODEX_UI_API_ENDPOINTS.composerPrediction)!(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        [Symbol.asyncIterator]: async function* () {
          yield Buffer.from('{}')
        },
      },
      { writeHead: (status: number) => { predStatus = status }, end: () => {} },
    )
    expect(predStatus).toBe(400)

    // 3. 运行期重新启用外部插件并轮询 /composer -> 自动注销内置预测引擎路由
    writeFileSync(join(profileDir, 'cordis.patch.yml'), '- id: composer-predictions\n  disabled: false\n', 'utf8')
    expect(readStatus()).toEqual({ enabled: true, prediction: false, conflictWith: 'dsh-composer-predictions' })
    expect(handlers.has(CODEX_UI_API_ENDPOINTS.composerPrediction)).toBe(false)
    expect(handlers.has(CODEX_UI_API_ENDPOINTS.composerPredictionStream)).toBe(false)
  })

  it('状态端点在运行期动态注册预测路由抛错时隔离降级为 prediction: false，不因 500 牵连停用整卡', () => {
    writeFileSync(
      join(profileDir, 'package.json'),
      JSON.stringify({ dsh: { profile: { bundles: ['dsh-composer-predictions'] } } }),
      'utf8',
    )
    const ctx = new Context()
    const handlers = new Map<string, (req: unknown, res: any) => unknown>()
    ctx.provide('profileContext', {
      name: 'qa',
      dir: profileDir,
      home: homeDir,
      patchPath: join(profileDir, 'cordis.patch.yml'),
    } as never)
    ctx.provide('webServer', {
      register: (route: { path: string; handler: any }) => {
        if (route.path === CODEX_UI_API_ENDPOINTS.composerPredictionStream) {
          throw new Error('duplicate route')
        }
        handlers.set(route.path, route.handler)
        return () => {
          handlers.delete(route.path)
        }
      },
    } as never)

    applyComposer(ctx)
    writeFileSync(join(profileDir, 'cordis.patch.yml'), '- id: composer-predictions\n  disabled: true\n', 'utf8')

    let status = 0
    let body = ''
    expect(() => {
      handlers.get(CODEX_UI_API_ENDPOINTS.composer)!({}, {
        writeHead: (code: number) => { status = code },
        end: (chunk: string) => { body = chunk },
      })
    }).not.toThrow()
    expect(status).toBe(200)
    expect(JSON.parse(body)).toEqual({ enabled: true, prediction: false })
    // 注册失败时不遗留半截的 /composer/prediction 路由
    expect(handlers.has(CODEX_UI_API_ENDPOINTS.composerPrediction)).toBe(false)
  })
})

describe('客户端冲突避让与设置提示', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    localStorage.clear()
    refreshPredictionSettingsSnapshot()
    setPredictionEnabled(true)
    setHostPredictionAllowed(true)
    setSubPluginEnabled(true)
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.useRealTimers()
    document.getElementById('dcu-composer-enhancements-style')?.remove()
    setHostPredictionAllowed(true)
    setSubPluginEnabled(true)
  })

  it('fetchComposerStatus 能读取 conflictWith 字段', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ enabled: true, prediction: false, conflictWith: 'dsh-composer-predictions' }),
    } as Response)

    await expect(fetchComposerStatus()).resolves.toEqual({
      enabled: true,
      prediction: false,
      explicitlyDisabled: false,
      conflictWith: 'dsh-composer-predictions',
    })
  })

  it('探活回报 conflictWith 时，客户端注销 overlay 插槽并在解除冲突后恢复', async () => {
    vi.useFakeTimers()
    let overlayRegistered = false
    let overlayComponent: any = null
    let currentResponse = { enabled: true, prediction: false, conflictWith: 'dsh-composer-predictions' }
    globalThis.fetch = vi.fn().mockImplementation(async () => ({
      ok: true,
      json: async () => currentResponse,
    } as Response))

    const fakeCtx = {
      locale: { bind: () => (k: string) => k },
      get: () => undefined,
      uiWorkspace: { pickDirectory: async () => null },
      workspaces: { create: async () => undefined },
      slots: {
        inject: (_name: string, callback: () => () => void) => callback(),
        register: (meta: { name: string }, component: any) => {
          if (meta.name === 'conversation.input.overlay') {
            overlayRegistered = true
            overlayComponent = component
          }
          return () => {
            if (meta.name === 'conversation.input.overlay') {
              overlayRegistered = false
              overlayComponent = null
            }
          }
        },
      },
    } as any

    const dispose = observeComposerEnhancements(fakeCtx)
    try {
      await vi.advanceTimersByTimeAsync(20)
      expect(overlayRegistered).toBe(false)
      expect(overlayComponent).toBeNull()
      expect(getPredictionSettingsState().hostAllowed).toBe(false)
      expect(getPredictionSettingsState().conflictWith).toBe('dsh-composer-predictions')

      // 模拟用户卸载或停用 dsh-composer-predictions 后获焦重新同步
      currentResponse = { enabled: true, prediction: true } as any
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(20)
      expect(overlayRegistered).toBe(true)
      expect(overlayComponent).not.toBeNull()
      expect(getPredictionSettingsState().hostAllowed).toBe(true)
      expect(getPredictionSettingsState().conflictWith).toBeUndefined()
    } finally {
      dispose()
    }
  })

  it('真实 SlotCore 声明/注销语义下，conflictWith 注销并在解除冲突或重新声明后正确恢复 overlay', async () => {
    vi.useFakeTimers()
    const slots = new SlotCore()
    const disposers: Array<() => void> = []
    const inject = (key: string, callback: () => () => void) => {
      let active: (() => void) | undefined
      const reconcile = () => {
        active?.()
        active = slots.specDynamic(key) ? callback() : undefined
      }
      const off = slots.subscribeDeclaration(key, reconcile)
      reconcile()
      const dispose = () => {
        off()
        active?.()
      }
      disposers.push(dispose)
      return dispose
    }

    let currentResponse: any = { enabled: true, prediction: false, conflictWith: 'dsh-composer-predictions' }
    globalThis.fetch = vi.fn().mockImplementation(async () => ({
      ok: true,
      json: async () => currentResponse,
    } as Response))

    const realSlotsCtx = {
      locale: { bind: () => (k: string) => k },
      get: () => undefined,
      uiWorkspace: { pickDirectory: async () => null },
      workspaces: { create: async () => undefined },
      slots: new Proxy(slots, {
        get: (target, key) =>
          key === 'inject'
            ? inject
            : typeof Reflect.get(target, key) === 'function'
              ? Reflect.get(target, key).bind(target)
              : Reflect.get(target, key),
      }),
    } as any

    const removeRoot1 = slots.register(
      {
        name: 'root',
        children: {
          'conversation.input.overlay': { kind: 'list', scope: 'session' },
        },
      } as any,
      () => null,
    )

    const dispose = observeComposerEnhancements(realSlotsCtx)
    try {
      await vi.advanceTimersByTimeAsync(20)
      expect(slots.entries('conversation.input.overlay' as any).map(e => e.options.id)).not.toContain(
        'codex-ui-composer-prediction',
      )

      // 冲突解除后获焦恢复 -> 通过真实 SlotCore 挂回 conversation.input.overlay
      currentResponse = { enabled: true, prediction: true }
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(20)
      expect(slots.entries('conversation.input.overlay' as any).map(e => e.options.id)).toContain(
        'codex-ui-composer-prediction',
      )

      // 模拟宿主会话容器重建声明：SlotCore 撤销后再重新声明，注入应继续自动对齐
      removeRoot1()
      expect(slots.entries('conversation.input.overlay' as any)).toHaveLength(0)

      const removeRoot2 = slots.register(
        {
          name: 'root',
          children: {
            'conversation.input.overlay': { kind: 'list', scope: 'session' },
          },
        } as any,
        () => null,
      )
      expect(slots.entries('conversation.input.overlay' as any).map(e => e.options.id)).toContain(
        'codex-ui-composer-prediction',
      )

      // 再次进入冲突 -> 从真实 SlotCore 卸载
      currentResponse = { enabled: true, prediction: false, conflictWith: 'dsh-composer-predictions' }
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(20)
      expect(slots.entries('conversation.input.overlay' as any).map(e => e.options.id)).not.toContain(
        'codex-ui-composer-prediction',
      )

      removeRoot2()
    } finally {
      dispose()
      disposers.reverse().forEach(off => off())
    }
  })

  it('ComposerSettingsCard 在 conflictWith 存在时渲染冲突避让说明并置灰开关', () => {
    setHostPredictionAllowed(false, 'dsh-composer-predictions')
    const t = (key: string) => (key === 'composer.predictionConflict' ? 'conflict:{plugin}' : key)
    const html = renderToString(React.createElement(ComposerSettingsCard, { t }))
    expect(html).toContain('conflict:dsh-composer-predictions')
    expect(html).not.toContain('composer.predictionLocked')
    expect(html).toContain('disabled')
  })

  it('发包清单与文档均包含 dsh-composer-predictions 的完整 MIT 许可声明与共存说明', () => {
    const rootDir = process.cwd()
    const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as { files?: string[] }
    expect(pkg.files).toContain('THIRD-PARTY-NOTICES.md')

    const notice = readFileSync(join(rootDir, 'THIRD-PARTY-NOTICES.md'), 'utf8')
    expect(notice).toContain('MIT License')
    expect(notice).toContain('Copyright (c) 2026 dsh-composer-predictions contributors')
    expect(notice).toContain('Permission is hereby granted, free of charge')

    for (const file of ['README.md', 'README.en.md', 'README.zh-CN.md']) {
      const readme = readFileSync(join(rootDir, file), 'utf8')
      expect(readme).toContain('dsh-composer-predictions')
      expect(readme).toContain('THIRD-PARTY-NOTICES.md')
    }
  })
})

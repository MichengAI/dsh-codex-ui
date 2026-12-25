import assert from 'node:assert/strict'
import { describe, test, vi } from 'vitest'

const fsCalls = vi.hoisted(() => ({
  chmodSync: [] as Array<{ path: string; mode: number }>,
  writeFileSync: [] as Array<{ path: string; options: unknown }>,
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const wrappedChmodSync = (path: string, mode: number) => {
    fsCalls.chmodSync.push({ path, mode })
    return actual.chmodSync(path, mode)
  }
  const wrappedWriteFileSync = (path: string, data: string | NodeJS.ArrayBufferView, options?: unknown) => {
    fsCalls.writeFileSync.push({ path, options })
    return actual.writeFileSync(path, data, options as Parameters<typeof actual.writeFileSync>[2])
  }
  return {
    ...actual,
    default: {
      ...actual,
      chmodSync: wrappedChmodSync,
      writeFileSync: wrappedWriteFileSync,
    },
    chmodSync: wrappedChmodSync,
    writeFileSync: wrappedWriteFileSync,
  }
})

import { dirname } from 'node:path'
import { existsSync, rmSync } from 'node:fs'
import { buildPlan, detectApp, spawnHelper } from '../src/restart.ts'

describe('restart: 文件系统安全选项契约', () => {
  test('spawnHelper 使用 flag: wx 与 mode: 0o600 写脚本，POSIX 下调用 chmodSync(0o700)', () => {
    fsCalls.chmodSync.length = 0
    fsCalls.writeFileSync.length = 0

    const plan = buildPlan(
      detectApp({ platform: 'linux', execPath: '/opt/dsh', env: {} }),
      { logPath: '/tmp/noop.log', statePath: '/tmp/noop.json' },
    )
    const outcome = spawnHelper(plan, (() => ({ once: () => {}, unref: () => {} })) as never)
    assert.equal(outcome.ok, true)
    assert.ok(outcome.scriptPath)
    const helperDir = dirname(outcome.scriptPath!)
    try {
      const writeCall = fsCalls.writeFileSync.find(entry => entry.path === outcome.scriptPath)
      assert.ok(writeCall, '必须调用 writeFileSync 写入 helper.cjs')
      assert.deepEqual(writeCall!.options, { encoding: 'utf8', flag: 'wx', mode: 0o600 })

      if (process.platform !== 'win32') {
        const chmodCall = fsCalls.chmodSync.find(entry => entry.path === helperDir)
        assert.ok(chmodCall, 'POSIX 下必须调用 chmodSync 收紧私有目录权限')
        assert.equal(chmodCall!.mode, 0o700)
      }
    } finally {
      if (existsSync(helperDir)) rmSync(helperDir, { recursive: true, force: true })
    }
  })
})

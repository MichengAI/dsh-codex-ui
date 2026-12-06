import type { Context } from '@deepseek-ai/cordis'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'

export interface ProfileContextInfo {
  profileName: string
  profileDir: string
  homeDir: string
}

/**
 * 健壮解析当前 DSH 实例的 Profile 信息：
 * 优先级：
 * 1. Cordis 服务 profileContext（官方运行时注入，最权威）
 * 2. 环境变量 DSH_PROFILE_DIR
 * 3. 命令行参数 --profile <name>
 * 4. 环境变量 DSH_PROFILE
 * 5. 兜底默认值 'web'
 */
export function resolveCurrentProfile(ctx?: Context, customHomeDir?: string): ProfileContextInfo {
  const homeDir = customHomeDir ?? process.env.DSH_HOME ?? join(homedir(), '.dsh')

  let profileName: string | undefined
  let profileDir: string | undefined

  // 1. 从 Context 获取 profileContext 服务
  try {
    const launched = ctx?.get?.('profileContext') as { name?: string; dir?: string } | undefined
    if (typeof launched?.name === 'string' && launched.name.trim()) {
      profileName = launched.name.trim()
    }
    if (typeof launched?.dir === 'string' && isAbsolute(launched.dir)) {
      profileDir = resolve(launched.dir)
    }
  } catch {
    // 忽略服务读取异常
  }

  // 2. 从 DSH_PROFILE_DIR 环境变量解析
  if (!profileDir && process.env.DSH_PROFILE_DIR) {
    try {
      profileDir = resolve(process.env.DSH_PROFILE_DIR)
      if (!profileName) {
        profileName = basename(profileDir)
      }
    } catch {}
  }

  // 3. 从命令行参数 --profile <name> 或 --profile=<name> 解析
  if (!profileName && typeof process !== 'undefined' && Array.isArray(process.argv)) {
    const argv = process.argv
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i]
      if (arg === '--profile' && argv[i + 1]) {
        profileName = argv[i + 1].trim()
        break
      }
      if (typeof arg === 'string' && arg.startsWith('--profile=')) {
        profileName = arg.slice('--profile='.length).trim()
        break
      }
    }
  }

  // 4. 从 DSH_PROFILE 环境变量兜底
  if (!profileName && process.env.DSH_PROFILE) {
    profileName = process.env.DSH_PROFILE.trim()
  }

  // 5. 最终兜底为官方标准 web profile
  if (!profileName) {
    profileName = 'web'
  }
  if (!profileDir) {
    profileDir = join(homeDir, 'profiles', profileName)
  }

  return { profileName, profileDir, homeDir }
}

export const EXTERNAL_PREDICTION_PLUGIN = 'dsh-composer-predictions'
export const EXTERNAL_PREDICTION_ENTRY_ID = 'composer-predictions'

/**
 * 检测当前 Profile 是否同时安装并启用了外部输入预测插件 `dsh-composer-predictions`。
 * 只有该包存在于当前 Profile 清单（bundles 或 dependencies）且未被 `cordis.patch.yml` 停用时才返回包名。
 */
export function detectExternalPredictionPlugin(homeDir?: string, ctx?: Context): string | undefined {
  try {
    const { profileDir } = resolveCurrentProfile(ctx, homeDir)
    const manifestPath = join(profileDir, 'package.json')
    if (!existsSync(manifestPath)) return undefined
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      dsh?: { profile?: { bundles?: unknown } }
      dependencies?: unknown
    }
    const bundles = manifest.dsh?.profile?.bundles
    let declared = false
    if (Array.isArray(bundles)) {
      declared = bundles.includes(EXTERNAL_PREDICTION_PLUGIN)
    } else if (manifest.dependencies !== null && typeof manifest.dependencies === 'object') {
      declared = Object.hasOwn(manifest.dependencies, EXTERNAL_PREDICTION_PLUGIN)
    }
    if (!declared) return undefined
    if (isSubPluginDisabledOnDisk(EXTERNAL_PREDICTION_ENTRY_ID, homeDir, ctx)) return undefined
    return EXTERNAL_PREDICTION_PLUGIN
  } catch {
    return undefined
  }
}

type RawProfileContext = {
  name?: string
  dir?: string
  home?: string
  patchPath?: string
  overlayPaths?: unknown
}

function readDisabledFlagFromPatchFile(patchPath: string, id: string): boolean | undefined {
  if (!existsSync(patchPath)) return undefined
  const content = readFileSync(patchPath, 'utf8')
  const itemBlocks = content.split(/(?:\r?\n)(?=-\s+|\s+-\s+(?:id|disabled|name|config):)/)
  const idRegex = new RegExp(`(?:^|\\s)id:\\s*['"]?${id}['"]?(?:\\s|$)`, 'm')
  for (let i = itemBlocks.length - 1; i >= 0; i--) {
    const block = itemBlocks[i]
    if (!idRegex.test(block)) continue
    if (/(?:^|\s)disabled:\s*true(?:\s|$)/m.test(block)) return true
    if (/(?:^|\s)disabled:\s*false(?:\s|$)/m.test(block)) return false
  }
  return undefined
}

function collectPatchPaths(homeDir: string | undefined, profileDir: string, ctx?: Context): string[] {
  let launched: RawProfileContext | undefined
  try {
    launched = ctx?.get?.('profileContext') as RawProfileContext | undefined
  } catch {
    launched = undefined
  }

  const paths: string[] = []
  const profilePatchPath =
    typeof launched?.patchPath === 'string' && launched.patchPath.trim()
      ? resolve(launched.patchPath.trim())
      : join(profileDir, 'cordis.patch.yml')
  paths.push(profilePatchPath)

  // 与宿主 readProfilePatches 顺序一致：profile cordis.patch.yml -> $DSH_HOME/cordis.patch.yml -> CLI --patch overlays
  const explicitOrRuntimeHome =
    typeof homeDir === 'string' && homeDir.trim()
      ? resolve(homeDir.trim())
      : typeof launched?.home === 'string' && isAbsolute(launched.home)
        ? resolve(launched.home)
        : !launched
          ? resolveCurrentProfile(undefined).homeDir
          : undefined
  if (explicitOrRuntimeHome) {
    paths.push(join(explicitOrRuntimeHome, 'cordis.patch.yml'))
  }

  if (Array.isArray(launched?.overlayPaths)) {
    for (const entry of launched.overlayPaths) {
      if (typeof entry === 'string' && entry.trim()) {
        paths.push(resolve(entry.trim()))
      }
    }
  }

  return Array.from(new Set(paths))
}

/**
 * 严格基于当前 Profile（及其所属 home 级与 CLI `--patch` 叠加层）检查 cordis.patch.yml 中是否显式配置了 disabled: true。
 * 杜绝跨 Profile 串读（绝不扫描非当前 Profile 的目录）。
 */
export function isSubPluginDisabledOnDisk(id: string, homeDir?: string, ctx?: Context): boolean {
  try {
    const { profileDir } = resolveCurrentProfile(ctx, homeDir)
    const patchPaths = collectPatchPaths(homeDir, profileDir, ctx)
    let disabled = false
    for (const patchPath of patchPaths) {
      const flag = readDisabledFlagFromPatchFile(patchPath, id)
      if (flag !== undefined) {
        disabled = flag
      }
    }
    return disabled
  } catch {
    // 发生文件 IO 错误时，保持启用以防误判
  }
  return false
}

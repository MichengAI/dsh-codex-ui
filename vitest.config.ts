import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { defineConfig, type Plugin } from 'vitest/config'

const require = createRequire(import.meta.url)

function resolveClientSourceAlias(packageName: string): string | undefined {
  try {
    const pkg = JSON.parse(readFileSync(require.resolve(`${packageName}/package.json`), 'utf8')) as {
      exports?: Record<string, unknown>
    }
    if (pkg.exports?.['./client'] === undefined) return undefined
    return require.resolve(`${packageName}/src/client/index.ts`)
  } catch {
    return undefined
  }
}

const stripMissingSourcemap: Plugin = {
  name: 'strip-missing-sourcemap',
  load(id) {
    const file = id.split('?', 1)[0]
    if (!file.endsWith('.js') && !file.endsWith('.mjs')) return undefined
    let code: string
    try {
      code = readFileSync(file, 'utf8')
    } catch {
      return undefined
    }
    return code.includes('sourceMappingURL') ? code.replace(/\/\/# sourceMappingURL=.*$/gm, '') : undefined
  },
}

// 0.2.3-alpha.3+ 宿主将客户端导出迁至 ./client；在 Vitest 下显式映射至其 src/client/index.ts
// 以便直接转换 TS/CSS 模块源码，老宿主则继续解析默认入口；真实产物兼容另由 run-compat-host 校验。
const clientAliases = Object.fromEntries(
  ['@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-ui-slots']
    .map(name => [name, resolveClientSourceAlias(name)])
    .filter((entry): entry is [string, string] => entry[1] !== undefined),
)

export default defineConfig({
  plugins: [stripMissingSourcemap],
  resolve: {
    alias: clientAliases,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/vitest-setup.ts'],
    include: ['tests/**/*.spec.ts'],
    server: {
      deps: {
        // DSH 发布的客户端入口通过 ModuleLoader 装配，集成测试必须交给 Vite 转换。
        inline: true,
      },
    },
  },
})

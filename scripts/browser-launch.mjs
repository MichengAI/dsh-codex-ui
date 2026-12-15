import { existsSync } from 'node:fs'
import { chromium } from 'playwright'

/** 解析可用 Chromium：优先环境变量、Playwright 自带二进制，缺失时回退本机 Chrome。 */
export function resolveChromiumLaunchOptions(extra = {}) {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    (() => {
      try {
        return chromium.executablePath()
      } catch {
        return ''
      }
    })(),
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean)
  const executablePath = candidates.find(file => existsSync(file))
  return { headless: true, ...(executablePath ? { executablePath } : {}), ...extra }
}

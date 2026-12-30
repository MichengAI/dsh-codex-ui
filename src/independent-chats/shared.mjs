/** Shared by the owner-only Host route and the Codex UI settings card. */
export const ENDPOINT = '/api/michengai/dsh-codex-ui/independent-chats'
export const MAX_CHILDREN = 24
const bad = /[<>:"/\\|?*\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u
const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\s*\.|$)/iu
export const uuid = s => typeof s === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(s)

export class UserError extends Error {}

export function validLeaf(name) {
  return typeof name === 'string' && name.length > 0 && name.trim() === name &&
    name !== '.' && name !== '..' && !name.endsWith('.') &&
    !bad.test(name) && !reserved.test(name) && !name.includes('\ufffd')
}

export function validateSettings(input) {
  if (!input || typeof input.parentDir !== 'string' || !input.parentDir.trim() ||
      /[\x00-\x1f]/.test(input.parentDir) || input.parentDir.length > 2048) {
    throw new UserError('请填写父文件夹的完整路径。')
  }
  if (typeof input.dateFolders !== 'boolean' || typeof input.precreate !== 'boolean' ||
      !Array.isArray(input.children) || input.children.length > MAX_CHILDREN) {
    throw new UserError('目录设置格式不正确，最多可设置 24 个子目录。')
  }
  const names = new Set()
  const children = input.children.map(value => {
    const name = typeof value === 'string' ? value.normalize('NFC').trim() : ''
    if (!validLeaf(name) || name.length > 64 || name.startsWith('..')) {
      throw new UserError('每个子目录须使用单个有效文件夹名，最多 64 个字符，不能包含路径。')
    }
    const key = name.toUpperCase()
    if (names.has(key)) throw new UserError('子目录名称不能重复。')
    names.add(key)
    return name
  })
  if (input.precreate && !children.length) throw new UserError('请填写至少一个子目录，或关闭预建子目录。')
  return {parentDir: input.parentDir.trim(), dateFolders: input.dateFolders, precreate: input.precreate, children}
}

export function dateName(now) {
  return [now.getFullYear(), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-')
}

export function previewOf(layout, sample = 'chat-7f15c62b98d', now = new Date()) {
  const separator = layout.parentDir.includes('\\') ? '\\' : '/'
  return [layout.parentDir.trim().replace(/[\\/]+$/,''), ...(layout.dateFolders ? [dateName(now)] : []), sample].join(separator)
}

export function sameDir(a, b) {
  if (!a || !b) return false
  const tidy = v => /^[a-z]:[\\/]|^\\\\/i.test(v) ? v.replaceAll('\\','/').replace(/\/+$/, '').toLowerCase() : v.replace(/\/+$/,'')
  return tidy(a) === tidy(b)
}

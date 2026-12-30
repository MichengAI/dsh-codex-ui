// Host-side extension to @michengai/dsh-codex-ui. Requires DSH's authenticated
// connection router, never a new listener. No API keys or model preferences here.
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve, isAbsolute, basename, dirname, relative, sep } from 'node:path'
import { readFile, writeFile, mkdir, lstat, realpath, rename, unlink, stat } from 'node:fs/promises'
import { ENDPOINT, UserError, dateName, sameDir, uuid, validateSettings } from './shared.mjs'

const RESPONSE_HEADERS = {'cache-control': 'no-store'}
const PREFIX = 'session-dcu-'

async function readJson(path, fallback) {
  let raw
  try { raw = await readFile(path,'utf8') }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw e }
  try { return JSON.parse(raw) }
  catch { throw new UserError('独立会话数据无法读取，已保留原文件。请检查 ' + basename(path)) }
}

async function writeJson(path, value) {
  await mkdir(dirname(path), {recursive: true, mode: 0o700})
  const tmp = path + '.' + randomUUID() + '.tmp'
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', {flag:'wx', mode:0o600, flush:true})
  try { await rename(tmp, path) }
  catch (err) { await unlink(tmp).catch(()=>{}); throw err }
}

export function checkedSettings(input) {
  const value = validateSettings(input)
  const path = value.parentDir
  if (!isAbsolute(path) || (process.platform === 'win32' && (!/^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(path) ||
    /^\\\\[?.]\\/.test(path) || /[<>"|?*]|:(?!$)/.test(path.slice(2)) || path.slice(2).includes(':')))) {
    throw new UserError('父文件夹必须是完整的绝对路径。')
  }
  return {...value, parentDir:resolve(path)}
}

// Import only the two simple, non-secret settings from the old plugin.
// No YAML execution, no writes to the user's Cordis configuration.
export async function initialSettings(profileDir, home = homedir()) {
  const defaults = {parentDir:join(home,'Documents','deepseek-harness','Chats'),
    dateFolders:true, precreate:true, children:['work','outputs']}
  try {
    const patch = await readFile(join(profileDir,'cordis.patch.yml'), 'utf8')
    const item = patch.split(/(?=^-\s+)/m).find(s=>/^-\s+id:\s*['"]?chatfolders-chat['"]?\s*$/m.test(s))
    if (!item) return defaults
    const raw = item.match(/^\s*parentDir:\s*([^\r\n]+)$/m)?.[1].trim()
    const parentDir = raw?.startsWith('"') ? JSON.parse(raw) : raw?.replace(/^'(.*)'$/, '$1')
    const date = item.match(/^\s*dateFolders:\s*(true|false)\s*$/m)?.[1]
    return checkedSettings({...defaults, parentDir:parentDir || defaults.parentDir, dateFolders:date !== 'false'})
  } catch { return defaults }
}

async function localDirectory(path) {
  const info = await lstat(path)
  if (!info.isDirectory() || info.isSymbolicLink() || !sameDir(path, await realpath(path))) {
    throw new UserError('目录发生变化或指向其他位置，已停止创建。请检查目标文件夹。')
  }
}

function below(root, name) {
  const dest = join(root, name)
  if (relative(root,dest) !== name || name.includes(sep) || dirname(dest) !== root) {
    throw new UserError('文件夹名称无效。')
  }
  return dest
}

async function ensureFolder(path) {
  try { await mkdir(path,{mode:0o700}) }
  catch (e) { if (e.code !== 'EEXIST') throw e }
  await localDirectory(path)
}

// Resolve any existing ancestors without creating the parent, date layer or cwd.
async function futurePath(path) {
  const parts=[]
  for (let cursor=path;;cursor=dirname(cursor)) {
    try {
      const info=await lstat(cursor)
      if (!info.isDirectory() && !info.isSymbolicLink()) throw new UserError('路径已被文件占用。')
      const resolved=await realpath(cursor)
      await localDirectory(resolved)
      return join(resolved,...parts)
    } catch (error) {
      if (error.code!=='ENOENT' || dirname(cursor)===cursor) throw error
      parts.unshift(basename(cursor))
    }
  }
}

async function absent(path) {
  try {await lstat(path);return false}
  catch(error){if (error.code==='ENOENT') return true;throw error}
}

async function plan(layout,at) {
  const parent=await futurePath(layout.parentDir)
  const day=layout.dateFolders ? dateName(at) : null
  const base=day ? below(parent,day) : parent
  if (!sameDir(await futurePath(base),base)) throw new UserError('日期目录指向了其他位置。')
  return {parent,day,children:layout.precreate ? layout.children : []}
}

// The rc.5 controller's createAgent unconditionally calls mkdir. Delegate preset
// composition, model inheritance, session storage and setup to DSH itself, skipping
// only that early mkdir. The header receives its immutable, absolute cwd once.
async function createBlank(ctx,record) {
  const helper=ctx.sessionController.agents
  const {agentPreset,setup}=await helper.composeAgent(undefined)
  const {agent}=await ctx.agents.create({
    sessionId:record.sessionId,agentOptions:helper.agentOptions(),
    meta:{cwd:record.cwd,...(agentPreset===undefined?{}:{agentPreset})},setup
  })
  if (agent.id!==record.sessionId || !sameDir(agent.session.header.cwd,record.cwd))
    throw new UserError('DSH 未能绑定独立会话。')
}

function validateReservation(row) {
  const {parent,day,name,cwd,sessionId,children}=row
  if (!sessionId.startsWith(PREFIX) || !uuid(sessionId.slice(PREFIX.length)) ||
      name!=='chat-'+sessionId.slice(PREFIX.length,PREFIX.length+12).replace('-','') ||
      !(day===null || /^\d{4}-\d{2}-\d{2}$/.test(day))) throw new UserError('独立会话目录记录无效。')
  const root=checkedSettings({parentDir:parent,dateFolders:!!day,precreate:false,children}).parentDir
  const base=day ? below(root,day) : root
  if (!sameDir(cwd,below(base,name))) throw new UserError('会话目录记录不一致。')
  return base
}

const publicRow = ({sessionId,cwd,name,fallback,createdAt,submitted,deferred})=>({
  sessionId,cwd,name,fallback,createdAt,...(submitted===true?{submitted:true}:{}),
  ...(deferred===true?{deferred:true}:{})
})
const ensureIndex = value => {
  if (!Array.isArray(value) || value.some(r=>!r || !uuid(r.requestId) ||
    typeof r.sessionId !== 'string' || !r.sessionId || typeof r.cwd !== 'string' || !isAbsolute(r.cwd) ||
    !Array.isArray(r.children) || typeof r.ready !== 'boolean')) {
    throw new UserError('会话索引格式错误。为保留原文件，已停止写入。')
  }
  return value
}

export function makeService({ctx,profileDir,now=()=>new Date(),home}) {
  const data = join(profileDir, 'plugin-data','michengai.dsh-codex-ui','independent-chats')
  const configPath = join(data,'settings.json')
  const indexPath = join(data,'sessions.json')
  const lifetime = new AbortController()
  const prepared = new Set()
  const reading = new AsyncLocalStorage()
  // A cold DSH projection can still mark a nonempty conversation as blank
  // after a sudden stop. Only verify our own unconfirmed entries, never an
  // unrelated history, and never activate a model to recover a title.
  const awaiting = new Set()
  const confirmed = new Set()
  let tail = Promise.resolve()
  const serial = job => {
    const done = tail.then(job)
    tail = done.catch(()=>{})
    return done
  }
  const settings = async () => checkedSettings((await readJson(configPath,null)) ?? await initialSettings(profileDir,home))
  const records = async () => ensureIndex(await readJson(indexPath,[]))
  function markSubmitted(sessionId) {
    if (!awaiting.delete(sessionId)) return
    confirmed.add(sessionId)
    void serial(async()=>{
      const all=await records()
      const row=all.find(r=>r.ready && r.sessionId===sessionId)
      if (row && !row.submitted) {
        row.submitted=true
        await writeJson(indexPath,all)
      }
    }).catch(()=>ctx.logger?.warn?.('independent chats: failed to persist first message confirmation'))
  }
  async function reconcile(row) {
    if (row.submitted || confirmed.has(row.sessionId)) return {...publicRow(row),submitted:true}
    if (awaiting.has(row.sessionId) || !ctx.sessionQuery?.readSession) return publicRow(row)
    awaiting.add(row.sessionId)
    try {
      const snapshot=await ctx.sessionQuery.readSession(row.sessionId)
      if (sameDir(snapshot.session.cwd,row.cwd) && snapshot.events.some(e=>
        e.type==='user/message' && e.data?.source?.kind==='user')) markSubmitted(row.sessionId)
    } catch {
      // A deleted or damaged log must never cause a new conversation or a file removal.
    }
    return confirmed.has(row.sessionId)?{...publicRow(row),submitted:true}:publicRow(row)
  }
  const state = async () => {
    const [config,rows] = await Promise.all([settings(),records()])
    const sessions=[]
    for(const row of rows)if(row.ready)sessions.push(await reconcile(row))
    return {config,sessions}
  }
  async function save(config) {
    const normalized = checkedSettings(config)
    const existing = await stat(normalized.parentDir).catch(err=>{if(err.code !== 'ENOENT') throw err})
    if (existing && !existing.isDirectory()) throw new UserError('父路径已被文件占用，请选择一个文件夹。')
    await writeJson(configPath,normalized)
    return normalized
  }
  async function draft({requestId},signal) {
    if (!uuid(requestId)) throw new UserError('无效的会话请求。')
    return serial(async()=>{
      signal.throwIfAborted()
      const all=await records()
      const known=all.find(r=>r.requestId===requestId)
      if (known?.ready) return publicRow(known)
      const at=now(), layout=await plan(await settings(),at)
      for (const row of all.toReversed()) {
        if (!row.deferred || row.submitted || row.allocated || confirmed.has(row.sessionId)
            || row.day!==layout.day || !sameDir(row.parent,layout.parent)
            || JSON.stringify(row.children)!==JSON.stringify(layout.children)) continue
        validateReservation(row)
        const snapshot=await ctx.sessionQuery.readSession(row.sessionId).catch(()=>null)
        if (!snapshot || !sameDir(snapshot.session.cwd,row.cwd) ||
            snapshot.events.some(e=>e.type==='turn/start' || e.type==='user/message')) continue
        if (ctx.workspaceRegistry?.archivedSessionIds?.includes(row.sessionId) ||
            ctx.workspaceRegistry?.list?.().some(w=>w.sessionIds.includes(row.sessionId)) || !await absent(row.cwd)) continue
        if (!row.ready) {
          row.ready=true
          await writeJson(indexPath,all)
        }
        awaiting.add(row.sessionId)
        return publicRow(row)
      }
      const id=randomUUID()
      const name='chat-'+id.slice(0,12).replace('-','')
      const cwd=below(layout.day?below(layout.parent,layout.day):layout.parent,name)
      const row={...layout,requestId,sessionId:PREFIX+id,cwd,name,ready:false,deferred:true,createdAt:at.toISOString()}
      signal.throwIfAborted()
      all.push(row)
      await writeJson(indexPath,all)
      await createBlank(ctx,row)
      row.ready=true
      awaiting.add(row.sessionId)
      await writeJson(indexPath,all)
      return publicRow(row)
    })
  }

  async function prepare(sessionId) {
    if (!sessionId.startsWith(PREFIX) || prepared.has(sessionId)) return
    return serial(async()=>{
      if (prepared.has(sessionId)) return
      const all=await records()
      const row=all.find(r=>r.sessionId===sessionId && r.ready)
      if (!row) throw new UserError('未找到对应的独立会话记录。')
      if (row.deferred) {
        const base=validateReservation(row)
        const actual=ctx.agents.get(sessionId)?.session.header.cwd ??
          (await ctx.sessionQuery.readSession(sessionId)).session.cwd
        if (!sameDir(actual,row.cwd) || !sameDir(await futurePath(base),base))
          throw new UserError('工作目录已改变，已停止发送。')
        await mkdir(row.parent,{recursive:true,mode:0o700})
        await localDirectory(row.parent)
        if (row.day) await ensureFolder(base)
        if (!row.allocated) {
          // Exclusive, never merge with an existing folder of the same name.
          try {await mkdir(row.cwd,{mode:0o700})}
          catch (err) {
            if (err.code==='EEXIST') throw new UserError('目录已被占用，已停止发送。请新建会话。')
            throw err
          }
          row.allocated=true
          await writeJson(indexPath,all)
        }
        await localDirectory(row.cwd)
        for (const child of row.children) await ensureFolder(below(row.cwd,child))
        await localDirectory(row.cwd)
        row.deferred=false
        awaiting.add(sessionId)
        await writeJson(indexPath,all)
      }
      prepared.add(sessionId)
    })
  }
  // Native skill discovery looks up the cwd even before a message exists.
  // A draft is allowed to *list* its empty tree. Never substitute another path
  // and never handle a terminal, a tool, a directory change or a denial here.
  async function discover(request,next) {
    const {agent,path,signal}=request
    if (path!==null || !agent.id.startsWith(PREFIX) || prepared.has(agent.id)) return next()
    if (reading.getStore()!==agent.id) return next()
    try {return await next()}
    catch (error) {
      signal.throwIfAborted()
      if (error.code!=='WORKING_DIRECTORY_UNAVAILABLE') throw error
      const row=(await records()).find(r=>r.sessionId===agent.id && r.ready && r.deferred && !r.allocated)
      if (!row || !sameDir(row.cwd,agent.session.header.cwd) || !await absent(row.cwd)) throw error
      validateReservation(row)
      return row.cwd
    }
  }
  function scopeDiscovery(target,kind) {
    const native=target.list
    if (typeof native!=='function') return ()=>{}
    function skills(request,signal) {
      if (!request.sessionId.startsWith(PREFIX) || prepared.has(request.sessionId)) return native.apply(this,arguments)
      return reading.run(request.sessionId,()=>native.call(this,request,signal))
    }
    function files(agent,query,signal) {
      if (!agent.id.startsWith(PREFIX) || prepared.has(agent.id)) return native.apply(this,arguments)
      return reading.run(agent.id,()=>native.call(this,agent,query,signal))
    }
    return wrapMethod(target,'list',kind==='skills'?skills:files)
  }

  const json = (body,status=200)=>Response.json(body,{status,headers:RESPONSE_HEADERS})
  const route = {
    path:ENDPOINT, methods:['GET','POST'], requestBody:'buffered',
    async fetch(req) {
      try {
        lifetime.signal.throwIfAborted()
        if (req.method === 'GET') return json(await state())
        if (req.method !== 'POST') return json({error:'操作不支持。'},405)
        if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
          return json({error:'请使用 JSON。'},415)
        const raw = await req.text()
        if (Buffer.byteLength(raw)>16384) return json({error:'请求过长。'},413)
        let payload
        try {payload=JSON.parse(raw)} catch {throw new UserError('无效的 JSON。')}
        if (payload?.op === 'save') return json({config:await serial(()=>save(payload.config))})
        if (payload?.op === 'draft') return json({row:await draft(payload,AbortSignal.any([req.signal,lifetime.signal]))})
        throw new UserError('未知操作。')
      } catch (e) {
        if (e instanceof UserError) return json({error:e.message},400)
        const message = ({
          EACCES:'没有写入权限，请检查父文件夹。', EPERM:'没有写入权限，请检查父文件夹。',
          ENOSPC:'磁盘空间不足。', ENAMETOOLONG:'路径过长，请缩短父目录或子目录名称。',
          ENOENT:'指定目录不存在或已被移动。', ENOTDIR:'指定的路径不是文件夹。'
        })[e.code]
        ctx.logger?.warn?.('independent chat operation failed: %s',e.code ?? e.name)
        return json({error:message || '独立会话服务暂时不可用，请检查目录设置后重试。'},503)
      }
    }
  }
  return {
    route, state, markSubmitted, prepare, discover, scopeDiscovery,
    async dispose() {
      lifetime.abort()
      await tail
    }
  }
}

// This seam runs after DSH authenticates and validates a prompt. All sending,
// upload receipts, model checks, permissions, history and retries stay native.
export function beforePrompt(commands,prepare) {
  const native=commands.prompt
  if (typeof native!=='function') throw new Error('DSH prompt service is unavailable')
  function prompt(request,...args) {
    if (!request.sessionId?.startsWith(PREFIX) || !request.content?.length) return native.apply(this,arguments)
    return prepare(request.sessionId).then(()=>native.call(this,request,...args))
  }
  return wrapMethod(commands,'prompt',prompt)
}

function wrapMethod(target,key,method) {
  const descriptor=Object.getOwnPropertyDescriptor(target,key)
  target[key]=method
  return ()=>{
    if (target[key]!==method) return
    if (descriptor) Object.defineProperty(target,key,descriptor)
    else delete target[key]
  }
}

export function installChats(ctx, profileDir) {
  if (typeof ctx.inject!=='function') return
  ctx.inject(['connection','sessionController','agents','workspaceRegistry','sessionQuery'], scope=>{
    const {agents,commands}=scope.sessionController
    if (!scope.connection.fetch?.register || !commands?.prompt || !agents?.composeAgent || !agents?.agentOptions) return
    const service = makeService({ctx:scope,profileDir})
    scope.effect(()=>beforePrompt(scope.sessionController.commands,service.prepare),'independent chats: first prompt')
    scope.inject(['sessionSkillCatalog'],s=>{s.effect(()=>service.scopeDiscovery(s.sessionSkillCatalog,'skills'),'independent chats: skill listing')})
    scope.inject(['fileReferences'],s=>{s.effect(()=>service.scopeDiscovery(s.fileReferences,'files'),'independent chats: file listing')})
    scope.on('working-directory/access',service.discover)
    scope.on('session/event',(session,event)=>{
      if(event.type==='user/message' && event.data?.source?.kind==='user') service.markSubmitted(session.id)
    })
    scope.effect(()=>()=>service.dispose(),'independent chats: pending requests')
    scope.effect(()=>scope.connection.fetch.register(service.route),'independent chats: authenticated route')
  })
}

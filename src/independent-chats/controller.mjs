import { ENDPOINT, sameDir, validateSettings } from './shared.mjs'

export async function request(body,signal) {
  const response = await fetch(ENDPOINT,{
    method:body ? 'POST':'GET',cache:'no-store',credentials:'same-origin',signal,
    headers:body ? {'content-type':'application/json'} : {accept:'application/json'},
    body:body && JSON.stringify(body)
  })
  const value = await response.json().catch(()=>null)
  if (!response.ok || !value) throw new Error(value?.error || '独立会话服务未就绪，请检查插件是否已加载。')
  return value
}

/** Leave scoped creation, automation drafts and other plugins' presets alone. */
export function intercept(service, open) {
  const saved=Object.getOwnPropertyDescriptor(service,'startSession')
  const native=service.startSession
  if (typeof native !== 'function') throw new Error('DSH 缺少新建会话入口')
  function startSession(workspaceId, options) {
    if (workspaceId !== undefined || options !== undefined) return native.apply(this,arguments)
    open()
  }
  service.startSession = startSession
  return ()=>{
    if (service.startSession !== startSession) return
    if (saved) Object.defineProperty(service,'startSession',saved)
    else delete service.startSession
  }
}

export function classify(list,workspaces,records,filter='default') {
  const assigned=new Set(workspaces.items.flatMap(item=>item.sessionIds))
  const archived=new Set(workspaces.archivedSessionIds ?? [])
  const pinned=new Set(workspaces.pinnedSessionIds ?? [])
  const chats=[], others=[]
  for (const id of list.ids) {
    const row=list.byId[id]
    if (!row || assigned.has(id) || row.origin==='subagent' || row.origin==='side') continue
    if (filter==='default' && archived.has(id) || filter==='only' && !archived.has(id)) continue
    const record=records.get(id)
    if (!record) {
      if (!row.blank || row.retainedBy?.mainView) others.push(id)
      continue
    }
    if (row.blank && !record.submitted) continue
    chats.push({id, title:row.title?.trim() || row.displayTitle || record.name, fallback:record.fallback,
      cwd:row.cwd || record.cwd, updatedAt:row.updatedAt, active:!!row.retainedBy?.mainView,
      running:row.running, pinned:pinned.has(id), archived:archived.has(id)})
  }
  chats.sort((a,b)=>Number(b.pinned)-Number(a.pinned)||b.updatedAt-a.updatedAt)
  return {chats,others}
}

export async function waitForListing(sessions,row,signal) {
  const find=()=>sessions.list.getSnapshot().byId[row.sessionId]
  signal.throwIfAborted()
  if (!find()) {
    await new Promise(resolve=>{
      let stop
      const finish=()=>{clearTimeout(timer);stop?.();signal.removeEventListener('abort',finish);resolve()}
      const timer=setTimeout(finish,180)
      signal.addEventListener('abort',finish,{once:true})
      stop=sessions.list.subscribe(()=>{if(find())finish()})
      if (find() || signal.aborted) finish()
    })
    signal.throwIfAborted()
    if (!find()) await sessions.refresh()
  }
  signal.throwIfAborted()
  const item=find()
  if (!item || !sameDir(item.cwd,row.cwd)) throw new Error('DSH 尚未确认工作目录，请重试。')
  return item
}

export class Chats {
  constructor(ctx,api=request) {
    this.ctx=ctx
    this.api=api
    this.life=new AbortController()
    this.listeners=new Set()
    this.state={config:null,records:new Map(),loading:true,loadError:'',busy:false,error:''}
    this.version=0
  }
  snapshot=()=>this.state
  subscribe=fn=>{this.listeners.add(fn);return ()=>this.listeners.delete(fn)}
  change(patch) {
    if(this.life.signal.aborted) return
    this.state={...this.state,...patch}
    for (const fn of this.listeners) fn()
  }
  reload=async()=>{
    const token=++this.version
    try {
      const data=await this.api(undefined,this.life.signal)
      if(token!==this.version) return
      const records=new Map(data.sessions.map(row=>[row.sessionId,row]))
      this.change({records,config:data.config,loading:false,loadError:''})
    } catch(error) {
      if (token===this.version) this.change({loading:false,loadError:error.message})
    }
  }
  async save(config) {
    const normalized=validateSettings(config)
    const result=await this.api({op:'save',config:normalized},this.life.signal)
    ++this.version
    this.change({config:result.config,loading:false,loadError:''})
    return result.config
  }
  start=()=>{ void this.open().catch(()=>{}) }
  async open(adopt) {
    const {uiWorkspace,sessions,layout}=this.ctx
    const signal=AbortSignal.any([this.life.signal,layout.beginNavigation()])
    this.navigation=signal
    this.change({busy:true,error:''})
    try {
      const {row}=await this.api({op:'draft',requestId:crypto.randomUUID()},signal)
      const item=await waitForListing(sessions,row,signal)
      const views=this.ctx.workspaces.list.getSnapshot()
      if (item.origin==='subagent' || item.origin==='side' || views.archivedSessionIds?.includes(row.sessionId) ||
          views.items.some(workspace=>workspace.sessionIds.includes(row.sessionId)))
        throw new Error('会话归属已改变，请重新新建独立会话。')
      ++this.version
      this.change({records:new Map(this.state.records).set(row.sessionId,row)})
      signal.throwIfAborted()
      if (adopt) uiWorkspace.replaceMain(row.sessionId,signal,'reveal',adopt)
      else uiWorkspace.openSession(row.sessionId)
      if (!this.state.config || this.state.loadError) void this.reload()
    } catch(error) {
      if (!signal.aborted) this.change({error:error.message || '打开独立会话失败，请重试。'})
      throw error
    } finally {
      if (this.navigation===signal) this.change({busy:false})
    }
  }
  async pickDirectory() {
    if (globalThis.__DSH_DIRECTORY_PICKER__?.pick) return globalThis.__DSH_DIRECTORY_PICKER__.pick()
    return this.ctx.uiWorkspace.pickDirectory()
  }
  dispose() {
    this.life.abort()
    this.listeners.clear()
  }
}

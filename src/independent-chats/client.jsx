import React,{useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react'
import {createPortal} from 'react-dom'
import * as UI from '@deepseek-ai/dsh-client-ui-primitives'
import {Chats,intercept,classify} from './controller.mjs'
import {previewOf,validateSettings} from './shared.mjs'
import styles from './styles.mjs'

const ADDON = new WeakMap()
const GROUP_KEY = 'codex-ui.chats.collapsed.v1'
const PROJECTS_KEY = 'codex-ui.chats.projectsCollapsed.v1'
const noView = Object.freeze({groupBy:'workspace',archivedFilter:'default'})
const blankSource={subscribe:()=>()=>{},getSnapshot:()=>noView}
function useCollapsed(key) {
  const [closed,setClosed]=useState(()=>{try{return localStorage.getItem(key)==='1'}catch{return false}})
  return [closed,next=>{setClosed(next);try{localStorage.setItem(key,next?'1':'0')}catch{}}]
}
const useModel = store => useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
const useSource = src => useSyncExternalStore(cb=>src.subscribe(cb),()=>src.getSnapshot())
const text = (reason, alternate)=>reason instanceof Error ? reason.message : alternate

function Icon({id,size=16,style}) {
  const d={
    plus:'M12 5v14M5 12h14',down:'m6 9 6 6 6-6',right:'m9 6 6 6-6 6',
    close:'M6 6l12 12M18 6 6 18',
    folder:'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18',
    settings:'M4 6h6m4 0h6M4 12h10m4 0h2M4 18h2m4 0h10M10 4v4m8 2v4M6 16v4',
    pin:'M8 4h8M9 4 8 12l-3 3h14l-3-3-1-8M12 15v6',
    copy:'M8 8h12v12H8zM5 16H4V4h12v1',
    more:'M5 12h.2M12 12h.2M19 12h.2',
    check:'m4 12 5 5L20 6',
  }[id]
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none" style={style}
    stroke="currentColor" strokeWidth={id==='more'?3.3:1.8} strokeLinecap="round" strokeLinejoin="round"><path d={d}/></svg>
}

function Toggle({title,hint,value,onChange,disabled}) {
  const Switch=UI.Switch
  return <div className="dcu-settings-row dc-row">
    <div className="dcu-settings-row-label"><span className="dcu-settings-row-title">{title}</span>
      <span className="dcu-settings-row-hint">{hint}</span></div>
    {Switch?<Switch label={title} disabled={disabled} checked={value} onChange={onChange}/>:<input aria-label={title} disabled={disabled} type="checkbox" role="switch" checked={value} onChange={e=>onChange(e.target.checked)}/>}
  </div>
}

function SettingsForm({store,config,done}) {
  const [layout,setLayout]=useState(config)
  const [names,setNames]=useState(config.children.join('\n'))
  const [message,setMessage]=useState('')
  const [pending,setPending]=useState(false)
  const [saved,setSaved]=useState(false)
  const change=patch=>{setLayout(s=>({...s,...patch}));setMessage('');setSaved(false)}
  const children=names.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
  async function choose() {
    try {
      const path=await store.pickDirectory()
      if (path) change({parentDir:path})
    } catch {setMessage('当前环境无法打开目录选择器，请直接填写完整路径。')}
  }
  async function save() {
    setPending(true); setSaved(false)
    try {
      let candidate={...layout,children}
      if (!layout.precreate) {
        try {validateSettings(candidate)}
        catch {candidate={...layout,children:config.children}}
      }
      const normalized=await store.save(validateSettings(candidate))
      setLayout(normalized);setNames(normalized.children.join('\n'))
      setMessage('已保存。新会话会使用这些设置。');setSaved(true);done?.()
    } catch(error) {setMessage(text(error,'保存失败。'))}
    finally {setPending(false)}
  }
  return <div className="dc-form">
    <label className="dc-label">父文件夹</label>
    <div className="dc-field">
      <input aria-label="父文件夹" value={layout.parentDir} spellCheck={false} disabled={pending} onChange={e=>change({parentDir:e.target.value})}/>
      <button type="button" className="dc-btn" disabled={pending} onClick={choose}><Icon id="folder"/>选择</button>
    </div>
    <Toggle title="按日期分层" disabled={pending} hint="在父文件夹下增加一层 YYYY-MM-DD 目录。" value={layout.dateFolders} onChange={dateFolders=>change({dateFolders})}/>
    <Toggle title="预建子目录" disabled={pending} hint="在每个新会话的工作目录内创建下列文件夹。" value={layout.precreate} onChange={precreate=>change({precreate})}/>
    {layout.precreate&&<label className="dc-label">子目录名称，每行一个
      <textarea rows={Math.min(5,Math.max(2,children.length+1))} aria-label="子目录名称" value={names} spellCheck={false} disabled={pending}
        placeholder={'work\noutputs'} onChange={e=>{setNames(e.target.value);change({})}}/>
    </label>}
    <div className="dc-example"><span>路径预览</span><code>{previewOf(layout)}</code>
      {layout.precreate&&children.length>0&&<div className="dc-leaves">{children.slice(0,24).map((child,i)=><span key={i}><Icon id="folder" size={13}/>{child}</span>)}</div>}
    </div>
    <div className="dc-form-foot"><span role={saved?'status':'alert'} className={saved?'dc-good':'dc-error'}>{message}</span>
      <button type="button" className="dc-btn dc-solid" disabled={pending} onClick={save}>{pending?'保存中…':'保存设置'}</button>
    </div>
  </div>
}

function Settings({store,done,close}) {
  const state=useModel(store)
  return <section className="dcu-section-card dc-settings" aria-label="独立会话工作区">
    <div className="dcu-section-header">
      <div className="dcu-section-title-wrap">
        <h3 className="dcu-section-title">独立会话工作区</h3>
        <p className="dcu-section-desc">新建对话时确定路径，首次发送时创建目录。对话标题由 DSH 自动生成。</p>
      </div>
      {close&&<button className="dc-icon" aria-label="关闭设置" onClick={close}><Icon id="close"/></button>}
    </div>
    {state.config?<SettingsForm {...{store,config:state.config,done}}/>:
      <div className="dc-form">{state.loading?'正在读取设置…':state.loadError}
        {!state.loading&&<button type="button" className="dc-btn" onClick={store.reload}>重新加载</button>}
      </div>}
  </section>
}

export function SettingsCard({ctx}) {
  const store=ADDON.get(ctx)
  const [enabled,setEnabled]=useState(readPreference)
  const [error,setError]=useState('')
  return <>
    <section className="dcu-section-card">
      <Toggle title="独立会话（实验性）" hint="开启后全局新会话默认独立，首次发送才创建目录。更改后请重启 DSH。" value={enabled}
        onChange={value=>{
          try { localStorage.setItem(KEY,value?'1':'0');setEnabled(value);setError('') }
          catch { setError('无法保存本机偏好。') }
        }}/>
      {error&&<span role="alert">{error}</span>}
    </section>
    {store && <Settings store={store}/>}
  </>
}


function SettingsDialog({store,close}) {
  const ref=useRef()
  useEffect(()=>{
    const el=ref.current
    el.showModal()
    return ()=>el.close()
  },[])
  return createPortal(<dialog ref={ref} className="dc-modal" aria-label="独立会话设置"
    onCancel={close} onClick={e=>{if(e.target===ref.current)close()}}>
    <Settings store={store} done={close} close={close}/>
  </dialog>,document.body)
}

// DSH disables its native blank composer if the hero has no workspace
// label. Supply a display-only owner to this factory's hook. No workspace is
// registered, and the actual editor, picker, tools and send pipeline stay intact.
export function nativeHero(slots,store) {
  const factory=slots._core?.factory('conversation.content')
  const Native=factory?.component
  if (!Native) throw new Error('DSH 原生会话组件不可用。')
  function Conversation(props) {
    const {records}=useModel(store)
    const {sessionId,hero,useWorkspaces,onWorkspaceSelected}=props
    const row=hero && records.get(sessionId)
    function useHeroWorkspaces(select) {
      const state=useWorkspaces(s=>s)
      if (!row || state.items.some(item=>item.sessionIds.includes(sessionId))) return select(state)
      return select({...state,items:[...state.items,{workspaceId:'dcu-independent',
        title:'不在项目中工作',path:row.cwd,sessionIds:[sessionId]}]})
    }
    const pick=(id,moveDraft)=>id==='dcu-independent'
      ? store.open(moveDraft)
      : onWorkspaceSelected(id,moveDraft)
    return <Native {...props} useWorkspaces={useHeroWorkspaces} onWorkspaceSelected={pick}/>
  }
  factory.component=Conversation
  return ()=>{if(factory.component===Conversation)factory.component=Native}
}

function useWorkspaceView(ctx) {
  // DSH 0.3 exposes the singleton view handle on its workspace slot.
  const [source,setSource]=useState(blankSource)
  useEffect(()=>{
    const read=()=>{
      try {
        const handle=ctx.slots.entries('sidebar.workspaces')[0]?.store
        const value=handle?.create?.()
        if (value?.getSnapshot && value.subscribe) { setSource(value);return }
      } catch {}
      setSource(blankSource)
    }
    read()
    return ctx.slots.subscribe('sidebar.workspaces',read)
  },[ctx])
  return useSource(source)
}

/** Use a portal beside the native tree. Search results, flat mode and other
 * panels stay native. Only hide rows once our replacement is mounted. */
function useTree(view) {
  const [tree,setTree]=useState(null)
  useLayoutEffect(()=>{
    if (view.groupBy==='flat') {setTree(null);return}
    const sync=()=>{
      const el=document.querySelector('[data-sidebar-scrollport] [data-sidebar-list-area] [class*="treeBody"] > [role="tree"]:not([class*="flatList"])')
      setTree(prev=>prev===el ? prev : el)
    }
    sync()
    const observer=new MutationObserver(changes=>{
      if(changes.some(m=>[...m.addedNodes,...m.removedNodes].some(n=>n.nodeType===1&&
        (n.matches('[role="tree"],[data-sidebar-list-area]') || n.querySelector('[role="tree"],[data-sidebar-list-area]'))))) sync()
    })
    observer.observe(document.body,{childList:true,subtree:true})
    return ()=>observer.disconnect()
  },[view.groupBy])
  return tree
}

function useHideNativeChats(tree,records,othersExist) {
  useLayoutEffect(()=>{
    if (!tree || !records.size) return
    const marked=new Set()
    const sync=()=>{
      const next=new Set()
      const bucket=tree.querySelector('[data-row-key="workspace:"]')
      if (bucket) {
        let group=bucket.closest('[class*="groupSection"]') || bucket.parentElement
        if(group && group!==tree && !othersExist) next.add(group)
        else if(group) for(const el of group.querySelectorAll('[data-row-key^="session:"]')) {
          if (records.has(el.dataset.rowKey.slice(8))) next.add(el)
        }
      }
      for (const el of marked) if(!next.has(el)) {el.removeAttribute('data-dcu-chat-hidden'); marked.delete(el)}
      for (const el of next) if(!marked.has(el)) {el.setAttribute('data-dcu-chat-hidden','');marked.add(el)}
    }
    sync()
    const observer=new MutationObserver(sync)
    observer.observe(tree,{childList:true,subtree:true,attributes:true,attributeFilter:['data-row-key']})
    return ()=>{observer.disconnect();for(const el of marked)el.removeAttribute('data-dcu-chat-hidden')}
  },[tree,records,othersExist])
}

function ChatRow({row,store,selected}) {
  const [copied,setCopied]=useState(false)
  const [err,setErr]=useState('')
  const {uiWorkspace}=store.ctx
  function menu(e) {
    const menus=store.ctx.get?.('contextMenus')
    if (!menus?.open) return
    e.preventDefault()
    const rect=e.currentTarget.getBoundingClientRect()
    menus.open({kind:'session',value:{sessionId:row.id,displayTitle:row.title}},
      {x:e.clientX||rect.left,y:e.clientY||rect.bottom})
  }
  async function open() {
    try {
      if(row.archived) await uiWorkspace.unarchiveSession(row.id)
      else uiWorkspace.openSession(row.id)
    } catch {setErr('无法打开对话，请稍后重试。')}
  }
  async function copy() {
    try {await navigator.clipboard.writeText(row.cwd);setCopied(true);setTimeout(()=>setCopied(false),1200)}
    catch {window.prompt('复制工作目录',row.cwd)}
  }
  return <div className="dc-chat-item" data-dcu-chat-id={row.id} data-selected={selected||undefined}
      onContextMenu={menu} title={row.title+'\n'+row.cwd+(row.fallback?'\n未获得 AI 名称，已使用短码。':'')}>
    <button className="dc-chat-open" aria-current={selected?'page':undefined} onClick={open}
      onKeyDown={e=>{if(e.key==='ContextMenu'||e.key==='F10'&&e.shiftKey)menu(e)}}>
      {row.running?<span className="dc-spin"/>:row.pinned?<Icon id="pin" size={13}/>:null}
      <span>{err || (row.archived?'恢复 · ':'') + row.title}</span>
    </button>
    <div className="dc-chat-actions">
      <button className="dc-icon" aria-label="复制工作目录" title={copied?'已复制':'复制工作目录'} onClick={copy}>
        <Icon id={copied?'check':'copy'} size={14}/></button>
      <button className="dc-icon" aria-label="会话操作" title="会话操作" onClick={menu}><Icon id="more"/></button>
    </div>
  </div>
}

function Sidebar({store}) {
  const ctx=store.ctx
  const {records,error}=useModel(store)
  const [settings,setSettings]=useState(false)
  const list=useSource(ctx.sessions.list)
  const workspaces=useSource(ctx.workspaces.list)
  const panel=useSource(ctx.layout.panelInfo)
  const view=useWorkspaceView(ctx)
  const tree=useTree(view)
  const [closed,collapse]=useCollapsed(GROUP_KEY)
  const [folded,foldProjects]=useCollapsed(PROJECTS_KEY)
  const [count,setCount]=useState(12)
  const {chats,others}=useMemo(()=>classify(list,workspaces,records,view.archivedFilter),[list,workspaces,records,view.archivedFilter])
  const area=tree?.closest('[data-sidebar-list-area]')
  const label=area?.parentElement?.querySelector('[data-sidebar-workspace-header] [class*="sectionLabel"]')
  const [mounts]=useState(()=>({heading:document.createElement('span'),list:document.createElement('div')}))
  // DSH replaces the native label's textContent when the view mode changes.
  // Put all portal children inside our own stable hosts, outside that label.
  useLayoutEffect(()=>{
    if (!area) return
    mounts.heading.className='dc-project-control'
    label?.before(mounts.heading)
    area.append(mounts.list)
    return ()=>{mounts.heading.remove();mounts.list.remove()}
  },[area,label,mounts])
  useHideNativeChats(area ? tree : null,records,others.length>0)
  useLayoutEffect(()=>{
    if (!folded || !label || !tree) return
    const block=tree.parentElement
    block.setAttribute('data-dcu-projects-folded','')
    return ()=>block.removeAttribute('data-dcu-projects-folded')
  },[folded,tree,label])
  if (!area) return null
  return <>
    {label&&createPortal(<button type="button" className="dc-project-toggle" aria-expanded={!folded}
      onClick={()=>foldProjects(!folded)}>项目<Icon id={folded?'right':'down'} size={13}/></button>,mounts.heading)}
    {createPortal(<section className="dc-nav" aria-label="对话" data-dcu-chat-section="">
    <div className="dc-nav-head">
      <button className="dc-collapse" onClick={()=>collapse(!closed)} aria-expanded={!closed}>
        <span>对话</span><Icon id={closed?'right':'down'} size={13}/>
      </button>
      <button className="dc-icon" title="独立会话设置" aria-label="独立会话设置" onClick={()=>setSettings(true)}><Icon id="settings" size={16}/></button>
      <button className="dc-icon" title="新建独立会话" aria-label="新建独立会话" onClick={()=>{collapse(false);store.start()}}><Icon id="plus" size={17}/></button>
    </div>
    {settings&&<SettingsDialog store={store} close={()=>setSettings(false)}/>}
    {error&&<div role="alert" className="dc-error">{error}<button onClick={store.start}>重试</button></div>}
    {!closed&&<div className="dc-chat-list">
      {!chats.length&&<button type="button" className="dc-empty" onClick={store.start}>开启独立会话</button>}
      {chats.slice(0,count).map(row=><ChatRow key={row.id} row={row} store={store} selected={row.active && panel.activePanelId===null}/>)}
      {chats.length>count&&<button type="button" className="dc-empty" onClick={()=>setCount(c=>c+24)}>显示更多 ({chats.length-count})</button>}
    </div>}
  </section>,mounts.list)}
  </>
}

const KEY='codex-ui.independentChats.enabled'
function readPreference() {
  try {return localStorage.getItem(KEY)==='1'} catch {return false}
}
let ready=false
export function independentAvailable() {return ready}

export function install(ctx) {
  if (!readPreference() || !ctx.slots?._core?.factory || !ctx.uiWorkspace?.replaceMain) return
  const store=new Chats(ctx)
  ADDON.set(ctx,store)
  ctx.effect(()=>{
    const style=document.createElement('style')
    style.dataset.dcuChatStyles=''
    style.textContent=styles
    document.head.append(style)
    void store.reload()
    const onFocus=()=>{if (!store.state.busy) void store.reload()}
    window.addEventListener('focus',onFocus)
    return ()=>{window.removeEventListener('focus',onFocus);store.dispose();style.remove();ADDON.delete(ctx)}
  },'codex-ui: chat state')
  ctx.slots.inject('conversation.hero.workspace',function*(){
    yield nativeHero(ctx.slots,store)
    yield intercept(ctx.uiWorkspace,store.start)
    ready=true
    yield ()=>{ready=false}
  })
  ctx.slots.inject('shell.overlay',()=>ctx.slots.register({
    name:'shell.overlay',id:'codex-ui-independent-conversations',order:120
  },()=> <Sidebar store={store}/>))
}

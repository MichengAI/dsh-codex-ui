import assert from 'node:assert/strict'
import test from 'node:test'
import {readFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {resolve} from 'node:path'
import {stripTypeScriptTypes} from 'node:module'
import {Chats,intercept,classify} from '../src/independent-chats/controller.mjs'

function setup() {
  const row={sessionId:'sample',name:'chat-abc',cwd:'D:\\Chats\\chat-abc',deferred:true}
  const meta={blank:true,cwd:row.cwd}
  const projects={items:[]}
  const entered=[],opened=[]
  let navigation
  const ctx={
    sessions:{list:{getSnapshot:()=>({byId:{sample:meta}})}},
    workspaces:{list:{getSnapshot:()=>projects}},
    uiWorkspace:{
      openSession:id=>opened.push(id),
      replaceMain(id,signal,mode,adopt){signal.throwIfAborted();adopt(id);opened.push(id)}
    },
    layout:{beginNavigation(){
      navigation?.abort()
      navigation=new AbortController()
      return navigation.signal
    }}
  }
  const chat=new Chats(ctx,async request=>{entered.push(request);return request?{row}:{sessions:[row],config:{}}})
  return {chat,row,meta,ctx,projects,entered,opened}
}
test('global interception preserves scoped creation, presets, options, receiver and later plugins',()=>{
  const native=[],mine=[]
  const proto={startSession(...args){native.push([this,...args]);return 'original'}}
  const nav=Object.create(proto)
  const restore=intercept(nav,()=>mine.push(true))
  nav.startSession()
  nav.startSession(undefined)
  assert.equal(nav.startSession('p'),'original')
  nav.startSession(undefined,{agentPreset:'preset'})
  nav.startSession('p',{prompt:'draft'})
  assert.equal(mine.length,2)
  assert.deepEqual(native,[[nav,'p'],[nav,undefined,{agentPreset:'preset'}],[nav,'p',{prompt:'draft'}]])
  restore()
  assert.equal(Object.hasOwn(nav,'startSession'),false)
  const dispose=intercept(nav,()=>{})
  const later=nav.startSession=()=>{}
  dispose()
  assert.equal(nav.startSession,later)
})
const shortcut=resolve('node_modules/@deepseek-ai/dsh-client-ui-workspace/src/client/shortcuts.ts')
test('bundled DSH Windows Ctrl+N registration opens independent chat even with an active project',{skip:!existsSync(shortcut)},async()=>{
  const code=stripTypeScriptTypes(await readFile(shortcut,'utf8')).replace(
    /import\s*\{\s*createSnapshotStore\s*\}\s*from\s*['"]@deepseek-ai\/dsh-client-store['"];?/,
    'const createSnapshotStore=()=>{throw Error("Unused store")} ')
  const {installWorkspaceShortcuts}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
  const commands=new Map(),registered=[]
  const ctx={effect:f=>f(),shortcuts:{register:c=>commands.set(c.id,c)},locale:{bind:()=>key=>key}}
  const nav={startSession:p=>registered.push(p)}
  installWorkspaceShortcuts(ctx,nav,{})
  const cmd=commands.get('session.new')
  assert.deepEqual(cmd.defaults['desktop:windows'],{code:'KeyN',modifiers:['primary']})
  assert.ok(cmd.regions.includes('editable'))
  const off=intercept(nav,()=>registered.push('independent'))
  cmd.resolve({modal:null}).run()
  nav.startSession('project')
  off()
  cmd.resolve({modal:null}).run()
  assert.deepEqual(registered,['independent','project',undefined])
})
test('archived, pinned, unrelated, reassigned, subagent and stale blank records classify correctly',()=>{
  const byId={a:{updatedAt:5},b:{updatedAt:2},c:{updatedAt:3},u:{updatedAt:9},m:{},sub:{origin:'subagent'},s:{origin:'side'},old:{blank:true},empty:{blank:true}}
  const list={ids:Object.keys(byId),byId}
  const workspaces={items:[{sessionIds:['m']}],archivedSessionIds:['c'],pinnedSessionIds:['b']}
  const records=new Map(list.ids.filter(i=>i!=='u').map(i=>[i,{name:i,submitted:i==='old'}]))
  const {chats,others}=classify(list,workspaces,records)
  assert.deepEqual(chats.map(r=>r.id),['b','a','old'])
  assert.deepEqual(others,['u'])
  assert.deepEqual(classify(list,workspaces,records,'only').chats.map(r=>r.id),['c'])
  assert.equal(classify(list,workspaces,records,'show').chats.length,4)
})
test('native opener accepts typed draft transfer but never transports text or attachments',async()=>{
  const {chat,entered,opened}=setup()
  const adopted=[]
  await chat.open(id=>adopted.push(id))
  assert.deepEqual(adopted,['sample'])
  assert.deepEqual(opened,['sample'])
  assert.deepEqual(Object.keys(entered[0]).sort(),['op','requestId'])
  assert.equal(entered[0].op,'draft')
  assert.equal(chat.send,undefined)
  assert.equal(chat.state.files,undefined)
})
test('if loading a draft loses a navigation race the later panel wins',async()=>{
  const {chat,ctx,row,opened}=setup()
  const pending=Promise.withResolvers()
  chat.api=()=>pending.promise
  const late=chat.open()
  ctx.layout.beginNavigation()
  pending.resolve({row})
  await assert.rejects(late,{name:'AbortError'})
  assert.deepEqual(opened,[])
  assert.equal(chat.state.error,'')
})
test('a mismatched path or unrelated session is never opened as an independent blank',async()=>{
  for (const reason of ['cwd','project','archived','subagent','side']){
    const {chat,projects,meta,opened}=setup()
    if(reason==='cwd')meta.cwd='X:/other'
    else if(reason==='project')projects.items.push({sessionIds:['sample']})
    else if(reason==='archived')projects.archivedSessionIds=['sample']
    else meta.origin=reason
    await assert.rejects(chat.open())
    assert.deepEqual(opened,[])
    assert.ok(chat.state.error)
  }
})
test('hidden unsubmitted blank, even if it is open, appears only when submitted',()=>{
  const entry={blank:true,retainedBy:{mainView:true}}
  const list={ids:['active'],byId:{active:entry}}
  const row={name:'chat-id'}
  const records=new Map([['active',row]])
  assert.equal(classify(list,{items:[]},records).chats.length,0)
  row.submitted=true
  entry.title='原生标题'
  assert.equal(classify(list,{items:[]},records).chats[0].title,entry.title)
})
test('late configuration reads cannot replace a saved setting',async()=>{
  const {chat}=setup()
  const pending=Promise.withResolvers()
  const config={parentDir:'D:\\Chats',precreate:true,dateFolders:false,children:['数据']}
  chat.api=async input=>input?{config}:pending.promise
  const read=chat.reload()
  await chat.save(config)
  pending.resolve({config:{...config,dateFolders:true},sessions:[]})
  await read
  assert.deepEqual(chat.snapshot().config,config)
  let callbacks=0
  chat.subscribe(()=>callbacks++)
  chat.dispose()
  chat.change({error:'noop'})
  assert.equal(callbacks,0)
})

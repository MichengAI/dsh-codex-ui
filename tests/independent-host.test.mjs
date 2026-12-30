import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp,mkdir,readFile,readdir,writeFile,stat,symlink } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { validateSettings, previewOf, ENDPOINT } from '../src/independent-chats/shared.mjs'
import { makeService, beforePrompt, checkedSettings, initialSettings } from '../src/independent-chats/host.mjs'

async function root() {
  await mkdir('node_modules/.cache/independent-chats',{recursive:true})
  return mkdtemp(resolve('node_modules/.cache/independent-chats/chats-'))
}
const settings = parentDir => ({parentDir,dateFolders:true,precreate:true,children:['数据','outputs']})
const now = new Date(2026,11,26,16,24,45)
const ok = (data)=> new Request('http://localhost'+ENDPOINT,data===undefined?{}:{
  method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)
})
const newDraft=()=>({op:'draft',requestId:randomUUID()})
function mock(dir, overrides={}) {
  const calls=[],active=new Map()
  const options={model:'same',reasoningEffort:'keep'}
  const setup=()=>{}
  const ctx={
    sessionController:{agents:{
      async composeAgent(){return {agentPreset:'normal',setup}},
      agentOptions(){return options}
    }},
    agents:{async create(data){
      calls.push(data)
      const {sessionId:id,meta:header}=data
      const agent={id,session:{header}}
      active.set(id,agent)
      return {agent}
    },get:id=>active.get(id)},
    sessionQuery:{async readSession(id){
      return {session:active.get(id).session.header,events:[]}
    }},
    workspaceRegistry:{list:()=>[],archivedSessionIds:[]}
  }
  const service=makeService({ctx,profileDir:join(dir,'profile'),home:dir,now:()=>now,...overrides})
  const rpc=async (data,code=200) => {
    const res=await service.route.fetch(ok(data))
    const value=await res.json()
    assert.equal(res.status,code,JSON.stringify(value))
    return value
  }
  return {service,rpc,calls,ctx,options,setup}
}
test('reject traversal, ambiguous or invalid directories on every operating system', ()=>{
  for (const name of ['../x','..','.', 'CON','NUL.txt','com1','Lpt9.txt','x/../y','x\\y','data:alt','bad?','end.', '','abc\0','C:\\work']) {
    assert.throws(()=>validateSettings({...settings('Chats'),children:[name]}),name)
  }
  assert.throws(()=>validateSettings({...settings('Chats'),children:['Doc','doc']}))
  assert.throws(()=>checkedSettings(settings('Chats/relative')))
  assert.throws(()=>validateSettings({...settings('Chats'),children:Array.from({length:25},(_,i)=>String(i))}))
  assert.throws(()=>validateSettings({...settings('Chats'),children:[]}))
  assert.deepEqual(validateSettings({...settings('Chats'),precreate:false,children:[]}).children,[])
})
test('date and precreation are independent, reserved path stays absent until admission',async t=>{
  for (const dateFolders of [false,true]) for (const precreate of [false,true]) await t.test(JSON.stringify({dateFolders,precreate}),async()=>{
    const dir=await root(), parentDir=join(dir,'实验 对话')
    const {rpc,calls,service,options,setup}=mock(dir)
    const config={...settings(parentDir),dateFolders,precreate}
    await rpc({op:'save',config})
    const {row}=await rpc(newDraft())
    assert.equal(row.deferred,true)
    assert.equal(row.cwd,join(parentDir,...(dateFolders?['2026-12-26']:[]),row.name))
    assert.equal(row.cwd,previewOf(config,row.name,now))
    await assert.rejects(stat(parentDir),{code:'ENOENT'})
    assert.equal(calls.length,1)
    assert.equal(calls[0].setup,setup)
    assert.equal(calls[0].agentOptions,options)
    assert.deepEqual(calls[0].meta,{cwd:row.cwd,agentPreset:'normal'})
    await Promise.all([service.prepare(row.sessionId),service.prepare(row.sessionId)])
    assert.deepEqual(await readdir(row.cwd),precreate?['outputs','数据']:[])
    assert.equal((await rpc()).sessions[0].deferred,undefined)
    service.markSubmitted(row.sessionId)
    await service.dispose()
    const resumed=mock(dir)
    const prior=(await resumed.rpc()).sessions[0]
    assert.equal(prior.submitted,true)
    await resumed.service.prepare(prior.sessionId)
    assert.equal(resumed.calls.length,0)
  })
})
test('reuse only an unstarted draft; two sent conversations never share a directory',async()=>{
  const dir=await root(), {rpc,calls,service,ctx}=mock(dir)
  const req=newDraft()
  const [a,b,c]=await Promise.all([rpc(req),rpc(newDraft()),rpc(req)])
  assert.deepEqual(a,b)
  assert.deepEqual(a,c)
  assert.equal(calls.length,1)
  const resumed=mock(dir,{ctx})
  assert.deepEqual(await resumed.rpc(newDraft()),a)
  await resumed.service.prepare(a.row.sessionId)
  const second=(await resumed.rpc(newDraft())).row
  assert.notEqual(a.row.cwd,second.cwd)
  await assert.rejects(stat(second.cwd),{code:'ENOENT'})
  await resumed.service.prepare(second.sessionId)
  await writeFile(join(a.row.cwd,'sample.txt'),'A')
  await writeFile(join(second.cwd,'sample.txt'),'B')
  assert.equal(await readFile(join(a.row.cwd,'sample.txt'),'utf8'),'A')
  assert.equal(await readFile(join(second.cwd,'sample.txt'),'utf8'),'B')
  await service.dispose()
  await resumed.service.dispose()
})
test('correct request object, caller, queue mode, attachment and return value reach the native prompt exactly once',async()=>{
  const {rpc,service}=mock(await root())
  const {row}=await rpc(newDraft())
  const seen=[],source={kind:'user'}
  const result={accepted:true}
  const commands=Object.create({async prompt(request,caller){
    assert.equal(this,commands)
    seen.push([request,caller])
    if(request.sessionId===row.sessionId&&request.content.length)assert.ok((await stat(row.cwd)).isDirectory())
    return result
  }})
  const dispose=beforePrompt(commands,service.prepare)
  await commands.prompt({sessionId:'project',content:[{}]},source)
  await commands.prompt({sessionId:row.sessionId,content:[]},source)
  await assert.rejects(stat(row.cwd),{code:'ENOENT'})
  const input={sessionId:row.sessionId,requestId:'original',mode:'queue',content:[{type:'file',receiptId:'native'}]}
  assert.equal(await commands.prompt(input,source),result)
  assert.equal(seen.length,3)
  assert.equal(seen[2][0],input)
  assert.equal(seen[2][1],source)
  dispose()
  assert.ok(!Object.hasOwn(commands,'prompt'))
})
test('directory collision fails closed, original file is kept, a new draft can recover',async()=>{
  const {rpc,service}=mock(await root())
  const {row}=await rpc(newDraft())
  await mkdir(row.cwd,{recursive:true})
  await writeFile(join(row.cwd,'owned.txt'),'old')
  const commands={prompt:()=>assert.fail('must block native dispatch')}
  beforePrompt(commands,service.prepare)
  await assert.rejects(commands.prompt({sessionId:row.sessionId,content:[{}]}),/已被占用/)
  assert.deepEqual(await readdir(row.cwd),['owned.txt'])
  assert.notEqual((await rpc(newDraft())).row.cwd,row.cwd)
})
test('stop rather than follow a new date junction or symbolic link',async t=>{
  const dir=await root(),other=await root(), {rpc,service}=mock(dir)
  await rpc({op:'save',config:settings(dir)})
  const {row}=await rpc(newDraft())
  try{await symlink(other,join(dir,'2026-12-26'),'junction')}
  catch(err){if(err.code==='EPERM')return t.skip('system disallows directory links');throw err}
  await assert.rejects(service.prepare(row.sessionId))
  assert.deepEqual(await readdir(other),[])
  await rpc(newDraft(),400)
})
test('the no-folder exception is specific to a native read-only catalog call, isolated by async context',async()=>{
  const {rpc,service,ctx}=mock(await root())
  const {row}=await rpc(newDraft())
  const agent=ctx.agents.get(row.sessionId)
  const access={agent,path:null,signal:new AbortController().signal}
  const missing=async()=>{throw Object.assign(new Error('missing'),{code:'WORKING_DIRECTORY_UNAVAILABLE'})}
  const reader={async list(input){await Promise.resolve();return service.discover(access,input.next)}}
  const undo=service.scopeDiscovery(reader,'skills')
  const query=next=>reader.list({sessionId:row.sessionId,next})
  const pair=await Promise.allSettled([query(missing),service.discover(access,missing)])
  assert.equal(pair[0].value,row.cwd)
  assert.equal(pair[1].status,'rejected')
  await assert.rejects(query(async()=>{throw Object.assign(new Error('denied'),{code:'EACCES'})}),/denied/)
  await assert.rejects(stat(row.cwd),{code:'ENOENT'})
  await service.prepare(row.sessionId)
  await assert.rejects(query(missing),/missing/)
  undo()
})
test('reassigned and archived blank sessions are never reused',async()=>{
  const {rpc,ctx}=mock(await root())
  const a=(await rpc(newDraft())).row
  ctx.workspaceRegistry.archivedSessionIds.push(a.sessionId)
  const b=(await rpc(newDraft())).row
  ctx.workspaceRegistry.list=()=>[{sessionIds:[b.sessionId]}]
  const c=(await rpc(newDraft())).row
  assert.equal(new Set([a,b,c].map(r=>r.sessionId)).size,3)
})
test('legacy layout is imported read-only, outside settings ignored',async()=>{
  const dir=await root()
  const data='- id: alternate\n  config:\n    parentDir: wrong\n- id: chatfolders-chat\n  config:\n    parentDir: '+dir+'\n    dateFolders: false\n- id: something\n  disabled: true\n'
  const file=join(dir,'cordis.patch.yml')
  await writeFile(file,data)
  assert.deepEqual(await initialSettings(dir),{parentDir:dir,dateFolders:false,precreate:true,children:['work','outputs']})
  assert.equal(await readFile(file,'utf8'),data)
})
test('validate payloads and do not overwrite a damaged index',async()=>{
  const dir=await root(), {rpc,calls,service}=mock(dir)
  assert.deepEqual(service.route.methods,['GET','POST'])
  assert.equal((await service.route.fetch(new Request('http://localhost'+ENDPOINT,{method:'POST',body:'{}'}))).status,415)
  await rpc({op:'create',text:'x',requestId:'../../a'},400)
  await rpc({op:'save',config:settings('relative')},400)
  await rpc({op:'create',text:'x'.repeat(17000),requestId:randomUUID()},413)
  const path=join(dir,'profile','plugin-data','michengai.dsh-codex-ui','independent-chats')
  await mkdir(path,{recursive:true})
  await writeFile(join(path,'sessions.json'),'bad')
  await rpc(newDraft(),400)
  assert.equal(await readFile(join(path,'sessions.json'),'utf8'),'bad')
  assert.equal(calls.length,0)
})

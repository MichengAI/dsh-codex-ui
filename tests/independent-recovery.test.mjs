import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {join,resolve} from 'node:path'
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises'
import {makeService} from '../src/independent-chats/host.mjs'

async function make(){
  await mkdir('node_modules/.cache/independent-chats',{recursive:true})
  const profileDir=await mkdtemp(resolve('node_modules/.cache/independent-chats/recovery-'))
  const data=join(profileDir,'plugin-data/michengai.dsh-codex-ui/independent-chats')
  await mkdir(data,{recursive:true})
  const file=join(data,'sessions.json')
  const items=['committed','draft','missing','other','known'].map((sessionId,i)=>({
    sessionId,requestId:randomUUID(),cwd:join(profileDir,String(i)),ready:true,
    name:'记录'+i,children:[],submitted:sessionId==='known',createdAt:new Date().toISOString()
  }))
  await writeFile(file,JSON.stringify(items))
  const observed=[]
  const ctx={sessionQuery:{readSession:async id=>{
    observed.push(id)
    if(id==='missing')throw new Error('discarded by user')
    const cwd=id==='other'?join(profileDir,'mismatch'):items.find(row=>row.sessionId===id).cwd
    const events=[{type:'turn/start'}]
    if(id!=='draft')events.push({type:'user/message',data:{source:{kind:'user'},text:'private-content-must-not-enter-index'}})
    return {session:{cwd},events}
  }}}
  return {ctx,file,observed,profileDir}
}
test('recover a stale blank projection only from a real human message at the correct path',async()=>{
  const {ctx,profileDir,observed,file}=await make()
  const service=makeService({ctx,profileDir})
  const snapshot=await service.state()
  assert.deepEqual(snapshot.sessions.filter(r=>r.submitted).map(r=>r.sessionId),['committed','known'])
  assert.deepEqual(observed,['committed','draft','missing','other'])
  assert.deepEqual(await service.state(),snapshot)
  assert.equal(observed.length,4)
  await service.dispose()
  const data=await readFile(file,'utf8')
  assert.equal(JSON.parse(data).find(r=>r.sessionId==='committed').submitted,true)
  assert.ok(!data.includes('private-content-must-not-enter-index'))
  assert.ok(!JSON.stringify(snapshot).includes('private-content-must-not-enter-index'))
})
test('record a first send only once, ignoring other projects and deleted sessions',async()=>{
  const {ctx,profileDir,file}=await make()
  const service=makeService({ctx,profileDir})
  await service.state()
  service.markSubmitted('draft')
  service.markSubmitted('draft')
  service.markSubmitted('some-project-session')
  await service.dispose()
  const data=JSON.parse(await readFile(file,'utf8'))
  assert.deepEqual(data.filter(r=>r.submitted).map(r=>r.sessionId),['committed','draft','known'])
  assert.equal(data.length,5)
})

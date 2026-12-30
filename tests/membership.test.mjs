import assert from 'node:assert/strict'
import test from 'node:test'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {digestAccount} from '../app/accounts.mjs'

test('group approval, live changes and access through authenticated HTTP',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'tva-membership-'))
  process.env.DATA_FILE=join(dir,'groups.sqlite')
  const {server}=await import('../app/server.mjs')
  const fixture=new DatabaseSync(process.env.DATA_FILE)
  const owner='a',applicant='b',outsider='c'
  for(const user of [owner,applicant,outsider]){
    fixture.prepare('INSERT INTO account_users VALUES(?,?,?,?)').run(user,user,user,Date.now())
    fixture.prepare('INSERT INTO account_sessions VALUES(?,?,?)').run(await digestAccount(user.repeat(64)),user,Date.now()+60000)
  }
  fixture.close()
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  async function call(user,action,data={},status=200){
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api',{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({session:user.repeat(64),action,...data}),
      signal:AbortSignal.timeout(5000)})
    const body=await res.json()
    assert.equal(res.status,status,action+' '+JSON.stringify(body))
    return body
  }
  try{
    const {room,code}=await call(owner,'createGroup',{room:'e'.repeat(32),groupName:'Team'})
    const mode=user=>call(user,'userMode')
    const watch=(user,cursor)=>call(user,'membershipWatch',{cursor})
    const apply=()=>call(applicant,'joinGroup',{code,nickname:'Applicant'})
    const initial=await watch(owner,'')
    const listening=watch(owner,initial.cursor)
    await apply()
    assert.notEqual((await listening).cursor,initial.cursor)
    await apply()
    let state=await mode(applicant)
    assert.equal(state.application.name,'Team')
    assert.equal(state.group,null)
    assert.equal(state.pending,null)
    assert.deepEqual(state.requests,[])
    assert.equal((await mode(owner)).requests.length,1)
    const first=state.application.requestId
    for(const action of ['groupDirectory','groupMembers','reviewEnroll','reviewDaily','groupApprove','groupReject','groupKick']){
      await call(applicant,action,{room,code,requestId:first,target:owner},403)
    }
    await call(outsider,'groupCancel',{room,requestId:first},409)
    await call(applicant,'groupCancel',{room,requestId:first})
    assert.equal((await mode(owner)).requests.length,0)
    assert.equal((await mode(applicant)).application,null)
    await apply()
    const second=(await mode(applicant)).application.requestId
    await call(owner,'groupApprove',{room,requestId:first},409)
    await call(owner,'groupReject',{room,requestId:second})
    assert.equal((await mode(applicant)).application,null)
    await apply()
    const requestId=(await mode(applicant)).application.requestId
    const before=await watch(applicant,'')
    const approval=watch(applicant,before.cursor)
    await call(owner,'groupApprove',{room,requestId})
    assert.notEqual((await approval).cursor,before.cursor)
    state=await mode(applicant)
    assert.equal(state.application,null)
    assert.equal((state.group||state.pending).room,room)
    assert.equal((await mode(owner)).requests.length,0)
    assert.equal((await call(applicant,'groupDirectory',{room,countOnly:true})).count,2)
    assert.equal((await call(applicant,'reviewDaily',{room,day:state.today})).readOnly,true)
    await call(applicant,'groupKick',{room,target:owner},403)
    await call(owner,'groupKick',{room,target:owner},400)
    await call(owner,'groupKick',{room,target:applicant})
    for(const action of ['reviewDaily','groupDirectory','groupMembers','list'])await call(applicant,action,{room,day:state.today},403)
    assert.equal((await mode(applicant)).pending,null)
    await apply()
    await call(owner,'groupApprove',{room,requestId:(await mode(applicant)).application.requestId})
    assert.equal((await call(owner,'groupMembers',{room})).members.length,2)
  }finally{
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
    try{rmSync(dir,{recursive:true,force:true})}catch{}
  }
})

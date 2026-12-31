import assert from 'node:assert/strict'
import test from 'node:test'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {digestAccount} from '../app/accounts.mjs'
import {makeJpegExif,dateExifAt} from './photo-auth.test.mjs'

test('group approval, live changes and access through authenticated HTTP',async()=>{
  const originalNow=Date.now
  const now=Date.parse('2026-12-31T10:00:00+09:00')
  Date.now=()=>now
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
    const {original,...fields}=data
    const metadata={session:user.repeat(64),action,...fields}
    let options={headers:{'Content-Type':'application/json'},body:JSON.stringify(metadata)}
    if(original){
      const form=new FormData()
      form.set('metadata',JSON.stringify(metadata))
      form.set('original',new Blob([original],{type:'image/jpeg'}),'test.jpg')
      options={body:form}
    }
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api',{method:'POST',
      ...options,signal:AbortSignal.timeout(5000)})
    const body=await res.json()
    assert.equal(res.status,status,action+' '+JSON.stringify(body))
    return body
  }
  try{
    const {room,code}=await call(owner,'createGroup',{room:'e'.repeat(32),groupName:'Team'})
    const mode=user=>call(user,'userMode')
    const watch=(user,cursor)=>call(user,'membershipWatch',{cursor})
    const apply=()=>call(applicant,'joinGroup',{code,nickname:'Applicant'})
    const ownerMode=await mode(owner)
    assert.equal(ownerMode.kind,'group')
    assert.equal(ownerMode.group.joinedDay,ownerMode.today)
    const day=ownerMode.today
    const evidence='data:image/jpeg;base64,/9j/AA=='
    const proof={room,day,kind:'workout',reason:'run',evidence,original:makeJpegExif(dateExifAt(now-60000))}
    const ownerPost=await call(owner,'reviewSubmit',proof)
    assert.equal(ownerPost.records.find(r=>r.member===owner).eligible_voters,0)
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
    await call(applicant,'reviewSubmit',proof,403)
    await call(applicant,'reviewVote',{room,day,subject:owner,decision:'approve'},403)
    const before=await watch(applicant,'')
    const approval=watch(applicant,before.cursor)
    await call(owner,'groupApprove',{room,requestId})
    assert.notEqual((await approval).cursor,before.cursor)
    state=await mode(applicant)
    assert.equal(state.application,null)
    assert.equal(state.kind,'group')
    assert.equal(state.group.room,room)
    assert.equal(state.group.joinedDay,state.today)
    assert.equal(state.pending,null)
    assert.equal((await mode(owner)).requests.length,0)
    assert.equal((await call(applicant,'groupDirectory',{room,countOnly:true})).count,2)
    const joined=await call(applicant,'reviewDaily',{room,day})
    assert.equal(joined.readOnly,false)
    assert.equal(joined.records.length,2)
    assert.ok(joined.records.every(r=>r.eligible_voters===1))
    assert.equal(joined.records.find(r=>r.member===owner).submission_kind,'workout')
    await call(applicant,'reviewDaily',{room,day:'2026-12-30'},403)
    const voted=await call(applicant,'reviewVote',{room,day,subject:owner,decision:'approve'})
    assert.equal(voted.records.find(r=>r.member===owner).myVote,'approve')
    const submitted=await call(applicant,'reviewSubmit',{...proof,activity:'  배드민턴  ',minutes:40,note:'연습'})
    const mySubmission=submitted.records.find(r=>r.mine)
    assert.equal(mySubmission.submission_kind,'workout')
    assert.equal(mySubmission.reason,'배드민턴 40분 · 연습')
    const edited=await call(applicant,'reviewEdit',{room,day,kind:'workout',submittedAt:mySubmission.submitted_at,revision:mySubmission.revision,attachments:[0],activity:'클라이밍',minutes:50,note:''})
    assert.equal(edited.records.find(r=>r.mine).reason,'클라이밍 50분')
    await call(owner,'reviewVote',{room,day,subject:applicant,decision:'approve'})
    await call(outsider,'joinGroup',{code,nickname:'Third'})
    await call(owner,'groupApprove',{room,requestId:(await mode(outsider)).application.requestId})
    const expanded=await call(outsider,'reviewDaily',{room,day})
    assert.equal(expanded.records.length,3)
    assert.ok(expanded.records.every(r=>r.eligible_voters===2))
    assert.equal(expanded.records.find(r=>r.member===owner).approvals,1)
    assert.equal(expanded.records.find(r=>r.member===applicant).approvals,1)
    await call(outsider,'reviewVote',{room,day,subject:owner,decision:'reject'})
    await call(applicant,'groupKick',{room,target:owner},403)
    await call(owner,'groupKick',{room,target:owner},400)
    await call(owner,'groupKick',{room,target:applicant})
    for(const action of ['reviewDaily','groupDirectory','groupMembers','list'])await call(applicant,action,{room,day:state.today},403)
    assert.equal((await mode(applicant)).pending,null)
    await apply()
    await call(owner,'groupApprove',{room,requestId:(await mode(applicant)).application.requestId})
    assert.equal((await call(owner,'groupMembers',{room})).members.length,3)
    const rejoined=await call(applicant,'reviewDaily',{room,day})
    assert.equal(rejoined.records.length,3)
    assert.ok(rejoined.records.every(r=>r.eligible_voters===2))
    assert.equal(rejoined.records.find(r=>r.mine).submission_kind,'workout')
    assert.equal(rejoined.records.find(r=>r.member===owner).myVote,'approve')
    assert.equal(rejoined.records.find(r=>r.member===owner).rejections,1)
  }finally{
    Date.now=originalNow
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
    try{rmSync(dir,{recursive:true,force:true})}catch{}
  }
})

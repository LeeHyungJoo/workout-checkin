import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {sqliteAdapter} from '../app/review-sqlite.mjs'
import {accountAction,accountIdentity,googleCallback,googleReturnPage,digestAccount,groupAction,groupList} from '../app/accounts.mjs'
import {sendNoticeMail} from '../app/notice-mail.mjs'
import {handleReview} from '../app/review.mjs'
const raw=new DatabaseSync(':memory:')
raw.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'))
raw.exec('DROP TRIGGER IF EXISTS single_group_membership_insert')
const DB=sqliteAdapter(raw),env={DB,GOOGLE_CLIENT_ID:'test-client',GOOGLE_CLIENT_SECRET:'test-secret'}
const origin='https://test.invalid',now=Date.parse('2026-12-28T02:00:00Z'),today='2026-12-28'
const token='a'.repeat(32),other='b'.repeat(32),member=await digestAccount(token),second=await digestAccount(other)
const room='c'.repeat(32),room2='d'.repeat(32)
raw.prepare('INSERT INTO groups VALUES(?,?)').run('123456',room)
raw.prepare('INSERT INTO groups VALUES(?,?)').run('654321',room2)
for(const [group,code] of [[room,'123456'],[room2,'654321']]){
 await handleReview(DB,member,{action:'reviewEnroll',room:group,code,nickname:'기존 사용자'},now-86400000)
 raw.prepare('INSERT INTO group_settings VALUES(?,?,?)').run(group,code,member)
}
await handleReview(DB,second,{action:'reviewEnroll',room,code:'123456',nickname:'친구'},now-86400000)
raw.prepare('INSERT INTO posts VALUES(NULL,?,?,?,?,?,?,?,?)').run(room,member,'기존 사용자','헬스',30,'','data:image/jpeg;base64,/9j/AA==',now)
assert.equal((await groupList(DB,member,today)).length,2)
const directory=(actor,options={},at=now)=>groupAction(DB,actor,{action:'groupDirectory',room,...options},at)
await handleReview(DB,'joining',{action:'reviewEnroll',room,code:'123456',nickname:'내일 가입'},now)
assert.equal((await directory('joining')).status,200)
assert.equal((await directory('outsider')).status,403)
assert.equal((await directory(member,{countOnly:true})).body.count,3)
const roster=(await directory(member)).body.members
assert.equal(roster.length,3)
assert.ok(roster[0].mine&&roster[0].owner)
assert.equal(roster[1].photo,'')
assert.equal((await directory(member,{target:'joining'})).status,200)
assert.equal('age' in (await directory(member,{target:second})).body.profile,false)
assert.equal('age' in (await directory(member,{target:member})).body.profile,true)
assert.equal((await groupAction(DB,member,{action:'groupLeave',room},now)).body.error,'transfer_required')
assert.equal((await groupAction(DB,member,{action:'groupTransfer',room,target:second},now)).status,200)
assert.ok((await directory(member)).body.members.find(m=>m.member===second).owner)
assert.equal((await groupAction(DB,member,{action:'groupLeave',room},now)).status,200)
assert.equal((await groupList(DB,member,today)).length,2)
assert.equal((await groupList(DB,member,'2026-12-29')).length,1)
assert.equal((await directory(member,{},now+86400000)).status,403)
assert.deepEqual((await directory(second,{},now+86400000)).body.members.map(m=>m.member),[second,'joining'])
const mock=sub=>async (url,options)=>new Response(JSON.stringify(url.includes('/token')?{access_token:'test'}:{sub,name:'name'}),{status:200})
const login=async (legacy,sub='unique-google')=>{
 const intent=(await accountAction(env,{action:'accountStart',token:legacy,nickname:'기존 사용자'},origin,now)).body
 assert.ok(intent.url.startsWith('https://accounts.google.com/'))
 assert.equal((await accountAction(env,{action:'accountPoll',token:legacy,state:intent.state,proof:intent.proof},origin,now)).body.pending,true)
 assert.equal(await googleCallback(env,new URL(origin+'/auth/google/callback?code=test&state='+intent.state),now,mock(sub)),true)
 const poll=(await accountAction(env,{action:'accountPoll',token:legacy,state:intent.state,proof:intent.proof},origin,now)).body
 assert.ok(poll.session)
 assert.equal((await accountAction(env,{action:'accountPoll',token:legacy,state:intent.state,proof:intent.proof},origin,now)).status,410)
 return poll.session
}
const first=await login(token)
const signedMember=(await accountIdentity(DB,{session:first},now)).member
assert.notEqual(signedMember,member)
assert.equal(await accountIdentity(DB,{token:other},now),null)
assert.equal(await accountIdentity(DB,{token},now),null)
assert.equal(raw.prepare('SELECT author FROM posts').get().author,member)
const restored=await login('e'.repeat(32))
assert.equal((await accountIdentity(DB,{session:restored},now)).member,signedMember)
assert.equal((await accountAction(env,{action:'accountLogout',session:first},origin,now)).status,200)
assert.equal(await accountIdentity(DB,{session:first},now),null)
assert.equal((await accountIdentity(DB,{session:restored},now)).member,signedMember)
// A member linked before the Google-only cutover keeps the original data owner ID.
const previousSub='previously-linked'
raw.prepare('INSERT INTO account_users(member,google_sub,nickname,created_at) VALUES(?,?,?,?)').run(member,previousSub,'기존 사용자',now-86400000)
raw.prepare('INSERT INTO solo_records VALUES(?,?,?,?,?,?,?)').run(member,'old-entry',today,'러닝',25,'기존 기록',now-1000)
const priorLogin=await login('f'.repeat(32),previousSub)
const priorIdentity=await accountIdentity(DB,{session:priorLogin},now)
assert.equal(priorIdentity.member,member)
assert.equal((await groupList(DB,priorIdentity.member,today)).length,2)
assert.equal(raw.prepare('SELECT note FROM solo_records WHERE member=?').get(priorIdentity.member).note,'기존 기록')
assert.equal(raw.prepare('SELECT COUNT(*) AS count FROM posts WHERE author=?').get(priorIdentity.member).count,1)
assert.equal(await accountIdentity(DB,{token},now),null)
console.log('PASS: previously linked Google account retains membership and server history')
console.log('PASS: legacy identity isolated, Google signup and device recovery, single-use OAuth poll, logout, group transfer and next-day leave')

// Verified Google address is the only delivery target; web opt-in controls future notices.
env.GMAIL_NOTICE_SECRET='test';env.GMAIL_NOTICE_URL='https://script.google.com/macros/s/test/exec'
const pref=enabled=>accountAction(env,{action:'accountEmailPreference',session:priorLogin,enabled,email:'wrong@example.test'},origin,now)
assert.equal((await pref(true)).body.error,'email_verification_required')
const emailLogin=(await accountAction(env,{action:'accountStart',token,platform:'web'},origin,now)).body
assert.ok(new URL(emailLogin.url).searchParams.get('scope').split(' ').includes('email'))
await googleCallback(env,new URL(origin+'/auth/google/callback?code=test&state='+emailLogin.state),now,
 async url=>Response.json(url.includes('/token')?{access_token:'test'}:{sub:previousSub,email:'member@example.test',email_verified:true}))
const info=await accountAction(env,{action:'accountInfo',session:priorLogin},origin,now)
assert.equal(info.body.emailEnabled,true)
assert.equal(info.body.needsProfileSetup,true)
assert.deepEqual(info.body.profile,{gender:'male',birthYear:1994,statusName:'',bio:''})
assert.equal(info.body.groupProfile.shareAge,true)
assert.equal(info.body.groupProfile.shareGender,true)
const profile={gender:'male',birthYear:1994,statusName:'',bio:''}
const saveProfile=fields=>accountAction(env,{action:'accountSaveProfile',session:priorLogin,...profile,...fields},origin,now)
assert.equal((await saveProfile({session:''})).status,401)
assert.equal((await saveProfile({birthYear:info.body.currentYear+1})).status,400)
assert.equal((await saveProfile({birthYear:1949})).status,400)
assert.equal((await saveProfile({groupProfile:info.body.groupProfile})).status,200)
const defaultView=(await directory(second,{target:member})).body.profile
assert.equal(defaultView.age,info.body.currentYear-1994)
assert.equal(defaultView.gender,'male')
assert.equal('bio' in defaultView,false)
for(const [shareAge,shareGender,birthYear] of [[true,false,1950],[false,true,2025],[false,false,1994]]){
 assert.equal((await saveProfile({birthYear,groupProfile:{photo:'',shareDetails:true,shareAge,shareGender}})).status,200)
 const otherView=(await directory(second,{target:member})).body.profile
 assert.equal('age' in otherView,shareAge)
 assert.equal('gender' in otherView,shareGender)
 assert.equal('birthYear' in otherView,false)
 assert.equal((await directory(member,{target:member})).body.profile.age,info.body.currentYear-birthYear)
}
assert.equal((await saveProfile({member:second})).status,200)
assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM account_profiles WHERE member=?').get(second).n,0)
assert.deepEqual({...((await accountAction(env,{action:'accountInfo',session:priorLogin},origin,now)).body.profile)},profile)
assert.equal((await pref(true)).body.email,'member@example.test')
// The mail delivery fixtures start after this recipient's earlier departure.
raw.prepare('INSERT INTO review_memberships(room,member,nickname,joined_day) VALUES(?,?,?,?)')
 .run(room,member,'recipient','2026-12-30')
const addDay=raw.prepare('INSERT INTO review_days VALUES(?,?,?,?)')
const addRecord=raw.prepare(`INSERT INTO review_records(room,day,member,nickname,eligible_voters,required_approvals)
 VALUES(?,?,?,?,1,1)`)
const submitRecord=raw.prepare(`UPDATE review_records SET submission_kind='excuse',reason='rest',evidence='test',submitted_at=?
 WHERE room=? AND day=? AND member=?`)
const queueCount=()=>raw.prepare('SELECT count(*) AS n FROM notice_mail').get().n
for(const day of ['2026-12-30','2026-12-31']){
 addDay.run(room,day,now+86400000,now+172800000)
 for(const m of [member,second])addRecord.run(room,day,m,'name')
 submitRecord.run(now,room,day,second)
 assert.equal(queueCount(),1)
 if(day==='2026-12-30'){await pref(false);assert.equal(queueCount(),0);await pref(true)}
}
let time=now;const deliveries=[]
const send=async(url,options)=>{
 const message=JSON.parse(options.body)
 assert.equal(message.to,'member@example.test')
 assert.equal(message.kind,'excuse')
 assert.equal(message.secret,'test')
 deliveries.push(message.id)
 return Response.json({ok:deliveries.length!==1,code:'retry'})
}
await sendNoticeMail(DB,env,send,()=>time)
time+=300001
await Promise.all([sendNoticeMail(DB,env,send,()=>time),sendNoticeMail(DB,env,send,()=>time)])
assert.equal(queueCount(),0);assert.equal(deliveries.length,2);assert.equal(deliveries[0],deliveries[1])
submitRecord.run(now,room,'2026-12-31',member)
raw.prepare("UPDATE review_records SET finalized_at=?,final_status='운동 미수행_인정' WHERE room=? AND day=? AND member=?").run(now,room,'2026-12-31',member)
assert.equal(raw.prepare('SELECT kind FROM notice_mail').get().kind,'운동 미수행_인정')
await pref(false)
assert.equal(queueCount(),0)

// First attempts and retries both stop at the original voting deadline.
await pref(true)
const deadline=now+86400000
for(const [index,kind] of ['excuse','workout'].entries()){
 const day=['2027-01-01','2027-01-02'][index]
 addDay.run(room,day,deadline,deadline+86400000)
 for(const m of [member,second])addRecord.run(room,day,m,'name')
 raw.prepare("UPDATE review_records SET submission_kind=?,reason='test',evidence='test',submitted_at=? WHERE room=? AND day=? AND member=?").run(kind,now,room,day,second)
}
let sentKinds=[]
const accepted=async(url,options)=>{sentKinds.push(JSON.parse(options.body).kind);return Response.json({ok:true})}
await sendNoticeMail(DB,env,accepted,()=>deadline)
assert.deepEqual(sentKinds,['workout'])
assert.equal(queueCount(),0)
const retryDay='2027-01-03'
addDay.run(room,retryDay,deadline,deadline+86400000)
for(const m of [member,second])addRecord.run(room,retryDay,m,'name')
submitRecord.run(now,room,retryDay,second)
await sendNoticeMail(DB,env,async()=>new Response(null,{status:503}),()=>deadline-1)
await sendNoticeMail(DB,env,accepted,()=>deadline+300001)
assert.equal(queueCount(),0);assert.equal(sentKinds.length,1)
await pref(false)

async function loginForMail(platform,sub,email){
 const {body}=await accountAction(env,{action:'accountStart',token,platform},origin,now)
 const url=new URL(origin+'/auth/google/callback?code=test&state='+body.state)
 const page=await googleReturnPage(env,url,now,()=>assert.fail('Unexpected callback failure'),async target=>Response.json(target.includes('/token')?
   {access_token:'test'}:{sub,email,email_verified:true}))
 if(platform==='web'){
  assert.equal(page.status,303)
  assert.equal(page.headers.Location,'/#login=complete&state='+body.state)
 }else{
  assert.equal(page.status,200)
  assert.ok(page.body.includes('TVA-Fit으로 돌아가기'))
 }
 assert.ok((await accountAction(env,{action:'accountPoll',token,state:body.state,proof:body.proof},origin,now)).body.session)
}
await loginForMail('web',previousSub,'member@example.test')
assert.equal((await accountAction(env,{action:'accountInfo',session:priorLogin},origin,now)).body.emailEnabled,false)
await loginForMail('android','android-only','android@example.test')
assert.equal(raw.prepare("SELECT count(*) AS n FROM account_email WHERE address='android@example.test'").get().n,0)
const cancel=(await accountAction(env,{action:'accountStart',token,platform:'web'},origin,now)).body
const cancelled=await googleReturnPage(env,new URL(origin+'/auth/google/callback?error=access_denied&state='+cancel.state),now,
  (status,reason)=>assert.equal(reason,'login_cancelled'))
assert.equal(cancelled.headers.Location,'/#login=login_cancelled&state='+cancel.state)

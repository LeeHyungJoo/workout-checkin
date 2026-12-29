import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {sqliteAdapter} from './review-sqlite.mjs'
import {accountAction,accountIdentity,googleCallback,digestAccount,groupAction,groupList} from './accounts.mjs'
import {handleReview} from './review.mjs'
const raw=new DatabaseSync(':memory:')
raw.exec(readFileSync(new URL('schema.sql',import.meta.url),'utf8'))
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
assert.equal((await groupAction(DB,member,{action:'groupLeave',room},now)).body.error,'transfer_required')
assert.equal((await groupAction(DB,member,{action:'groupTransfer',room,target:second},now)).status,200)
assert.equal((await groupAction(DB,member,{action:'groupLeave',room},now)).status,200)
assert.equal((await groupList(DB,member,today)).length,2)
assert.equal((await groupList(DB,member,'2026-12-29')).length,1)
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

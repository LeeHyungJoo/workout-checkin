import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {sqliteAdapter} from './review-sqlite.mjs'
import {handleReview} from './review.mjs'
import {currentMode,modeAction,ensureSingleGroup,guardGroupReview} from './mode.mjs'
import {groupAction} from './accounts.mjs'
const raw=new DatabaseSync(':memory:')
raw.exec(readFileSync(new URL('schema.sql',import.meta.url),'utf8'))
const db=sqliteAdapter(raw),room='a'.repeat(32),other='b'.repeat(32)
raw.prepare('INSERT INTO groups VALUES(?,?)').run('123456',room)
raw.prepare('INSERT INTO groups VALUES(?,?)').run('654321',other)
raw.prepare('INSERT INTO group_settings VALUES(?,?,?)').run(room,'헬스','friend')
raw.prepare('INSERT INTO group_settings VALUES(?,?,?)').run(other,'러닝','old')
const now=Date.parse('2026-12-28T10:00:00+09:00'),next=now+86400000,identity={member:'solo',linked:true}
const call=(action,data={},time=now)=>modeAction(db,identity,{action,...data},time,true)
assert.equal((await currentMode(db,identity.member,now)).kind,'solo')
const workout={entryId:'c'.repeat(32),activity:'헬스',minutes:30,note:'기록'}
assert.equal((await call('soloAdd',workout)).body.status,'운동 완료_인정')
await call('soloAdd',workout);assert.equal(raw.prepare('SELECT count(*) AS n FROM solo_records').get().n,1)
await handleReview(db,'solo',{action:'reviewEnroll',room,code:'123456',nickname:'나'},now)
assert.equal((await currentMode(db,'solo',now)).kind,'solo')
assert.equal((await currentMode(db,'solo',next)).kind,'group')
assert.equal((await ensureSingleGroup(db,'solo',other,now)).body.error,'single_group_limit')
assert.equal((await call('soloAdd',{...workout,entryId:'d'.repeat(32)},next)).body.error,'group_review_required')
assert.equal((await guardGroupReview(db,'solo',{action:'reviewSubmit',room:other,kind:'workout'},next)).status,403)
assert.equal((await groupAction(db,'solo',{action:'groupLeave',room},next)).status,200)
assert.equal((await currentMode(db,'solo',next)).kind,'group')
assert.equal((await currentMode(db,'solo',next+86400000)).kind,'solo')
const history=(await call('recordHistory',{month:'2026-12'},next+86400000)).body.records
assert.ok(history.some(r=>r.source==='solo'&&r.status==='운동 완료_인정'))
assert.ok(history.some(r=>r.source==='group'))
raw.exec('DROP TRIGGER single_group_membership_insert')
for(const r of [room,other])raw.prepare('INSERT INTO review_memberships(room,member,nickname,joined_day) VALUES(?,?,?,?)').run(r,'old','기존','2026-12-27')
raw.prepare('INSERT INTO review_memberships(room,member,nickname,joined_day) VALUES(?,?,?,?)').run(other,'successor','친구','2026-12-27')
raw.exec(readFileSync(new URL('migration-single-group.sql',import.meta.url),'utf8'))
assert.equal((await currentMode(db,'old',now)).kind,'choose')
const chosen=await modeAction(db,{member:'old',linked:true},{action:'groupConsolidate',room},now,true)
assert.equal(chosen.body.group.room,room)
assert.equal(raw.prepare('SELECT left_day FROM review_memberships WHERE room=? AND member=?').get(other,'old').left_day,'2026-12-29')
assert.equal(raw.prepare('SELECT owner FROM group_settings WHERE room=?').get(other).owner,'successor')
assert.equal((await currentMode(db,'old',next)).group.room,room)
assert.throws(()=>raw.prepare('INSERT INTO review_memberships(room,member,nickname,joined_day) VALUES(?,?,?,?)').run(other,'old','기존','2026-12-29'),/single_group_limit/)
console.log('PASS: solo recognition, pending join, group-only certification, next-day leave, history, legacy multi-group consolidation, DB membership guard')

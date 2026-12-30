import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {sqliteAdapter} from '../app/review-sqlite.mjs'
import {handleReview} from '../app/review.mjs'
import {currentMode,modeAction,ensureSingleGroup,guardGroupReview} from '../app/mode.mjs'
import {groupAction} from '../app/accounts.mjs'
import {collectNexusEvents} from '../app/personal-stats.mjs'
const raw=new DatabaseSync(':memory:')
raw.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'))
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
const image='data:image/jpeg;base64,/9j/AA=='
const photoWorkout={...workout,entryId:'e'.repeat(32),image}
assert.equal((await call('soloAdd',photoWorkout)).body.status,'운동 완료_인정')
await call('soloAdd',photoWorkout)
assert.equal(raw.prepare('SELECT count(*) AS n FROM solo_record_photos').get().n,1)
assert.equal((await call('soloAdd',{...photoWorkout,entryId:'f'.repeat(32),image:'data:text/html;base64,AAAA'})).status,400)
assert.ok((await call('recordHistory',{month:'2026-12'})).body.records.some(r=>r.source==='solo'&&r.hasPhoto))
assert.deepEqual((await call('recordEvidence',{day:'2026-12-28'})).body.evidence,[image])
assert.deepEqual((await modeAction(db,{member:'other',linked:true},{action:'recordEvidence',day:'2026-12-28'},now,true)).body.evidence,[])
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
raw.exec(readFileSync(new URL('../db/migration-single-group.sql',import.meta.url),'utf8'))
assert.equal((await currentMode(db,'old',now)).kind,'choose')
const chosen=await modeAction(db,{member:'old',linked:true},{action:'groupConsolidate',room},now,true)
assert.equal(chosen.body.group.room,room)
assert.equal(raw.prepare('SELECT left_day FROM review_memberships WHERE room=? AND member=?').get(other,'old').left_day,'2026-12-29')
assert.equal(raw.prepare('SELECT owner FROM group_settings WHERE room=?').get(other).owner,'successor')
assert.equal((await currentMode(db,'old',next)).group.room,room)
assert.throws(()=>raw.prepare('INSERT INTO review_memberships(room,member,nickname,joined_day) VALUES(?,?,?,?)').run(other,'old','기존','2026-12-29'),/single_group_limit/)
console.log('PASS: solo recognition, pending join, group-only certification, next-day leave, history, legacy multi-group consolidation, DB membership guard')

// Account days and KST week boundaries, including a week spanning two years.
const weekMember={member:'timeline',linked:true}
const kst=day=>Date.parse(day+'T00:00:00+09:00')
raw.prepare('INSERT INTO account_users(member,google_sub,nickname,created_at) VALUES(?,?,?,?)')
  .run(weekMember.member,'timeline-google','타임라인',kst('2026-12-29'))
const missed=async(time)=>(await modeAction(db,weekMember,{action:'weeklyTimeline'},time,true)).body.missed
assert.equal(await missed(kst('2026-12-29')),0)
assert.equal(await missed(kst('2026-12-30')),1)
raw.prepare('INSERT INTO solo_records VALUES(?,?,?,?,?,?,?)').run('timeline','one','2026-12-30','러닝',20,'',kst('2026-12-30'))
raw.prepare('INSERT INTO solo_records VALUES(?,?,?,?,?,?,?)').run('timeline','two','2026-12-30','걷기',10,'',kst('2026-12-30'))
assert.equal(await missed(kst('2027-01-01')),2)
assert.equal(await missed(kst('2027-01-04')-1),4)
assert.equal(await missed(kst('2027-01-04')),0)
raw.prepare('UPDATE stats_collection SET started_at=?,next_day=?').run(kst('2026-12-29'),'2026-12-29')
await collectNexusEvents(db,kst('2027-01-11'))
await collectNexusEvents(db,kst('2027-01-11'))
await missed(kst('2027-01-03'))
const stats=await modeAction(db,weekMember,{action:'personalStats',member:'solo'},kst('2027-01-11'),true)
assert.equal(stats.body.nexusEvents,2)
assert.equal(stats.body.workouts,2)
assert.equal((await call('personalStats')).body.workouts,0)
assert.deepEqual(raw.prepare('SELECT event_day FROM nexus_events WHERE member=? ORDER BY event_day').all('timeline').map(r=>r.event_day),['2027-01-03','2027-01-08'])

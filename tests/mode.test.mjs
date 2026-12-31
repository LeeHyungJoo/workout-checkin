import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {sqliteAdapter} from '../app/review-sqlite.mjs'
import {finalizeDueReviews,handleReview} from '../app/review.mjs'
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
// Exercise names are not restricted to predefined options.
const custom={...workout,entryId:'1'.repeat(32),activity:'  배드민턴  '}
assert.equal((await call('soloAdd',custom)).status,200)
assert.equal((await call('recordHistory',{month:'2026-12'})).body.records.find(r=>r.entryId===custom.entryId).activity,'배드민턴')
for(const activity of ['', '   ', '가'.repeat(31)])assert.equal((await call('soloAdd',{...custom,entryId:'2'.repeat(32),activity})).status,400)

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
const soloImages=[image,'data:image/jpeg;base64,/9j/BB==','data:image/jpeg;base64,/9j/CC==']
const soloAlbum={...workout,entryId:'f'.repeat(32),images:soloImages}
assert.equal((await call('soloAdd',{...soloAlbum,images:[...soloImages,image]})).status,400)
assert.equal((await call('soloAdd',soloAlbum)).status,200)
assert.equal((await call('soloAdd',{...soloAlbum,images:soloImages.slice().reverse()})).status,200)
assert.deepEqual((await call('recordEvidence',{day:'2026-12-28'})).body.evidence,[image,...soloImages])
assert.deepEqual((await call('recordEvidence',{day:'2026-12-28',byRecord:true})).body.records,[
 {source:'solo',key:photoWorkout.entryId,files:[image]},
 {source:'solo',key:soloAlbum.entryId,files:soloImages}
])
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
assert.equal(await missed(kst('2027-01-04')-1),5)
assert.equal(await missed(kst('2027-01-04')),0)
raw.prepare('UPDATE stats_collection SET started_at=?,next_day=?').run(kst('2026-12-29'),'2026-12-29')
await collectNexusEvents(db,kst('2027-01-11'))
await collectNexusEvents(db,kst('2027-01-11'))
await missed(kst('2027-01-03'))
const stats=await modeAction(db,weekMember,{action:'personalStats',member:'solo'},kst('2027-01-11'),true)
assert.equal(stats.body.nexusEvents,1)
assert.equal(stats.body.workouts,2)
assert.equal((await call('personalStats')).body.workouts,0)
assert.deepEqual(raw.prepare('SELECT event_day FROM nexus_events WHERE member=? ORDER BY event_day').all('timeline').map(r=>r.event_day),['2027-01-05'])
const weeksIn=async month=>(await modeAction(db,weekMember,{action:'recordHistory',month},kst('2027-01-11'),true)).body.nexusWeeks
assert.deepEqual(await weeksIn('2026-12'),['2026-12-28'])
assert.deepEqual(await weeksIn('2027-01'),['2026-12-28'])
const thursday=kst('2027-01-07')
const live=async at=>(await modeAction(db,weekMember,{action:'weeklyTimeline'},at,true)).body
const hour=3600000
assert.equal((await live(thursday+5*hour-1)).missed,3)
assert.equal((await live(thursday+5*hour)).missed,4)
assert.equal((await live(thursday+15*hour-1)).active,false)
assert.equal((await live(thursday+15*hour)).active,true)
raw.prepare('INSERT INTO solo_records VALUES(?,?,?,?,?,?,?)').run('timeline','after-alarm','2027-01-07','운동',30,'',thursday+16*hour)
const recovered=await live(thursday+16*hour)
assert.equal(recovered.missed,3)
assert.equal(recovered.active,false)
assert.equal(recovered.todayMissed,false)
assert.deepEqual(await weeksIn('2027-01'),['2026-12-28'])

// Ten members, nine eligible voters per submission. Each has three missed
// dates before Sunday; the fourth missed date depends on Sunday's result.
const week='2027-01-11',sunday='2027-01-17',monday=kst('2027-01-18'),tuesday=monday+86400000
const groupRoom='f'.repeat(32)
const cases=[
 ['absent',null,0],['unopposed','workout',0],['fourReject','workout',4],['fiveReject','workout',5],
 ['fourApprove','excuse',4],['fiveApprove','excuse',5],['noApproval','excuse',0],
 ['priorEvent',null,0],['extra1',null,0],['extra2',null,0]
]
raw.prepare('INSERT INTO groups VALUES(?,?)').run('789012',groupRoom)
for(const [member] of cases){
 raw.prepare('INSERT INTO account_users VALUES(?,?,?,?)').run(member,member,member,kst(week))
 raw.prepare('INSERT INTO review_memberships(room,member,nickname,joined_day) VALUES(?,?,?,?)').run(groupRoom,member,member,week)
 for(const day of ['2027-01-11','2027-01-12','2027-01-13']){
  if(member==='priorEvent'&&day==='2027-01-13')continue
  raw.prepare('INSERT INTO solo_records VALUES(?,?,?,?,?,?,?)').run(member,day,day,'운동',30,'',kst(day))
 }
}
const submitTime=kst(sunday)+12*3600000
await handleReview(db,'absent',{room:groupRoom,day:sunday,action:'reviewDaily'},submitTime)
for(const [member,kind,votes] of cases){
 if(!kind)continue
 raw.prepare('UPDATE review_records SET submission_kind=?,reason=?,evidence=?,submitted_at=? WHERE room=? AND day=? AND member=?')
  .run(kind,'기록','test',submitTime,groupRoom,sunday,member)
 for(const [voter] of cases.filter(([id])=>id!==member).slice(0,votes)){
  const result=await handleReview(db,voter,{room:groupRoom,day:sunday,action:'reviewVote',subject:member,decision:kind==='workout'?'reject':'approve'},submitTime)
  assert.equal(result.status,200)
 }
}
const weekEvents=()=>raw.prepare(`SELECT member FROM nexus_events WHERE week_start=?
 AND member IN (SELECT member FROM review_memberships WHERE room=?) ORDER BY member`).all(week,groupRoom).map(r=>r.member)
for(const member of ['unopposed','fiveApprove']){
 const pending=await modeAction(db,{member},{action:'weeklyTimeline'},monday-1,true)
 assert.equal(pending.body.missed,4)
 assert.equal(pending.body.active,true)
}
await finalizeDueReviews(db,tuesday-1)
await collectNexusEvents(db,tuesday-1)
assert.deepEqual(weekEvents(),[])
// A legacy live alarm must be hidden and then reconciled when the workout passes.
raw.prepare('INSERT INTO nexus_events VALUES(?,?,?)').run('unopposed',week,sunday)
assert.equal((await modeAction(db,{member:'unopposed'},{action:'personalStats'},tuesday-1,true)).body.nexusEvents,0)
assert.equal((await modeAction(db,{member:'absent'},{action:'weeklyTimeline'},monday,true)).body.missed,0)
await finalizeDueReviews(db,tuesday)
await collectNexusEvents(db,tuesday)
// Simulate replay of a missed job on Wednesday.
raw.prepare('UPDATE stats_collection SET next_day=?').run('2027-01-19')
await collectNexusEvents(db,tuesday+86400000)
assert.deepEqual(weekEvents(),['absent','extra1','extra2','fiveReject','fourApprove','noApproval','priorEvent'])
assert.equal((await modeAction(db,{member:'fiveReject'},{action:'personalStats'},tuesday,true)).body.nexusEvents,1)
assert.equal((await modeAction(db,{member:'fiveReject'},{action:'weeklyTimeline'},tuesday,true)).body.missed,1)


// A Thursday submission still counts until the applicable KST cutoff.
const liveRoom='9'.repeat(32),liveDay='2027-01-21',evening=kst(liveDay)+18*hour
raw.prepare('INSERT INTO groups VALUES(?,?)').run('923456',liveRoom)
for(const member of ['runner','resting']){
 raw.prepare('INSERT INTO account_users VALUES(?,?,?,?)').run(member,member,member,monday)
 raw.prepare('INSERT INTO review_memberships VALUES(?,?,?,?,NULL)').run(liveRoom,member,member,'2027-01-18')
}
const timeline=async(member,time)=>(await modeAction(db,{member},{action:'weeklyTimeline'},time,true)).body
await handleReview(db,'runner',{room:liveRoom,day:liveDay,action:'reviewDaily'},evening)
for(const [member,kind] of [['runner','workout'],['resting','excuse']]){
 raw.prepare("UPDATE review_records SET submission_kind=?,reason='test',evidence='test',submitted_at=? WHERE room=? AND day=? AND member=?")
  .run(kind,evening,liveRoom,liveDay,member)
 assert.equal((await timeline(member,evening)).active,true)
}
await handleReview(db,'runner',{action:'reviewVote',subject:'resting',decision:'approve',day:liveDay,room:liveRoom},evening)
assert.equal((await timeline('resting',kst('2027-01-22')-1)).missed,4)
assert.equal((await timeline('resting',kst('2027-01-22'))).active,false)
assert.equal((await timeline('runner',kst('2027-01-22'))).active,true)
raw.prepare('INSERT INTO solo_records VALUES(?,?,?,?,?,?,?)').run('runner','fri','2027-01-22','운동',30,'',kst('2027-01-22')+hour)
assert.equal((await timeline('runner',kst('2027-01-23')-1)).missed,4)
assert.equal((await timeline('runner',kst('2027-01-23'))).missed,3)
console.log('PASS: weekly timeline growth, pending reviews, live alarm recovery, Tuesday settlement and cross-month calendar')

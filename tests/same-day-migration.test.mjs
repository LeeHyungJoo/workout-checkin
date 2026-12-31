import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {sqliteAdapter} from '../app/review-sqlite.mjs'
import {handleReview} from '../app/review.mjs'

const today='2026-12-31',tomorrow='2027-01-01',yesterday='2026-12-30'
const now=Date.parse(today+'T10:00:00+09:00')
const raw=new DatabaseSync(':memory:')
raw.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'))
const db=sqliteAdapter(raw),room='a'.repeat(32),other='b'.repeat(32)
raw.prepare('INSERT INTO groups VALUES(?,?)').run('123456',room)
raw.prepare('INSERT INTO groups VALUES(?,?)').run('654321',other)
raw.prepare('INSERT INTO group_settings VALUES(?,?,?)').run(room,'Team','owner')
const member=(r,m,joined,left=null)=>raw.prepare('INSERT INTO review_memberships VALUES(?,?,?,?,?)').run(r,m,m,joined,left)
member(room,'owner',yesterday)
member(room,'friend',yesterday)
const review=(m,action,data={},day=today)=>handleReview(db,m,{room,day,action,...data},now)
await review('owner','reviewDaily',{},yesterday)
await review('owner','reviewDaily')
const evidence='data:image/jpeg;base64,/9j/AA=='
await review('owner','reviewSubmit',{kind:'excuse',reason:'rest',evidence})
await review('friend','reviewVote',{subject:'owner',decision:'approve'})
// Previous policy: two approvals pending from earlier today, one a same-day rejoin.
member(room,'new',tomorrow)
member(room,'rejoin',today,today)
member(room,'rejoin',tomorrow)
// Simulate a legacy transition with an overlapping active group: not promoted.
raw.exec('DROP TRIGGER single_group_membership_insert')
member(room,'transition',tomorrow)
member(other,'transition',yesterday,tomorrow)
const migration=readFileSync(new URL('../db/migration-same-day-membership.sql',import.meta.url),'utf8')
 .replaceAll("date('now','+9 hours','+1 day')","'"+tomorrow+"'")
 .replaceAll("date('now','+9 hours')","'"+today+"'")
raw.exec(migration)
raw.exec(migration)
for(const m of ['new','rejoin']){
 const result=await review(m,'reviewDaily')
 assert.equal(result.status,200)
 assert.equal(result.body.readOnly,false)
 assert.equal((await review(m,'reviewVote',{subject:'owner',decision:'approve'})).status,200)
 assert.equal((await review(m,'reviewDaily',{},yesterday)).status,403)
}
const records=(await review('owner','reviewDaily')).body.records
assert.equal(records.length,4)
assert.ok(records.every(r=>r.eligible_voters===3))
assert.equal(records.find(r=>r.member==='owner').approvals,3)
assert.deepEqual(raw.prepare('SELECT joined_day,left_day FROM review_memberships WHERE room=? AND member=? ORDER BY joined_day').all(room,'rejoin').map(r=>[r.joined_day,r.left_day]),[[today,null],[tomorrow,tomorrow]])
assert.equal(raw.prepare('SELECT joined_day FROM review_memberships WHERE room=? AND member=?').get(room,'transition').joined_day,tomorrow)
assert.ok((await review('owner','reviewDaily',{},yesterday)).body.records.every(r=>r.eligible_voters===1))
raw.close()
console.log('PASS: legacy pending approvals, repeat migration, same-day rejoin, existing votes, prior-day roster, overlapping group guard')

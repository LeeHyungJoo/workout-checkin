import {groupAction} from './accounts.mjs'
import {koreanDay,ensureDay} from './review.mjs'

const sql=(db,query,...args)=>db.prepare(query).bind(...args)
const fail=(status,error)=>({status,body:{error}})
const ok=(...recipients)=>({status:200,body:{},notify:[...new Set(recipients.filter(Boolean))]})
const enrolled="(left_day IS NULL OR (left_day>? AND left_day>joined_day))"
const ownerGate=`EXISTS(SELECT 1 FROM group_settings s JOIN review_memberships m ON m.room=s.room AND m.member=s.owner
  WHERE s.room=? AND s.owner=? AND m.left_day IS NULL)`
export const membershipActions=['groupCancel','groupApprove','groupReject','groupKick','groupTransfer','groupLeave','reviewLeave']

export async function membershipAction(db,member,data,now){
  const {room,action,requestId,target}=data,today=koreanDay(now)
  if(action==='joinGroup'){
    if(typeof data.code!=='string'||!/^\d{6}$/.test(data.code))return fail(400,'invalid_code')
    const nickname=(typeof data.nickname==='string'&&data.nickname.trim())||'그룹원 '+member.slice(-6)
    if(nickname.length>16)return fail(400,'invalid_nickname')
    const group=await sql(db,'SELECT g.room,s.owner FROM groups g JOIN group_settings s ON s.room=g.room WHERE g.code=?',data.code).first()
    if(!group?.owner)return fail(404,'invalid_code')
    await sql(db,`INSERT INTO group_join_requests(member,room,nickname,request_id,requested_at)
      SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM group_settings WHERE room=? AND owner IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM review_memberships WHERE member=? AND ${enrolled})
      ON CONFLICT(member) DO NOTHING`,member,group.room,nickname,crypto.randomUUID(),now,group.room,member,today).run()
    const pending=await sql(db,'SELECT room FROM group_join_requests WHERE member=?',member).first()
    if(pending?.room!==group.room)return fail(409,pending?'join_pending':'single_group_limit')
    return ok(member,(await sql(db,'SELECT owner FROM group_settings WHERE room=?',group.room).first())?.owner)
  }
  if(typeof room!=='string'||!/^[a-f0-9]{32}$/.test(room))return fail(400,'invalid_room')
  const group=await sql(db,'SELECT owner FROM group_settings WHERE room=?',room).first()
  if(action==='groupCancel'){
    const deleted=await sql(db,'DELETE FROM group_join_requests WHERE room=? AND member=? AND request_id=?',room,member,requestId??'').run()
    if(!deleted.meta.changes)return fail(409,'application_changed')
    const current=await sql(db,'SELECT owner FROM group_settings WHERE room=?',room).first()
    return ok(member,current?.owner)
  }
  if(['groupTransfer','groupLeave','reviewLeave'].includes(action)){
    const applicants=group?.owner===member&&action!=='groupTransfer'?(await sql(db,'SELECT member FROM group_join_requests WHERE room=?',room).all()).results:[]
    const result=await groupAction(db,member,{...data,action:action==='reviewLeave'?'groupLeave':action},now)
    if(result.status===200)result.notify=[member,group?.owner,action==='groupTransfer'?target:null,...applicants.map(r=>r.member)].filter(Boolean)
    return result
  }
  if(group?.owner!==member||!await sql(db,'SELECT 1 WHERE '+ownerGate,room,member).first())return fail(403,'owner_required')
  if(action==='groupKick'){
    if(typeof target!=='string'||target===member)return fail(400,'invalid_member')
    // Freeze today's voting thresholds before revoking access in the same transaction.
    const kick=sql(db,`UPDATE review_memberships SET left_day=MAX(joined_day,?)
      WHERE room=? AND member=? AND ${enrolled} AND ${ownerGate}`,today,room,target,today,room,member)
    const removed=(await ensureDay(db,room,today,[kick])).at(-1)
    return (removed.meta?.changes??removed.changes)?ok(member,target):fail(409,'invalid_member')
  }
  const pending=await sql(db,'SELECT member FROM group_join_requests WHERE room=? AND request_id=?',room,requestId??'').first()
  if(!pending)return fail(409,'application_changed')
  const args=[room,requestId,room,member]
  const remove=sql(db,`DELETE FROM group_join_requests WHERE room=? AND request_id=? AND ${ownerGate}`,...args)
  if(action==='groupReject'){
    if(!(await remove.run()).meta.changes)return fail(409,'application_changed')
  }else if(action==='groupApprove'){
    const insert=sql(db,`INSERT INTO review_memberships(room,member,nickname,joined_day)
      SELECT room,member,nickname,? FROM group_join_requests WHERE room=? AND request_id=? AND ${ownerGate}
      ON CONFLICT(room,member,joined_day) DO UPDATE SET nickname=excluded.nickname,left_day=NULL`,today,...args)
    // Add the approved member to today's frozen roster without dropping existing
    // records (including members kicked today) or changing previous dates/votes.
    const addRecord=sql(db,`INSERT OR IGNORE INTO review_records(room,day,member,nickname,eligible_voters,required_approvals)
      SELECT m.room,?,m.member,m.nickname,0,1 FROM review_memberships m
      WHERE m.room=? AND m.member=? AND m.joined_day=? AND m.left_day IS NULL`,today,room,pending.member,today)
    const updateQuorum=sql(db,`UPDATE review_records AS r SET
      eligible_voters=(SELECT COUNT(*)-1 FROM review_records WHERE room=r.room AND day=r.day),
      required_approvals=(SELECT (COUNT(*)-1)/2+1 FROM review_records WHERE room=r.room AND day=r.day)
      WHERE r.room=? AND r.day=? AND r.finalized_at IS NULL
      AND EXISTS(SELECT 1 FROM review_records WHERE room=r.room AND day=r.day AND member=?)`,room,today,pending.member)
    const [,,added]=await ensureDay(db,room,today,[insert,addRecord,updateQuorum,remove])
    if(!(added.meta?.changes??added.changes))return fail(409,'application_changed')
  }else return fail(400,'invalid_action')
  return ok(member,pending.member)
}

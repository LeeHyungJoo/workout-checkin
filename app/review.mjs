import {inspectPhoto,assessCapture} from './photo-auth.mjs';
const DAY_MS = 86400000;
const KST_MS = 9 * 60 * 60 * 1000;
const MAX_HISTORY_DAYS = 366;
const STATUS = Object.freeze({
  workoutApproved: '운동 완료_인정',
  workoutRejected: '운동 완료_미인정',
  missed: '운동 미수행_미인정',
  excused: '운동 미수행_인정'
});

export function koreanDay(time) {
  return new Date(time + KST_MS).toISOString().slice(0, 10);
}
function startOfDay(day) {
  return Date.parse(day + 'T00:00:00+09:00');
}
function nextDay(day) {
  return koreanDay(startOfDay(day) + DAY_MS);
}
export function requiredApprovals(eligibleVoters) {
  return Math.max(1, Math.ceil(eligibleVoters / 2));
}
export function resolveReviewStatus(kind, approvals, required) {
  const approved = approvals >= required;
  if (kind === 'workout') return approved ? STATUS.workoutApproved : STATUS.workoutRejected;
  return kind === 'excuse' && approved ? STATUS.excused : STATUS.missed;
}
function fail(status, error) { return {status, body: {error}}; }
function ok(body) { return {status: 200, body}; }
function validDate(day, today) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const start = startOfDay(day);
  return Number.isFinite(start) && koreanDay(start) === day && day <= today &&
    start >= startOfDay(today) - MAX_HISTORY_DAYS * DAY_MS;
}
function validEvidence(value) {
  if (typeof value !== 'string' || value.length > 1200000) return false;
  return /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(value) ||
    /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(value) ||
    /^data:application\/pdf;base64,JVBERi0[A-Za-z0-9+/]+=*$/.test(value);
}
function stmt(db, sql, ...args) { return db.prepare(sql).bind(...args); }

export async function ensureDay(db, room, day, subsequentWrites=[]) {
  const start = startOfDay(day);
  return db.batch([
    stmt(db, 'INSERT OR IGNORE INTO review_days VALUES(?,?,?,?)', room, day, start + DAY_MS, start + 2 * DAY_MS),
    stmt(db, `INSERT OR IGNORE INTO review_records(room,day,member,nickname,eligible_voters,required_approvals)
      SELECT room, ?, member, nickname, COUNT(*) OVER ()-1, (COUNT(*) OVER ()-1)/2+1
      FROM review_memberships WHERE room=? AND joined_day<=? AND (left_day IS NULL OR left_day>?)`,
      day, room, day, day),
    ...subsequentWrites
  ]);
}
// Derive from the submission boundary so existing open days use the new rule too.
const recordDeadline=`SELECT CASE r.submission_kind
  WHEN 'workout' THEN submit_deadline+86400000
  WHEN 'excuse' THEN submit_deadline
  ELSE submit_deadline+43200000 END
  FROM review_days d WHERE d.room=r.room AND d.day=r.day`;
const recordRevision='COALESCE((SELECT revision FROM review_revisions v WHERE v.room=r.room AND v.day=r.day AND v.member=r.member),0)';
const pendingVersion=`r.room=? AND r.day=? AND r.member=? AND r.submitted_at=? AND r.submission_kind=?
  AND r.finalized_at IS NULL AND r.final_status IS NULL AND ?<(${recordDeadline}) AND ${recordRevision}=?`;
export async function finalizeRange(db, room, firstDay, lastDay, now) {
  await stmt(db, `UPDATE review_records AS r SET
    final_status=CASE
      WHEN submission_kind='workout' THEN CASE WHEN
        (SELECT COUNT(*) FROM review_votes v WHERE v.room=r.room AND v.day=r.day AND v.subject=r.member AND v.decision='reject')>=r.required_approvals
        THEN '운동 완료_미인정' ELSE '운동 완료_인정' END
      WHEN submission_kind='excuse' AND
        (SELECT COUNT(*) FROM review_votes v WHERE v.room=r.room AND v.day=r.day AND v.subject=r.member AND v.decision='approve')>=MAX(1,(r.eligible_voters+1)/2)
        THEN '운동 미수행_인정' ELSE '운동 미수행_미인정' END,
    finalized_at=(${recordDeadline})
    WHERE room=? AND day BETWEEN ? AND ? AND finalized_at IS NULL AND
      (${recordDeadline})<=?`, room, firstDay, lastDay, now).run();
}
async function finalizeDay(db, room, day, now) {
  return finalizeRange(db, room, day, day, now);
}

// Only dates during which the requester was part of the daily roster are visible.
// One set-based transaction materializes missing days and eligible records,
// including entirely inactive days, without fetching proof images or files.
async function reviewMonth(db, room, member, month, today, now) {
  const minDay = koreanDay(now - MAX_HISTORY_DAYS * DAY_MS);
  const minMonth = minDay.slice(0, 7);
  const maxMonth = today.slice(0, 7);
  if(typeof month!=='string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
     month<minMonth || month>maxMonth)return fail(400,'invalid_month');
  const firstDay = month+'-01';
  const first = firstDay<minDay?minDay:firstDay;
  const monthDate = new Date(startOfDay(firstDay) + KST_MS);
  monthDate.setUTCMonth(monthDate.getUTCMonth()+1);
  const endOfMonth = new Date(+monthDate-DAY_MS).toISOString().slice(0,10);
  const last = endOfMonth<today?endOfMonth:today;

  const dates = `WITH RECURSIVE dates(day) AS (
    SELECT ? UNION ALL SELECT date(day,'+1 day') FROM dates WHERE day<?
  ), visible_days AS (
    SELECT d.day FROM dates d WHERE EXISTS(
      SELECT 1 FROM review_memberships v WHERE v.room=? AND v.member=?
      AND v.joined_day<=d.day AND (v.left_day IS NULL OR v.left_day>d.day)
    )
  )`;
  const rangeArgs = [first,last,room,member];
  await db.batch([
    stmt(db, dates+` INSERT OR IGNORE INTO review_days(room,day,submit_deadline,vote_deadline)
      SELECT ?,day,CAST(strftime('%s', day||'T00:00:00+09:00') AS INTEGER)*1000+86400000,
      CAST(strftime('%s',day||'T00:00:00+09:00') AS INTEGER)*1000+172800000
      FROM visible_days`,...rangeArgs,room),
    stmt(db, dates+` INSERT OR IGNORE INTO review_records(room,day,member,nickname,eligible_voters,required_approvals)
      SELECT m.room,d.day,m.member,m.nickname,COUNT(*) OVER (PARTITION BY d.day)-1,
      (COUNT(*) OVER (PARTITION BY d.day)-1)/2+1
      FROM visible_days d JOIN review_memberships m ON m.room=? AND m.joined_day<=d.day
      AND (m.left_day IS NULL OR m.left_day>d.day)`,...rangeArgs,room)
  ]);
  await finalizeRange(db,room,first,last,now);
  const {results}=await stmt(db,`SELECT r.day,r.member,r.nickname,r.final_status,r.submission_kind,r.finalized_at
    FROM review_records r WHERE r.room=? AND r.day BETWEEN ? AND ?
    AND EXISTS(SELECT 1 FROM review_records viewer WHERE viewer.room=r.room AND viewer.day=r.day AND viewer.member=?)
    ORDER BY r.day,r.member`,room,first,last,member).all();

  const summaries=new Map();
  for(const record of results){
    let summary=summaries.get(record.member);
    if(!summary){
      summary={member:record.member,nickname:record.nickname,mine:record.member===member,
        days:[],finalizedDays:0,pendingDays:0,workoutApproved:0,workoutRejected:0,excused:0,missed:0};
      summaries.set(record.member,summary);
    }
    summary.nickname=record.nickname;
    const final=record.finalized_at!==null;
    summary.days.push({day:record.day,status:final?record.final_status:null,final,submissionKind:record.submission_kind});
    if(!final){summary.pendingDays++;continue;}
    summary.finalizedDays++;
    switch(record.final_status){
      case STATUS.workoutApproved:summary.workoutApproved++;break;
      case STATUS.workoutRejected:summary.workoutRejected++;break;
      case STATUS.excused:summary.excused++;break;
      case STATUS.missed:summary.missed++;break;
    }
  }
  const members=Array.from(summaries.values(),summary=>({
    ...summary,eligibleDays:summary.days.length,
    rate:summary.finalizedDays?Math.round(100*summary.workoutApproved/summary.finalizedDays):null
  }));
  members.sort((a,b)=>(b.rate??-1)-(a.rate??-1)||b.workoutApproved-a.workoutApproved||a.nickname.localeCompare(b.nickname,'ko'));
  return ok({month,today,minMonth,maxMonth,members});
}

async function enroll(db, room, member, code, nickname, today) {
  if(typeof nickname!=='string' || nickname.trim().length>16)return fail(400,'invalid_nickname');
  nickname=nickname.trim()||('그룹원 '+member.slice(-6));
  const group = await stmt(db,'SELECT room FROM groups WHERE room=? AND code=?',room,code).first();
  if(!group)return fail(403,'invalid_group');
  const effective = nextDay(today);
  // A member that already has an active or pending interval keeps its original date.
  const current = await stmt(db,`SELECT joined_day,left_day FROM review_memberships
    WHERE room=? AND member=? AND (left_day IS NULL OR left_day>?) ORDER BY joined_day DESC LIMIT 1`,
    room, member, today).first();
  if(current){
    await stmt(db,`UPDATE review_memberships SET nickname=?, left_day=NULL
      WHERE room=? AND member=? AND joined_day=?`,nickname.trim(),room,member,current.joined_day).run();
    return ok({effectiveDay:current.joined_day});
  }
  await stmt(db,`INSERT INTO review_memberships(room,member,nickname,joined_day) VALUES(?,?,?,?)
    ON CONFLICT(room,member,joined_day) DO UPDATE SET nickname=excluded.nickname,left_day=NULL`,room,member,nickname.trim(),effective).run();
  return ok({effectiveDay:effective});
}
export async function handleInbox(db, member, data, now=Date.now()) {
  if(data.action==='inboxReadAll'){
    await stmt(db,'UPDATE review_notices SET read_at=? WHERE recipient=? AND read_at IS NULL',now,member).run();
    return ok({});
  }
  if(data.action==='inboxRead'){
    if(!Number.isSafeInteger(data.id))return fail(400,'invalid_notice');
    await stmt(db,'UPDATE review_notices SET read_at=? WHERE recipient=? AND rowid=? AND read_at IS NULL',now,member,data.id).run();
    return ok({});
  }
  const {unread}=await stmt(db,'SELECT COUNT(*) AS unread FROM review_notices WHERE recipient=? AND read_at IS NULL',member).first();
  if(data.action==='inboxCount')return ok({unread});
  const cursor=data.cursor;
  if(cursor&&(!Number.isSafeInteger(cursor.time)||!Number.isSafeInteger(cursor.id)))return fail(400,'invalid_notice');
  const {results}=await stmt(db,`SELECT n.rowid AS id,n.room,n.day,n.subject,n.created_at,n.read_at,
    n.subject=n.recipient AS result,r.nickname,r.submission_kind,r.final_status,r.finalized_at,g.name AS group_name
    FROM review_notices n JOIN review_records r ON r.room=n.room AND r.day=n.day AND r.member=n.subject
    LEFT JOIN group_settings g ON g.room=n.room WHERE n.recipient=?
    ${cursor?'AND (n.created_at,n.rowid)<(?,?)':''}
    ORDER BY n.created_at DESC,n.rowid DESC LIMIT 31`,member,...(cursor?[cursor.time,cursor.id]:[])).all();
  const notices=results.slice(0,30),last=notices.at(-1);
  return ok({unread,notices,cursor:results.length>30?{time:last.created_at,id:last.id}:null});
}

// Legacy rows hold a data URL. Multi-file rows hold ordered, server-issued IDs.
export async function expandReviewEvidence(db,records){
  const manifests=records.filter(row=>row.evidence?.startsWith('[')).map(row=>[row,JSON.parse(row.evidence)]);
  const ids=manifests.flatMap(([,items])=>items),files=new Map();
  for(let i=0;i<ids.length;i+=3){
    const batch=ids.slice(i,i+3);
    const {results}=await stmt(db,`SELECT id,evidence FROM review_attachments WHERE id IN (${batch.map(()=>'?').join(',')})`,...batch).all();
    for(const item of results)files.set(item.id,item.evidence);
  }
  for(const [row,items] of manifests){
    const [first,...rest]=items.map(id=>files.get(id)).filter(Boolean);
    row.evidence=first??null;
    row.additionalEvidence=rest;
  }
}

async function editReview(db,member,data,now,excluded){
  const {room,day,kind,submittedAt,revision}=data;
  if(!Number.isSafeInteger(submittedAt)||!Number.isSafeInteger(revision)||!['workout','excuse'].includes(kind))return fail(400,'invalid_submission');
  const versionArgs=[room,day,member,submittedAt,kind,now,revision];
  const fromPending=' FROM review_records r WHERE '+pendingVersion;
  const current=await stmt(db,'SELECT evidence,reason,captured_at,capture_timezone,capture_offset_source,capture_format'+fromPending,...versionArgs).first();
  if(!current)return fail(409,'submission_changed');
  if(data.action==='reviewPrepareAttachment'){
    if(!Number.isInteger(data.slot)||data.slot<0||data.slot>2||!validEvidence(data.evidence))return fail(400,'invalid_submission');
    let capture=null;
    if(kind==='workout'){
      if(!data.evidence.startsWith('data:image/'))return fail(400,'photo_type');
      capture=assessCapture(await inspectPhoto(data.originalPhoto),now,day);
      if(!capture.ok)return fail(400,capture.error);
    }
    const id=crypto.randomUUID();
    const result=await stmt(db,`INSERT INTO review_edit_uploads(id,room,day,member,slot,evidence,capture)
      SELECT ?,r.room,r.day,r.member,?,?,?`+fromPending+`
      ON CONFLICT(room,day,member,slot) DO UPDATE SET id=excluded.id,evidence=excluded.evidence,capture=excluded.capture`,
      id,data.slot,data.evidence,capture?JSON.stringify(capture):null,...versionArgs).run();
    return result.meta.changes?ok({id}):fail(409,'submission_changed');
  }
  const parts=data.attachments;
  if(typeof data.reason!=='string'||data.reason.length>500||(kind==='excuse'&&!data.reason.trim())||
    !Array.isArray(parts)||parts.length<1||parts.length>3||new Set(parts).size!==parts.length)return fail(400,'invalid_submission');
  // A number retains a position in this exact saved version. A UUID identifies a newly staged upload.
  const manifest=current.evidence.startsWith('[')?JSON.parse(current.evidence):null;
  const old=manifest?(await stmt(db,'SELECT id,slot,capture FROM review_attachments WHERE room=? AND day=? AND member=?',room,day,member).all()).results:[];
  const uploads=(await stmt(db,'SELECT id,capture FROM review_edit_uploads WHERE room=? AND day=? AND member=?',room,day,member).all()).results;
  const chosen=[];
  for(const part of parts){
    if(Number.isInteger(part)&&part>=0&&part<(manifest?.length??1)){
      if(manifest){
        const item=old.find(row=>row.id===manifest[part]);
        if(!item)return fail(409,'submission_changed');
        chosen.push({...item,keep:part,meta:JSON.parse(item.capture)});
      }else{
        const meta=current.captured_at===null?null:{ok:true,capturedAt:current.captured_at,timezone:current.capture_timezone,
          offsetSource:current.capture_offset_source,format:current.capture_format};
        chosen.push({keep:0,legacy:true,id:crypto.randomUUID(),meta});
      }
    }else if(typeof part==='string'){
      const item=uploads.find(row=>row.id===part);
      if(!item)return fail(409,'attachments_changed');
      const meta=JSON.parse(item.capture);
      if(kind==='workout'){
        const verdict=assessCapture(meta,now,day);
        if(!verdict.ok){excluded.push({id:part,error:verdict.error});continue;}
      }
      chosen.push({id:part,meta});
    }else return fail(400,'invalid_submission');
  }
  if(!chosen.length)return {status:400,body:{error:'no_valid_attachments',excluded}};
  const reason=data.reason.trim();
  if(reason===current.reason&&chosen.length===(manifest?.length??1)&&chosen.every((item,i)=>item.keep===i))return null;
  const fresh=chosen.filter(item=>item.keep===undefined).map(item=>item.id);
  // Every statement sees the same version and upload IDs inside one atomic batch.
  const guard=pendingVersion+' AND (SELECT count(*) FROM review_edit_uploads WHERE id IN (SELECT value FROM json_each(?)))=?';
  const args=[...versionArgs,JSON.stringify(fresh),fresh.length];
  const available=[0,1,2].filter(slot=>!chosen.some(item=>item.slot===slot));
  const writes=[];
  for(const item of chosen){
    if(item.slot!==undefined)continue;
    const source=item.legacy?'r.evidence':'(SELECT evidence FROM review_edit_uploads WHERE id=?)';
    writes.push(stmt(db,`INSERT OR REPLACE INTO review_attachments(id,room,day,member,slot,kind,evidence,capture)
      SELECT ?,r.room,r.day,r.member,?,r.submission_kind,${source},? FROM review_records r WHERE ${guard}`,
      item.id,available.shift(),...(item.legacy?[]:[item.id]),item.meta?JSON.stringify(item.meta):null,...args));
  }
  const first=chosen[0].meta;
  writes.push(stmt(db,`UPDATE review_records AS r SET reason=?,evidence=?,captured_at=?,capture_timezone=?,capture_offset_source=?,capture_format=? WHERE ${guard}`,
    reason,JSON.stringify(chosen.map(item=>item.id)),first?.capturedAt??null,first?.timezone??null,first?.offsetSource??null,first?.format??null,...args));
  const updated=(await db.batch(writes)).at(-1);
  return (updated.meta?.changes??updated.changes)?null:fail(409,'submission_changed');
}

export async function handleReview(db, member, data, now=Date.now()) {
  const {room,action,day,code,nickname,kind,reason,evidence,subject,decision}=data;
  if(typeof room!=='string'||!/^[a-f0-9]{32}$/.test(room))return fail(400,'invalid_room');
  const today=koreanDay(now);
  if(action==='reviewEnroll')return enroll(db,room,member,code,nickname,today);
  const membership=await stmt(db,`SELECT joined_day,left_day FROM review_memberships WHERE room=? AND member=?
    ORDER BY joined_day DESC LIMIT 1`,room,member).first();
  if(action==='reviewMembership')return ok({membership,today});
  if(!membership)return fail(403,'not_enrolled');
  if(action==='reviewNotices'||action==='reviewNoticeRead'){
    if(membership.joined_day>today||(membership.left_day&&membership.left_day<=today))return fail(403,'not_enrolled');
    if(action==='reviewNoticeRead'){
      await stmt(db,'UPDATE review_notices SET read_at=? WHERE room=? AND recipient=? AND day=? AND subject=? AND read_at IS NULL',now,room,member,day,subject).run();
      return ok({});
    }
    const {results}=await stmt(db,`SELECT n.day,n.subject,r.nickname FROM review_notices n
      JOIN review_records r ON r.room=n.room AND r.day=n.day AND r.member=n.subject
      WHERE n.room=? AND n.recipient=? AND n.read_at IS NULL AND r.finalized_at IS NULL AND r.submission_kind='workout'
      AND NOT EXISTS(SELECT 1 FROM review_votes v WHERE v.room=n.room AND v.day=n.day AND v.subject=n.subject AND v.voter=n.recipient)
      ORDER BY n.created_at DESC,n.subject LIMIT 50`,room,member).all();
    return ok({notices:results});
  }
  if(action==='reviewMonth')return reviewMonth(db,room,member,data.month,today,now);
  if(action==='reviewLeave'){
    const effective=nextDay(today);
    await stmt(db,`UPDATE review_memberships SET left_day=? WHERE room=? AND member=?
      AND joined_day=? AND (left_day IS NULL OR left_day>?)`,effective,room,member,membership.joined_day,effective).run();
    return ok({effectiveDay:effective});
  }
  if(!validDate(day,today))return fail(400,'invalid_day');
  const historicalMembership=await stmt(db,'SELECT 1 FROM review_memberships WHERE room=? AND member=? AND joined_day<=? AND (left_day IS NULL OR left_day>?)',room,member,day,day).first();
  const preview=action==='reviewDaily'&&day===today&&membership.joined_day===nextDay(today)&&!membership.left_day;
  if(!historicalMembership&&!preview)return fail(403,'not_in_daily_roster');
  await ensureDay(db,room,day);
  const deadline=await stmt(db,'SELECT submit_deadline,submit_deadline+86400000 AS vote_deadline FROM review_days WHERE room=? AND day=?',room,day).first();
  const roster=await stmt(db,'SELECT member FROM review_records WHERE room=? AND day=? AND member=?',room,day,member).first();
  if(!roster&&!preview)return fail(403,'not_in_daily_roster');
  const excluded=[];
  if(action==='reviewEdit'||(action==='reviewPrepareAttachment'&&data.submittedAt!==undefined)){
    const result=await editReview(db,member,data,now,excluded);
    if(result)return result;
  }else if(action==='reviewSubmit'||action==='reviewPrepareAttachment'){
    if(now>=deadline.submit_deadline)return fail(409,'submission_closed');
    if(!['workout','excuse'].includes(kind))return fail(400,'invalid_submission');
    const preparing=action==='reviewPrepareAttachment';
    if(!preparing&&(typeof reason!=='string'||reason.length>500||(kind==='excuse'&&!reason.trim())))return fail(400,'invalid_submission');
    let capture=null,storedEvidence=evidence,attachmentGuard='',guardArgs=[];
    if(!preparing&&data.attachmentIds!==undefined){
      const ids=data.attachmentIds;
      if(!Array.isArray(ids)||!ids.length||ids.length>3||new Set(ids).size!==ids.length||
        !ids.every(id=>typeof id==='string'&&/^[0-9a-f-]{36}$/.test(id)))return fail(400,'invalid_submission');
      const {results}=await stmt(db,`SELECT id,capture FROM review_attachments WHERE room=? AND day=? AND member=? AND kind=?
        AND id IN (SELECT value FROM json_each(?))`,room,day,member,kind,JSON.stringify(ids)).all();
      if(results.length!==ids.length)return fail(409,'attachments_changed');
      const accepted=[];
      for(const id of ids){
        const meta=JSON.parse(results.find(row=>row.id===id).capture);
        if(meta){
          const verdict=assessCapture(meta,now,day);
          if(!verdict.ok){excluded.push({id,error:verdict.error});continue;}
        }
        if(!accepted.length)capture=meta;
        accepted.push(id);
      }
      if(!accepted.length)return {status:400,body:{error:'no_valid_attachments',excluded}};
      storedEvidence=JSON.stringify(accepted);
      // Another tab can replace a pending slot between validation and commit.
      attachmentGuard=' AND (SELECT count(*) FROM review_attachments WHERE id IN (SELECT value FROM json_each(?)))=?';
      guardArgs=[storedEvidence,accepted.length];
    }else{
      if(!validEvidence(evidence))return fail(400,'invalid_submission');
      if(kind==='workout'){
        if(!evidence.startsWith('data:image/'))return fail(400,'photo_type');
        capture=assessCapture(await inspectPhoto(data.originalPhoto),now,day);
        if(!capture.ok)return {status:400,body:{error:capture.error,capturedAt:capture.capturedAt??null,serverTime:now}};
      }
    }
    if(preparing){
      if(!Number.isInteger(data.slot)||data.slot<0||data.slot>2)return fail(400,'invalid_submission');
      const id=crypto.randomUUID();
      const saved=await stmt(db,`INSERT INTO review_attachments(id,room,day,member,slot,kind,evidence,capture)
        SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM review_records WHERE room=? AND day=? AND member=?
          AND submission_kind IS NULL AND finalized_at IS NULL)
        ON CONFLICT(room,day,member,slot) DO UPDATE SET id=excluded.id,kind=excluded.kind,evidence=excluded.evidence,capture=excluded.capture`,
        id,room,day,member,data.slot,kind,evidence,capture?JSON.stringify(capture):null,room,day,member).run();
      return saved.meta.changes?ok({id}):fail(409,'already_submitted');
    }
    const result=await stmt(db,`UPDATE review_records SET submission_kind=?,reason=?,evidence=?,submitted_at=?,captured_at=?,capture_timezone=?,capture_offset_source=?,capture_format=?
      WHERE room=? AND day=? AND member=? AND submission_kind IS NULL AND finalized_at IS NULL`+attachmentGuard,
      kind,reason.trim(),storedEvidence,now,capture?.capturedAt??null,capture?.timezone??null,capture?.offsetSource??null,capture?.format??null,room,day,member,...guardArgs).run();
    if(!result.meta.changes)return fail(409,attachmentGuard?'attachments_changed':'already_submitted');
  }else if(action==='reviewDelete'){
    if(!Number.isSafeInteger(data.submittedAt))return fail(400,'invalid_submission');
    const pending=`room=? AND day=? AND member=? AND submitted_at=? AND submission_kind IS NOT NULL
      AND finalized_at IS NULL AND final_status IS NULL AND ?<(${recordDeadline})`+(data.revision===undefined?'':' AND '+recordRevision+'= ?');
    const args=[room,day,member,data.submittedAt,now,...(data.revision===undefined?[]:[data.revision])];
    const matching=`room=? AND day=? AND subject=? AND EXISTS(SELECT 1 FROM review_records AS r WHERE ${pending})`;
    const [,,updated]=await db.batch([
      stmt(db,`DELETE FROM review_votes WHERE ${matching}`,room,day,member,...args),
      stmt(db,`DELETE FROM review_notices WHERE ${matching}`,room,day,member,...args),
      stmt(db,`UPDATE review_records AS r SET submission_kind=NULL,reason=NULL,evidence=NULL,submitted_at=NULL,
        captured_at=NULL,capture_timezone=NULL,capture_offset_source=NULL,capture_format=NULL WHERE ${pending}`,...args)
    ]);
    if(!(updated.meta?.changes??updated.changes))return fail(409,'submission_not_pending');
  }else if(action==='reviewVote'){
    if(now>=deadline.vote_deadline)return fail(409,'voting_closed');
    if(subject===member || !['approve','reject'].includes(decision))return fail(400,'invalid_vote');
    const result=await stmt(db,`INSERT INTO review_votes(room,day,subject,voter,decision,voted_at)
      SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM review_records r WHERE room=? AND day=? AND member=? AND
        submission_kind IS NOT NULL AND finalized_at IS NULL AND (submission_kind!='excuse' OR ?<?)
        ${data.revision===undefined?'':'AND '+recordRevision+'=? AND submitted_at=?'})
      ON CONFLICT(room,day,subject,voter) DO UPDATE SET decision=excluded.decision,voted_at=excluded.voted_at`,
      room,day,subject,member,decision,now,room,day,subject,now,deadline.submit_deadline,...(data.revision===undefined?[]:[data.revision,data.submittedAt??null])).run();
    if(!result.meta.changes)return fail(409,'no_reviewable_submission');
  }else if(action!=='reviewDaily')return fail(404,'unknown_action');
  await finalizeDay(db,room,day,now);
  const {results}=await stmt(db,`SELECT r.member,r.nickname,r.eligible_voters,r.required_approvals,r.submission_kind,r.reason,
      r.evidence,r.submitted_at,${recordRevision} AS revision,r.captured_at,r.capture_timezone,r.capture_offset_source,r.capture_format,r.final_status,r.finalized_at,
      (SELECT COUNT(*) FROM review_votes v WHERE v.room=r.room AND v.day=r.day AND v.subject=r.member AND v.decision='approve') AS approvals,
      (SELECT COUNT(*) FROM review_votes v WHERE v.room=r.room AND v.day=r.day AND v.subject=r.member AND v.decision='reject') AS rejections,
      (SELECT decision FROM review_votes v WHERE v.room=r.room AND v.day=r.day AND v.subject=r.member AND v.voter=?) AS myVote
      FROM review_records r WHERE r.room=? AND r.day=? ORDER BY r.nickname,r.member`,member,room,day).all();
  await expandReviewEvidence(db,results);
  return ok({readOnly:preview,...(excluded.length?{excluded}:{}),day,submitDeadline:deadline.submit_deadline,voteDeadline:deadline.vote_deadline,
    phase:now>=deadline.vote_deadline?'final':now>=deadline.submit_deadline?'voting':'submission',
    records:results.map(record=>({...record,required_approvals:requiredApprovals(record.eligible_voters),mine:record.member===member,
      status:record.final_status??resolveReviewStatus(record.submission_kind,record.approvals,requiredApprovals(record.eligible_voters)),
      final:record.finalized_at!==null}))});
}

// Invoked at the KST deadlines. Inactive days are also materialized, so non-submission
// is recorded even when nobody opens the app that day.
export async function finalizeDueReviews(db, now=Date.now()) {
  const day=koreanDay(now-DAY_MS);
  await stmt(db,`DELETE FROM review_attachments AS a WHERE day<=? AND EXISTS(SELECT 1 FROM review_records r
    WHERE r.room=a.room AND r.day=a.day AND r.member=a.member AND r.submission_kind IS NULL)`,day).run();
  const {results}=await stmt(db,`SELECT DISTINCT room FROM review_memberships
    WHERE joined_day<=? AND (left_day IS NULL OR left_day>?)`,day,day).all();
  for(const {room} of results){
    await ensureDay(db,room,day);
  }
  // Recover outstanding submissions even if a scheduled run was missed.
  const {results:pending}=await stmt(db,`SELECT room,MIN(day) AS firstDay,MAX(day) AS lastDay
    FROM review_records WHERE finalized_at IS NULL AND day<=? GROUP BY room`,day).all();
  for(const {room,firstDay,lastDay} of pending)await finalizeRange(db,room,firstDay,lastDay,now);
}

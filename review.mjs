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

async function ensureDay(db, room, day) {
  const start = startOfDay(day);
  // Both statements are one transaction (D1 batch or local SQLite adapter).
  // Membership intervals change only on the next KST date.
  await db.batch([
    stmt(db, 'INSERT OR IGNORE INTO review_days VALUES(?,?,?,?)', room, day, start + DAY_MS, start + 2 * DAY_MS),
    stmt(db, `INSERT OR IGNORE INTO review_records(room,day,member,nickname,eligible_voters,required_approvals)
      SELECT room, ?, member, nickname, COUNT(*) OVER ()-1, (COUNT(*) OVER ()-1)/2+1
      FROM review_memberships WHERE room=? AND joined_day<=? AND (left_day IS NULL OR left_day>?)`,
      day, room, day, day)
  ]);
}
// Derive from the submission boundary so existing open days use the new rule too.
const recordDeadline=`SELECT CASE r.submission_kind
  WHEN 'workout' THEN submit_deadline+86400000
  WHEN 'excuse' THEN submit_deadline
  ELSE submit_deadline+43200000 END
  FROM review_days d WHERE d.room=r.room AND d.day=r.day`;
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
  if(!historicalMembership)return fail(403,'not_in_daily_roster');
  await ensureDay(db,room,day);
  const deadline=await stmt(db,'SELECT submit_deadline,submit_deadline+86400000 AS vote_deadline FROM review_days WHERE room=? AND day=?',room,day).first();
  const roster=await stmt(db,'SELECT member FROM review_records WHERE room=? AND day=? AND member=?',room,day,member).first();
  if(!roster)return fail(403,'not_in_daily_roster');
  if(action==='reviewSubmit'){
    if(now>=deadline.submit_deadline)return fail(409,'submission_closed');
    if(!['workout','excuse'].includes(kind) || !validEvidence(evidence) ||
      typeof reason!=='string' || reason.length>500 || (kind==='excuse'&&!reason.trim()))return fail(400,'invalid_submission');
    let capture=null;
    if(kind==='workout'){
      if(!evidence.startsWith('data:image/'))return fail(400,'photo_type');
      capture=assessCapture(await inspectPhoto(data.originalPhoto),now);
      if(!capture.ok)return {status:400,body:{error:capture.error,capturedAt:capture.capturedAt??null,serverTime:now}};
    }
    // The evidence is immutable once submitted, so votes cannot apply to changed evidence.
    const result=await stmt(db,`UPDATE review_records SET submission_kind=?,reason=?,evidence=?,submitted_at=?,captured_at=?,capture_timezone=?,capture_offset_source=?,capture_format=?
      WHERE room=? AND day=? AND member=? AND submission_kind IS NULL AND finalized_at IS NULL`,
      kind,reason.trim(),evidence,now,capture?.capturedAt??null,capture?.timezone??null,capture?.offsetSource??null,capture?.format??null,room,day,member).run();
    if(!result.meta.changes)return fail(409,'already_submitted');
  }else if(action==='reviewDelete'){
    if(!Number.isSafeInteger(data.submittedAt))return fail(400,'invalid_submission');
    const pending=`room=? AND day=? AND member=? AND submitted_at=? AND submission_kind IS NOT NULL
      AND finalized_at IS NULL AND final_status IS NULL AND ?<(${recordDeadline})`;
    const args=[room,day,member,data.submittedAt,now];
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
      SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM review_records WHERE room=? AND day=? AND member=? AND
        submission_kind IS NOT NULL AND finalized_at IS NULL AND (submission_kind!='excuse' OR ?<?))
      ON CONFLICT(room,day,subject,voter) DO UPDATE SET decision=excluded.decision,voted_at=excluded.voted_at`,
      room,day,subject,member,decision,now,room,day,subject,now,deadline.submit_deadline).run();
    if(!result.meta.changes)return fail(409,'no_reviewable_submission');
  }else if(action!=='reviewDaily')return fail(404,'unknown_action');
  await finalizeDay(db,room,day,now);
  const {results}=await stmt(db,`SELECT r.member,r.nickname,r.eligible_voters,r.required_approvals,r.submission_kind,r.reason,
      r.evidence,r.submitted_at,r.captured_at,r.capture_timezone,r.capture_offset_source,r.capture_format,r.final_status,r.finalized_at,
      (SELECT COUNT(*) FROM review_votes v WHERE v.room=r.room AND v.day=r.day AND v.subject=r.member AND v.decision='approve') AS approvals,
      (SELECT COUNT(*) FROM review_votes v WHERE v.room=r.room AND v.day=r.day AND v.subject=r.member AND v.decision='reject') AS rejections,
      (SELECT decision FROM review_votes v WHERE v.room=r.room AND v.day=r.day AND v.subject=r.member AND v.voter=?) AS myVote
      FROM review_records r WHERE r.room=? AND r.day=? ORDER BY r.nickname,r.member`,member,room,day).all();
  return ok({day,submitDeadline:deadline.submit_deadline,voteDeadline:deadline.vote_deadline,
    phase:now>=deadline.vote_deadline?'final':now>=deadline.submit_deadline?'voting':'submission',
    records:results.map(record=>({...record,required_approvals:requiredApprovals(record.eligible_voters),mine:record.member===member,
      status:record.final_status??resolveReviewStatus(record.submission_kind,record.approvals,requiredApprovals(record.eligible_voters)),
      final:record.finalized_at!==null}))});
}

// Invoked at the KST deadlines. Inactive days are also materialized, so non-submission
// is recorded even when nobody opens the app that day.
export async function finalizeDueReviews(db, now=Date.now()) {
  const day=koreanDay(now-DAY_MS);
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

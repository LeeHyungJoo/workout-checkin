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
  return Math.floor(eligibleVoters / 2) + 1;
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
    stmt(db, 'INSERT OR IGNORE INTO review_days VALUES(?,?,?,?)', room, day, start + DAY_MS, start + DAY_MS + 12 * 3600000),
    stmt(db, `INSERT OR IGNORE INTO review_records(room,day,member,nickname,eligible_voters,required_approvals)
      SELECT room, ?, member, nickname, COUNT(*) OVER ()-1, (COUNT(*) OVER ()-1)/2+1
      FROM review_memberships WHERE room=? AND joined_day<=? AND (left_day IS NULL OR left_day>?)`,
      day, room, day, day)
  ]);
}
async function finalizeDay(db, room, day, now) {
  await stmt(db, `UPDATE review_records AS r SET
    final_status=CASE
      WHEN submission_kind='workout' THEN CASE WHEN
        (SELECT COUNT(*) FROM review_votes v WHERE v.room=r.room AND v.day=r.day AND v.subject=r.member AND v.decision='approve')>=r.required_approvals
        THEN '운동 완료_인정' ELSE '운동 완료_미인정' END
      WHEN submission_kind='excuse' AND
        (SELECT COUNT(*) FROM review_votes v WHERE v.room=r.room AND v.day=r.day AND v.subject=r.member AND v.decision='approve')>=r.required_approvals
        THEN '운동 미수행_인정' ELSE '운동 미수행_미인정' END,
    finalized_at=(SELECT vote_deadline FROM review_days d WHERE d.room=r.room AND d.day=r.day)
    WHERE room=? AND day=? AND finalized_at IS NULL AND
      (SELECT vote_deadline FROM review_days d WHERE d.room=r.room AND d.day=r.day)<=?`, room, day, now).run();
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
export async function handleReview(db, member, data, now=Date.now()) {
  const {room,action,day,code,nickname,kind,reason,evidence,subject,decision}=data;
  if(typeof room!=='string'||!/^[a-f0-9]{32}$/.test(room))return fail(400,'invalid_room');
  const today=koreanDay(now);
  if(action==='reviewEnroll')return enroll(db,room,member,code,nickname,today);
  const membership=await stmt(db,`SELECT joined_day,left_day FROM review_memberships WHERE room=? AND member=?
    ORDER BY joined_day DESC LIMIT 1`,room,member).first();
  if(action==='reviewMembership')return ok({membership,today});
  if(!membership)return fail(403,'not_enrolled');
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
  const deadline=await stmt(db,'SELECT submit_deadline,vote_deadline FROM review_days WHERE room=? AND day=?',room,day).first();
  const roster=await stmt(db,'SELECT member FROM review_records WHERE room=? AND day=? AND member=?',room,day,member).first();
  if(!roster)return fail(403,'not_in_daily_roster');
  if(action==='reviewSubmit'){
    if(now>=deadline.submit_deadline)return fail(409,'submission_closed');
    if(!['workout','excuse'].includes(kind) || !validEvidence(evidence) ||
      typeof reason!=='string' || reason.length>500 || (kind==='excuse'&&!reason.trim()))return fail(400,'invalid_submission');
    // The evidence is immutable once submitted, so votes cannot apply to changed evidence.
    const result=await stmt(db,`UPDATE review_records SET submission_kind=?,reason=?,evidence=?,submitted_at=?
      WHERE room=? AND day=? AND member=? AND submission_kind IS NULL AND finalized_at IS NULL`,
      kind,reason.trim(),evidence,now,room,day,member).run();
    if(!result.meta.changes)return fail(409,'already_submitted');
  }else if(action==='reviewVote'){
    if(now>=deadline.vote_deadline)return fail(409,'voting_closed');
    if(subject===member || !['approve','reject'].includes(decision))return fail(400,'invalid_vote');
    const result=await stmt(db,`INSERT INTO review_votes(room,day,subject,voter,decision,voted_at)
      SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM review_records WHERE room=? AND day=? AND member=? AND
        submission_kind IS NOT NULL AND finalized_at IS NULL)
      ON CONFLICT(room,day,subject,voter) DO UPDATE SET decision=excluded.decision,voted_at=excluded.voted_at`,
      room,day,subject,member,decision,now,room,day,subject).run();
    if(!result.meta.changes)return fail(409,'no_reviewable_submission');
  }else if(action!=='reviewDaily')return fail(404,'unknown_action');
  await finalizeDay(db,room,day,now);
  const {results}=await stmt(db,`SELECT r.member,r.nickname,r.eligible_voters,r.required_approvals,r.submission_kind,r.reason,
      r.evidence,r.submitted_at,r.final_status,r.finalized_at,
      (SELECT COUNT(*) FROM review_votes v WHERE v.room=r.room AND v.day=r.day AND v.subject=r.member AND v.decision='approve') AS approvals,
      (SELECT COUNT(*) FROM review_votes v WHERE v.room=r.room AND v.day=r.day AND v.subject=r.member AND v.decision='reject') AS rejections,
      (SELECT decision FROM review_votes v WHERE v.room=r.room AND v.day=r.day AND v.subject=r.member AND v.voter=?) AS myVote
      FROM review_records r WHERE r.room=? AND r.day=? ORDER BY r.nickname,r.member`,member,room,day).all();
  return ok({day,submitDeadline:deadline.submit_deadline,voteDeadline:deadline.vote_deadline,
    phase:now>=deadline.vote_deadline?'final':now>=deadline.submit_deadline?'voting':'submission',
    records:results.map(record=>({...record,mine:record.member===member,
      status:record.final_status??resolveReviewStatus(record.submission_kind,record.approvals,record.required_approvals),
      final:record.finalized_at!==null}))});
}

// Invoked at KST noon. Inactive days are also materialized, so non-submission
// is recorded even when nobody opens the app that day.
export async function finalizeDueReviews(db, now=Date.now()) {
  const day=koreanDay(now-DAY_MS);
  const {results}=await stmt(db,`SELECT DISTINCT room FROM review_memberships
    WHERE joined_day<=? AND (left_day IS NULL OR left_day>?)`,day,day).all();
  for(const {room} of results){
    await ensureDay(db,room,day);
    await finalizeDay(db,room,day,now);
  }
}

-- Activate approvals still scheduled for tomorrow under the old policy.
-- All dates are KST. Do not alter historical dates, existing votes or posts.
-- Promote only memberships without an overlapping active group.
CREATE VIEW IF NOT EXISTS same_day_join_candidates AS
SELECT p.room,p.member,p.nickname
FROM review_memberships p
WHERE p.joined_day=date('now','+9 hours','+1 day') AND p.left_day IS NULL
AND NOT EXISTS (
  SELECT 1 FROM review_memberships m WHERE m.member=p.member AND m.room<>p.room
  AND m.joined_day<=date('now','+9 hours') AND (m.left_day IS NULL OR m.left_day>date('now','+9 hours'))
)
AND NOT EXISTS (
  SELECT 1 FROM review_memberships m WHERE m.member=p.member AND m.room<>p.room
  AND m.joined_day=p.joined_day AND m.left_day IS NULL
);

INSERT OR IGNORE INTO review_days(room,day,submit_deadline,vote_deadline)
SELECT DISTINCT room,date('now','+9 hours'),
  CAST(strftime('%s',date('now','+9 hours')||'T00:00:00+09:00') AS INTEGER)*1000+86400000,
  CAST(strftime('%s',date('now','+9 hours')||'T00:00:00+09:00') AS INTEGER)*1000+172800000
FROM same_day_join_candidates;

-- Materialize the complete roster, keeping the records of anyone kicked today.
INSERT OR IGNORE INTO review_records(room,day,member,nickname,eligible_voters,required_approvals)
SELECT m.room,date('now','+9 hours'),m.member,m.nickname,0,1
FROM review_memberships m
WHERE m.room IN (SELECT room FROM same_day_join_candidates)
AND m.joined_day<=date('now','+9 hours')
AND (m.left_day IS NULL OR m.left_day>date('now','+9 hours'))
UNION ALL
SELECT room,date('now','+9 hours'),member,nickname,0,1 FROM same_day_join_candidates;

UPDATE review_records AS r SET
  eligible_voters=(SELECT COUNT(*)-1 FROM review_records WHERE room=r.room AND day=r.day),
  required_approvals=(SELECT (COUNT(*)-1)/2+1 FROM review_records WHERE room=r.room AND day=r.day)
WHERE r.day=date('now','+9 hours') AND r.finalized_at IS NULL
AND r.room IN (SELECT room FROM same_day_join_candidates);

-- A member who was kicked and reapproved today may have two interval rows.
-- Reopen today's matching interval and close the unused future interval.
UPDATE review_memberships AS m SET left_day=NULL
WHERE m.joined_day=date('now','+9 hours') AND m.left_day=m.joined_day
AND EXISTS(SELECT 1 FROM same_day_join_candidates p WHERE p.room=m.room AND p.member=m.member);

UPDATE review_memberships AS m SET left_day=m.joined_day
WHERE m.joined_day=date('now','+9 hours','+1 day') AND m.left_day IS NULL
AND EXISTS(SELECT 1 FROM same_day_join_candidates p WHERE p.room=m.room AND p.member=m.member)
AND EXISTS(SELECT 1 FROM review_memberships v WHERE v.room=m.room AND v.member=m.member
  AND v.joined_day=date('now','+9 hours') AND v.left_day IS NULL);

UPDATE review_memberships AS m SET joined_day=date('now','+9 hours')
WHERE m.joined_day=date('now','+9 hours','+1 day') AND m.left_day IS NULL
AND EXISTS(SELECT 1 FROM same_day_join_candidates p WHERE p.room=m.room AND p.member=m.member);

DROP VIEW IF EXISTS same_day_join_candidates;

-- account_users contains the verified Google identities. Run after deploying session-only access.
DELETE FROM review_notices
WHERE subject NOT IN (SELECT member FROM account_users)
   OR recipient NOT IN (SELECT member FROM account_users);
DELETE FROM review_votes
WHERE subject NOT IN (SELECT member FROM account_users)
   OR voter NOT IN (SELECT member FROM account_users);
DELETE FROM hearts
WHERE author NOT IN (SELECT member FROM account_users)
   OR post IN (SELECT id FROM posts WHERE author NOT IN (SELECT member FROM account_users));
DELETE FROM posts WHERE author NOT IN (SELECT member FROM account_users);
DELETE FROM solo_records WHERE member NOT IN (SELECT member FROM account_users);
DELETE FROM single_group_choices WHERE member NOT IN (SELECT member FROM account_users);
DELETE FROM review_records WHERE member NOT IN (SELECT member FROM account_users);
DELETE FROM review_memberships WHERE member NOT IN (SELECT member FROM account_users);

-- Only the open snapshots need a new quorum. Keep the result of finalized days.
WITH roster AS (
  SELECT room,day,COUNT(*)-1 AS voters FROM review_records GROUP BY room,day
)
UPDATE review_records AS r
SET eligible_voters=roster.voters, required_approvals=roster.voters/2+1
FROM roster
WHERE r.room=roster.room AND r.day=roster.day
  AND r.finalized_at IS NULL AND r.eligible_voters<>roster.voters;

UPDATE group_settings AS g SET owner=(
  SELECT m.member FROM review_memberships m
  WHERE m.room=g.room AND (m.left_day IS NULL OR m.left_day>date('now','+9 hours'))
  ORDER BY m.joined_day,m.member LIMIT 1
) WHERE owner IS NOT NULL AND owner NOT IN (SELECT member FROM account_users);

-- Discard pre-cutover login intents for unlinked devices. Active Google sessions are separate.
DELETE FROM account_login WHERE member IS NULL AND legacy_member NOT IN (SELECT member FROM account_users);
DELETE FROM account_login WHERE member IS NOT NULL AND member NOT IN (SELECT member FROM account_users);

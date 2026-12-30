CREATE TABLE IF NOT EXISTS group_join_requests (
  member TEXT PRIMARY KEY,
  room TEXT NOT NULL REFERENCES groups(room),
  nickname TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  requested_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS group_requests_room ON group_join_requests(room,requested_at);
CREATE TRIGGER IF NOT EXISTS group_request_membership_guard
BEFORE INSERT ON review_memberships
WHEN EXISTS(SELECT 1 FROM group_join_requests WHERE member=NEW.member AND room<>NEW.room)
BEGIN
  SELECT RAISE(ABORT,'join_pending');
END;
CREATE TRIGGER IF NOT EXISTS group_request_accepted
AFTER INSERT ON review_memberships
BEGIN
  DELETE FROM group_join_requests WHERE room=NEW.room AND member=NEW.member;
END;
CREATE TRIGGER IF NOT EXISTS group_requests_owner_left
AFTER UPDATE OF owner ON group_settings WHEN NEW.owner IS NULL
BEGIN
  DELETE FROM group_join_requests WHERE room=NEW.room;
END;

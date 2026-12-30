CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT NOT NULL,author TEXT NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,minutes INTEGER NOT NULL,note TEXT NOT NULL,image TEXT NOT NULL,time INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS posts_room ON posts(room,id);
CREATE TABLE IF NOT EXISTS hearts(post INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,author TEXT NOT NULL,PRIMARY KEY(post,author));
CREATE TABLE IF NOT EXISTS groups (code TEXT PRIMARY KEY, room TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS group_attempts (actor TEXT PRIMARY KEY, window INTEGER NOT NULL, attempts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS review_memberships (
  room TEXT NOT NULL REFERENCES groups(room),
  member TEXT NOT NULL,
  nickname TEXT NOT NULL,
  joined_day TEXT NOT NULL,
  left_day TEXT,
  PRIMARY KEY (room, member, joined_day),
  CHECK (left_day IS NULL OR left_day >= joined_day)
);
CREATE INDEX IF NOT EXISTS review_memberships_days ON review_memberships(room, joined_day, left_day);
CREATE TABLE IF NOT EXISTS review_days (
  room TEXT NOT NULL REFERENCES groups(room),
  day TEXT NOT NULL,
  submit_deadline INTEGER NOT NULL,
  vote_deadline INTEGER NOT NULL,
  PRIMARY KEY (room, day)
);
CREATE TABLE IF NOT EXISTS review_records (
  room TEXT NOT NULL,
  day TEXT NOT NULL,
  member TEXT NOT NULL,
  nickname TEXT NOT NULL,
  eligible_voters INTEGER NOT NULL CHECK (eligible_voters >= 0),
  required_approvals INTEGER NOT NULL,
  submission_kind TEXT CHECK (submission_kind IN ('workout','excuse')),
  reason TEXT,
  evidence TEXT,
  submitted_at INTEGER,
  final_status TEXT CHECK (final_status IN ('운동 완료_인정','운동 완료_미인정','운동 미수행_미인정','운동 미수행_인정')),
  finalized_at INTEGER,
  PRIMARY KEY (room, day, member),
  FOREIGN KEY (room, day) REFERENCES review_days(room, day),
  CHECK (required_approvals = eligible_voters / 2 + 1),
  CHECK ((submission_kind IS NULL AND evidence IS NULL AND submitted_at IS NULL) OR
    (submission_kind IS NOT NULL AND evidence IS NOT NULL AND submitted_at IS NOT NULL)),
  CHECK (submission_kind IS NULL OR submission_kind != 'excuse' OR length(trim(reason)) > 0)
);
CREATE TABLE IF NOT EXISTS review_votes (
  room TEXT NOT NULL,
  day TEXT NOT NULL,
  subject TEXT NOT NULL,
  voter TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approve','reject')),
  voted_at INTEGER NOT NULL,
  PRIMARY KEY (room, day, subject, voter),
  FOREIGN KEY (room, day, subject) REFERENCES review_records(room, day, member),
  FOREIGN KEY (room, day, voter) REFERENCES review_records(room, day, member),
  CHECK (subject != voter)
);
ALTER TABLE review_records ADD COLUMN captured_at INTEGER;
ALTER TABLE review_records ADD COLUMN capture_timezone TEXT;
ALTER TABLE review_records ADD COLUMN capture_offset_source TEXT;
ALTER TABLE review_records ADD COLUMN capture_format TEXT;

CREATE TABLE IF NOT EXISTS account_users (
  member TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  nickname TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS account_sessions (
  digest TEXT PRIMARY KEY,
  member TEXT NOT NULL REFERENCES account_users(member),
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS account_login (
  state TEXT PRIMARY KEY,
  proof TEXT NOT NULL,
  legacy_member TEXT NOT NULL,
  nickname TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  member TEXT,
  error TEXT
);
CREATE TABLE IF NOT EXISTS group_settings (
  room TEXT PRIMARY KEY REFERENCES groups(room),
  name TEXT NOT NULL,
  owner TEXT
);
INSERT OR IGNORE INTO group_settings(room,name,owner)
SELECT g.room,'그룹 '||g.code,
  (SELECT m.member FROM review_memberships m WHERE m.room=g.room ORDER BY m.rowid LIMIT 1)
FROM groups g;

CREATE TABLE IF NOT EXISTS solo_records (
  member TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  day TEXT NOT NULL,
  activity TEXT NOT NULL,
  minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 1440),
  note TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(member,entry_id)
);
CREATE INDEX IF NOT EXISTS solo_records_member_day ON solo_records(member,day);
CREATE TABLE IF NOT EXISTS single_group_choices (
  member TEXT PRIMARY KEY,
  room TEXT NOT NULL REFERENCES groups(room)
);
CREATE TRIGGER IF NOT EXISTS single_group_membership_insert
BEFORE INSERT ON review_memberships
WHEN (NEW.left_day IS NULL OR NEW.left_day>NEW.joined_day)
AND EXISTS (
  SELECT 1 FROM review_memberships m
  WHERE m.member=NEW.member AND m.room<>NEW.room
  AND (m.left_day IS NULL OR m.left_day>NEW.joined_day)
  AND (NEW.left_day IS NULL OR NEW.left_day>m.joined_day)
  AND (m.left_day IS NULL OR m.left_day>m.joined_day)
)
BEGIN
  SELECT RAISE(ABORT,'single_group_limit');
END;

CREATE TABLE IF NOT EXISTS review_notices (
  room TEXT NOT NULL,
  day TEXT NOT NULL,
  subject TEXT NOT NULL,
  recipient TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  PRIMARY KEY (room, day, subject, recipient)
);
CREATE INDEX IF NOT EXISTS review_notices_recipient
  ON review_notices(recipient, room, read_at, created_at);
CREATE TRIGGER IF NOT EXISTS require_submission_notice_membership
BEFORE INSERT ON review_notices
WHEN NEW.subject <> NEW.recipient AND NOT EXISTS (
  SELECT 1 FROM review_memberships m
  WHERE m.room=NEW.room AND m.member=NEW.recipient
    AND m.joined_day<=NEW.day AND (m.left_day IS NULL OR m.left_day>NEW.day)
)
BEGIN
  SELECT RAISE(IGNORE);
END;
CREATE TRIGGER IF NOT EXISTS notify_workout_submission
AFTER UPDATE OF submission_kind ON review_records
WHEN OLD.submission_kind IS NULL AND NEW.submission_kind = 'workout'
BEGIN
  INSERT OR IGNORE INTO review_notices (room, day, subject, recipient, created_at)
    SELECT NEW.room, NEW.day, NEW.member, member, NEW.submitted_at
    FROM review_records
    WHERE room = NEW.room AND day = NEW.day AND member <> NEW.member;
END;

CREATE TABLE IF NOT EXISTS incident_reports (
  day TEXT NOT NULL,
  operation TEXT NOT NULL,
  PRIMARY KEY(day, operation)
);

CREATE INDEX IF NOT EXISTS inbox_recipient_time ON review_notices(recipient, created_at DESC);
CREATE INDEX IF NOT EXISTS inbox_unread ON review_notices(recipient) WHERE read_at IS NULL;

CREATE TRIGGER IF NOT EXISTS notify_excuse_submission
AFTER UPDATE OF submission_kind ON review_records
WHEN OLD.submission_kind IS NULL AND NEW.submission_kind = 'excuse'
BEGIN
  INSERT OR IGNORE INTO review_notices(room, day, subject, recipient, created_at)
    SELECT NEW.room, NEW.day, NEW.member, member, NEW.submitted_at FROM review_records
    WHERE room = NEW.room AND day = NEW.day AND member <> NEW.member;
END;

CREATE TRIGGER IF NOT EXISTS notify_review_result
AFTER UPDATE OF finalized_at ON review_records
WHEN OLD.finalized_at IS NULL AND NEW.finalized_at IS NOT NULL AND NEW.submission_kind IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO review_notices(room, day, subject, recipient, created_at)
    VALUES(NEW.room, NEW.day, NEW.member, NEW.member, NEW.finalized_at);
END;

CREATE TABLE IF NOT EXISTS web_email_logins (
  state TEXT PRIMARY KEY REFERENCES account_login(state) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS account_email (
  member TEXT PRIMARY KEY REFERENCES account_users(member) ON DELETE CASCADE,
  address TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1))
);
CREATE TABLE IF NOT EXISTS notice_mail (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL REFERENCES account_email(member) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  expires_at INTEGER,
  first_attempt INTEGER,
  next_attempt INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS notice_mail_due ON notice_mail(next_attempt);
CREATE TRIGGER IF NOT EXISTS cancel_notice_mail
AFTER UPDATE ON account_email WHEN NEW.enabled=0 OR NEW.address<>OLD.address
BEGIN
  DELETE FROM notice_mail WHERE member=NEW.member;
END;
CREATE TRIGGER IF NOT EXISTS queue_notice_mail
AFTER INSERT ON review_notices
BEGIN
  INSERT INTO notice_mail(id,member,kind,expires_at)
    SELECT lower(hex(randomblob(16))),e.member,
      CASE WHEN NEW.subject<>NEW.recipient THEN r.submission_kind ELSE r.final_status END,
      CASE WHEN NEW.subject=NEW.recipient THEN NULL
           WHEN r.submission_kind='workout' THEN d.submit_deadline+86400000
           ELSE d.submit_deadline END
    FROM account_email e JOIN review_records r
      ON r.room=NEW.room AND r.day=NEW.day AND r.member=NEW.subject
    JOIN review_days d ON d.room=r.room AND d.day=r.day
    WHERE e.member=NEW.recipient AND e.enabled=1 AND e.address<>'';
END;

CREATE TABLE IF NOT EXISTS solo_record_photos (
  member TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  image TEXT NOT NULL,
  PRIMARY KEY(member,entry_id),
  FOREIGN KEY(member,entry_id) REFERENCES solo_records(member,entry_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS stats_collection (
  id INTEGER PRIMARY KEY CHECK (id=1),
  started_at INTEGER NOT NULL,
  next_day TEXT NOT NULL
);
INSERT OR IGNORE INTO stats_collection VALUES
  (1,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),date('now','+9 hours'));

CREATE TABLE IF NOT EXISTS nexus_events (
  member TEXT NOT NULL REFERENCES account_users(member) ON DELETE CASCADE,
  week_start TEXT NOT NULL,
  event_day TEXT NOT NULL,
  PRIMARY KEY(member,week_start)
);
CREATE INDEX IF NOT EXISTS stats_review_member ON review_records(member,day);
CREATE INDEX IF NOT EXISTS stats_votes_voter ON review_votes(voter,voted_at);
CREATE INDEX IF NOT EXISTS stats_posts_time ON posts(time);

CREATE TABLE IF NOT EXISTS account_profiles (
  member TEXT PRIMARY KEY REFERENCES account_users(member) ON DELETE CASCADE,
  gender TEXT NOT NULL DEFAULT '' CHECK(gender IN ('','male','female','other')),
  birth_year INTEGER,
  status_name TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS group_profile_settings (
  member TEXT PRIMARY KEY REFERENCES account_users(member) ON DELETE CASCADE,
  photo TEXT NOT NULL DEFAULT '',
  share_details INTEGER NOT NULL DEFAULT 0 CHECK(share_details IN (0,1))
);

CREATE TABLE IF NOT EXISTS profile_visibility (
  member TEXT PRIMARY KEY REFERENCES account_users(member) ON DELETE CASCADE,
  share_age INTEGER NOT NULL CHECK(share_age IN (0,1)),
  share_gender INTEGER NOT NULL CHECK(share_gender IN (0,1))
);

CREATE TABLE IF NOT EXISTS review_attachments (
  id TEXT PRIMARY KEY,
  room TEXT NOT NULL,
  day TEXT NOT NULL,
  member TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK(slot BETWEEN 0 AND 2),
  kind TEXT NOT NULL CHECK(kind IN ('workout','excuse')),
  evidence TEXT NOT NULL,
  capture TEXT,
  UNIQUE(room, day, member, slot),
  FOREIGN KEY(room,day,member) REFERENCES review_records(room,day,member) ON DELETE CASCADE
);
CREATE TRIGGER IF NOT EXISTS review_attachment_cleanup AFTER UPDATE OF evidence ON review_records
BEGIN
  DELETE FROM review_attachments WHERE room=NEW.room AND day=NEW.day AND member=NEW.member
    AND id NOT IN (SELECT value FROM json_each(CASE WHEN substr(NEW.evidence,1,1)='[' THEN NEW.evidence ELSE '[]' END));
END;

CREATE TABLE IF NOT EXISTS solo_extra_photos (
  member TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK(slot IN (1,2)),
  image TEXT NOT NULL,
  PRIMARY KEY(member,entry_id,slot),
  FOREIGN KEY(member,entry_id) REFERENCES solo_records(member,entry_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS review_revisions (
  room TEXT NOT NULL, day TEXT NOT NULL, member TEXT NOT NULL, revision INTEGER NOT NULL,
  PRIMARY KEY(room,day,member),
  FOREIGN KEY(room,day,member) REFERENCES review_records(room,day,member) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS review_edit_uploads (
  id TEXT PRIMARY KEY, room TEXT NOT NULL, day TEXT NOT NULL, member TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK(slot BETWEEN 0 AND 2), evidence TEXT NOT NULL, capture TEXT,
  UNIQUE(room,day,member,slot),
  FOREIGN KEY(room,day,member) REFERENCES review_records(room,day,member) ON DELETE CASCADE
);
CREATE TRIGGER IF NOT EXISTS apply_review_edit AFTER UPDATE OF evidence ON review_records
WHEN OLD.submission_kind IS NOT NULL AND NEW.submission_kind IS NOT NULL
BEGIN
  INSERT INTO review_revisions VALUES(NEW.room,NEW.day,NEW.member,1)
    ON CONFLICT(room,day,member) DO UPDATE SET revision=revision+1;
  DELETE FROM review_votes WHERE room=NEW.room AND day=NEW.day AND subject=NEW.member;
  UPDATE review_notices SET read_at=NULL WHERE room=NEW.room AND day=NEW.day AND subject=NEW.member;
END;
CREATE TRIGGER IF NOT EXISTS clear_review_edit_uploads AFTER UPDATE OF evidence,finalized_at ON review_records
BEGIN
  DELETE FROM review_edit_uploads WHERE room=NEW.room AND day=NEW.day AND member=NEW.member;
END;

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

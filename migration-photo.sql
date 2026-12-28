ALTER TABLE review_records ADD COLUMN captured_at INTEGER;
ALTER TABLE review_records ADD COLUMN capture_timezone TEXT;
ALTER TABLE review_records ADD COLUMN capture_offset_source TEXT;
ALTER TABLE review_records ADD COLUMN capture_format TEXT;

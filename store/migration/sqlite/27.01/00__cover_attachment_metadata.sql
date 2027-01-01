-- blob sits in the middle of an attachment row, so SQLite reaches type, size,
-- memo_id, storage_type, reference, and payload only by reading every overflow
-- page of the blob. These indexes hold the metadata outside the row, so listing
-- attachments and summing their sizes do not read the stored files.
DROP INDEX IF EXISTS idx_attachment_creator_id;
CREATE INDEX IF NOT EXISTS idx_attachment_creator_id_size ON attachment(creator_id, storage_type, size);
CREATE INDEX IF NOT EXISTS idx_attachment_metadata ON attachment(memo_id, creator_id, type, uid, created_ts, updated_ts, filename, size, storage_type, reference, payload);

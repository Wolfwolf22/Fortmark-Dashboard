ALTER TABLE transaction_closing_documents
  ADD COLUMN checklist_item_id uuid REFERENCES transaction_checklist_items(id) ON DELETE RESTRICT,
  ADD COLUMN removed_at timestamptz;
--> statement-breakpoint
ALTER TABLE transaction_closing_document_versions
  ADD COLUMN content_type text NOT NULL DEFAULT 'application/pdf',
  ALTER COLUMN uploaded_by_user_id DROP NOT NULL,
  DROP CONSTRAINT transaction_closing_document_versions_values_check,
  ADD CONSTRAINT transaction_closing_document_versions_values_check CHECK (
    version_number BETWEEN 1 AND 50
    AND char_length(filename) BETWEEN 1 AND 180
    AND content_type IN ('application/pdf','image/jpeg','image/png')
    AND size_bytes BETWEEN 1 AND 4194304
    AND sha256 ~ '^[0-9a-f]{64}$'
    AND storage_path ~ '^transaction-files/[0-9a-f-]{36}/[0-9a-f-]{36}\.(pdf|jpg|png)$'
  );
--> statement-breakpoint
-- Keep writes from the previous app in sync while the migrated database is
-- serving it and the candidate is being built or verified.
CREATE FUNCTION sync_transaction_checklist_document() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.removed_at IS NULL
      AND NEW.storage_path ~ '^transaction-files/[0-9a-f-]{36}/[0-9a-f-]{36}\.(pdf|jpg|png)$'
      AND NEW.storage_path LIKE 'transaction-files/' || NEW.transaction_id::text || '/%'
      AND EXISTS (
        SELECT 1 FROM transactions file
        JOIN transaction_checklist_items item ON item.transaction_id = file.id
        WHERE file.id = NEW.transaction_id AND item.id = NEW.checklist_item_id AND file.side IN ('buyer','listing')
      )
      AND NOT EXISTS (SELECT 1 FROM transaction_closing_document_versions WHERE id = NEW.id)
    THEN
      INSERT INTO transaction_closing_documents (id, transaction_id, title, created_at, checklist_item_id)
      VALUES (NEW.id, NEW.transaction_id, LEFT(COALESCE(NULLIF(BTRIM(NEW.filename), ''), 'Checklist attachment'), 120),
        NEW.created_at, NEW.checklist_item_id);
      INSERT INTO transaction_closing_document_versions (
        id, document_id, version_number, storage_path, filename, content_type, size_bytes, sha256, uploaded_by_user_id, uploaded_at
      ) VALUES (NEW.id, NEW.id, 1, NEW.storage_path, NEW.filename, NEW.content_type, NEW.size_bytes,
        NEW.sha256, NEW.uploaded_by_user_id, NEW.created_at);
    END IF;
  ELSIF OLD.removed_at IS NULL AND NEW.removed_at IS NOT NULL THEN
    -- The replacement write stores the new document version before archiving
    -- its predecessor's checklist evidence in the same atomic transaction.
    UPDATE transaction_closing_documents document
    SET removed_at = NEW.removed_at
    FROM transaction_closing_document_versions evidence_version
    WHERE evidence_version.id = NEW.id AND document.id = evidence_version.document_id
      AND document.transaction_id = NEW.transaction_id AND document.checklist_item_id = NEW.checklist_item_id
      AND document.removed_at IS NULL AND NOT EXISTS (
        SELECT 1 FROM transaction_closing_document_versions replacement
        WHERE replacement.document_id = document.id AND replacement.version_number > evidence_version.version_number
      );
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER sync_transaction_checklist_document
AFTER INSERT OR UPDATE OF removed_at ON transaction_checklist_attachments
FOR EACH ROW EXECUTE FUNCTION sync_transaction_checklist_document();
--> statement-breakpoint
-- Current submissions save version IDs explicitly. The prior app omits them.
-- At commit, fill missing snapshots for an acknowledged, still-current round.
CREATE FUNCTION sync_transaction_closing_review_documents() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'pending' AND NEW.actual_closing_date IS NOT NULL AND NEW.acknowledged_at IS NOT NULL THEN
    INSERT INTO transaction_closing_review_documents (transaction_id, review_id, document_id, version_id)
    SELECT DISTINCT ON (document.id) file.id, NEW.id, document.id, version.id
    FROM transactions file
    JOIN transaction_closing_documents document ON document.transaction_id = file.id AND document.removed_at IS NULL
    JOIN transaction_closing_document_versions version ON version.document_id = document.id
    WHERE file.id = NEW.transaction_id AND file.updated_at = NEW.file_revision
      AND file.stage = 'closing_prep' AND file.closing_review_required
      AND file.side IN ('buyer','listing') AND version.uploaded_at <= NEW.submitted_at
    ORDER BY document.id, version.version_number DESC
    ON CONFLICT (review_id, document_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_transaction_closing_review_documents
AFTER INSERT ON transaction_closing_reviews
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_transaction_closing_review_documents();
--> statement-breakpoint
INSERT INTO transaction_closing_documents (id, transaction_id, title, created_at, checklist_item_id)
SELECT attachment.id, attachment.transaction_id, LEFT(COALESCE(NULLIF(BTRIM(attachment.filename), ''), 'Checklist attachment'), 120), attachment.created_at, item.id
FROM transaction_checklist_attachments attachment
JOIN transactions file ON file.id = attachment.transaction_id
JOIN transaction_checklist_items item ON item.id = attachment.checklist_item_id AND item.transaction_id = file.id
WHERE file.side IN ('buyer','listing') AND attachment.removed_at IS NULL;
--> statement-breakpoint
INSERT INTO transaction_closing_document_versions (
  id, document_id, version_number, storage_path, filename, content_type, size_bytes, sha256, uploaded_by_user_id, uploaded_at
)
SELECT attachment.id, document.id, 1, attachment.storage_path, attachment.filename, attachment.content_type, attachment.size_bytes,
  attachment.sha256, attachment.uploaded_by_user_id, attachment.created_at
FROM transaction_closing_documents document
JOIN transaction_checklist_attachments attachment ON attachment.id = document.id
WHERE document.checklist_item_id IS NOT NULL;
--> statement-breakpoint
-- The current pending file revision identifies the attachments already present
-- at submission. Resolved or superseded reviews keep their original snapshot.
INSERT INTO transaction_closing_review_documents (transaction_id, review_id, document_id, version_id)
SELECT file.id, review.id, document.id, version.id
FROM transaction_closing_reviews review
JOIN transactions file ON file.id = review.transaction_id AND file.updated_at = review.file_revision
JOIN transaction_closing_documents document ON document.transaction_id = file.id AND document.checklist_item_id IS NOT NULL
JOIN transaction_closing_document_versions version ON version.document_id = document.id AND version.uploaded_at <= review.submitted_at
WHERE review.status = 'pending' AND file.stage = 'closing_prep' AND file.closing_review_required = true;

CREATE TABLE transaction_closing_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id uuid NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transaction_closing_documents_file_key UNIQUE (transaction_id, id),
  CONSTRAINT transaction_closing_documents_title_check CHECK (char_length(btrim(title)) BETWEEN 1 AND 120)
);
--> statement-breakpoint
CREATE TABLE transaction_closing_document_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES transaction_closing_documents(id) ON DELETE RESTRICT,
  version_number integer NOT NULL,
  storage_path text NOT NULL UNIQUE,
  filename text NOT NULL,
  size_bytes integer NOT NULL,
  sha256 text NOT NULL,
  uploaded_by_user_id uuid NOT NULL REFERENCES dashboard_users(id) ON DELETE RESTRICT,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transaction_closing_document_versions_order_key UNIQUE (document_id, version_number),
  CONSTRAINT transaction_closing_document_versions_document_key UNIQUE (document_id, id),
  CONSTRAINT transaction_closing_document_versions_values_check CHECK (
    version_number BETWEEN 1 AND 50
    AND char_length(btrim(filename)) BETWEEN 5 AND 160
    AND right(filename, 4) = '.pdf'
    AND size_bytes BETWEEN 12 AND 4194304
    AND sha256 ~ '^[0-9a-f]{64}$'
    AND storage_path ~ '^transaction-files/[0-9a-f-]{36}/[0-9a-f-]{36}\.pdf$'
  )
);
--> statement-breakpoint
ALTER TABLE transaction_closing_reviews
  ADD CONSTRAINT transaction_closing_reviews_file_key UNIQUE (transaction_id, id);
--> statement-breakpoint
CREATE TABLE transaction_closing_review_documents (
  transaction_id uuid NOT NULL,
  review_id uuid NOT NULL,
  document_id uuid NOT NULL,
  version_id uuid NOT NULL,
  returned boolean NOT NULL DEFAULT false,
  PRIMARY KEY (review_id, document_id),
  CONSTRAINT transaction_closing_review_documents_review_fk FOREIGN KEY (transaction_id, review_id)
    REFERENCES transaction_closing_reviews (transaction_id, id) ON DELETE RESTRICT,
  CONSTRAINT transaction_closing_review_documents_document_fk FOREIGN KEY (transaction_id, document_id)
    REFERENCES transaction_closing_documents (transaction_id, id) ON DELETE RESTRICT,
  CONSTRAINT transaction_closing_review_documents_version_fk FOREIGN KEY (document_id, version_id)
    REFERENCES transaction_closing_document_versions (document_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX transaction_closing_review_documents_file_idx ON transaction_closing_review_documents (transaction_id, version_id);
--> statement-breakpoint
ALTER TABLE transaction_write_requests
  DROP CONSTRAINT transaction_write_requests_action_check,
  ADD CONSTRAINT transaction_write_requests_action_check CHECK(action IN ('create','edit','stage','add_deadline','edit_deadline','complete_deadline','reopen_deadline','remove_deadline','complete_checklist','reopen_checklist','upload_attachment','remove_attachment','set_attachment_requirement','set_vendor','edit_vendor_details','upload_vendor_attachment','remove_vendor_attachment','link_property','unlink_property','link_tour','unlink_tour','workflow','closing_review','upload_closing_document'));

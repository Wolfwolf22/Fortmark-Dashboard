CREATE TABLE transaction_closing_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id uuid NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
  submitted_by_user_id uuid NOT NULL REFERENCES dashboard_users(id) ON DELETE RESTRICT,
  submission_note text NOT NULL DEFAULT '',
  submitted_at timestamptz NOT NULL DEFAULT now(),
  file_revision timestamptz NOT NULL,
  actual_closing_date date,
  acknowledgement_version text,
  acknowledged_at timestamptz,
  status text NOT NULL DEFAULT 'pending',
  decided_by_user_id uuid REFERENCES dashboard_users(id) ON DELETE RESTRICT,
  decision_reason text,
  decided_at timestamptz,
  CONSTRAINT transaction_closing_reviews_actual_date_check CHECK (actual_closing_date IS NULL OR (actual_closing_date >= date '0001-01-01' AND actual_closing_date <= (submitted_at AT TIME ZONE 'America/New_York')::date)),
  CONSTRAINT transaction_closing_reviews_values_check CHECK (
    char_length(submission_note) <= 2000
    AND ((acknowledgement_version IS NULL AND acknowledged_at IS NULL)
      OR (acknowledgement_version IS NOT NULL AND char_length(btrim(acknowledgement_version)) BETWEEN 1 AND 120
        AND acknowledged_at IS NOT NULL AND acknowledged_at = submitted_at))
    AND (decision_reason IS NULL OR char_length(decision_reason) <= 2000)
    AND (
      (status = 'pending' AND decided_by_user_id IS NULL AND decided_at IS NULL AND decision_reason IS NULL)
      OR (status IN ('returned','approved') AND decided_by_user_id IS NOT NULL AND decided_at IS NOT NULL
        AND (status = 'approved' OR (decision_reason IS NOT NULL AND char_length(btrim(decision_reason)) BETWEEN 1 AND 2000)))
    )
  )
);
CREATE UNIQUE INDEX transaction_closing_reviews_revision_idx ON transaction_closing_reviews(transaction_id, file_revision DESC);
CREATE INDEX transaction_closing_reviews_pending_idx ON transaction_closing_reviews(submitted_at, id) WHERE status = 'pending';

ALTER TABLE transaction_write_requests DROP CONSTRAINT transaction_write_requests_action_check;
ALTER TABLE transaction_write_requests ADD CONSTRAINT transaction_write_requests_action_check CHECK(action IN ('create','edit','stage','add_deadline','edit_deadline','complete_deadline','reopen_deadline','remove_deadline','complete_checklist','reopen_checklist','upload_attachment','remove_attachment','set_attachment_requirement','set_vendor','edit_vendor_details','upload_vendor_attachment','remove_vendor_attachment','link_property','unlink_property','link_tour','unlink_tour','workflow','closing_review'));

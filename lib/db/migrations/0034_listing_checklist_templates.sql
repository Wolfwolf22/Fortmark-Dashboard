-- Publication is append-only. Existing files retain their checklist and closing rules.
CREATE TABLE transaction_listing_checklist_templates (
 brokerage_key text NOT NULL,
 version integer NOT NULL,
 items jsonb NOT NULL,
 requires_broker_review boolean NOT NULL,
 published_by_user_id uuid NOT NULL REFERENCES dashboard_users(id) ON DELETE RESTRICT,
 request_id uuid NOT NULL,
 payload_hash text NOT NULL,
 published_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(brokerage_key, version),
 CONSTRAINT listing_checklist_template_request UNIQUE (published_by_user_id, request_id),
 CONSTRAINT listing_checklist_template_version_check CHECK(version > 0),
 CONSTRAINT listing_checklist_template_items_check CHECK(
  CASE WHEN jsonb_typeof(items) = 'array' THEN jsonb_array_length(items) BETWEEN 6 AND 24 ELSE false END
 ),
 CONSTRAINT listing_checklist_template_hash_check CHECK(payload_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE transactions ADD COLUMN closing_review_required boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE FUNCTION assign_transaction_listing_checklist() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE published_version integer;
BEGIN
 NEW.closing_review_required := false;
 IF NEW.side::text <> 'listing' THEN RETURN NEW; END IF;

 SELECT version, requires_broker_review
 INTO published_version, NEW.closing_review_required
 FROM transaction_listing_checklist_templates
 WHERE brokerage_key = NEW.brokerage_key
 ORDER BY version DESC
 LIMIT 1;

 IF NOT FOUND THEN
  NEW.checklist_template_version := 'brokerage-starter-v1';
  NEW.closing_review_required := false;
 ELSE
  NEW.checklist_template_version := 'listing-v' || published_version;
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER transactions_assign_listing_checklist
 BEFORE INSERT ON transactions FOR EACH ROW EXECUTE FUNCTION assign_transaction_listing_checklist();
--> statement-breakpoint
CREATE FUNCTION seed_transaction_listing_checklist() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO transaction_checklist_items(
  transaction_id, template_key, label, help_text, stage, required, sort_order,
  attachment_required, created_at, updated_at
 )
 SELECT NEW.id, item ->> 'templateKey', item ->> 'label', item ->> 'helpText',
        (item ->> 'stage')::transaction_stage, (item ->> 'required')::boolean,
        position - 1, (item ->> 'attachmentRequired')::boolean, NEW.created_at, NEW.updated_at
 FROM transaction_listing_checklist_templates template
 CROSS JOIN LATERAL jsonb_array_elements(template.items) WITH ORDINALITY AS elements(item, position)
 WHERE template.brokerage_key = NEW.brokerage_key
   AND template.version = substring(NEW.checklist_template_version FROM length('listing-v') + 1)::integer;
 RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER transactions_seed_checklist ON transactions;
--> statement-breakpoint
CREATE TRIGGER transactions_seed_checklist AFTER INSERT ON transactions FOR EACH ROW
 WHEN (NEW.side <> 'listing' OR NEW.checklist_template_version = 'brokerage-starter-v1')
 EXECUTE FUNCTION seed_transaction_checklist_v1();
--> statement-breakpoint
CREATE TRIGGER transactions_seed_listing_checklist AFTER INSERT ON transactions FOR EACH ROW
 WHEN (NEW.side = 'listing' AND NEW.checklist_template_version <> 'brokerage-starter-v1')
 EXECUTE FUNCTION seed_transaction_listing_checklist();

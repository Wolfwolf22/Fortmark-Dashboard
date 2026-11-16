-- Buyer v1 applies at file creation. Existing files keep their snapshots.
CREATE TABLE transaction_buyer_checklist_templates (
 brokerage_key text NOT NULL,
 version integer NOT NULL,
 items jsonb NOT NULL,
 requires_broker_review boolean NOT NULL,
 published_by_user_id uuid NOT NULL REFERENCES dashboard_users(id) ON DELETE RESTRICT,
 request_id uuid NOT NULL,
 payload_hash text NOT NULL,
 published_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(brokerage_key, version),
 CONSTRAINT buyer_checklist_template_request UNIQUE (published_by_user_id, request_id),
 CONSTRAINT buyer_checklist_template_version_check CHECK(version > 1),
 CONSTRAINT buyer_checklist_template_items_check CHECK(
  CASE WHEN jsonb_typeof(items) = 'array' THEN jsonb_array_length(items) BETWEEN 6 AND 24 ELSE false END
 ),
 CONSTRAINT buyer_checklist_template_hash_check CHECK(payload_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER FUNCTION assign_transaction_listing_checklist() RENAME TO assign_transaction_checklist_template;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION assign_transaction_checklist_template() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE published_version integer;
BEGIN
 NEW.closing_review_required := false;

 IF NEW.side = 'buyer' THEN
  SELECT version, requires_broker_review
  INTO published_version, NEW.closing_review_required
  FROM transaction_buyer_checklist_templates
  WHERE brokerage_key = NEW.brokerage_key
  ORDER BY version DESC
  LIMIT 1;

  IF FOUND THEN
   NEW.checklist_template_version := 'buyer-v' || published_version;
  ELSE
   NEW.checklist_template_version := 'buyer-v1';
   NEW.closing_review_required := true;
  END IF;
 ELSIF NEW.side = 'listing' THEN
  SELECT version, requires_broker_review
  INTO published_version, NEW.closing_review_required
  FROM transaction_listing_checklist_templates
  WHERE brokerage_key = NEW.brokerage_key
  ORDER BY version DESC
  LIMIT 1;

  IF FOUND THEN
   NEW.checklist_template_version := 'listing-v' || published_version;
  ELSE
   NEW.checklist_template_version := 'brokerage-starter-v1';
   NEW.closing_review_required := false;
  END IF;
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
ALTER TRIGGER transactions_assign_listing_checklist ON transactions RENAME TO transactions_assign_checklist_template;
--> statement-breakpoint
ALTER FUNCTION seed_transaction_listing_checklist() RENAME TO seed_transaction_checklist_template;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION seed_transaction_checklist_template() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE template_items jsonb;
BEGIN
 IF NEW.checklist_template_version = 'buyer-v1' THEN
  template_items := $buyer_v1$
[
    {"templateKey":"buyer.engagement","stage":"opportunity","label":"Record the buyer’s representation agreement","helpText":"Review the parties, scope, dates and agreed terms. Record where the executed agreement is kept.","required":true,"attachmentRequired":false},
    {"templateKey":"buyer.search","stage":"opportunity","label":"Confirm purchase criteria and funding plan","helpText":"Confirm the buyer’s property criteria, budget and whether the purchase is financed or cash.","required":true,"attachmentRequired":false},
    {"templateKey":"buyer.offer-terms","stage":"offer","label":"Review the offer terms with the buyer","helpText":"Record the property, price, contingencies, deposit and any material addenda the buyer reviewed.","required":true,"attachmentRequired":false},
    {"templateKey":"buyer.offer-decision","stage":"offer","label":"Record instructions and offer outcome","helpText":"Record the buyer’s decision and any relevant counteroffer, acceptance or other outcome.","required":true,"attachmentRequired":false},
    {"templateKey":"buyer.agreement","stage":"under_contract","label":"Retain the executed purchase agreement","helpText":"Review the complete agreement and relevant signatures, addenda and effective dates.","required":true,"attachmentRequired":false},
    {"templateKey":"buyer.deadlines","stage":"under_contract","label":"Confirm deposit and contract deadlines","helpText":"Record the escrow arrangements, contract milestones and people responsible for the next actions.","required":true,"attachmentRequired":false},
    {"templateKey":"buyer.diligence","stage":"due_diligence","label":"Review inspections, disclosures and title updates","helpText":"Record applicable inspection and disclosure findings, title updates and other property checks with the buyer.","required":true,"attachmentRequired":false},
    {"templateKey":"buyer.diligence-outcome","stage":"due_diligence","label":"Record contingency and repair decisions","helpText":"Record the buyer’s instructions, any signed amendments, unresolved items and related follow-up.","required":true,"attachmentRequired":false},
    {"templateKey":"buyer.funding","stage":"financing","label":"Confirm funding and appraisal status","helpText":"For financing, review lender and appraisal updates as applicable. For cash, review proof of funds and confirm funds are available.","required":true,"attachmentRequired":false},
    {"templateKey":"buyer.funding-contingencies","stage":"financing","label":"Record remaining funding and contingency actions","helpText":"Record applicable financing, appraisal or cash-funding conditions and how outstanding items were resolved.","required":true,"attachmentRequired":false},
    {"templateKey":"buyer.final-file","stage":"closing_prep","label":"Review the closing file and settlement documents","helpText":"Check the saved file and applicable closing documents, including the closing disclosure or settlement statement when provided.","required":true,"attachmentRequired":false},
    {"templateKey":"buyer.handoff","stage":"closing_prep","label":"Confirm final walkthrough and handoff","helpText":"Record the walkthrough outcome, closing arrangements and instructions for possession or key handoff.","required":true,"attachmentRequired":false}
]
$buyer_v1$::jsonb;
 ELSIF NEW.side = 'buyer' THEN
  SELECT items INTO STRICT template_items
  FROM transaction_buyer_checklist_templates
  WHERE brokerage_key = NEW.brokerage_key
   AND version = substring(NEW.checklist_template_version FROM length('buyer-v') + 1)::integer;
 ELSE
  SELECT items INTO STRICT template_items
  FROM transaction_listing_checklist_templates
  WHERE brokerage_key = NEW.brokerage_key
   AND version = substring(NEW.checklist_template_version FROM length('listing-v') + 1)::integer;
 END IF;

 INSERT INTO transaction_checklist_items(
  transaction_id, template_key, label, help_text, stage, required, sort_order,
  attachment_required, created_at, updated_at
 )
 SELECT NEW.id, item ->> 'templateKey', item ->> 'label', item ->> 'helpText',
        (item ->> 'stage')::transaction_stage, (item ->> 'required')::boolean,
        position - 1, (item ->> 'attachmentRequired')::boolean, NEW.created_at, NEW.updated_at
 FROM jsonb_array_elements(template_items) WITH ORDINALITY AS elements(item, position);
 RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER transactions_seed_checklist ON transactions;
--> statement-breakpoint
CREATE TRIGGER transactions_seed_checklist AFTER INSERT ON transactions FOR EACH ROW
 WHEN (NEW.side NOT IN ('listing', 'buyer') OR NEW.checklist_template_version = 'brokerage-starter-v1')
 EXECUTE FUNCTION seed_transaction_checklist_v1();
--> statement-breakpoint
CREATE TRIGGER transactions_seed_buyer_checklist AFTER INSERT ON transactions FOR EACH ROW
 WHEN (NEW.side = 'buyer')
 EXECUTE FUNCTION seed_transaction_checklist_template();

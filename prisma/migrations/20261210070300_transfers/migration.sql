BEGIN;
-- Do not invent a location for legacy transit stock.
DO $$ BEGIN IF EXISTS (SELECT 1 FROM "Item" WHERE status='IN_TRANSIT') THEN
 RAISE EXCEPTION 'Resolve existing IN_TRANSIT items before migration'; END IF; END $$;
ALTER TABLE "ReservationSettings" ADD COLUMN "transferArrivalHours" integer NOT NULL DEFAULT 48 CHECK ("transferArrivalHours" BETWEEN 1 AND 720);
CREATE TYPE "TransferStatus" AS ENUM ('REQUESTED','READY','IN_TRANSIT','RECEIVED','CANCELLED','RETURNING','RETURNED');
CREATE TYPE "TransferPurpose" AS ENUM ('STOCK','FITTING','PICKUP','PURCHASE','CONSOLIDATION','OTHER');
CREATE TYPE "TransferIssue" AS ENUM ('DELAY','MISMATCH','DAMAGE','WRONG_BRANCH','MISSING','OTHER');
CREATE TABLE "Transfer" (
 id uuid PRIMARY KEY, "itemId" uuid NOT NULL REFERENCES "Item"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "sourceBranchId" uuid NOT NULL REFERENCES "Branch"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "destinationBranchId" uuid NOT NULL REFERENCES "Branch"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "reservationId" uuid REFERENCES "Reservation"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 status "TransferStatus" NOT NULL DEFAULT 'REQUESTED', purpose "TransferPurpose" NOT NULL,
 reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 300), comment text,
 "createdById" uuid NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "confirmedById" uuid REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "dispatchedById" uuid REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "receivedById" uuid REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "cancelledById" uuid REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "returnById" uuid REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "createdAt" timestamptz(3) NOT NULL DEFAULT now(), "confirmedAt" timestamptz(3), "dispatchedAt" timestamptz(3),
 "expectedArrivalAt" timestamptz(3) NOT NULL, "receivedAt" timestamptz(3), "cancelledAt" timestamptz(3), "returnAt" timestamptz(3),
 "originalReservationExpiresAt" timestamptz(3), "postArrivalHoldHours" integer NOT NULL CHECK ("postArrivalHoldHours" BETWEEN 1 AND 720),
 "reservationPolicyVersion" integer NOT NULL CHECK ("reservationPolicyVersion">0),
 issue "TransferIssue", "issueComment" text, damaged boolean NOT NULL DEFAULT false, version integer NOT NULL DEFAULT 1 CHECK (version>0),
 CHECK ("sourceBranchId"<>"destinationBranchId"), CHECK ("expectedArrivalAt">"createdAt"),
 CHECK (("reservationId" IS NULL)=("originalReservationExpiresAt" IS NULL)),
 CHECK ((issue IS NULL)=("issueComment" IS NULL)),
 CHECK (("confirmedAt" IS NULL)=("confirmedById" IS NULL)), CHECK (("dispatchedAt" IS NULL)=("dispatchedById" IS NULL)),
 CHECK (("receivedAt" IS NULL)=("receivedById" IS NULL)), CHECK (("cancelledAt" IS NULL)=("cancelledById" IS NULL)),
 CHECK (("returnAt" IS NULL)=("returnById" IS NULL)),
 CHECK ("confirmedAt" IS NULL OR "confirmedAt">="createdAt"),
 CHECK ("dispatchedAt" IS NULL OR ("confirmedAt" IS NOT NULL AND "dispatchedAt">="confirmedAt")),
 CHECK ("returnAt" IS NULL OR ("dispatchedAt" IS NOT NULL AND "returnAt">="dispatchedAt")),
 CHECK ("receivedAt" IS NULL OR ("dispatchedAt" IS NOT NULL AND "receivedAt">=COALESCE("returnAt","dispatchedAt"))),
 CHECK ("cancelledAt" IS NULL OR "cancelledAt">=COALESCE("confirmedAt","createdAt")),
 CHECK ((status='CANCELLED')=("cancelledAt" IS NOT NULL)),
 CHECK ((status IN ('RECEIVED','RETURNED'))=("receivedAt" IS NOT NULL)),
 CHECK ((status IN ('IN_TRANSIT','RETURNING','RECEIVED','RETURNED'))=("dispatchedAt" IS NOT NULL)),
 CHECK ((status IN ('RETURNING','RETURNED'))=("returnAt" IS NOT NULL)),
 CHECK (status NOT IN ('READY','IN_TRANSIT','RETURNING','RECEIVED','RETURNED') OR "confirmedAt" IS NOT NULL),
 CHECK (status<>'REQUESTED' OR "confirmedAt" IS NULL), CHECK (NOT damaged OR status IN ('RECEIVED','RETURNED'))
);
CREATE UNIQUE INDEX "Transfer_one_open_item" ON "Transfer" ("itemId") WHERE status IN ('REQUESTED','READY','IN_TRANSIT','RETURNING');
CREATE INDEX "Transfer_itemId_createdAt_idx" ON "Transfer" ("itemId","createdAt");
CREATE INDEX "Transfer_sourceBranchId_status_idx" ON "Transfer" ("sourceBranchId",status);
CREATE INDEX "Transfer_destinationBranchId_status_idx" ON "Transfer" ("destinationBranchId",status);
CREATE INDEX "Transfer_status_expectedArrivalAt_idx" ON "Transfer" (status,"expectedArrivalAt");
CREATE INDEX "Transfer_reservationId_idx" ON "Transfer" ("reservationId");
CREATE INDEX "Transfer_createdAt_idx" ON "Transfer" ("createdAt");
CREATE FUNCTION open_transfer(i uuid) RETURNS boolean LANGUAGE sql VOLATILE AS $$
 SELECT EXISTS(SELECT 1 FROM "Transfer" WHERE "itemId"=i AND status IN ('REQUESTED','READY','IN_TRANSIT','RETURNING'))
$$;
-- All callers serialize with the same Item row, including direct inserts.
CREATE FUNCTION guard_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE stock "Item"%ROWTYPE; hold "Reservation"%ROWTYPE; n integer;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Transfer history is immutable' USING ERRCODE='23514'; END IF;
 SELECT * INTO stock FROM "Item" WHERE id=NEW."itemId" FOR UPDATE;
 IF stock.id IS NULL OR stock."branchId" IS DISTINCT FROM NEW."sourceBranchId" THEN RAISE EXCEPTION 'Wrong stock location' USING ERRCODE='23514'; END IF;
 PERFORM id FROM "Branch" WHERE id IN (NEW."sourceBranchId",NEW."destinationBranchId") AND active ORDER BY id FOR SHARE;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>2 THEN RAISE EXCEPTION 'Both branches must be active' USING ERRCODE='23514'; END IF;
 SELECT * INTO hold FROM "Reservation" WHERE "itemId"=NEW."itemId" AND status='ACTIVE' FOR UPDATE;
 IF TG_OP='INSERT' THEN
   IF NEW.status<>'REQUESTED' OR stock.status<>'AT_BRANCH' OR NEW."reservationId" IS DISTINCT FROM hold.id OR
      NEW."originalReservationExpiresAt" IS DISTINCT FROM hold."expiresAt" OR
      (hold.id IS NOT NULL AND (hold."branchId"<>stock."branchId" OR (NEW.purpose::text<>hold.purpose::text AND NOT (NEW.purpose='CONSOLIDATION' AND hold.purpose='PURCHASE')) OR hold."expiresAt"<=clock_timestamp() OR hold."paymentState" NOT IN ('NOT_STARTED','CONFIRMED_UNPAID'))) THEN
     RAISE EXCEPTION 'Invalid transfer creation' USING ERRCODE='23514'; END IF;
 ELSE
   IF OLD.status IN ('RECEIVED','CANCELLED','RETURNED') OR
      (to_jsonb(NEW)-ARRAY['status','version','confirmedAt','confirmedById','dispatchedAt','dispatchedById','receivedAt','receivedById','cancelledAt','cancelledById','returnAt','returnById','expectedArrivalAt','issue','issueComment','damaged']) IS DISTINCT FROM
      (to_jsonb(OLD)-ARRAY['status','version','confirmedAt','confirmedById','dispatchedAt','dispatchedById','receivedAt','receivedById','cancelledAt','cancelledById','returnAt','returnById','expectedArrivalAt','issue','issueComment','damaged']) OR NEW.version<>OLD.version+1 THEN
     RAISE EXCEPTION 'Immutable transfer identity or version' USING ERRCODE='23514'; END IF;
   IF NOT (NEW.status=OLD.status OR (OLD.status='REQUESTED' AND NEW.status IN ('READY','CANCELLED')) OR
      (OLD.status='READY' AND NEW.status IN ('IN_TRANSIT','CANCELLED')) OR
      (OLD.status='IN_TRANSIT' AND NEW.status IN ('RECEIVED','RETURNING')) OR (OLD.status='RETURNING' AND NEW.status='RETURNED')) THEN
     RAISE EXCEPTION 'Invalid transfer transition' USING ERRCODE='23514'; END IF;
   IF (OLD.status IN ('REQUESTED','READY') AND stock.status<>'AT_BRANCH') OR
      (OLD.status IN ('IN_TRANSIT','RETURNING') AND stock.status<>'IN_TRANSIT') THEN RAISE EXCEPTION 'Inconsistent transfer stock' USING ERRCODE='23514'; END IF;
   IF NEW.status='IN_TRANSIT' AND OLD.status='READY' AND (OLD.issue IS NOT NULL OR (hold.id IS NOT NULL AND hold."paymentState" NOT IN ('NOT_STARTED','CONFIRMED_UNPAID'))) THEN
     RAISE EXCEPTION 'Dispatch blocked' USING ERRCODE='23514'; END IF;
   IF NEW.status IN ('RECEIVED','RETURNED') AND OLD.issue IS NOT NULL AND OLD.issue NOT IN ('DELAY','DAMAGE') THEN
     RAISE EXCEPTION 'Resolve issue before receipt' USING ERRCODE='23514'; END IF;
   IF NEW.status IN ('RECEIVED','RETURNED') AND OLD.issue='DAMAGE' AND NOT NEW.damaged THEN RAISE EXCEPTION 'Inspection required' USING ERRCODE='23514'; END IF;
   IF OLD."confirmedAt" IS NOT NULL AND (NEW."confirmedAt",NEW."confirmedById") IS DISTINCT FROM (OLD."confirmedAt",OLD."confirmedById") OR
      OLD."dispatchedAt" IS NOT NULL AND (NEW."dispatchedAt",NEW."dispatchedById") IS DISTINCT FROM (OLD."dispatchedAt",OLD."dispatchedById") OR
      OLD."returnAt" IS NOT NULL AND (NEW."returnAt",NEW."returnById") IS DISTINCT FROM (OLD."returnAt",OLD."returnById") THEN
     RAISE EXCEPTION 'Transfer actor/date is immutable' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER transfer_guard BEFORE INSERT OR UPDATE OR DELETE ON "Transfer" FOR EACH ROW EXECUTE FUNCTION guard_transfer();
-- A stock move is only emitted by the transfer trigger, not a generic stock edit.
CREATE OR REPLACE FUNCTION guard_reserved_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.status IS DISTINCT FROM OLD.status OR NEW."branchId" IS DISTINCT FROM OLD."branchId" OR NEW."productId" IS DISTINCT FROM OLD."productId") AND EXISTS (SELECT 1 FROM "Reservation" WHERE "itemId"=OLD.id AND status='ACTIVE') AND NOT (
 pg_trigger_depth()>1 AND NEW."productId"=OLD."productId" AND EXISTS(SELECT 1 FROM "Transfer" t WHERE t."itemId"=OLD.id AND t."sourceBranchId"=OLD."branchId" AND ((t.status='IN_TRANSIT' AND OLD.status='AT_BRANCH' AND NEW.status='IN_TRANSIT' AND NEW."branchId"=OLD."branchId") OR (t.status IN ('RECEIVED','RETURNED') AND OLD.status='IN_TRANSIT' AND NEW.status IN ('AT_BRANCH','INSPECTION') AND NEW."branchId"=CASE WHEN t.status='RECEIVED' THEN t."destinationBranchId" ELSE t."sourceBranchId" END)))) THEN
 RAISE EXCEPTION 'Active reservation blocks stock transition' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION guard_transfer_stock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN IF NEW.status='IN_TRANSIT' THEN RAISE EXCEPTION 'Transfer required' USING ERRCODE='23514'; END IF; RETURN NEW; END IF;
 IF pg_trigger_depth()=1 AND (NEW."branchId" IS DISTINCT FROM OLD."branchId" OR NEW.status='IN_TRANSIT' AND OLD.status<>'IN_TRANSIT' OR OLD.status='IN_TRANSIT' AND NEW.status<>OLD.status OR
   (open_transfer(OLD.id) AND (to_jsonb(NEW)-ARRAY['version']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version']))) THEN
 RAISE EXCEPTION 'Transfer blocks stock change' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER transfer_stock_guard BEFORE INSERT OR UPDATE ON "Item" FOR EACH ROW EXECUTE FUNCTION guard_transfer_stock();
CREATE OR REPLACE FUNCTION guard_reservation_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status<>'ACTIVE' THEN RAISE EXCEPTION 'Reservation must start active' USING ERRCODE='23514'; END IF;
 PERFORM id FROM "Item" WHERE id=NEW."itemId" AND status='AT_BRANCH' AND "branchId"=NEW."branchId" FOR UPDATE;
 IF NOT FOUND OR open_transfer(NEW."itemId") THEN RAISE EXCEPTION 'Item is not available at reservation branch' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_reservation_terminal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM id FROM "Item" WHERE id=OLD."itemId" FOR UPDATE;
 IF OLD.status<>'ACTIVE' AND NEW.status IS DISTINCT FROM OLD.status THEN RAISE EXCEPTION 'Closed reservation is terminal' USING ERRCODE='23514'; END IF;
 IF NEW."itemId" IS DISTINCT FROM OLD."itemId" OR (OLD."reservedPriceKopecks" IS NOT NULL AND NEW."reservedPriceKopecks" IS DISTINCT FROM OLD."reservedPriceKopecks") OR
    (NEW."branchId" IS DISTINCT FROM OLD."branchId" AND NOT (pg_trigger_depth()>1 AND OLD.status='ACTIVE' AND EXISTS(SELECT 1 FROM "Transfer" WHERE "reservationId"=OLD.id AND status='RECEIVED' AND "sourceBranchId"=OLD."branchId" AND "destinationBranchId"=NEW."branchId"))) THEN
 RAISE EXCEPTION 'Reservation identity is immutable' USING ERRCODE='23514'; END IF;
 IF pg_trigger_depth()=1 AND open_transfer(OLD."itemId") AND (NEW.status IN ('EXPIRED','COMPLETED') AND NEW.status<>OLD.status OR
   NEW.status='CANCELLED' AND OLD.status='ACTIVE' AND EXISTS(SELECT 1 FROM "Transfer" WHERE "itemId"=OLD."itemId" AND status IN ('REQUESTED','READY')) OR
   (NEW."expiresAt",NEW."extensionCount",NEW."codeDigest",NEW."customerName",NEW."customerPhone") IS DISTINCT FROM (OLD."expiresAt",OLD."extensionCount",OLD."codeDigest",OLD."customerName",OLD."customerPhone")) THEN
 RAISE EXCEPTION 'Transfer manages reservation' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE FUNCTION apply_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE arrival timestamptz;
BEGIN
 IF TG_OP='INSERT' OR NEW.status IN ('REQUESTED','READY','IN_TRANSIT','RETURNING') THEN
   IF TG_OP='INSERT' OR NEW."expectedArrivalAt" IS DISTINCT FROM OLD."expectedArrivalAt" THEN
     UPDATE "Reservation" SET "expiresAt"=GREATEST(NEW."originalReservationExpiresAt",NEW."expectedArrivalAt"+make_interval(hours=>NEW."postArrivalHoldHours")) WHERE id=NEW."reservationId" AND status='ACTIVE';
   END IF;
 END IF;
 IF NEW.status='IN_TRANSIT' AND OLD.status='READY' THEN
   UPDATE "Item" SET status='IN_TRANSIT',version=version+1 WHERE id=NEW."itemId";
 ELSIF NEW.status IN ('RECEIVED','RETURNED') THEN
   arrival:=NEW."receivedAt"+make_interval(hours=>NEW."postArrivalHoldHours");
   UPDATE "Reservation" SET "branchId"=CASE WHEN NEW.status='RECEIVED' THEN NEW."destinationBranchId" ELSE NEW."sourceBranchId" END,
     "expiresAt"=GREATEST(NEW."originalReservationExpiresAt",arrival) WHERE id=NEW."reservationId" AND status='ACTIVE';
   UPDATE "Item" SET status=CASE WHEN NEW.damaged THEN 'INSPECTION'::"ItemStatus" ELSE 'AT_BRANCH'::"ItemStatus" END,
     "branchId"=CASE WHEN NEW.status='RECEIVED' THEN NEW."destinationBranchId" ELSE NEW."sourceBranchId" END, version=version+1 WHERE id=NEW."itemId";
 ELSE
   IF NEW.status='CANCELLED' THEN UPDATE "Reservation" SET "expiresAt"=NEW."originalReservationExpiresAt" WHERE id=NEW."reservationId" AND status='ACTIVE'; END IF;
   UPDATE "Item" SET version=version+1 WHERE id=NEW."itemId";
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER transfer_apply AFTER INSERT OR UPDATE ON "Transfer" FOR EACH ROW EXECUTE FUNCTION apply_transfer();
-- Every committed version requires a matching history entry; the audit snapshot is written by the service in the same transaction.
CREATE FUNCTION guard_transfer_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM "AuditEvent" a WHERE a."objectType"='Transfer' AND a."objectId"=NEW.id::text AND a."actorId" IS NOT NULL AND a.changes->'transfer'->>'version'=NEW.version::text AND a.changes->'transfer'->>'status'=NEW.status::text) THEN
   RAISE EXCEPTION 'Missing transfer audit event' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER transfer_audit_guard AFTER INSERT OR UPDATE ON "Transfer" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_transfer_audit();
CREATE FUNCTION guard_transfer_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD."objectType"='Transfer' OR left(OLD.action,9)='TRANSFER_' OR OLD.action='RESERVATION_TRANSFER_UPDATED' THEN
   RAISE EXCEPTION 'Transfer audit history is immutable' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER transfer_audit_immutable BEFORE UPDATE OR DELETE ON "AuditEvent" FOR EACH ROW EXECUTE FUNCTION guard_transfer_audit_immutable();
CREATE FUNCTION remember_transfer_branches() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 INSERT INTO "BranchUsage"("branchId") VALUES(NEW."sourceBranchId"),(NEW."destinationBranchId") ON CONFLICT DO NOTHING; RETURN NULL;
END $$;
CREATE TRIGGER transfer_branch_history AFTER INSERT ON "Transfer" FOR EACH ROW EXECUTE FUNCTION remember_transfer_branches();
CREATE FUNCTION guard_transfer_branch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.active AND NOT NEW.active AND EXISTS (SELECT 1 FROM "Transfer" WHERE status IN ('REQUESTED','READY','IN_TRANSIT','RETURNING') AND ("sourceBranchId"=OLD.id OR "destinationBranchId"=OLD.id)) THEN RAISE EXCEPTION 'Branch participates in transfer' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER transfer_branch_guard BEFORE UPDATE OF active ON "Branch" FOR EACH ROW EXECUTE FUNCTION guard_transfer_branch();
CREATE FUNCTION guard_transfer_sale() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 PERFORM id FROM "Item" WHERE id=NEW."itemId" FOR UPDATE;
 IF open_transfer(NEW."itemId") THEN RAISE EXCEPTION 'Transfer blocks sale' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER transfer_sale_guard BEFORE INSERT ON "OfflineSale" FOR EACH ROW EXECUTE FUNCTION guard_transfer_sale();
-- Child writes cannot alter an item under transport even outside the admin service.
CREATE FUNCTION guard_transfer_child() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i uuid;
BEGIN
 IF TG_OP<>'INSERT' THEN i:=OLD."itemId"; PERFORM id FROM "Item" WHERE id=i FOR UPDATE; IF open_transfer(i) THEN RAISE EXCEPTION 'Transfer blocks item details' USING ERRCODE='23514'; END IF; END IF;
 IF TG_OP<>'DELETE' THEN i:=NEW."itemId"; PERFORM id FROM "Item" WHERE id=i FOR UPDATE; IF open_transfer(i) THEN RAISE EXCEPTION 'Transfer blocks item details' USING ERRCODE='23514'; END IF; RETURN NEW; END IF; RETURN OLD;
END $$;
CREATE TRIGGER transfer_media_guard BEFORE INSERT OR UPDATE OR DELETE ON "ItemMedia" FOR EACH ROW EXECUTE FUNCTION guard_transfer_child();
CREATE TRIGGER transfer_stone_guard BEFORE INSERT OR UPDATE OR DELETE ON "ItemStone" FOR EACH ROW EXECUTE FUNCTION guard_transfer_child();
CREATE TRIGGER transfer_document_guard BEFORE INSERT OR UPDATE OR DELETE ON "ItemDocument" FOR EACH ROW EXECUTE FUNCTION guard_transfer_child();
COMMIT;

BEGIN;
ALTER TABLE "Reservation" DROP CONSTRAINT order_hold_phase_check;
ALTER TABLE "Reservation" ADD CONSTRAINT order_hold_phase_check CHECK (
 (origin='EMPLOYEE' AND "createdById" IS NOT NULL AND phase='CONFIRMED') OR
 (origin IN ('ORDER','FITTING') AND "createdById" IS NULL AND ((phase='PENDING_CONFIRMATION' AND "confirmedAt" IS NULL AND "confirmedById" IS NULL) OR
 (phase='CONFIRMED' AND "confirmedAt" IS NOT NULL AND "confirmedById" IS NOT NULL AND "confirmedAt">="createdAt" AND "confirmedAt"<"expiresAt"))));
ALTER TABLE "ReservationSettings" ADD COLUMN "fittingMaxActive" integer NOT NULL DEFAULT 3 CHECK ("fittingMaxActive" BETWEEN 1 AND 20), ADD COLUMN "fittingHorizonDays" integer NOT NULL DEFAULT 7 CHECK ("fittingHorizonDays" BETWEEN 1 AND 30), ADD COLUMN "fittingLateMinutes" integer NOT NULL DEFAULT 30 CHECK ("fittingLateMinutes" BETWEEN 1 AND 120), ADD COLUMN "fittingVisitMinutes" integer NOT NULL DEFAULT 60 CHECK ("fittingVisitMinutes" BETWEEN 1 AND 240), ADD COLUMN "fittingExtensionHours" integer NOT NULL DEFAULT 24 CHECK ("fittingExtensionHours" BETWEEN 1 AND 24);
CREATE TYPE "FittingStatus" AS ENUM ('PENDING_CONFIRMATION','CONFIRMED','SCHEDULED','IN_PROGRESS','COMPLETED','CANCELLED');
CREATE TYPE "ConsultationStatus" AS ENUM ('NEW','IN_PROGRESS','WAITING_CUSTOMER','COMPLETED','CANCELLED');
CREATE TABLE "FittingRequest" (
 id uuid PRIMARY KEY, number text NOT NULL UNIQUE,
 "customerId" uuid NOT NULL REFERENCES "CustomerProfile"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "itemId" uuid NOT NULL REFERENCES "Item"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "reservationId" uuid NOT NULL UNIQUE REFERENCES "Reservation"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "sourceBranchId" uuid NOT NULL REFERENCES "Branch"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "destinationBranchId" uuid NOT NULL REFERENCES "Branch"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "responsibleEmployeeId" uuid REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "consentId" uuid NOT NULL UNIQUE REFERENCES "ConsentEvent"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "firstName" text NOT NULL, phone text NOT NULL, email text NOT NULL, comment text, snapshot jsonb NOT NULL,
 "requestedVisitAt" timestamptz(3) NOT NULL, "scheduledVisitAt" timestamptz(3), "confirmationDueAt" timestamptz(3) NOT NULL,
 "readyAt" timestamptz(3), "checkedInAt" timestamptz(3), status "FittingStatus" NOT NULL DEFAULT 'PENDING_CONFIRMATION', outcome text,
 "cancellationRequestedAt" timestamptz(3), "cancelReason" text, "completedAt" timestamptz(3), issue text,
 version integer NOT NULL DEFAULT 1 CHECK(version>0), "createdAt" timestamptz(3) NOT NULL DEFAULT now(), "updatedAt" timestamptz(3) NOT NULL,
 CHECK ("confirmationDueAt">"createdAt"), CHECK ((status IN ('COMPLETED','CANCELLED'))=("completedAt" IS NOT NULL)),
 CHECK ((status='COMPLETED')=(outcome IS NOT NULL)), CHECK(outcome IS NULL OR outcome IN ('PURCHASED','NO_PURCHASE','NO_SHOW')),
 CHECK (status NOT IN ('SCHEDULED','IN_PROGRESS') OR ("scheduledVisitAt" IS NOT NULL AND "readyAt" IS NOT NULL)), CHECK (status<>'IN_PROGRESS' OR "checkedInAt" IS NOT NULL));
CREATE INDEX ON "FittingRequest"("customerId",status); CREATE INDEX ON "FittingRequest"(phone,status); CREATE INDEX ON "FittingRequest"("sourceBranchId",status); CREATE INDEX ON "FittingRequest"("destinationBranchId",status);
ALTER TABLE "Transfer" ADD COLUMN "fittingRequestId" uuid REFERENCES "FittingRequest"(id) ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX ON "Transfer"("fittingRequestId");
ALTER TABLE "Transfer" ADD CHECK ("fittingRequestId" IS NULL OR ("orderItemId" IS NULL AND "orderLogisticsId" IS NULL AND purpose='FITTING'));
CREATE TABLE "ConsultationRequest" (
 id uuid PRIMARY KEY, number text NOT NULL UNIQUE,
 "customerId" uuid REFERENCES "CustomerProfile"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "guestSessionId" uuid REFERENCES "Session"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "firstName" text NOT NULL, phone text, email text, "preferredContactMethod" text NOT NULL, topic text NOT NULL, comment text,
 "itemId" uuid REFERENCES "Item"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "preferredBranchId" uuid REFERENCES "Branch"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "assignedBranchId" uuid REFERENCES "Branch"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "responsibleEmployeeId" uuid REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "consentId" uuid NOT NULL UNIQUE REFERENCES "ConsentEvent"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 status "ConsultationStatus" NOT NULL DEFAULT 'NEW', outcome text, version integer NOT NULL DEFAULT 1 CHECK(version>0),
 "createdAt" timestamptz(3) NOT NULL DEFAULT now(), "updatedAt" timestamptz(3) NOT NULL,
 CHECK (("customerId" IS NOT NULL)<>("guestSessionId" IS NOT NULL)), CHECK (("preferredContactMethod"='PHONE' AND phone IS NOT NULL) OR ("preferredContactMethod"='EMAIL' AND email IS NOT NULL)));
CREATE INDEX ON "ConsultationRequest"("assignedBranchId",status);
CREATE TABLE "FittingOperation" (id uuid PRIMARY KEY,"fittingId" uuid NOT NULL REFERENCES "FittingRequest"(id) ON DELETE RESTRICT ON UPDATE CASCADE,"actorKey" text NOT NULL,action text NOT NULL,fingerprint text NOT NULL,result jsonb NOT NULL,"createdAt" timestamptz(3) NOT NULL DEFAULT now());
CREATE INDEX ON "FittingOperation"("fittingId","createdAt");
CREATE TABLE "ConsultationOperation" (id uuid PRIMARY KEY,"consultationId" uuid NOT NULL REFERENCES "ConsultationRequest"(id) ON DELETE RESTRICT ON UPDATE CASCADE,"actorKey" text NOT NULL,action text NOT NULL,fingerprint text NOT NULL,result jsonb NOT NULL,"createdAt" timestamptz(3) NOT NULL DEFAULT now());
CREATE INDEX ON "ConsultationOperation"("consultationId","createdAt");
CREATE TRIGGER fitting_operation_immutable BEFORE UPDATE OR DELETE ON "FittingOperation" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE TRIGGER consultation_operation_immutable BEFORE UPDATE OR DELETE ON "ConsultationOperation" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE FUNCTION guard_fitting_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Fitting history immutable' USING ERRCODE='23514'; END IF;
 IF OLD.status IN ('COMPLETED','CANCELLED') OR NEW.version<>OLD.version+1 OR (to_jsonb(NEW)-ARRAY['status','outcome','completedAt','cancelReason','cancellationRequestedAt','readyAt','scheduledVisitAt','checkedInAt','responsibleEmployeeId','issue','version','updatedAt']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','outcome','completedAt','cancelReason','cancellationRequestedAt','readyAt','scheduledVisitAt','checkedInAt','responsibleEmployeeId','issue','version','updatedAt']) OR NOT (NEW.status=OLD.status OR NEW.status='CANCELLED' OR (OLD.status='PENDING_CONFIRMATION' AND NEW.status='CONFIRMED') OR (OLD.status='CONFIRMED' AND NEW.status='SCHEDULED') OR (OLD.status='SCHEDULED' AND NEW.status IN ('IN_PROGRESS','COMPLETED')) OR (OLD.status='IN_PROGRESS' AND NEW.status='COMPLETED')) THEN RAISE EXCEPTION 'Invalid fitting transition' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fitting_guard BEFORE UPDATE OR DELETE ON "FittingRequest" FOR EACH ROW EXECUTE FUNCTION guard_fitting_update();
CREATE FUNCTION check_fitting_consistency(rid uuid) RETURNS void LANGUAGE plpgsql AS $$ DECLARE r "Reservation"%ROWTYPE; f "FittingRequest"%ROWTYPE; BEGIN
 SELECT * INTO r FROM "Reservation" WHERE id=rid; IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO f FROM "FittingRequest" WHERE "reservationId"=rid;
 IF r.origin<>'FITTING' THEN IF FOUND THEN RAISE EXCEPTION 'Wrong fitting origin' USING ERRCODE='23514'; END IF; RETURN; END IF;
 IF NOT FOUND OR r.purpose<>'FITTING' OR r."itemId"<>f."itemId" OR r."branchId" IS DISTINCT FROM COALESCE((SELECT t."destinationBranchId" FROM "Transfer" t WHERE t."reservationId"=rid AND t.status='RECEIVED' ORDER BY t."receivedAt" DESC,t.id DESC LIMIT 1),f."sourceBranchId") OR r."createdAt"<>f."createdAt" OR (f.status NOT IN ('COMPLETED','CANCELLED') AND r.status<>'ACTIVE') OR (f.status='CANCELLED' AND r.status NOT IN ('CANCELLED','EXPIRED')) OR (f.status='COMPLETED' AND ((f.outcome='PURCHASED' AND (r.status<>'COMPLETED' OR NOT EXISTS(SELECT 1 FROM "OfflineSale" WHERE "reservationId"=rid AND "itemId"=f."itemId"))) OR (f.outcome<>'PURCHASED' AND r.status NOT IN ('CANCELLED','EXPIRED')))) OR (f.status='PENDING_CONFIRMATION' AND r.phase<>'PENDING_CONFIRMATION') OR (f.status IN ('CONFIRMED','SCHEDULED','IN_PROGRESS') AND r.phase<>'CONFIRMED') OR (r.status<>'ACTIVE' AND EXISTS(SELECT 1 FROM "Transfer" WHERE "reservationId"=rid AND status IN ('REQUESTED','READY','IN_TRANSIT','RETURNING'))) THEN RAISE EXCEPTION 'Inconsistent fitting reservation' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM "ConsentEvent" c WHERE c.id=f."consentId" AND c."customerId"=f."customerId" AND c.action='ACCEPT' AND c.purpose='personal-data-consent') THEN RAISE EXCEPTION 'Invalid fitting consent' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM "Transfer" t WHERE t."reservationId"=rid AND (t."fittingRequestId" IS DISTINCT FROM f.id OR t."itemId"<>f."itemId" OR t."sourceBranchId"<>f."sourceBranchId" OR t."destinationBranchId"<>f."destinationBranchId")) THEN RAISE EXCEPTION 'Inconsistent fitting transfer' USING ERRCODE='23514'; END IF;
END $$;
CREATE FUNCTION fitting_consistency_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_TABLE_NAME='Reservation' THEN PERFORM check_fitting_consistency(NEW.id); ELSE PERFORM check_fitting_consistency(NEW."reservationId"); END IF; RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER fitting_reservation_check AFTER INSERT OR UPDATE ON "Reservation" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fitting_consistency_trigger();
CREATE CONSTRAINT TRIGGER fitting_request_check AFTER INSERT OR UPDATE ON "FittingRequest" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fitting_consistency_trigger();
CREATE CONSTRAINT TRIGGER fitting_transfer_check AFTER INSERT OR UPDATE ON "Transfer" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fitting_consistency_trigger();
CREATE FUNCTION guard_fitting_transfer() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='UPDATE' AND NEW."fittingRequestId" IS DISTINCT FROM OLD."fittingRequestId" THEN RAISE EXCEPTION 'Fitting transfer immutable' USING ERRCODE='23514'; END IF;
 IF NEW."fittingRequestId" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "FittingRequest" f JOIN "Reservation" r ON r.id=f."reservationId" WHERE f.id=NEW."fittingRequestId" AND r.id=NEW."reservationId" AND r.origin='FITTING' AND f."itemId"=NEW."itemId") THEN RAISE EXCEPTION 'Invalid fitting transfer' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM "Reservation" r WHERE r."itemId"=NEW."itemId" AND r.status='ACTIVE' AND r.origin='FITTING' AND (NEW."reservationId" IS DISTINCT FROM r.id OR NEW."fittingRequestId" IS NULL)) THEN RAISE EXCEPTION 'Fitting blocks ordinary transfer' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER fitting_transfer_guard BEFORE INSERT OR UPDATE ON "Transfer" FOR EACH ROW EXECUTE FUNCTION guard_fitting_transfer();
-- Customer cancellation is allowed before physical dispatch, without inventing an employee.
DO $$ DECLARE c text; BEGIN
 SELECT conname INTO STRICT c FROM pg_constraint WHERE conrelid='"Transfer"'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%"cancelledAt" IS NULL%"cancelledById" IS NULL%';
 EXECUTE format('ALTER TABLE "Transfer" DROP CONSTRAINT %I',c);
END $$;
ALTER TABLE "Transfer" ADD CONSTRAINT transfer_cancel_actor_check CHECK (("cancelledAt" IS NULL AND "cancelledById" IS NULL) OR ("cancelledAt" IS NOT NULL AND ("cancelledById" IS NOT NULL OR "fittingRequestId" IS NOT NULL)));
CREATE FUNCTION guard_fitting_hold() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.origin='FITTING' THEN
   IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Fitting hold history immutable' USING ERRCODE='23514'; END IF;
   IF NEW.purpose<>OLD.purpose OR NEW.origin<>OLD.origin OR NEW."createdAt"<>OLD."createdAt" OR NEW."paymentState" NOT IN ('NOT_STARTED','CONFIRMED_UNPAID') OR (OLD.status<>'ACTIVE' AND NEW IS DISTINCT FROM OLD) OR (NEW.status<>'ACTIVE' AND EXISTS(SELECT 1 FROM "Transfer" WHERE "reservationId"=OLD.id AND status IN ('REQUESTED','READY','IN_TRANSIT','RETURNING'))) THEN RAISE EXCEPTION 'Invalid fitting hold change' USING ERRCODE='23514'; END IF;
 END IF; IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER fitting_hold_guard BEFORE UPDATE OR DELETE ON "Reservation" FOR EACH ROW EXECUTE FUNCTION guard_fitting_hold();
CREATE FUNCTION guard_consultation_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Consultation history immutable' USING ERRCODE='23514'; END IF;
 IF OLD.status IN ('COMPLETED','CANCELLED') OR NEW.version<>OLD.version+1 OR (to_jsonb(NEW)-ARRAY['status','outcome','assignedBranchId','responsibleEmployeeId','version','updatedAt']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','outcome','assignedBranchId','responsibleEmployeeId','version','updatedAt']) OR NOT (NEW.status=OLD.status OR NEW.status='CANCELLED' OR (OLD.status='NEW' AND NEW.status='IN_PROGRESS') OR (OLD.status='IN_PROGRESS' AND NEW.status IN ('WAITING_CUSTOMER','COMPLETED')) OR (OLD.status='WAITING_CUSTOMER' AND NEW.status IN ('IN_PROGRESS','COMPLETED'))) THEN RAISE EXCEPTION 'Invalid consultation transition' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER consultation_guard BEFORE UPDATE OR DELETE ON "ConsultationRequest" FOR EACH ROW EXECUTE FUNCTION guard_consultation_update();
CREATE OR REPLACE FUNCTION apply_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE arrival timestamptz;
BEGIN
 IF NEW."orderItemId" IS NULL AND (TG_OP='INSERT' OR NEW.status IN ('REQUESTED','READY','IN_TRANSIT','RETURNING')) THEN
   IF TG_OP='INSERT' OR NEW."expectedArrivalAt" IS DISTINCT FROM OLD."expectedArrivalAt" THEN
     UPDATE "Reservation" SET "expiresAt"=GREATEST(NEW."originalReservationExpiresAt",NEW."expectedArrivalAt"+make_interval(hours=>NEW."postArrivalHoldHours")) WHERE id=NEW."reservationId" AND status='ACTIVE';
   END IF;
 END IF;
 IF NEW.status='IN_TRANSIT' AND OLD.status='READY' THEN
   UPDATE "Item" SET status='IN_TRANSIT',version=version+1 WHERE id=NEW."itemId";
 ELSIF NEW.status IN ('RECEIVED','RETURNED') THEN
   arrival:=NEW."receivedAt"+make_interval(hours=>NEW."postArrivalHoldHours");
   UPDATE "Reservation" SET "branchId"=CASE WHEN NEW.status='RECEIVED' THEN NEW."destinationBranchId" ELSE NEW."sourceBranchId" END,
     "expiresAt"=CASE WHEN NEW."orderItemId" IS NOT NULL THEN "expiresAt" WHEN NEW."fittingRequestId" IS NOT NULL THEN arrival ELSE GREATEST(NEW."originalReservationExpiresAt",arrival) END WHERE id=NEW."reservationId" AND status='ACTIVE';
   UPDATE "Item" SET status=CASE WHEN NEW.damaged THEN 'INSPECTION'::"ItemStatus" ELSE 'AT_BRANCH'::"ItemStatus" END,
     "branchId"=CASE WHEN NEW.status='RECEIVED' THEN NEW."destinationBranchId" ELSE NEW."sourceBranchId" END, version=version+1 WHERE id=NEW."itemId";
 ELSE
   IF NEW.status='CANCELLED' AND NEW."orderItemId" IS NULL THEN UPDATE "Reservation" SET "expiresAt"=NEW."originalReservationExpiresAt" WHERE id=NEW."reservationId" AND status='ACTIVE'; END IF;
   UPDATE "Item" SET version=version+1 WHERE id=NEW."itemId";
 END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION fitting_branch_check() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE bid uuid; BEGIN
 IF TG_TABLE_NAME='Branch' THEN bid=NEW.id; ELSE bid=OLD."branchId"; END IF;
 IF EXISTS(SELECT 1 FROM "FittingRequest" f WHERE f.status NOT IN ('COMPLETED','CANCELLED') AND (f."sourceBranchId"=bid OR f."destinationBranchId"=bid) AND (NOT EXISTS(SELECT 1 FROM "Branch" b WHERE b.id=bid AND b.active) OR (f."destinationBranchId"=bid AND NOT EXISTS(SELECT 1 FROM "BranchService" b WHERE b."branchId"=bid AND b.code='FITTING')))) OR EXISTS(SELECT 1 FROM "ConsultationRequest" c WHERE c."assignedBranchId"=bid AND c.status NOT IN ('COMPLETED','CANCELLED') AND NOT EXISTS(SELECT 1 FROM "Branch" b WHERE b.id=bid AND b.active)) THEN RAISE EXCEPTION 'Branch has active requests' USING ERRCODE='23514'; END IF; RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER fitting_branch_guard AFTER UPDATE ON "Branch" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fitting_branch_check();
CREATE CONSTRAINT TRIGGER fitting_branch_service_guard AFTER UPDATE OR DELETE ON "BranchService" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fitting_branch_check();
CREATE FUNCTION fitting_product_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.status='ARCHIVED' AND OLD.status IS DISTINCT FROM NEW.status AND EXISTS(SELECT 1 FROM "FittingRequest" f JOIN "Item" i ON i.id=f."itemId" WHERE i."productId"=NEW.id AND f.status NOT IN ('COMPLETED','CANCELLED')) THEN RAISE EXCEPTION 'Product has active fitting' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER fitting_product_guard BEFORE UPDATE ON "Product" FOR EACH ROW EXECUTE FUNCTION fitting_product_guard();
COMMIT;

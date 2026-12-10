BEGIN;
-- Keep the employee requirement for every ordinary transfer operation.
-- Only pre-dispatch cancellation of a fitting transfer has non-employee actors.
CREATE OR REPLACE FUNCTION guard_transfer_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM "AuditEvent" a WHERE a."objectType"='Transfer' AND a."objectId"=NEW.id::text AND a."actorId" IS NOT NULL AND a.changes->'transfer'->>'version'=NEW.version::text AND a.changes->'transfer'->>'status'=NEW.status::text AND (NEW.status<>'CANCELLED' OR NEW."cancelledById"=a."actorId")) THEN
   RETURN NULL;
 END IF;
 IF TG_OP='UPDATE' AND OLD.status IN ('REQUESTED','READY') AND NEW.status='CANCELLED'
   AND NEW."fittingRequestId" IS NOT NULL AND NEW."cancelledById" IS NULL
   AND EXISTS(
     SELECT 1 FROM "AuditEvent" a
     JOIN "FittingRequest" f ON f.id=NEW."fittingRequestId" AND f."reservationId"=NEW."reservationId" AND f."itemId"=NEW."itemId"
     JOIN "Reservation" r ON r.id=f."reservationId" AND r.origin='FITTING'
     WHERE a."objectType"='Transfer' AND a."objectId"=NEW.id::text AND a."actorId" IS NULL AND a.action='TRANSFER_CANCEL'
       AND a.changes->'transfer'->>'version'=NEW.version::text AND a.changes->'transfer'->>'status'='CANCELLED'
       AND a.changes->'previous'->>'version'=OLD.version::text AND a.changes->'previous'->>'status'=OLD.status::text
       AND a.changes->'cancellationContext'->>'fittingId'=f.id::text
       AND (
         (a.changes->'cancellationContext'->>'kind'='CUSTOMER'
          AND a.changes->>'reason'='CUSTOMER_CANCELLED'
          AND a.changes->'cancellationContext'->>'customerId'=f."customerId"::text
          AND (f.status='CANCELLED' AND r.status='CANCELLED' OR f."cancellationRequestedAt" IS NOT NULL AND r.status='ACTIVE')
          AND EXISTS(SELECT 1 FROM "FittingOperation" o WHERE o.id::text=a.changes->'cancellationContext'->>'operationId'
            AND o."fittingId"=f.id AND o."actorKey"='customer:'||f."customerId"::text AND o.action='CANCEL'
            AND o.result->>'id'=f.id::text AND o.result->>'version'=f.version::text))
         OR
         (a.changes->'cancellationContext'->>'kind'='SYSTEM_EXPIRY'
          AND f.status='CANCELLED' AND r.status='EXPIRED'
          AND GREATEST(OLD."originalReservationExpiresAt",OLD."expectedArrivalAt"+make_interval(hours=>OLD."postArrivalHoldHours"))<=NEW."cancelledAt"
          AND EXISTS(SELECT 1 FROM "AuditEvent" fa WHERE fa."objectType"='FittingRequest' AND fa."objectId"=f.id::text AND fa."actorId" IS NULL AND fa.action='FITTING_EXPIRE' AND fa.changes->>'version'=f.version::text AND fa.changes->>'reason'=a.changes->>'reason'))
       )
   ) THEN RETURN NULL;
 END IF;
 RAISE EXCEPTION 'Missing transfer audit event' USING ERRCODE='23514';
END $$;
COMMIT;

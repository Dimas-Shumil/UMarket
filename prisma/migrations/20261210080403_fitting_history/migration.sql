BEGIN;
CREATE TABLE "FittingIssue" (
 id uuid PRIMARY KEY, "fittingId" uuid NOT NULL REFERENCES "FittingRequest"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 description text NOT NULL CHECK(length(btrim(description))>0), "openedAt" timestamptz(3) NOT NULL DEFAULT now(),
 "openedById" uuid REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "resolvedAt" timestamptz(3), "resolvedById" uuid REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE CASCADE, resolution text,
 CHECK (("resolvedAt" IS NULL AND "resolvedById" IS NULL AND resolution IS NULL) OR ("resolvedAt" IS NOT NULL AND "resolvedAt">="openedAt" AND resolution IS NOT NULL AND length(btrim(resolution))>0))
);
CREATE INDEX ON "FittingIssue"("fittingId","openedAt");
CREATE UNIQUE INDEX fitting_one_open_issue ON "FittingIssue"("fittingId") WHERE "resolvedAt" IS NULL;
-- Existing descriptions are preserved; their original actor/time are not invented.
INSERT INTO "FittingIssue"(id,"fittingId",description,"openedAt") SELECT gen_random_uuid(),id,issue,"updatedAt" FROM "FittingRequest" WHERE issue IS NOT NULL;
CREATE FUNCTION guard_fitting_issue_history() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Fitting issue history immutable' USING ERRCODE='23514'; END IF;
 IF OLD."resolvedAt" IS NOT NULL OR NEW."resolvedAt" IS NULL OR (to_jsonb(NEW)-ARRAY['resolvedAt','resolvedById','resolution']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['resolvedAt','resolvedById','resolution']) THEN RAISE EXCEPTION 'Invalid fitting issue resolution' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fitting_issue_history_guard BEFORE UPDATE OR DELETE ON "FittingIssue" FOR EACH ROW EXECUTE FUNCTION guard_fitting_issue_history();
CREATE FUNCTION check_fitting_issue_projection() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE fid uuid; current_issue text; BEGIN
 IF TG_TABLE_NAME='FittingRequest' THEN fid:=NEW.id; ELSE fid:=NEW."fittingId"; END IF;
 SELECT issue INTO current_issue FROM "FittingRequest" WHERE id=fid;
 IF current_issue IS DISTINCT FROM (SELECT description FROM "FittingIssue" WHERE "fittingId"=fid AND "resolvedAt" IS NULL) THEN RAISE EXCEPTION 'Inconsistent fitting issue' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER fitting_issue_projection_request AFTER INSERT OR UPDATE ON "FittingRequest" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_fitting_issue_projection();
CREATE CONSTRAINT TRIGGER fitting_issue_projection_history AFTER INSERT OR UPDATE ON "FittingIssue" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_fitting_issue_projection();
CREATE TABLE "FittingRequestMedia" (id uuid PRIMARY KEY,"fittingId" uuid NOT NULL REFERENCES "FittingRequest"(id) ON DELETE RESTRICT ON UPDATE CASCADE,"assetId" uuid NOT NULL REFERENCES "Asset"(id) ON DELETE RESTRICT ON UPDATE CASCADE,checksum text NOT NULL,UNIQUE("fittingId","assetId"));
CREATE INDEX ON "FittingRequestMedia"("assetId");
CREATE TRIGGER fitting_media_immutable BEFORE UPDATE OR DELETE ON "FittingRequestMedia" FOR EACH ROW EXECUTE FUNCTION order_history_immutable();
CREATE FUNCTION guard_fitting_media_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 PERFORM id FROM "Asset" WHERE id=NEW."assetId" AND checksum=NEW.checksum AND state='READY' FOR SHARE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM "FittingRequest" f WHERE f.id=NEW."fittingId" AND f.snapshot->'photoRefs' @> jsonb_build_array(jsonb_build_object('assetId',NEW."assetId"::text,'checksum',NEW.checksum))) THEN RAISE EXCEPTION 'Invalid fitting historical photo' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fitting_media_insert_guard BEFORE INSERT ON "FittingRequestMedia" FOR EACH ROW EXECUTE FUNCTION guard_fitting_media_insert();
CREATE FUNCTION guard_fitting_asset() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM "FittingRequestMedia" WHERE "assetId"=OLD.id) AND (NEW.state<>'READY' OR NEW.checksum<>OLD.checksum OR NEW."objectKey"<>OLD."objectKey" OR NEW."storageKind"<>OLD."storageKind" OR NEW."mimeType"<>OLD."mimeType" OR NEW.variants IS DISTINCT FROM OLD.variants) THEN RAISE EXCEPTION 'Fitting preserves historical asset' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER fitting_asset_guard BEFORE UPDATE ON "Asset" FOR EACH ROW EXECUTE FUNCTION guard_fitting_asset();
CREATE FUNCTION check_fitting_media_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE fid uuid; refs jsonb; BEGIN
 IF TG_TABLE_NAME='FittingRequest' THEN fid:=NEW.id; ELSE fid:=NEW."fittingId"; END IF;
 SELECT snapshot->'photoRefs' INTO refs FROM "FittingRequest" WHERE id=fid;
 -- RC1 requests contain no photo manifest; do not reconstruct history from current photos.
 IF refs IS NULL THEN IF TG_OP='INSERT' AND TG_TABLE_NAME='FittingRequest' THEN RAISE EXCEPTION 'Missing fitting photo manifest' USING ERRCODE='23514'; END IF; RETURN NULL; END IF;
 IF jsonb_typeof(refs) IS DISTINCT FROM 'array' OR (SELECT count(*) FROM "FittingRequestMedia" WHERE "fittingId"=fid)<>jsonb_array_length(refs) THEN RAISE EXCEPTION 'Incomplete fitting photo snapshot' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER fitting_media_snapshot_request AFTER INSERT OR UPDATE ON "FittingRequest" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_fitting_media_snapshot();
CREATE CONSTRAINT TRIGGER fitting_media_snapshot_link AFTER INSERT ON "FittingRequestMedia" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_fitting_media_snapshot();
COMMIT;

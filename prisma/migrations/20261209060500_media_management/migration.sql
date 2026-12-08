ALTER TABLE "Asset"
  ADD COLUMN "storageKind" TEXT NOT NULL DEFAULT 'STATIC',
  ADD COLUMN "state" TEXT NOT NULL DEFAULT 'READY',
  ADD COLUMN "width" INTEGER,
  ADD COLUMN "height" INTEGER,
  ADD COLUMN "variants" JSONB,
  ADD COLUMN "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "createdById" UUID,
  ADD COLUMN "expiresAt" TIMESTAMPTZ(3),
  ADD COLUMN "uploadOperationId" UUID,
  ADD COLUMN "uploadScope" TEXT,
  ADD COLUMN "inputChecksum" TEXT;
ALTER TABLE "Asset" ADD CONSTRAINT "asset_storage_kind_check" CHECK ("storageKind" IN ('STATIC','UPLOAD'));
ALTER TABLE "Asset" ADD CONSTRAINT "asset_state_check" CHECK ("state" IN ('UPLOADING','STAGED','READY','DELETING'));
ALTER TABLE "Asset" ADD CONSTRAINT "asset_private_until_ready" CHECK ("state" = 'READY' OR "access" = 'PRIVATE');
CREATE UNIQUE INDEX "Asset_uploadOperationId_key" ON "Asset"("uploadOperationId");
CREATE INDEX "Asset_state_expiresAt_idx" ON "Asset"("state", "expiresAt");
CREATE INDEX "Asset_createdById_state_idx" ON "Asset"("createdById", "state");
ALTER TABLE "ProductMedia" ADD COLUMN "altText" TEXT;
ALTER TABLE "ItemMedia" ADD COLUMN "altText" TEXT;
-- Existing galleries may have duplicate positions; normalize before adding a constraint.
WITH ordered AS (SELECT id, row_number() OVER (PARTITION BY "productId" ORDER BY position,id)-1 AS pos FROM "ProductMedia")
UPDATE "ProductMedia" m SET position=ordered.pos FROM ordered WHERE m.id=ordered.id;
WITH ordered AS (SELECT id, row_number() OVER (PARTITION BY "itemId" ORDER BY position,id)-1 AS pos FROM "ItemMedia")
UPDATE "ItemMedia" m SET position=ordered.pos FROM ordered WHERE m.id=ordered.id;
CREATE UNIQUE INDEX "ProductMedia_productId_position_key" ON "ProductMedia"("productId","position");
CREATE UNIQUE INDEX "ItemMedia_itemId_position_key" ON "ItemMedia"("itemId","position");

-- All asset-link writers must respect the same lifecycle, including future Item/Branch/Document tools.
CREATE FUNCTION media_require_ready_asset() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE asset_state TEXT;
BEGIN
  SELECT state INTO asset_state FROM "Asset" WHERE id=NEW."assetId" FOR SHARE;
  IF asset_state IS DISTINCT FROM 'READY' THEN
    RAISE EXCEPTION 'Asset is not ready' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER product_media_require_ready BEFORE INSERT OR UPDATE OF "assetId" ON "ProductMedia" FOR EACH ROW EXECUTE FUNCTION media_require_ready_asset();
CREATE TRIGGER item_media_require_ready BEFORE INSERT OR UPDATE OF "assetId" ON "ItemMedia" FOR EACH ROW EXECUTE FUNCTION media_require_ready_asset();
CREATE TRIGGER branch_media_require_ready BEFORE INSERT OR UPDATE OF "assetId" ON "BranchMedia" FOR EACH ROW EXECUTE FUNCTION media_require_ready_asset();
CREATE TRIGGER item_document_require_ready BEFORE INSERT OR UPDATE OF "assetId" ON "ItemDocument" FOR EACH ROW EXECUTE FUNCTION media_require_ready_asset();
CREATE FUNCTION media_require_unreferenced_asset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state='DELETING' AND (EXISTS (SELECT 1 FROM "ProductMedia" WHERE "assetId"=NEW.id)
    OR EXISTS (SELECT 1 FROM "ItemMedia" WHERE "assetId"=NEW.id)
    OR EXISTS (SELECT 1 FROM "BranchMedia" WHERE "assetId"=NEW.id)
    OR EXISTS (SELECT 1 FROM "ItemDocument" WHERE "assetId"=NEW.id)) THEN
    RAISE EXCEPTION 'Asset still has media links' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER asset_require_unreferenced BEFORE UPDATE OF state ON "Asset" FOR EACH ROW EXECUTE FUNCTION media_require_unreferenced_asset();

CREATE INDEX "ProductMedia_assetId_idx" ON "ProductMedia"("assetId");
CREATE INDEX "ItemMedia_assetId_idx" ON "ItemMedia"("assetId");
CREATE INDEX "BranchMedia_assetId_idx" ON "BranchMedia"("assetId");
CREATE INDEX "ItemDocument_assetId_idx" ON "ItemDocument"("assetId");

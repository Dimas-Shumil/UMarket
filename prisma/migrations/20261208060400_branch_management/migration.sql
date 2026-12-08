BEGIN;
ALTER TABLE "Branch" ADD COLUMN "publicSlug" text,
  ADD COLUMN "sortOrder" integer NOT NULL DEFAULT 0 CHECK ("sortOrder" >= 0),
  ADD COLUMN description text,
  ADD COLUMN "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "updatedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN version integer NOT NULL DEFAULT 1;
UPDATE "Branch" SET "publicSlug" = code;
ALTER TABLE "Branch" ALTER COLUMN "publicSlug" SET NOT NULL;
ALTER TABLE "Branch" ALTER COLUMN "publicSlug" SET DEFAULT (gen_random_uuid())::text;
UPDATE "Branch" SET description='Скупка: адрес указан в выписке лицензии; актуальность уточняется.'
WHERE code='abakan-piryatinskaya' AND address='ул. Пирятинская, 7А';
CREATE UNIQUE INDEX "Branch_publicSlug_key" ON "Branch" ("publicSlug");
INSERT INTO "BranchService" (id,"branchId",code)
SELECT gen_random_uuid(),b.id,s.code FROM "Branch" b
CROSS JOIN (VALUES ('PICKUP'),('FITTING')) s(code)
WHERE b.code IN ('abakan-piryatinskaya','abakan-chertygasheva','abakan-nekrasova','abakan-torgovaya')
ON CONFLICT DO NOTHING;

-- Retain evidence of use even after an assignment or item moves elsewhere.
CREATE TABLE "BranchUsage" ("branchId" uuid PRIMARY KEY REFERENCES "Branch"(id) ON DELETE RESTRICT ON UPDATE CASCADE);
INSERT INTO "BranchUsage" SELECT "branchId" FROM "EmployeeBranch"
UNION SELECT "branchId" FROM "Item" WHERE "branchId" IS NOT NULL
UNION SELECT "branchId" FROM "BranchMedia"
UNION SELECT b.id FROM "Branch" b JOIN "AuditEvent" a ON a."objectType" = 'Employee'
AND ((a.changes->'branchIds') ? b.id::text OR (a.changes->'before') ? b.id::text OR (a.changes->'after') ? b.id::text);

CREATE FUNCTION remember_branch_use() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."branchId" IS NOT NULL THEN
    INSERT INTO "BranchUsage" VALUES (NEW."branchId") ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_branch_history AFTER INSERT OR UPDATE OF "branchId" ON "Item" FOR EACH ROW EXECUTE FUNCTION remember_branch_use();
CREATE TRIGGER employee_branch_history AFTER INSERT OR UPDATE OF "branchId" ON "EmployeeBranch" FOR EACH ROW EXECUTE FUNCTION remember_branch_use();
CREATE TRIGGER media_branch_history AFTER INSERT OR UPDATE OF "branchId" ON "BranchMedia" FOR EACH ROW EXECUTE FUNCTION remember_branch_use();

CREATE FUNCTION require_active_item_branch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."branchId" IS NOT NULL AND (TG_OP='INSERT' OR OLD."branchId" IS DISTINCT FROM NEW."branchId"
      OR NEW.status NOT IN ('SOLD','WRITTEN_OFF')) THEN
    PERFORM id FROM "Branch" WHERE id=NEW."branchId" AND active FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Active branch required' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_active_branch BEFORE INSERT OR UPDATE OF "branchId",status ON "Item" FOR EACH ROW EXECUTE FUNCTION require_active_item_branch();
COMMIT;

BEGIN;
ALTER TABLE "Category" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
 ADD COLUMN "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 ADD COLUMN "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 ADD CONSTRAINT "Category_version_positive" CHECK ("version" > 0);

ALTER TABLE "Category" ADD COLUMN "description" TEXT,
 ADD COLUMN "status" "PublicationStatus" NOT NULL DEFAULT 'PUBLISHED',
 ADD COLUMN "sortOrder" INTEGER NOT NULL DEFAULT 0,
 ADD COLUMN "isSystem" BOOLEAN NOT NULL DEFAULT false,
 ADD CONSTRAINT "Category_sort_order_nonnegative" CHECK ("sortOrder" >= 0);
ALTER TABLE "Category" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
CREATE INDEX "Category_status_sortOrder_idx" ON "Category"("status", "sortOrder");

INSERT INTO "Category" (id,slug,name,"status","sortOrder","isSystem") VALUES
(gen_random_uuid(),'rings','Кольца','PUBLISHED',0,true),
(gen_random_uuid(),'earrings','Серьги','PUBLISHED',10,true),
(gen_random_uuid(),'necklaces','Колье','PUBLISHED',20,true),
(gen_random_uuid(),'pendants','Подвесы','PUBLISHED',30,true),
(gen_random_uuid(),'bracelets','Браслеты','PUBLISHED',40,true),
(gen_random_uuid(),'chains','Цепи','PUBLISHED',50,true),
(gen_random_uuid(),'brooches','Броши','PUBLISHED',60,true),
(gen_random_uuid(),'watches','Часы','PUBLISHED',70,true),
(gen_random_uuid(),'diamonds','Бриллианты','PUBLISHED',80,true)
ON CONFLICT (slug) DO UPDATE SET "isSystem" = true;

ALTER TABLE "Collection" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
 ADD COLUMN "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 ADD COLUMN "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 ADD CONSTRAINT "Collection_version_positive" CHECK ("version" > 0);

ALTER TABLE "Collection" ADD COLUMN "description" TEXT,
 ADD COLUMN "status" "PublicationStatus" NOT NULL DEFAULT 'PUBLISHED',
 ADD COLUMN "sortOrder" INTEGER NOT NULL DEFAULT 0,
 ADD COLUMN "isSystem" BOOLEAN NOT NULL DEFAULT false,
 ADD CONSTRAINT "Collection_sort_order_nonnegative" CHECK ("sortOrder" >= 0);
ALTER TABLE "Collection" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
CREATE INDEX "Collection_status_sortOrder_idx" ON "Collection"("status", "sortOrder");

INSERT INTO "Collection" (id,slug,name,"status","sortOrder","isSystem") VALUES
(gen_random_uuid(),'new','Новинки','PUBLISHED',0,true),
(gen_random_uuid(),'exclusive','Эксклюзив','PUBLISHED',10,true),
(gen_random_uuid(),'history','Украшения с историей','PUBLISHED',20,true),
(gen_random_uuid(),'gifts','Подарки','PUBLISHED',30,true)
ON CONFLICT (slug) DO UPDATE SET "isSystem" = true;

ALTER TABLE "Product" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
 ADD COLUMN "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 ADD COLUMN "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 ADD CONSTRAINT "Product_version_positive" CHECK ("version" > 0);
COMMIT;

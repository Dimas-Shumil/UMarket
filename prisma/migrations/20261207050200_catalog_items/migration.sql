BEGIN;

-- CreateEnum
CREATE TYPE "ItemCondition" AS ENUM ('NEW', 'USED');

-- CreateEnum
CREATE TYPE "ItemStatus" AS ENUM ('DRAFT', 'AT_BRANCH', 'IN_TRANSIT', 'SOLD', 'WRITTEN_OFF', 'INSPECTION');

-- CreateEnum
CREATE TYPE "AssetAccess" AS ENUM ('PUBLIC', 'PRIVATE');

-- CreateTable
CREATE TABLE "Category" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Collection" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "Collection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "manufacturer" TEXT,
    "status" "PublicationStatus" NOT NULL DEFAULT 'DRAFT',
    "categoryId" UUID NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductCollection" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "collectionId" UUID NOT NULL,

    CONSTRAINT "ProductCollection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Item" (
    "id" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "uin" TEXT,
    "manufacturerSku" TEXT,
    "condition" "ItemCondition" NOT NULL,
    "status" "ItemStatus" NOT NULL DEFAULT 'DRAFT',
    "metal" TEXT,
    "color" TEXT,
    "fineness" INTEGER,
    "weightGrams" DECIMAL(12,3),
    "sizeValue" DECIMAL(10,3),
    "sizeUnit" TEXT,
    "conditionDescription" TEXT,
    "defects" TEXT,
    "completeness" TEXT,
    "priceKopecks" BIGINT,
    "currency" CHAR(3) NOT NULL DEFAULT 'RUB',
    "version" INTEGER NOT NULL DEFAULT 1,
    "productId" UUID NOT NULL,
    "branchId" UUID,

    CONSTRAINT "Item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ItemStone" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "carats" DECIMAL(10,4),
    "cut" TEXT,
    "color" TEXT,
    "clarity" TEXT,
    "characteristics" JSONB,
    "itemId" UUID NOT NULL,

    CONSTRAINT "ItemStone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ItemPriceHistory" (
    "id" UUID NOT NULL,
    "priceKopecks" BIGINT,
    "currency" CHAR(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "changedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "itemId" UUID NOT NULL,
    "actorId" UUID,

    CONSTRAINT "ItemPriceHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Asset" (
    "id" UUID NOT NULL,
    "objectKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "checksum" TEXT NOT NULL,
    "access" "AssetAccess" NOT NULL DEFAULT 'PRIVATE',

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductMedia" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "caption" TEXT,
    "productId" UUID NOT NULL,
    "assetId" UUID NOT NULL,

    CONSTRAINT "ProductMedia_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ItemMedia" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "caption" TEXT,
    "itemId" UUID NOT NULL,
    "assetId" UUID NOT NULL,

    CONSTRAINT "ItemMedia_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BranchMedia" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "caption" TEXT,
    "branchId" UUID NOT NULL,
    "assetId" UUID NOT NULL,

    CONSTRAINT "BranchMedia_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ItemDocument" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "caption" TEXT,
    "itemId" UUID NOT NULL,
    "assetId" UUID NOT NULL,

    CONSTRAINT "ItemDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Category_slug_key" ON "Category"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Collection_slug_key" ON "Collection"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Product_slug_key" ON "Product"("slug");

-- CreateIndex
CREATE INDEX "Product_categoryId_status_idx" ON "Product"("categoryId", "status");

-- CreateIndex
CREATE INDEX "ProductCollection_collectionId_idx" ON "ProductCollection"("collectionId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductCollection_productId_collectionId_key" ON "ProductCollection"("productId", "collectionId");

-- CreateIndex
CREATE UNIQUE INDEX "Item_sku_key" ON "Item"("sku");

-- CreateIndex
CREATE UNIQUE INDEX "Item_uin_key" ON "Item"("uin");

-- CreateIndex
CREATE INDEX "Item_productId_status_idx" ON "Item"("productId", "status");

-- CreateIndex
CREATE INDEX "Item_branchId_status_idx" ON "Item"("branchId", "status");

-- CreateIndex
CREATE INDEX "ItemStone_itemId_idx" ON "ItemStone"("itemId");

-- CreateIndex
CREATE INDEX "ItemPriceHistory_itemId_changedAt_idx" ON "ItemPriceHistory"("itemId", "changedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Asset_objectKey_key" ON "Asset"("objectKey");

-- CreateIndex
CREATE UNIQUE INDEX "ProductMedia_productId_assetId_key" ON "ProductMedia"("productId", "assetId");

-- CreateIndex
CREATE UNIQUE INDEX "ItemMedia_itemId_assetId_key" ON "ItemMedia"("itemId", "assetId");

-- CreateIndex
CREATE UNIQUE INDEX "BranchMedia_branchId_assetId_key" ON "BranchMedia"("branchId", "assetId");

-- CreateIndex
CREATE UNIQUE INDEX "ItemDocument_itemId_assetId_key" ON "ItemDocument"("itemId", "assetId");

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductCollection" ADD CONSTRAINT "ProductCollection_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductCollection" ADD CONSTRAINT "ProductCollection_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "Collection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Item" ADD CONSTRAINT "Item_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Item" ADD CONSTRAINT "Item_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemStone" ADD CONSTRAINT "ItemStone_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemPriceHistory" ADD CONSTRAINT "ItemPriceHistory_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemPriceHistory" ADD CONSTRAINT "ItemPriceHistory_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductMedia" ADD CONSTRAINT "ProductMedia_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductMedia" ADD CONSTRAINT "ProductMedia_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemMedia" ADD CONSTRAINT "ItemMedia_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemMedia" ADD CONSTRAINT "ItemMedia_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchMedia" ADD CONSTRAINT "BranchMedia_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchMedia" ADD CONSTRAINT "BranchMedia_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemDocument" ADD CONSTRAINT "ItemDocument_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemDocument" ADD CONSTRAINT "ItemDocument_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "Item" ADD CHECK (btrim(sku) <> '' AND sku = upper(btrim(sku))),
 ADD CHECK (uin IS NULL OR (uin <> '' AND uin = btrim(uin))),
 ADD CHECK ("priceKopecks" > 0 AND currency = 'RUB' AND version > 0),
 ADD CHECK ("weightGrams" > 0 AND "sizeValue" > 0 AND fineness BETWEEN 1 AND 1000),
 ADD CHECK (("sizeValue" IS NULL) = ("sizeUnit" IS NULL)),
 ADD CHECK (status <> 'AT_BRANCH' OR "branchId" IS NOT NULL);
ALTER TABLE "ItemStone" ADD CHECK (quantity > 0 AND carats > 0);
ALTER TABLE "ItemPriceHistory" ADD CHECK ("priceKopecks" > 0 AND currency = 'RUB');
ALTER TABLE "Asset" ADD CHECK ("sizeBytes" > 0);

COMMIT;

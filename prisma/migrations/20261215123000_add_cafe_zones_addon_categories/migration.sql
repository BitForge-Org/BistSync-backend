-- AlterTable
ALTER TABLE `CafeAddon` ADD COLUMN `categoryId` VARCHAR(191) NULL,
    MODIFY `category` VARCHAR(191) NOT NULL DEFAULT 'Extras';

-- AlterTable
ALTER TABLE `Table` ADD COLUMN `zoneId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `CafeZone` (
    `id` VARCHAR(191) NOT NULL,
    `cafeId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `description` VARCHAR(191) NULL,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `CafeZone_cafeId_idx`(`cafeId`),
    UNIQUE INDEX `CafeZone_cafeId_name_key`(`cafeId`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CafeAddonCategory` (
    `id` VARCHAR(191) NOT NULL,
    `cafeId` VARCHAR(191) NULL,
    `name` VARCHAR(191) NOT NULL,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `CafeAddonCategory_cafeId_idx`(`cafeId`),
    UNIQUE INDEX `CafeAddonCategory_cafeId_name_key`(`cafeId`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `CafeAddon_categoryId_idx` ON `CafeAddon`(`categoryId`);

-- CreateIndex
CREATE INDEX `Table_zoneId_idx` ON `Table`(`zoneId`);

-- AddForeignKey
ALTER TABLE `CafeZone` ADD CONSTRAINT `CafeZone_cafeId_fkey` FOREIGN KEY (`cafeId`) REFERENCES `Cafe`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Table` ADD CONSTRAINT `Table_zoneId_fkey` FOREIGN KEY (`zoneId`) REFERENCES `CafeZone`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CafeAddonCategory` ADD CONSTRAINT `CafeAddonCategory_cafeId_fkey` FOREIGN KEY (`cafeId`) REFERENCES `Cafe`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CafeAddon` ADD CONSTRAINT `CafeAddon_categoryId_fkey` FOREIGN KEY (`categoryId`) REFERENCES `CafeAddonCategory`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

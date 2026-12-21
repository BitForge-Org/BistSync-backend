-- DropForeignKey
ALTER TABLE `MenuAddon` DROP FOREIGN KEY `MenuAddon_menuItemId_fkey`;

-- DropForeignKey
ALTER TABLE `OrderItem` DROP FOREIGN KEY `OrderItem_variantId_fkey`;

-- DropForeignKey
ALTER TABLE `OrderItemAddon` DROP FOREIGN KEY `OrderItemAddon_menuAddonId_fkey`;

-- DropIndex
DROP INDEX `OrderItem_variantId_fkey` ON `OrderItem`;

-- DropIndex
DROP INDEX `OrderItemAddon_menuAddonId_fkey` ON `OrderItemAddon`;

-- AlterTable
ALTER TABLE `Cafe` ADD COLUMN `backupUpiId` VARCHAR(191) NULL,
    ADD COLUMN `contactEmail` VARCHAR(191) NULL,
    ADD COLUMN `contactPhone` VARCHAR(191) NULL,
    ADD COLUMN `taxInclusive` BOOLEAN NOT NULL DEFAULT false,
    MODIFY `kdsMode` ENUM('SINGLE', 'VEG_NONVEG', 'CATEGORY_SPLIT') NOT NULL DEFAULT 'VEG_NONVEG';

-- AlterTable
ALTER TABLE `MenuItem` ADD COLUMN `imageUrl` VARCHAR(191) NULL,
    ADD COLUMN `requiresKitchen` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `taxPercentage` DOUBLE NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `OrderItem` DROP COLUMN `variantId`,
    ADD COLUMN `menuVariantId` VARCHAR(191) NULL,
    ADD COLUMN `servedAt` DATETIME(3) NULL,
    ADD COLUMN `servedByUserId` VARCHAR(191) NULL,
    ADD COLUMN `taxPercentage` DOUBLE NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `OrderItemAddon` DROP COLUMN `menuAddonId`,
    ADD COLUMN `cafeAddonId` VARCHAR(191) NOT NULL;

-- CreateTable
CREATE TABLE `RefreshToken` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `tokenHash` VARCHAR(191) NOT NULL,
    `userAgent` VARCHAR(191) NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `revokedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `RefreshToken_tokenHash_key`(`tokenHash`),
    INDEX `RefreshToken_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AuditLog` (
    `id` VARCHAR(191) NOT NULL,
    `cafeId` VARCHAR(191) NULL,
    `actorUserId` VARCHAR(191) NULL,
    `action` VARCHAR(191) NOT NULL,
    `entityType` VARCHAR(191) NOT NULL,
    `entityId` VARCHAR(191) NOT NULL,
    `metadata` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AuditLog_cafeId_createdAt_idx`(`cafeId`, `createdAt`),
    INDEX `AuditLog_entityType_entityId_idx`(`entityType`, `entityId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CafeAddon` (
    `id` VARCHAR(191) NOT NULL,
    `cafeId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `category` ENUM('DAIRY', 'TOPPINGS', 'SAUCES', 'SIDES', 'EXTRAS') NOT NULL DEFAULT 'EXTRAS',
    `price` DOUBLE NOT NULL,
    `isAvailable` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `CafeAddon_cafeId_idx`(`cafeId`),
    UNIQUE INDEX `CafeAddon_cafeId_name_key`(`cafeId`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `MenuItemAddon` (
    `menuItemId` VARCHAR(191) NOT NULL,
    `cafeAddonId` VARCHAR(191) NOT NULL,

    PRIMARY KEY (`menuItemId`, `cafeAddonId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Migrate existing MenuAddon rows into CafeAddon + MenuItemAddon before dropping MenuAddon
INSERT IGNORE INTO `CafeAddon` (`id`, `cafeId`, `name`, `category`, `price`, `isAvailable`)
SELECT MIN(ma.`id`), mi.`cafeId`, ma.`name`, 'EXTRAS', MIN(ma.`price`), MIN(ma.`isAvailable`)
FROM `MenuAddon` ma
INNER JOIN `MenuItem` mi ON mi.`id` = ma.`menuItemId`
GROUP BY mi.`cafeId`, ma.`name`;

INSERT IGNORE INTO `MenuItemAddon` (`menuItemId`, `cafeAddonId`)
SELECT ma.`menuItemId`, ca.`id`
FROM `MenuAddon` ma
INNER JOIN `MenuItem` mi ON mi.`id` = ma.`menuItemId`
INNER JOIN `CafeAddon` ca ON ca.`cafeId` = mi.`cafeId` AND ca.`name` = ma.`name`;

-- DropTable
DROP TABLE `MenuAddon`;

-- AddForeignKey
ALTER TABLE `RefreshToken` ADD CONSTRAINT `RefreshToken_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AuditLog` ADD CONSTRAINT `AuditLog_cafeId_fkey` FOREIGN KEY (`cafeId`) REFERENCES `Cafe`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AuditLog` ADD CONSTRAINT `AuditLog_actorUserId_fkey` FOREIGN KEY (`actorUserId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CafeAddon` ADD CONSTRAINT `CafeAddon_cafeId_fkey` FOREIGN KEY (`cafeId`) REFERENCES `Cafe`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MenuItemAddon` ADD CONSTRAINT `MenuItemAddon_menuItemId_fkey` FOREIGN KEY (`menuItemId`) REFERENCES `MenuItem`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MenuItemAddon` ADD CONSTRAINT `MenuItemAddon_cafeAddonId_fkey` FOREIGN KEY (`cafeAddonId`) REFERENCES `CafeAddon`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `OrderItem` ADD CONSTRAINT `OrderItem_menuVariantId_fkey` FOREIGN KEY (`menuVariantId`) REFERENCES `MenuVariant`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `OrderItem` ADD CONSTRAINT `OrderItem_servedByUserId_fkey` FOREIGN KEY (`servedByUserId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `OrderItemAddon` ADD CONSTRAINT `OrderItemAddon_cafeAddonId_fkey` FOREIGN KEY (`cafeAddonId`) REFERENCES `CafeAddon`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

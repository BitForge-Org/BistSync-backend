-- AlterTable
ALTER TABLE `Cafe` ADD COLUMN `enableAutoRoundOff` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `loyaltyPointValueInr` DECIMAL(10, 2) NOT NULL DEFAULT 1,
    ADD COLUMN `loyaltyPointsPer100` INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE `Customer` ADD COLUMN `loyaltyPoints` INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `Payment` ADD COLUMN `discountAmount` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `discountReason` VARCHAR(191) NULL,
    ADD COLUMN `loyaltyDiscountAmount` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `loyaltyPointsEarned` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `loyaltyPointsRedeemed` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `refundReason` VARCHAR(191) NULL,
    ADD COLUMN `refundedAmount` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `refundedAt` DATETIME(3) NULL,
    ADD COLUMN `roundOffAmount` DECIMAL(10, 2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE `LoyaltyTransaction` (
    `id` VARCHAR(191) NOT NULL,
    `customerId` VARCHAR(191) NOT NULL,
    `sessionId` VARCHAR(191) NULL,
    `type` ENUM('EARNED', 'REDEEMED', 'ADJUSTMENT') NOT NULL,
    `points` INTEGER NOT NULL,
    `balanceAfter` INTEGER NOT NULL,
    `notes` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `LoyaltyTransaction_customerId_createdAt_idx`(`customerId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `LoyaltyTransaction` ADD CONSTRAINT `LoyaltyTransaction_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `Customer`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `LoyaltyTransaction` ADD CONSTRAINT `LoyaltyTransaction_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

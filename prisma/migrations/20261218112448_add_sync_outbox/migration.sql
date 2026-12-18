/*
  Warnings:

  - A unique constraint covering the columns `[hubApiKey]` on the table `Cafe` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE `Cafe` ADD COLUMN `hubApiKey` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `SyncOutbox` (
    `id` VARCHAR(191) NOT NULL,
    `cafeId` VARCHAR(191) NOT NULL,
    `entityType` VARCHAR(191) NOT NULL,
    `entityId` VARCHAR(191) NOT NULL,
    `action` VARCHAR(191) NOT NULL DEFAULT 'UPSERT',
    `payload` JSON NOT NULL,
    `idempotencyKey` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'PENDING',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `lastError` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `syncedAt` DATETIME(3) NULL,

    UNIQUE INDEX `SyncOutbox_idempotencyKey_key`(`idempotencyKey`),
    INDEX `SyncOutbox_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `SyncOutbox_cafeId_status_idx`(`cafeId`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `Cafe_hubApiKey_key` ON `Cafe`(`hubApiKey`);

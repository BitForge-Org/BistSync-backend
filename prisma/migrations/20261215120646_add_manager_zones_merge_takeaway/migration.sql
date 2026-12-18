-- DropForeignKey
ALTER TABLE `Session` DROP FOREIGN KEY `Session_tableId_fkey`;

-- AlterTable
ALTER TABLE `Session` ADD COLUMN `isTakeaway` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `takeawayCode` VARCHAR(191) NULL,
    MODIFY `tableId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `Table` ADD COLUMN `mergedIntoTableId` VARCHAR(191) NULL,
    ADD COLUMN `seatingCapacity` INTEGER NOT NULL DEFAULT 4,
    ADD COLUMN `zone` VARCHAR(191) NOT NULL DEFAULT 'Main Floor';

-- AlterTable
ALTER TABLE `User` MODIFY `role` ENUM('SUPER_ADMIN', 'OWNER', 'MANAGER', 'WAITER', 'KITCHEN') NOT NULL;

-- CreateIndex
CREATE INDEX `Table_mergedIntoTableId_idx` ON `Table`(`mergedIntoTableId`);

-- AddForeignKey
ALTER TABLE `Table` ADD CONSTRAINT `Table_mergedIntoTableId_fkey` FOREIGN KEY (`mergedIntoTableId`) REFERENCES `Table`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Session` ADD CONSTRAINT `Session_tableId_fkey` FOREIGN KEY (`tableId`) REFERENCES `Table`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

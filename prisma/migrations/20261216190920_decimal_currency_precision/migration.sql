-- AlterTable
ALTER TABLE `CafeAddon` MODIFY `price` DECIMAL(10, 2) NOT NULL;

-- AlterTable
ALTER TABLE `MenuItem` MODIFY `basePrice` DECIMAL(10, 2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `MenuVariant` MODIFY `price` DECIMAL(10, 2) NOT NULL;

-- AlterTable
ALTER TABLE `OrderItem` MODIFY `unitPrice` DECIMAL(10, 2) NOT NULL;

-- AlterTable
ALTER TABLE `OrderItemAddon` MODIFY `unitPrice` DECIMAL(10, 2) NOT NULL;

-- AlterTable
ALTER TABLE `Payment` MODIFY `foodTotal` DECIMAL(10, 2) NOT NULL,
    MODIFY `poolTotal` DECIMAL(10, 2) NOT NULL,
    MODIFY `taxAmount` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    MODIFY `grandTotal` DECIMAL(10, 2) NOT NULL;

-- AlterTable
ALTER TABLE `PoolLog` MODIFY `billedAmount` DECIMAL(10, 2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `WalletTransaction` MODIFY `amountPaid` DECIMAL(10, 2) NOT NULL DEFAULT 0;

-- Plan 62: time entries tagged with a special event. Additive: one table, three
-- nullable columns, their foreign keys and an index.
--
-- SpecialEvent: a name in an org, at no resort (R1); retiredAt hides it (R5).
-- specialEventId: on a clock-in (R2), the entry it opens, and the iPad set to it (R6).

-- AlterTable
ALTER TABLE `Device` ADD COLUMN `specialEventId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `TimeClockEvent` ADD COLUMN `specialEventId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `TimeClockShift` ADD COLUMN `specialEventId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `SpecialEvent` (
    `id` VARCHAR(191) NOT NULL,
    `orgId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `retiredAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `SpecialEvent_orgId_retiredAt_idx`(`orgId`, `retiredAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `TimeClockShift_orgId_specialEventId_idx` ON `TimeClockShift`(`orgId`, `specialEventId`);

-- AddForeignKey
ALTER TABLE `Device` ADD CONSTRAINT `Device_specialEventId_fkey` FOREIGN KEY (`specialEventId`) REFERENCES `SpecialEvent`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TimeClockEvent` ADD CONSTRAINT `TimeClockEvent_specialEventId_fkey` FOREIGN KEY (`specialEventId`) REFERENCES `SpecialEvent`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SpecialEvent` ADD CONSTRAINT `SpecialEvent_orgId_fkey` FOREIGN KEY (`orgId`) REFERENCES `Organization`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TimeClockShift` ADD CONSTRAINT `TimeClockShift_specialEventId_fkey` FOREIGN KEY (`specialEventId`) REFERENCES `SpecialEvent`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


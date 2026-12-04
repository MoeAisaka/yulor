-- AlterTable
ALTER TABLE `Account` ADD COLUMN `accessVersion` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `enabled` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `role` ENUM('admin', 'member') NOT NULL DEFAULT 'admin';

-- AlterTable
ALTER TABLE `FileAsset` ADD COLUMN `runtimeSessionId` VARCHAR(191) NULL;

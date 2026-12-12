-- CreateTable
CREATE TABLE `LmcDingtalkBinding` (
    `accountId` VARCHAR(191) NOT NULL,
    `corpId` VARCHAR(64) NOT NULL,
    `unionId` VARCHAR(128) NOT NULL,
    `userId` VARCHAR(128) NOT NULL,
    `boundById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastCheckedAt` DATETIME(3) NULL,
    `offboardedAt` DATETIME(3) NULL,

    UNIQUE INDEX `LmcDingtalkBinding_unionId_key`(`unionId`),
    UNIQUE INDEX `LmcDingtalkBinding_corpId_userId_key`(`corpId`, `userId`),
    PRIMARY KEY (`accountId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- CreateTable
CREATE TABLE `LmcDingtalkLoginState` (
    `stateHash` CHAR(64) NOT NULL,
    `nonceHash` CHAR(64) NOT NULL,
    `purpose` VARCHAR(16) NOT NULL,
    `accountId` VARCHAR(191) NULL,
    `loginHash` CHAR(64) NULL,
    `returnPath` VARCHAR(512) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `consumedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `LmcDingtalkLoginState_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`stateHash`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- AddForeignKey
ALTER TABLE `LmcDingtalkBinding` ADD CONSTRAINT `LmcDingtalkBinding_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


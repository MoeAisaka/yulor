-- CreateTable
CREATE TABLE `LmcOidcBinding` (
    `accountId` VARCHAR(191) NOT NULL,
    `issuer` VARCHAR(255) NOT NULL,
    `subject` VARCHAR(255) NOT NULL,
    `preferredUsername` VARCHAR(128) NULL,
    `displayName` VARCHAR(128) NULL,
    `boundById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastLoginAt` DATETIME(3) NULL,

    UNIQUE INDEX `LmcOidcBinding_issuer_subject_key`(`issuer`, `subject`),
    PRIMARY KEY (`accountId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- CreateTable
CREATE TABLE `LmcOidcLoginState` (
    `stateHash` CHAR(64) NOT NULL,
    `nonceHash` CHAR(64) NOT NULL,
    `oidcNonce` VARCHAR(128) NOT NULL,
    `codeVerifier` VARCHAR(128) NOT NULL,
    `purpose` VARCHAR(16) NOT NULL,
    `accountId` VARCHAR(191) NULL,
    `loginHash` CHAR(64) NULL,
    `returnPath` VARCHAR(512) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `consumedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `LmcOidcLoginState_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`stateHash`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- AddForeignKey
ALTER TABLE `LmcOidcBinding` ADD CONSTRAINT `LmcOidcBinding_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

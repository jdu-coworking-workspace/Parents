-- One-time password reset tokens (parents and students).
-- Each token can be used only once (used_at) and expires (expires_at).
-- Only a SHA-256 hash of the token id is stored, never the token itself.
-- Safe to run on existing MySQL 8+ databases.
-- New installs already have this table via database.sql.

CREATE TABLE IF NOT EXISTS `PasswordResetToken` (
    `id` bigint NOT NULL AUTO_INCREMENT,
    `token_hash` char(64) NOT NULL,
    `identifier` varchar(255) NOT NULL,
    `user_type` enum ('parent', 'student') NOT NULL,
    `expires_at` datetime NOT NULL,
    `used_at` datetime DEFAULT NULL,
    `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (`id`),
    UNIQUE KEY `uq_passwordresettoken_token_hash` (`token_hash`),
    KEY `idx_passwordresettoken_identifier` (`user_type`, `identifier`),
    KEY `idx_passwordresettoken_expires_at` (`expires_at`)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;
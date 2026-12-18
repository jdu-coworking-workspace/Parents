-- Google OAuth: one-time state/PKCE attempts and login codes.
-- Adds google_cognito_sub_id to Admin and Student. Existing rows stay NULL.
-- Run this file once, before deploying PR #872. Do not run all of database.sql.
-- Safe to re-run: tables and columns are created only when missing.

CREATE TABLE IF NOT EXISTS `OAuthAttempt` (
    `state` varchar(64) NOT NULL,
    `client_type` enum ('admin', 'student') NOT NULL,
    `code_verifier` varchar(128) NOT NULL,
    `nonce` varchar(64) NOT NULL,
    `frontend_base` varchar(255) DEFAULT NULL,
    `expires_at` datetime NOT NULL,
    PRIMARY KEY (`state`),
    KEY `idx_oauth_attempt_expires` (`expires_at`)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `OAuthLoginCode` (
    `code_hash` char(43) NOT NULL,
    `client_type` enum ('admin', 'student') NOT NULL,
    `payload` text NOT NULL,
    `expires_at` datetime NOT NULL,
    PRIMARY KEY (`code_hash`),
    KEY `idx_oauth_login_code_expires` (`expires_at`)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

SET @admin_google_sub_exists := (
    SELECT COUNT(*)
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'Admin'
      AND COLUMN_NAME = 'google_cognito_sub_id'
);

SET @admin_google_sub_sql := IF(
    @admin_google_sub_exists = 0,
    'ALTER TABLE `Admin` ADD COLUMN `google_cognito_sub_id` varchar(64) NULL, ADD UNIQUE KEY `uq_admin_google_sub` (`google_cognito_sub_id`)',
    'SELECT 1'
);

PREPARE admin_google_sub_stmt FROM @admin_google_sub_sql;
EXECUTE admin_google_sub_stmt;
DEALLOCATE PREPARE admin_google_sub_stmt;

SET @student_google_sub_exists := (
    SELECT COUNT(*)
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'Student'
      AND COLUMN_NAME = 'google_cognito_sub_id'
);

SET @student_google_sub_sql := IF(
    @student_google_sub_exists = 0,
    'ALTER TABLE `Student` ADD COLUMN `google_cognito_sub_id` varchar(64) NULL, ADD UNIQUE KEY `uq_student_google_sub` (`google_cognito_sub_id`)',
    'SELECT 1'
);

PREPARE student_google_sub_stmt FROM @student_google_sub_sql;
EXECUTE student_google_sub_stmt;
DEALLOCATE PREPARE student_google_sub_stmt;

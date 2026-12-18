-- Shared API rate-limit counters stored in the existing MySQL database.
-- Safe to apply to existing installations; fresh installs also include this table in database.sql.

CREATE TABLE IF NOT EXISTS `ApiRateLimitCounter` (
    `id` varchar(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    `total_hits` int unsigned NOT NULL,
    `reset_time_ms` bigint unsigned NOT NULL,
    PRIMARY KEY (`id`),
    KEY `idx_apiratelimitcounter_reset_time_ms` (`reset_time_ms`)
) ENGINE = InnoDB DEFAULT CHARSET = ascii COLLATE = ascii_bin;

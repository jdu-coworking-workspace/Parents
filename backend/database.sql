-- Database creation for JDU Parent Notification System
-- Complete database schema based on both code samples
SET
  FOREIGN_KEY_CHECKS = 0;

CREATE DATABASE `Parents`;

USE `Parents`;

-- Create School table
CREATE TABLE
  `School` (
    `id` int NOT NULL AUTO_INCREMENT,
    `name` varchar(255) NOT NULL,
    `contact_email` varchar(255) NOT NULL,
    `sms_high` boolean DEFAULT 0,
    `sms_medium` boolean DEFAULT 0,
    `sms_low` boolean DEFAULT 0,
    PRIMARY KEY (`id`),
    UNIQUE KEY `name` (`name`),
    UNIQUE KEY `contact_email` (`contact_email`)
  ) ENGINE = InnoDB AUTO_INCREMENT = 3 DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create Admin table
CREATE TABLE
  `Admin` (
    `id` int NOT NULL AUTO_INCREMENT,
    `cognito_sub_id` varchar(255) NOT NULL,
    `email` varchar(255) NOT NULL,
    `phone_number` varchar(255) NOT NULL,
    `given_name` varchar(255) NOT NULL,
    `family_name` varchar(255) NOT NULL,
    `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `last_login_at` datetime DEFAULT NULL,
    `permissions` json NOT NULL,
    `school_id` int NOT NULL,
    PRIMARY KEY (`id`),
    UNIQUE KEY `cognito_sub_id` (`cognito_sub_id`),
    UNIQUE KEY `email` (`email`),
    UNIQUE KEY `phone_number` (`phone_number`),
    KEY `idx_admin_school_id` (`school_id`),
    CONSTRAINT `Admin_ibfk_1` FOREIGN KEY (`school_id`) REFERENCES `School` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE = InnoDB AUTO_INCREMENT = 21 DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create Student table
CREATE TABLE
  `Student` (
    `id` int NOT NULL AUTO_INCREMENT,
    `cognito_sub_id` varchar(255) DEFAULT NULL,
    `email` varchar(255) NOT NULL,
    `phone_number` varchar(255) NOT NULL,
    `given_name` varchar(255) NOT NULL,
    `family_name` varchar(255) NOT NULL,
    `student_number` varchar(255) NOT NULL,
    `cohort` int DEFAULT NULL,
    `school_id` int NOT NULL,
    `arn` text,
    PRIMARY KEY (`id`),
    UNIQUE KEY `cognito_sub_id` (`cognito_sub_id`),
    UNIQUE KEY `email` (`email`),
    UNIQUE KEY `phone_number` (`phone_number`),
    KEY `idx_student_school_id` (`school_id`),
    CONSTRAINT `Student_ibfk_1` FOREIGN KEY (`school_id`) REFERENCES `School` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE = InnoDB AUTO_INCREMENT = 127 DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create Parent table
CREATE TABLE
  `Parent` (
    `id` int NOT NULL AUTO_INCREMENT,
    `cognito_sub_id` varchar(255) NOT NULL,
    `email` varchar(255) DEFAULT NULL,
    `phone_number` varchar(255) NOT NULL,
    `given_name` varchar(255) NOT NULL,
    `family_name` varchar(255) NOT NULL,
    `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `last_login_at` datetime DEFAULT NULL,
    `school_id` int NOT NULL,
    `arn` text,
    PRIMARY KEY (`id`),
    UNIQUE KEY `cognito_sub_id` (`cognito_sub_id`),
    UNIQUE KEY `email` (`email`),
    UNIQUE KEY `phone_number` (`phone_number`),
    KEY `idx_parent_school_id` (`school_id`),
    CONSTRAINT `Parent_ibfk_1` FOREIGN KEY (`school_id`) REFERENCES `School` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE = InnoDB AUTO_INCREMENT = 19 DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create ParentSession table (missing in the second schema)
CREATE TABLE
  `ParentSession` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `parent_id` INT NULL DEFAULT NULL,
    `chat_id` BIGINT NOT NULL,
    `language` VARCHAR(10) NULL DEFAULT NULL,
    `scene` VARCHAR(50) NULL DEFAULT NULL,
    `step` INT NULL DEFAULT NULL,
    `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (`id`),
    UNIQUE INDEX `ParentSession_pk` (`chat_id` ASC) VISIBLE
  ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create StudentParent table
CREATE TABLE
  `StudentParent` (
    `id` int NOT NULL AUTO_INCREMENT,
    `parent_id` int NOT NULL,
    `student_id` int NOT NULL,
    PRIMARY KEY (`id`),
    KEY `idx_studentparent_student_id` (`student_id`),
    KEY `idx_studentparent_parent_id` (`parent_id`),
    CONSTRAINT `StudentParent_ibfk_1` FOREIGN KEY (`student_id`) REFERENCES `Student` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `StudentParent_ibfk_2` FOREIGN KEY (`parent_id`) REFERENCES `Parent` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE = InnoDB AUTO_INCREMENT = 65 DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create StudentGroup table
CREATE TABLE
  `StudentGroup` (
    `id` int NOT NULL AUTO_INCREMENT,
    `name` varchar(255) NOT NULL,
    `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `school_id` int NOT NULL,
    `sub_group_id` int DEFAULT NULL,
    PRIMARY KEY (`id`),
    KEY `idx_studentgroup_school_id` (`school_id`),
    KEY `idx_studentgroup_sub_group_id` (`sub_group_id`),
    CONSTRAINT `StudentGroup_ibfk_1` FOREIGN KEY (`school_id`) REFERENCES `School` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `StudentGroup_subgroup_fk` FOREIGN KEY (`sub_group_id`) REFERENCES `StudentGroup` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,

    --  Unique constraint on name and school_id
    UNIQUE INDEX `StudentGroup_pk` (`name`, `school_id`) VISIBLE
  ) ENGINE = InnoDB AUTO_INCREMENT = 22 DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create GroupMember table
CREATE TABLE
  `GroupMember` (
    `id` int NOT NULL AUTO_INCREMENT,
    `student_id` int NOT NULL,
    `group_id` int NOT NULL,
    PRIMARY KEY (`id`),
    KEY `idx_groupmember_student_id` (`student_id`),
    KEY `idx_groupmember_group_id` (`group_id`),
    CONSTRAINT `GroupMember_ibfk_1` FOREIGN KEY (`student_id`) REFERENCES `Student` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `GroupMember_ibfk_2` FOREIGN KEY (`group_id`) REFERENCES `StudentGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE = InnoDB AUTO_INCREMENT = 63 DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create Post table
CREATE TABLE
  `Post` (
    `id` int NOT NULL AUTO_INCREMENT,
    `title` varchar(255) NOT NULL,
    `description` text NOT NULL,
    `priority` enum ('low', 'medium', 'high') NOT NULL DEFAULT 'low',
    `audience` enum ('parents', 'students') NOT NULL DEFAULT 'parents',
    `image` varchar(255) DEFAULT NULL,
    `admin_id` int NOT NULL,
    `sent_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `edited_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    `school_id` int NOT NULL,
    PRIMARY KEY (`id`),
    KEY `idx_post_school_id` (`school_id`),
    KEY `idx_post_admin_id` (`admin_id`),
    CONSTRAINT `Post_ibfk_1` FOREIGN KEY (`school_id`) REFERENCES `School` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `Post_ibfk_2` FOREIGN KEY (`admin_id`) REFERENCES `Admin` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE = InnoDB AUTO_INCREMENT = 104 DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create GroupPost table
CREATE TABLE
  `GroupPost` (
    `id` int NOT NULL AUTO_INCREMENT,
    `post_id` int NOT NULL,
    `group_id` int NOT NULL,
    PRIMARY KEY (`id`),
    KEY `idx_grouppost_post_id` (`post_id`),
    KEY `idx_grouppost_group_id` (`group_id`),
    CONSTRAINT `GroupPost_ibfk_1` FOREIGN KEY (`post_id`) REFERENCES `Post` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `GroupPost_ibfk_2` FOREIGN KEY (`group_id`) REFERENCES `StudentGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create PostStudent table
CREATE TABLE
  `PostStudent` (
    `id` int NOT NULL AUTO_INCREMENT,
    `post_id` int NOT NULL,
    `student_id` int NOT NULL,
    `group_id` int DEFAULT NULL,
    `viewed_at` datetime DEFAULT NULL,
    `push` tinyint (1) NOT NULL DEFAULT '0',
    PRIMARY KEY (`id`),
    KEY `idx_poststudent_post_id` (`post_id`),
    KEY `idx_poststudent_student_id` (`student_id`),
    KEY `idx_poststudent_group_id` (`group_id`),
    CONSTRAINT `PostStudent_ibfk_1` FOREIGN KEY (`post_id`) REFERENCES `Post` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `PostStudent_ibfk_2` FOREIGN KEY (`student_id`) REFERENCES `Student` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `PostStudent_ibfk_3` FOREIGN KEY (`group_id`) REFERENCES `StudentGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE = InnoDB AUTO_INCREMENT = 581 DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create PostParent table
CREATE TABLE
  `PostParent` (
    `id` int NOT NULL AUTO_INCREMENT,
    `post_student_id` int NOT NULL,
    `parent_id` int NOT NULL,
    `viewed_at` datetime DEFAULT NULL,
    `push` tinyint (1) NOT NULL DEFAULT '0',
    PRIMARY KEY (`id`),
    KEY `idx_postparent_post_student_id` (`post_student_id`),
    KEY `idx_postparent_parent_id` (`parent_id`),
    CONSTRAINT `PostParent_ibfk_1` FOREIGN KEY (`post_student_id`) REFERENCES `PostStudent` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `PostParent_ibfk_2` FOREIGN KEY (`parent_id`) REFERENCES `Parent` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE = InnoDB AUTO_INCREMENT = 803 DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create PostImage table
CREATE TABLE
  `PostImage` (
    `id` int NOT NULL AUTO_INCREMENT,
    `post_id` int NOT NULL,
    `image_url` varchar(255) NOT NULL,
    PRIMARY KEY (`id`),
    KEY `idx_postimage_post_id` (`post_id`),
    CONSTRAINT `PostImage_ibfk_1` FOREIGN KEY (`post_id`) REFERENCES `Post` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

  -- Poll (so'rovnoma) qo'llab-quvvatlashi. MySQL 8+.

CREATE TABLE `Poll` (
    `id` int NOT NULL AUTO_INCREMENT,
    `post_id` int NOT NULL,
    `question` varchar(500) NOT NULL,
    PRIMARY KEY (`id`),
    UNIQUE KEY `uq_poll_post_id` (`post_id`),
    CONSTRAINT `Poll_ibfk_1` FOREIGN KEY (`post_id`) REFERENCES `Post` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

CREATE TABLE `PollOption` (
    `id` int NOT NULL AUTO_INCREMENT,
    `poll_id` int NOT NULL,
    `option_text` varchar(255) NOT NULL,
    `position` int NOT NULL DEFAULT 0,
    PRIMARY KEY (`id`),
    KEY `idx_polloption_poll_id` (`poll_id`),
    CONSTRAINT `PollOption_ibfk_1` FOREIGN KEY (`poll_id`) REFERENCES `Poll` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

CREATE TABLE `PollVote` (
    `id` int NOT NULL AUTO_INCREMENT,
    `poll_id` int NOT NULL,
    `option_id` int NOT NULL,
    `voter_type` enum ('parent', 'student') NOT NULL,
    `voter_id` int NOT NULL,
    `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (`id`),
    UNIQUE KEY `uq_pollvote_voter` (`poll_id`, `voter_type`, `voter_id`),
    KEY `idx_pollvote_option_id` (`option_id`),
    CONSTRAINT `PollVote_ibfk_1` FOREIGN KEY (`poll_id`) REFERENCES `Poll` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `PollVote_ibfk_2` FOREIGN KEY (`option_id`) REFERENCES `PollOption` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create PostTemplate table
CREATE TABLE
  `PostTemplate` (
    `id` int NOT NULL AUTO_INCREMENT,
    `template_name` varchar(255) NOT NULL,
    `title` varchar(255) DEFAULT NULL,
    `description` text,
    `priority` enum ('low', 'medium', 'high') DEFAULT NULL,
    `school_id` int NOT NULL,
    PRIMARY KEY (`id`),
    KEY `idx_posttemplate_school_id` (`school_id`),
    CONSTRAINT `PostTemplate_ibfk_1` FOREIGN KEY (`school_id`) REFERENCES `School` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create Form table
CREATE TABLE
  `Form` (
    `id` int NOT NULL AUTO_INCREMENT,
    `student_id` int NOT NULL,
    `parent_id` int NOT NULL,
    `reason` enum ('other', 'absence', 'lateness', 'leaving early') NOT NULL DEFAULT 'other',
    `date` date NOT NULL,
    `additional_message` text,
    `sent_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `school_id` int NOT NULL,
    `status` enum ('accept', 'reject', 'wait') NOT NULL DEFAULT 'wait',
    PRIMARY KEY (`id`),
    KEY `idx_form_school_id` (`school_id`),
    KEY `idx_form_student_id` (`student_id`),
    KEY `idx_form_parent_id` (`parent_id`),
    CONSTRAINT `Form_ibfk_1` FOREIGN KEY (`school_id`) REFERENCES `School` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `Form_ibfk_2` FOREIGN KEY (`student_id`) REFERENCES `Student` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `Form_ibfk_3` FOREIGN KEY (`parent_id`) REFERENCES `Parent` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE = InnoDB AUTO_INCREMENT = 16 DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create Faq table
CREATE TABLE
  `Faq` (
    `id` int NOT NULL AUTO_INCREMENT,
    `question` varchar(500) NOT NULL,
    `answer` text NOT NULL,
    `audience` enum ('parents', 'students') NOT NULL,
    `sort_order` int NOT NULL DEFAULT '0',
    `school_id` int NOT NULL,
    `admin_id` int DEFAULT NULL,
    `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `edited_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (`id`),
    KEY `idx_faq_school_audience_order` (`school_id`, `audience`, `sort_order`),
    KEY `idx_faq_admin_id` (`admin_id`),
    CONSTRAINT `Faq_ibfk_1` FOREIGN KEY (`school_id`) REFERENCES `School` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `Faq_ibfk_2` FOREIGN KEY (`admin_id`) REFERENCES `Admin` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
  ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Create PasswordResetToken table (one-time password reset tokens)
CREATE TABLE
  `PasswordResetToken` (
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

-- Shared API rate-limit counters (keys contain a scope and a hashed client IP)
CREATE TABLE
  `ApiRateLimitCounter` (
    `id` varchar(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    `total_hits` int unsigned NOT NULL,
    `reset_time_ms` bigint unsigned NOT NULL,
    PRIMARY KEY (`id`),
    KEY `idx_apiratelimitcounter_reset_time_ms` (`reset_time_ms`)
  ) ENGINE = InnoDB DEFAULT CHARSET = ascii COLLATE = ascii_bin;

-- Insert sample data
INSERT INTO
  `School` (`id`, `name`, `contact_email`)
VALUES
  (1, 'New School', 'contact@newschool.com');

INSERT INTO
  `Admin` (
    `cognito_sub_id`,
    `email`,
    `phone_number`,
    `given_name`,
    `family_name`,
    `school_id`,
    `permissions`
  )
VALUES
  (
    '1',
    'admin@gmail.com',
    '111111111',
    'Admin',
    'Staff',
    1,
    JSON_OBJECT ()
  );

INSERT INTO
  `Student` (
    `id`,
    `email`,
    `phone_number`,
    `given_name`,
    `family_name`,
    `student_number`,
    `school_id`
  )
VALUES
  (
    1,
    'student@gmail.com',
    '1234567890',
    'Student',
    'John',
    '1',
    1
  );

INSERT INTO
  `Parent` (
    `id`,
    `cognito_sub_id`,
    `email`,
    `phone_number`,
    `given_name`,
    `family_name`,
    `school_id`
  )
VALUES
  (
    1,
    '1',
    'parent@gmail.com',
    '222222222',
    'Parent',
    'Smith',
    1
  );

INSERT INTO
  `StudentParent` (`parent_id`, `student_id`)
VALUES
  (1, 1);

INSERT INTO
  `Faq` (`question`, `answer`, `audience`, `sort_order`, `school_id`)
VALUES
  (
    'Ilovaga qanday kiraman?',
    'Telefon raqamingiz va parolingiz bilan kiring. Parolni unutsangiz, kirish sahifasidagi parolni tiklash tugmasidan foydalaning.',
    'parents',
    1,
    1
  ),
  (
    'Farzandim haqidagi xabarni qayerdan ko''raman?',
    'Bosh sahifada farzandingizni tanlang. Maktab yuborgan xabarlar shu ro''yxatda chiqadi.',
    'parents',
    2,
    1
  ),
  (
    'Hisobga qanday kiraman?',
    'Maktab bergan email va parol bilan kiring. Google orqali ham kirish mumkin.',
    'students',
    1,
    1
  ),
  (
    'Xabarlarni qanday o''qiyman?',
    'Bosh sahifadagi xabar kartasini bosing. Muhim xabarlar rangli belgi bilan chiqadi.',
    'students',
    2,
    1
  );

CREATE TABLE OAuthAttempt (
  state VARCHAR(64) NOT NULL PRIMARY KEY,
  client_type ENUM('admin','student') NOT NULL,
  code_verifier VARCHAR(128) NOT NULL,
  nonce VARCHAR(64) NOT NULL,
  frontend_base VARCHAR(255) NULL,
  expires_at DATETIME NOT NULL,
  INDEX idx_oauth_attempt_expires (expires_at)
);

CREATE TABLE OAuthLoginCode (
  code_hash CHAR(43) NOT NULL PRIMARY KEY,
  client_type ENUM('admin','student') NOT NULL,
  payload TEXT NOT NULL,
  expires_at DATETIME NOT NULL,
  INDEX idx_oauth_login_code_expires (expires_at)
);

ALTER TABLE Admin
  ADD COLUMN google_cognito_sub_id VARCHAR(64) NULL,
  ADD UNIQUE KEY uq_admin_google_sub (google_cognito_sub_id);

ALTER TABLE Student
  ADD COLUMN google_cognito_sub_id VARCHAR(64) NULL,
  ADD UNIQUE KEY uq_student_google_sub (google_cognito_sub_id);

-- Enable foreign key checks again
SET
  FOREIGN_KEY_CHECKS = 1;
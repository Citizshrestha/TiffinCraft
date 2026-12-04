-- Additive migration. Existing accounts receive no reminders until they opt in.
CREATE TABLE IF NOT EXISTS cook_workspace_preferences (
    cook_id INT PRIMARY KEY,
    reminders_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    reminder_hour TINYINT UNSIGNED NOT NULL DEFAULT 18,
    language VARCHAR(2) NOT NULL DEFAULT 'en',
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One durable reminder claim per cook and Nepal calendar date.
CREATE TABLE IF NOT EXISTS cook_workspace_reminders (
    cook_id INT NOT NULL,
    reminder_date DATE NOT NULL,
    notification_id INT NOT NULL,
    PRIMARY KEY (cook_id, reminder_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

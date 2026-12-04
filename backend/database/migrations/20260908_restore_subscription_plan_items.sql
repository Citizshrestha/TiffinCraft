-- Migration: Preserve subscription-plan membership when a meal is removed and re-added
-- Date: 2026-09-08
-- Existing plan-item rows are soft-disabled instead of deleted so their original
-- quantity and plan membership can be restored when the cook re-enables the meal.

SET @column_exists = (
    SELECT COUNT(*)
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'subscription_plan_items'
      AND COLUMN_NAME = 'is_active'
);

SET @sql = IF(@column_exists = 0,
    'ALTER TABLE subscription_plan_items ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT TRUE COMMENT ''False while the cook temporarily removes this meal from subscription availability'' AFTER quantity',
    'SELECT ''subscription_plan_items.is_active already exists'' AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @index_exists = (
    SELECT COUNT(*)
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'subscription_plan_items'
      AND INDEX_NAME = 'idx_item_plan_active'
);

SET @sql_index = IF(@index_exists = 0,
    'ALTER TABLE subscription_plan_items ADD INDEX idx_item_plan_active (plan_id, is_active)',
    'SELECT ''idx_item_plan_active already exists'' AS message'
);
PREPARE stmt_index FROM @sql_index;
EXECUTE stmt_index;
DEALLOCATE PREPARE stmt_index;

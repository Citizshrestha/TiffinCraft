-- Multi-category discovery for meals.
-- `meals.category` is intentionally retained for legacy clients while the app
-- moves to the normalized many-to-many tables below.

CREATE TABLE IF NOT EXISTS meal_categories (
    id INT PRIMARY KEY AUTO_INCREMENT,
    slug VARCHAR(50) NOT NULL,
    name VARCHAR(80) NOT NULL,
    emoji VARCHAR(16),
    sort_order INT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_meal_category_slug (slug),
    INDEX idx_meal_category_active_order (is_active, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS meal_category_map (
    meal_id INT NOT NULL,
    category_id INT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (meal_id, category_id),
    INDEX idx_meal_category_category (category_id, meal_id),
    CONSTRAINT fk_meal_category_map_meal
        FOREIGN KEY (meal_id) REFERENCES meals(id) ON DELETE CASCADE,
    CONSTRAINT fk_meal_category_map_category
        FOREIGN KEY (category_id) REFERENCES meal_categories(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO meal_categories (slug, name, emoji, sort_order, is_active) VALUES
    ('nepali',    'Nepali',    '🍛', 10, TRUE),
    ('fast_food', 'Fast Food', '🍕', 20, TRUE),
    ('healthy',   'Healthy',   '🥗', 30, TRUE),
    ('snacks',    'Snacks',    '🥟', 40, TRUE),
    ('lunch',     'Lunch',     '🥘', 50, TRUE),
    ('desserts',  'Desserts',  '🍰', 60, TRUE),
    ('breakfast', 'Breakfast', '🍳', 70, TRUE),
    ('dinner',    'Dinner',    '🍽️', 80, TRUE),
    ('beverages', 'Beverages', '🥤', 90, TRUE)
ON DUPLICATE KEY UPDATE
    name = VALUES(name), emoji = VALUES(emoji),
    sort_order = VALUES(sort_order), is_active = VALUES(is_active);

-- Conservative legacy backfill. These rules only use explicit existing
-- category/cuisine values; subjective labels such as Healthy are not guessed.
INSERT IGNORE INTO meal_category_map (meal_id, category_id)
SELECT m.id, mc.id
FROM meals m
JOIN meal_categories mc
  ON (mc.slug = 'nepali' AND (LOWER(COALESCE(m.cuisine_type, '')) LIKE '%nepal%'
                             OR LOWER(COALESCE(m.category, '')) LIKE '%nepal%'))
  OR (mc.slug = 'fast_food' AND LOWER(COALESCE(m.category, '')) IN ('fast food', 'fast_food'))
  OR (mc.slug = 'healthy' AND LOWER(COALESCE(m.category, '')) = 'healthy')
  OR (mc.slug = 'snacks' AND LOWER(COALESCE(m.category, '')) LIKE '%snack%')
  OR (mc.slug = 'lunch' AND LOWER(COALESCE(m.category, '')) LIKE '%lunch%')
  OR (mc.slug = 'desserts' AND LOWER(COALESCE(m.category, '')) LIKE '%dessert%')
  OR (mc.slug = 'breakfast' AND LOWER(COALESCE(m.category, '')) LIKE '%breakfast%')
  OR (mc.slug = 'dinner' AND LOWER(COALESCE(m.category, '')) LIKE '%dinner%')
  OR (mc.slug = 'beverages' AND LOWER(COALESCE(m.category, '')) LIKE '%beverage%');

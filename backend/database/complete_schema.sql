-- TiffinCraft Complete Database Schema
-- Production-ready schema with all required tables and fields
-- Run this to create all tables with complete structure

CREATE DATABASE IF NOT EXISTS tiffincraft;
USE tiffincraft;

-- ============================================================================
-- Users table
-- ============================================================================
CREATE TABLE IF NOT EXISTS users (
    id INT PRIMARY KEY AUTO_INCREMENT,
    full_name VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    phone VARCHAR(20) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role ENUM('customer', 'cook', 'admin') NOT NULL DEFAULT 'customer',
    is_active BOOLEAN DEFAULT TRUE,
    profile_image VARCHAR(500),
    address TEXT,
    latitude DECIMAL(10, 8),
    longitude DECIMAL(11, 8),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_email (email),
    INDEX idx_phone (phone),
    INDEX idx_role (role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- Cook profiles table (additional info for cooks)
-- ============================================================================
CREATE TABLE IF NOT EXISTS cook_profiles (
    id INT PRIMARY KEY AUTO_INCREMENT,
    user_id INT UNIQUE NOT NULL,
    kitchen_name VARCHAR(255),
    food_type VARCHAR(255),
    description TEXT,
    capacity_per_day INT DEFAULT 0,
    bio TEXT,
    specialties TEXT,
    rating DECIMAL(3,2) DEFAULT 0.00,
    total_orders INT DEFAULT 0,
    is_verified BOOLEAN DEFAULT FALSE,
    is_approved BOOLEAN DEFAULT FALSE,
    is_holiday_mode BOOLEAN DEFAULT FALSE,
    operating_hours JSON COMMENT 'Store as {"monday":{"open":"09:00","close":"21:00","isOpen":true}, ...}',
    bank_details JSON COMMENT 'Store as {"accountHolder":"","accountNumber":"","ifsc":"","bankName":""}',
    certifications JSON COMMENT 'Store as [{"type":"food_license","url":"https://...","uploadedAt":"2024-01-01"}]',
    delivery_radius INT DEFAULT 5 COMMENT 'Delivery radius in kilometers',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_approved (is_approved),
    INDEX idx_verified (is_verified),
    INDEX idx_holiday_mode (is_holiday_mode),
    INDEX idx_rating (rating)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- Meals table
-- ============================================================================
CREATE TABLE IF NOT EXISTS meals (
    id INT PRIMARY KEY AUTO_INCREMENT,
    cook_id INT NOT NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    price DECIMAL(10,2) NOT NULL,
    category VARCHAR(100),
    cuisine_type VARCHAR(100),
    is_available BOOLEAN DEFAULT TRUE,
    in_subscription BOOLEAN DEFAULT FALSE COMMENT 'True if meal can be added to subscription plans',
    preparation_time INT COMMENT 'in minutes',
    spice_level ENUM('mild', 'medium', 'hot', 'very_hot') DEFAULT 'medium',
    is_vegetarian BOOLEAN DEFAULT FALSE,
    is_vegan BOOLEAN DEFAULT FALSE,
    allergens TEXT COMMENT 'comma-separated list',
    image_url VARCHAR(500),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (cook_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_cook_id (cook_id),
    INDEX idx_category (category),
    INDEX idx_available (is_available),
    INDEX idx_cuisine (cuisine_type),
    INDEX idx_in_subscription (in_subscription)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS meal_categories (
    id INT PRIMARY KEY AUTO_INCREMENT,
    slug VARCHAR(50) NOT NULL UNIQUE,
    name VARCHAR(80) NOT NULL,
    emoji VARCHAR(16),
    sort_order INT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_meal_category_active_order (is_active, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS meal_category_map (
    meal_id INT NOT NULL,
    category_id INT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (meal_id, category_id),
    FOREIGN KEY (meal_id) REFERENCES meals(id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES meal_categories(id) ON DELETE CASCADE,
    INDEX idx_meal_category_category (category_id, meal_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO meal_categories (slug, name, emoji, sort_order, is_active) VALUES
    ('nepali', 'Nepali', '🍛', 10, TRUE),
    ('fast_food', 'Fast Food', '🍕', 20, TRUE),
    ('healthy', 'Healthy', '🥗', 30, TRUE),
    ('snacks', 'Snacks', '🥟', 40, TRUE),
    ('lunch', 'Lunch', '🥘', 50, TRUE),
    ('desserts', 'Desserts', '🍰', 60, TRUE),
    ('breakfast', 'Breakfast', '🍳', 70, TRUE),
    ('dinner', 'Dinner', '🍽️', 80, TRUE),
    ('beverages', 'Beverages', '🥤', 90, TRUE)
ON DUPLICATE KEY UPDATE
    name = VALUES(name), emoji = VALUES(emoji),
    sort_order = VALUES(sort_order), is_active = VALUES(is_active);

-- ============================================================================
-- Orders table
-- ============================================================================
CREATE TABLE IF NOT EXISTS orders (
    id INT PRIMARY KEY AUTO_INCREMENT,
    customer_id INT NOT NULL,
    cook_id INT NOT NULL,
    total_amount DECIMAL(10,2) NOT NULL,
    status ENUM('pending', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled', 'completed') DEFAULT 'pending',
    delivery_address TEXT,
    delivery_latitude DECIMAL(10, 8),
    delivery_longitude DECIMAL(11, 8),
    special_instructions TEXT,
    payment_method ENUM('cod', 'online') DEFAULT 'cod',
    payment_status ENUM('pending', 'paid', 'verified', 'refunded') DEFAULT 'pending',
    payment_screenshot_url VARCHAR(500) COMMENT 'Customer uploads payment screenshot for online payment',
    payment_verified_at TIMESTAMP NULL COMMENT 'When cook verified the payment',
    payment_rejection_reason VARCHAR(500) NULL COMMENT 'Why the cook rejected the proof; shown to the customer so they can resubmit',
    payment_rejected_at TIMESTAMP NULL COMMENT 'When cook rejected the payment screenshot',
    payment_proof_attempts INT NOT NULL DEFAULT 0 COMMENT 'How many proofs have been submitted; a rising count is a dispute signal',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (cook_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_customer (customer_id),
    INDEX idx_cook (cook_id),
    INDEX idx_status (status),
    INDEX idx_payment_status (payment_status),
    INDEX idx_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- Order items table
-- ============================================================================
CREATE TABLE IF NOT EXISTS order_items (
    id INT PRIMARY KEY AUTO_INCREMENT,
    order_id INT NOT NULL,
    meal_id INT NOT NULL,
    quantity INT NOT NULL DEFAULT 1,
    price_at_time DECIMAL(10,2) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
    FOREIGN KEY (meal_id) REFERENCES meals(id) ON DELETE CASCADE,
    INDEX idx_order (order_id),
    INDEX idx_meal (meal_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- Reviews table
-- ============================================================================
CREATE TABLE IF NOT EXISTS reviews (
    id INT PRIMARY KEY AUTO_INCREMENT,
    order_id INT NOT NULL,
    customer_id INT NOT NULL,
    cook_id INT NOT NULL,
    meal_id INT,
    rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment TEXT,
    cook_reply TEXT,
    cook_reply_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
    FOREIGN KEY (customer_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (cook_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (meal_id) REFERENCES meals(id) ON DELETE SET NULL,
    INDEX idx_cook (cook_id),
    INDEX idx_customer (customer_id),
    INDEX idx_rating (rating),
    INDEX idx_order (order_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A cook can acknowledge a review once. Keeping this separate preserves the
-- review record and prevents repeat taps from inflating the count.
CREATE TABLE IF NOT EXISTS review_likes (
    review_id INT NOT NULL,
    cook_id INT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (review_id, cook_id),
    FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE,
    FOREIGN KEY (cook_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- Notifications table
-- ============================================================================
CREATE TABLE IF NOT EXISTS notifications (
    id INT PRIMARY KEY AUTO_INCREMENT,
    user_id INT NOT NULL,
    title VARCHAR(200) NOT NULL,
    message TEXT,
    type VARCHAR(50) COMMENT 'new_order, order_status, review, system',
    reference_id INT COMMENT 'ID of related entity (order_id, review_id, etc)',
    reference_type VARCHAR(50) COMMENT 'order, review, meal, etc',
    is_read BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_user_id (user_id),
    INDEX idx_is_read (is_read),
    INDEX idx_type (type),
    INDEX idx_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- Cart items table
-- ============================================================================
CREATE TABLE IF NOT EXISTS cart_items (
    id INT PRIMARY KEY AUTO_INCREMENT,
    customer_id INT NOT NULL,
    meal_id INT NOT NULL,
    cook_id INT NOT NULL,
    quantity INT NOT NULL DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (meal_id) REFERENCES meals(id) ON DELETE CASCADE,
    FOREIGN KEY (cook_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE KEY unique_customer_meal (customer_id, meal_id),
    INDEX idx_customer (customer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- Favorites table
-- ============================================================================
CREATE TABLE IF NOT EXISTS favorites (
    id INT PRIMARY KEY AUTO_INCREMENT,
    customer_id INT NOT NULL,
    cook_id INT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (cook_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE KEY unique_customer_cook (customer_id, cook_id),
    INDEX idx_customer (customer_id),
    INDEX idx_cook (cook_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- Show all tables
-- ============================================================================
SHOW TABLES;

SELECT 'Database schema created successfully! All tables are ready for production.' AS Status;

-- ============================================================================
-- Optional: Sample data for testing (comment out for production)
-- ============================================================================
-- INSERT INTO users (full_name, email, phone, password_hash, role) VALUES
-- ('Test Cook', 'cook@test.com', '1234567890', '$2a$10$...', 'cook'),
-- ('Test Customer', 'customer@test.com', '9876543210', '$2a$10$...', 'customer');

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

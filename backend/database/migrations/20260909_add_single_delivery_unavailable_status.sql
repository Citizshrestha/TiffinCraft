-- Distinguish a cook cancelling one subscriber's delivery from closing the
-- kitchen for every subscriber on a date. Append the ENUM member to preserve
-- the stored ordinal values of every existing status.
ALTER TABLE subscription_daily_log
    MODIFY COLUMN status
        ENUM(
            'scheduled',
            'customer_skipped',
            'cook_unavailable',
            'delivered',
            'missed',
            'sent',
            'cook_delivery_unavailable'
        ) NOT NULL DEFAULT 'scheduled';

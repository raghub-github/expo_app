-- Restores store-wide unique item names. Fails if the same live name
-- already exists under more than one category.

SET lock_timeout = '15s';

CREATE UNIQUE INDEX IF NOT EXISTS merchant_menu_items_store_item_name_ci_uniq
ON merchant_menu_items (
  store_id,
  LOWER(TRIM(item_name))
)
WHERE (is_deleted IS NULL OR is_deleted = FALSE)
  AND item_name IS NOT NULL;

DROP INDEX IF EXISTS merchant_menu_items_store_category_item_name_ci_uniq;

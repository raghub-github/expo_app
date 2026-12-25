-- Test-local fixture for the MOCK-BASED e2e and load tests only (never production).
-- The frozen pg-ci baseline (backend/test-support/pg-ci/schema.sql) has no
-- merchant_store_availability, merchant_store_settings, rider_current_locations or
-- the menu item option tables. Below: the two CREATE TABLE blocks of
-- backend/drizzle/0011_merchant_domain_operations.sql, the table block of
-- 0352_rider_current_locations_dispatch_optimization.sql and the customization,
-- addon and variant blocks of 0010_merchant_domain_complete.sql, copied verbatim
-- (0011 as a whole needs the activity_type enum for other tables; 0352 as a whole
-- needs rider_location_events; 0010 creates most of the merchant domain, which
-- the baseline already holds). The columns added since then come
-- from the real migrations in fixture-migrations.txt, applied after this file.


-- Store Real-Time Availability
CREATE TABLE IF NOT EXISTS merchant_store_availability (
  id BIGSERIAL PRIMARY KEY,
  store_id BIGINT NOT NULL REFERENCES merchant_stores(id) ON DELETE CASCADE,
  
  -- Availability Status
  is_available BOOLEAN DEFAULT TRUE,
  is_accepting_orders BOOLEAN DEFAULT TRUE,
  unavailable_reason TEXT,
  
  -- Auto-Unavailable
  auto_unavailable_at TIMESTAMP WITH TIME ZONE,
  auto_available_at TIMESTAMP WITH TIME ZONE,
  
  -- Current Load
  current_pending_orders INTEGER DEFAULT 0,
  max_concurrent_orders INTEGER DEFAULT 20,
  
  -- Updated By
  updated_by TEXT, -- 'MERCHANT', 'SYSTEM', 'ADMIN'
  updated_by_id INTEGER,
  
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  
  UNIQUE(store_id)
);

CREATE INDEX IF NOT EXISTS merchant_store_availability_store_id_idx ON merchant_store_availability(store_id);

-- Store Settings
CREATE TABLE IF NOT EXISTS merchant_store_settings (
  id BIGSERIAL PRIMARY KEY,
  store_id BIGINT NOT NULL REFERENCES merchant_stores(id) ON DELETE CASCADE,
  
  -- Notification Settings
  order_notification_enabled BOOLEAN DEFAULT TRUE,
  order_notification_sound BOOLEAN DEFAULT TRUE,
  
  -- Auto-Accept Settings
  auto_accept_orders BOOLEAN DEFAULT FALSE,
  auto_accept_time_seconds INTEGER DEFAULT 30,
  
  -- Delivery Settings
  self_delivery BOOLEAN DEFAULT FALSE,
  platform_delivery BOOLEAN DEFAULT TRUE,
  delivery_charge_type TEXT DEFAULT 'PLATFORM', -- 'PLATFORM', 'MERCHANT', 'CUSTOMER'
  delivery_charge_amount NUMERIC(10, 2),
  
  -- Order Management
  max_concurrent_orders INTEGER DEFAULT 20,
  max_preparation_time_minutes INTEGER DEFAULT 60,
  
  -- Payment Settings
  cash_handling_enabled BOOLEAN DEFAULT TRUE,
  online_payment_enabled BOOLEAN DEFAULT TRUE,
  
  -- Metadata
  settings_metadata JSONB DEFAULT '{}',
  
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  
  UNIQUE(store_id)
);

CREATE INDEX IF NOT EXISTS merchant_store_settings_store_id_idx ON merchant_store_settings(store_id);

-- From 0352_rider_current_locations_dispatch_optimization.sql (lines 12-32), verbatim.
CREATE TABLE IF NOT EXISTS public.rider_current_locations (
  user_id TEXT PRIMARY KEY,
  rider_id INTEGER NOT NULL UNIQUE REFERENCES public.riders(id) ON DELETE CASCADE,
  device_id TEXT,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  accuracy_m DOUBLE PRECISION,
  speed_mps DOUBLE PRECISION,
  heading_deg DOUBLE PRECISION,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rider_current_locations_rider_id_idx
  ON public.rider_current_locations (rider_id);

CREATE INDEX IF NOT EXISTS rider_current_locations_updated_at_idx
  ON public.rider_current_locations (updated_at DESC);

CREATE INDEX IF NOT EXISTS rider_current_locations_last_seen_at_idx
  ON public.rider_current_locations (last_seen_at DESC);

-- From 0010_merchant_domain_complete.sql (lines 499-582), verbatim.
-- Menu Item Customizations
CREATE TABLE IF NOT EXISTS merchant_menu_item_customizations (
  id BIGSERIAL PRIMARY KEY,
  customization_id TEXT NOT NULL UNIQUE,
  menu_item_id BIGINT NOT NULL REFERENCES merchant_menu_items(id) ON DELETE CASCADE,
  
  -- Customization Details
  customization_title TEXT NOT NULL,
  customization_type TEXT, -- 'SIZE', 'ADDON', 'VARIANT', 'OPTION'
  
  -- Rules
  is_required BOOLEAN DEFAULT FALSE,
  min_selection INTEGER DEFAULT 0,
  max_selection INTEGER DEFAULT 1,
  
  -- Ordering
  display_order INTEGER DEFAULT 0,
  
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS merchant_menu_item_customizations_menu_item_id_idx ON merchant_menu_item_customizations(menu_item_id);
CREATE INDEX IF NOT EXISTS merchant_menu_item_customizations_customization_id_idx ON merchant_menu_item_customizations(customization_id);

-- Menu Item Addons
CREATE TABLE IF NOT EXISTS merchant_menu_item_addons (
  id BIGSERIAL PRIMARY KEY,
  addon_id TEXT NOT NULL UNIQUE,
  customization_id BIGINT NOT NULL REFERENCES merchant_menu_item_customizations(id) ON DELETE CASCADE,
  
  -- Addon Details
  addon_name TEXT NOT NULL,
  addon_price NUMERIC(10, 2) DEFAULT 0,
  addon_image_url TEXT,
  
  -- Stock
  in_stock BOOLEAN DEFAULT TRUE,
  
  -- Ordering
  display_order INTEGER DEFAULT 0,
  
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS merchant_menu_item_addons_customization_id_idx ON merchant_menu_item_addons(customization_id);
CREATE INDEX IF NOT EXISTS merchant_menu_item_addons_addon_id_idx ON merchant_menu_item_addons(addon_id);

-- Menu Item Variants (Size, Color, etc.)
CREATE TABLE IF NOT EXISTS merchant_menu_item_variants (
  id BIGSERIAL PRIMARY KEY,
  variant_id TEXT NOT NULL UNIQUE,
  menu_item_id BIGINT NOT NULL REFERENCES merchant_menu_items(id) ON DELETE CASCADE,
  
  -- Variant Details
  variant_name TEXT NOT NULL,
  variant_type TEXT, -- 'SIZE', 'COLOR', 'WEIGHT', 'VOLUME'
  
  -- Pricing
  variant_price NUMERIC(10, 2) NOT NULL,
  price_difference NUMERIC(10, 2) DEFAULT 0, -- Difference from base price
  
  -- Stock
  in_stock BOOLEAN DEFAULT TRUE,
  available_quantity INTEGER,
  
  -- SKU
  sku TEXT,
  barcode TEXT,
  
  -- Ordering
  display_order INTEGER DEFAULT 0,
  
  -- Status
  is_default BOOLEAN DEFAULT FALSE,
  
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS merchant_menu_item_variants_menu_item_id_idx ON merchant_menu_item_variants(menu_item_id);
CREATE INDEX IF NOT EXISTS merchant_menu_item_variants_variant_id_idx ON merchant_menu_item_variants(variant_id);
CREATE INDEX IF NOT EXISTS merchant_menu_item_variants_is_default_idx ON merchant_menu_item_variants(is_default) WHERE is_default = TRUE;

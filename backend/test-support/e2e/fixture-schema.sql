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
-- At the end: system_config and two enum types the delivery fee fallback needs,
-- order_id_seq, and order_refunds (customer cancel, then refund), each copied
-- verbatim with its source named. Tables that backend/src/db/schema.ts
-- declares are not written here: stack.sh creates the missing ones from the
-- Drizzle model (schema-ts-gap-fill.mjs).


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


-- From 0004_production_enhancements.sql (lines 113-126), verbatim: system_config
-- (0004 as a whole creates and alters many tables the baseline holds). Its default
-- rows are not copied; the delivery fallback keys come from 0305 (fixture-migrations.txt).
CREATE TABLE IF NOT EXISTS system_config (
  id BIGSERIAL PRIMARY KEY,
  config_key TEXT NOT NULL UNIQUE, -- e.g., 'min_withdrawal_amount', 'max_order_distance_km'
  config_value JSONB NOT NULL, -- Can be string, number, boolean, or complex object
  value_type TEXT NOT NULL, -- 'string', 'number', 'boolean', 'json'
  description TEXT,
  category TEXT, -- 'payment', 'order', 'rider', 'system', etc.
  updated_by INTEGER, -- Admin user ID
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS system_config_category_idx ON system_config(category);
CREATE INDEX IF NOT EXISTS system_config_updated_at_idx ON system_config(updated_at);

-- From dashboard/drizzle/0198_delivery_rate_slabs.sql (lines 4-10), verbatim:
-- delivery_actor_type (0198 as a whole needs the geo pricing hierarchy).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'delivery_actor_type') THEN
    CREATE TYPE delivery_actor_type AS ENUM ('customer', 'rider');
  END IF;
END
$$;

-- From 0332_rider_payout_slab_engine.sql (lines 4-15), verbatim: ride_vehicle_pricing_type
-- (0332 as a whole creates the rider payout slab engine).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ride_vehicle_pricing_type') THEN
    CREATE TYPE ride_vehicle_pricing_type AS ENUM (
      '2_wheeler',
      '3_wheeler',
      '4_wheeler_non_ac',
      '4_wheeler_ac'
    );
  END IF;
END
$$;

-- From 0094_orders_core_main_order_id_and_drop_core_orders.sql (line 9), verbatim:
-- order_id_seq, the canonical order id sequence finalisation draws from (GM10000001…).
-- The baseline holds table-owned sequences only; 0094 as a whole rewrites orders_core.
CREATE SEQUENCE IF NOT EXISTS public.order_id_seq START WITH 10000001;

-- From 0008_unified_order_schema.sql (lines 87-98 and 515-570), verbatim: the refund_type
-- enum and the order_refunds table with its indexes. The customer cancel (order-cancel
-- routes) queues the refund through lib/auto-refund-on-cancellation.ts, which writes this
-- table before it calls the gateway. 0008 as a whole creates the legacy order domain the
-- baseline already holds. The columns added since come from 0422, 0483, 0485, 0523 (in
-- fixture-migrations.txt) and 0484 (fixture-migrations-after-gap-fill.txt: it also
-- indexes orders_core_payments, which the schema.ts gap fill creates).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'refund_type') THEN
    CREATE TYPE refund_type AS ENUM (
      'full',
      'partial',
      'item',
      'delivery_fee',
      'tip',
      'penalty'
    );
  END IF;
END $$;

-- ============================================================================
-- ORDER REFUNDS (Partial & Full)
-- ============================================================================

CREATE TABLE IF NOT EXISTS order_refunds (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  order_payment_id BIGINT REFERENCES order_payments(id),
  
  refund_type refund_type NOT NULL,
  refund_reason TEXT NOT NULL,
  refund_description TEXT,
  
  -- Refund IDs
  redemption_id TEXT,
  refund_id TEXT UNIQUE,
  pg_transaction_id TEXT,
  pg_refund_id TEXT,
  
  -- Refund Details
  product_type TEXT, -- 'order', 'item', 'delivery_fee', 'tip', 'penalty'
  refund_amount NUMERIC(12, 2) NOT NULL,
  refund_fee NUMERIC(10, 2) DEFAULT 0,
  net_refund_amount NUMERIC(12, 2),
  
  -- Coupon Issuance
  issued_coupon_code TEXT,
  issued_coupon_value NUMERIC(10, 2),
  issued_coupon_expiry TIMESTAMP WITH TIME ZONE,
  
  -- Merchant Debit
  mx_debit_amount NUMERIC(12, 2) DEFAULT 0, -- Amount debited from merchant
  mx_debit_reason TEXT,
  
  -- Refund Status
  refund_status TEXT DEFAULT 'pending', -- 'pending', 'processing', 'completed', 'failed'
  refund_initiated_by TEXT, -- 'customer', 'merchant', 'rider', 'agent', 'system'
  refund_initiated_by_id BIGINT,
  refund_processed_by TEXT,
  refund_processed_by_id BIGINT,
  
  -- Refund Response
  pg_refund_response JSONB DEFAULT '{}',
  refund_metadata JSONB DEFAULT '{}',
  
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMP WITH TIME ZONE,
  completed_at TIMESTAMP WITH TIME ZONE
);

CREATE INDEX IF NOT EXISTS order_refunds_order_id_idx ON order_refunds(order_id);
CREATE INDEX IF NOT EXISTS order_refunds_order_payment_id_idx ON order_refunds(order_payment_id) WHERE order_payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS order_refunds_refund_id_idx ON order_refunds(refund_id) WHERE refund_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS order_refunds_refund_status_idx ON order_refunds(refund_status);
CREATE INDEX IF NOT EXISTS order_refunds_refund_type_idx ON order_refunds(refund_type);
CREATE INDEX IF NOT EXISTS order_refunds_created_at_idx ON order_refunds(created_at);

-- From 0029_constraints_and_validations.sql (lines 213-226), verbatim: the refund amount
-- CHECK (0029 as a whole adds constraints to tables across the order domain).
-- Order refunds constraints
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'order_refunds') THEN
    -- Refund amount positive
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.table_constraints 
      WHERE constraint_name = 'order_refunds_amount_positive'
    ) THEN
      ALTER TABLE order_refunds
        ADD CONSTRAINT order_refunds_amount_positive CHECK (refund_amount > 0);
    END IF;
  END IF;
END $$;

-- From dashboard/drizzle/0113_order_refunds_fk_orders_core.sql (lines 8-21), verbatim:
-- order_refunds.order_id references orders_core(id), the id every refund writer uses
-- (dashboard/drizzle is its own sequence; stack.sh applies backend/drizzle files only).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'order_refunds')
     AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'orders_core') THEN

    ALTER TABLE public.order_refunds
      DROP CONSTRAINT IF EXISTS order_refunds_order_id_fkey;

    ALTER TABLE public.order_refunds
      ADD CONSTRAINT order_refunds_order_id_fkey
      FOREIGN KEY (order_id) REFERENCES public.orders_core(id) ON DELETE CASCADE;
  END IF;
END $$;

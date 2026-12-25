-- Test-local fixture for the MOCK-BASED e2e and load tests only (never production).
-- The frozen pg-ci baseline (backend/test-support/pg-ci/schema.sql) has no
-- merchant_store_availability or merchant_store_settings. These are the two
-- CREATE TABLE blocks of backend/drizzle/0011_merchant_domain_operations.sql,
-- copied verbatim (0011 as a whole cannot run on the baseline: it needs the
-- activity_type enum for other tables). The columns added since then come from
-- the real migrations in fixture-migrations.txt, applied after this file.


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

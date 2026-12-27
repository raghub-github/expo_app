-- Synthetic dataset for the MOCK-BASED isolated end-to-end and load tests.
-- Loaded into a throwaway CI PostgreSQL container on top of the frozen baseline
-- (backend/test-support/pg-ci) by backend/test-support/e2e/stack.sh. No real
-- person, phone number, address or business: names say "E2E", phones use the
-- +91 70000 0xxxx block, coordinates are a fixed synthetic cluster.
--
-- Shape (ids are fixed so journeys and load tests can name them):
--   merchant parent 990001 with stores 990101 (FOOD), 990102 (FOOD, pure veg),
--   990103 (GROCERY), 990104 (FOOD, far away: outside the service radius);
--   per store: 3 categories x 4 items (one out of stock);
--   riders 900000001..900000003 near the cluster.
-- Customers are created by the journeys themselves (OTP sign-in).
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO merchant_parents (id, parent_merchant_id, parent_name, owner_name, registered_phone)
OVERRIDING SYSTEM VALUE
VALUES (990001, 'GME2E0001', 'E2E Kitchens', 'E2E Owner', '+917000000001')
ON CONFLICT (id) DO NOTHING;

INSERT INTO merchant_stores (id, store_id, parent_id, store_name, store_display_name, full_address, city, state, postal_code,
  latitude, longitude, delivery_radius_km, store_type, is_pure_veg, accepts_online_payment, accepts_cash,
  onboarding_completed, approval_status, has_customer_visible_menu, is_active, is_available, is_accepting_orders,
  avg_preparation_time_minutes, min_order_amount, packaging_charge_amount, cuisine_types, food_categories, operational_status)
OVERRIDING SYSTEM VALUE
VALUES
  (990101, 'GME2E-S1', 990001, 'E2E Biryani House', 'E2E Biryani House', '1 Synthetic Lane', 'Kolkata', 'West Bengal', '700001',
   22.5726, 88.3639, 8, 'FOOD', FALSE, TRUE, TRUE, TRUE, 'APPROVED', TRUE, TRUE, TRUE, TRUE, 20, 0, 10,
   ARRAY['Biryani','North Indian'], ARRAY['biryani'], 'OPEN'),
  (990102, 'GME2E-S2', 990001, 'E2E Green Bowl', 'E2E Green Bowl', '2 Synthetic Lane', 'Kolkata', 'West Bengal', '700001',
   22.5760, 88.3680, 8, 'FOOD', TRUE, TRUE, TRUE, TRUE, 'APPROVED', TRUE, TRUE, TRUE, TRUE, 15, 0, NULL,
   ARRAY['South Indian'], ARRAY['dosa'], 'OPEN'),
  (990103, 'GME2E-S3', 990001, 'E2E Daily Mart', 'E2E Daily Mart', '3 Synthetic Lane', 'Kolkata', 'West Bengal', '700001',
   22.5700, 88.3600, 6, 'GROCERY', FALSE, TRUE, TRUE, TRUE, 'APPROVED', TRUE, TRUE, TRUE, TRUE, 10, 0, NULL,
   ARRAY[]::text[], ARRAY[]::text[], 'OPEN'),
  (990104, 'GME2E-S4', 990001, 'E2E Far Away Cafe', 'E2E Far Away Cafe', '4 Synthetic Road', 'Kolkata', 'West Bengal', '700150',
   22.9000, 88.7000, 5, 'FOOD', FALSE, TRUE, TRUE, TRUE, 'APPROVED', TRUE, TRUE, TRUE, TRUE, 25, 0, NULL,
   ARRAY['Cafe'], ARRAY['coffee'], 'OPEN')
ON CONFLICT (id) DO NOTHING;

-- Operating hours: every e2e store is open all day, every day. Without a row the
-- store schedule engine closes the store ("no_operating_hours") on its first
-- status tick, and checkout is then refused ("not accepting orders"), as it would
-- be for a real store with no hours set.
INSERT INTO merchant_store_operating_hours (store_id,
  monday_open, tuesday_open, wednesday_open, thursday_open, friday_open, saturday_open, sunday_open,
  is_24_hours, same_for_all_days)
SELECT id, TRUE, TRUE, TRUE, TRUE, TRUE, TRUE, TRUE, TRUE, TRUE
FROM merchant_stores WHERE id IN (990101, 990102, 990103, 990104)
ON CONFLICT (store_id) DO NOTHING;

INSERT INTO merchant_menu_categories (id, store_id, category_name, display_order, is_active, is_deleted, approval_status)
OVERRIDING SYSTEM VALUE
SELECT 990000 + (s.k * 10) + c.k, s.id, s.name_prefix || ' ' || c.name, c.k, TRUE, FALSE, 'approved'
FROM (VALUES (1, 990101, 'Biryani'), (2, 990102, 'Bowl'), (3, 990103, 'Mart'), (4, 990104, 'Cafe')) AS s(k, id, name_prefix)
CROSS JOIN (VALUES (1, 'Bestsellers'), (2, 'Mains'), (3, 'Sides')) AS c(k, name)
ON CONFLICT (id) DO NOTHING;

INSERT INTO merchant_menu_items (id, store_id, category_id, item_id, item_name, base_price, selling_price, approval_status,
  is_active, in_stock, preparation_time_minutes, is_popular)
OVERRIDING SYSTEM VALUE
SELECT 9900000 + (s.k * 100) + (c.k * 10) + i.k,
       s.id,
       990000 + (s.k * 10) + c.k,
       'GME2E-I' || s.k || c.k || i.k,
       'E2E item ' || s.k || '-' || c.k || '-' || i.k,
       (80 + 20 * i.k + 5 * c.k)::numeric(10,2),
       (80 + 20 * i.k + 5 * c.k)::numeric(10,2),
       'APPROVED', TRUE, NOT (c.k = 3 AND i.k = 4), 10 + 2 * i.k, (c.k = 1 AND i.k = 1)
FROM (VALUES (1, 990101), (2, 990102), (3, 990103), (4, 990104)) AS s(k, id)
CROSS JOIN (VALUES (1), (2), (3)) AS c(k)
CROSS JOIN (VALUES (1), (2), (3), (4)) AS i(k)
ON CONFLICT (id) DO NOTHING;

INSERT INTO riders (id, mobile, name, city, state, pincode, lat, lon, onboarding_stage, kyc_status, status, availability_status)
OVERRIDING SYSTEM VALUE
VALUES
  (900000001, '+917000010001', 'E2E Rider One', 'Kolkata', 'West Bengal', '700001', 22.5730, 88.3645, 'ACTIVE', 'APPROVED', 'ACTIVE', 'ONLINE'),
  (900000002, '+917000010002', 'E2E Rider Two', 'Kolkata', 'West Bengal', '700001', 22.5750, 88.3660, 'ACTIVE', 'APPROVED', 'ACTIVE', 'ONLINE'),
  (900000003, '+917000010003', 'E2E Rider Three', 'Kolkata', 'West Bengal', '700001', 22.5690, 88.3610, 'ACTIVE', 'APPROVED', 'ACTIVE', 'OFFLINE')
ON CONFLICT (id) DO NOTHING;

-- Live positions of the two online riders (rider_current_locations comes from the
-- e2e fixture schema); the offline rider has none.
INSERT INTO rider_current_locations (user_id, rider_id, lat, lng, accuracy_m, last_seen_at, updated_at)
VALUES
  ('e2e-rider-900000001', 900000001, 22.5731, 88.3646, 8, now(), now()),
  ('e2e-rider-900000002', 900000002, 22.5751, 88.3661, 8, now(), now())
ON CONFLICT (user_id) DO NOTHING;

COMMIT;

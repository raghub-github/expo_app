-- 0681_food_post_leg_0_2km_restore (rollback)
--
-- Returns to the state 0641 left: every '2_wheeler' food post-leg row with
-- min_km = 0 inactive. Rule 486 (HARYANA, NULL vehicle) is not touched.
-- Before 0681 no such row was active (read-only check 2026-12-31), so this
-- turns off exactly the rows 0681 turned on.
-- WARNING: after this, short food deliveries outside HARYANA pay ₹0 again and
-- are reported as RIDER_EARNING_NO_PAY_RULE instead of credited.

SET lock_timeout = '5s';
SET statement_timeout = '30s';

UPDATE public.rider_leg_pricing
SET is_active = false,
    updated_at = now()
WHERE leg = 'post'
  AND service_type = 'food'
  AND vehicle_type = '2_wheeler'
  AND min_km = 0
  AND is_active = true;

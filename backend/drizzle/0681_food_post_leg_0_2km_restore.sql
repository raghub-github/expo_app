-- 0681_food_post_leg_0_2km_restore
--
-- Restore the food 0–2 km post-pickup rider pay slab where no rule covers 0 km.
--
-- Defect (found 2026-12-31): 0641 deactivated every '2_wheeler' food post-leg row
-- with min_km = 0, on the premise that the NULL-vehicle 0–2 km rule (id 486)
-- covers every state. Rule 486 belongs to HARYANA only. In the other 36 states no
-- active food post rule starts at 0 km (the next slab starts at 2 km), and the
-- food pre-pickup rules start at 1 km. A food delivery there with pickup < 1 km
-- and drop < 2 km therefore resolves to ₹0 rider pay, and the delivery credit
-- posted nothing (two food orders on 2026-12-30; the rider was paid by hand).
--
-- Fix: re-activate exactly the rows 0641 switched off, unchanged (₹22 flat for
-- 0–2 km, customer-funded, priority 100), in states that have no other active
-- food post rule starting at 0 km. Food resolves its leg vehicle as '2_wheeler'
-- and the leg lookup matches vehicle_type NULL or '2_wheeler', so these rows
-- apply to food orders as they did before 0641. HARYANA keeps rule 486.
-- Read-only check on 2026-12-31: 36 rows qualify, one per state, all identical.
--
-- Effect: future short food deliveries in those 36 states pay the rider ₹22 for
-- the post-pickup leg instead of ₹0. No order, ledger or wallet row is changed.
-- Orders already delivered are not re-credited by this migration.
--
-- Idempotent (only rows still inactive, only where no 0 km rule is active).
-- Reversible: see _rollback.sql.

SET lock_timeout = '5s';
SET statement_timeout = '30s';

UPDATE public.rider_leg_pricing p
SET is_active = true,
    updated_at = now()
WHERE p.leg = 'post'
  AND p.service_type = 'food'
  AND p.vehicle_type = '2_wheeler'
  AND p.min_km = 0
  AND p.is_active = false
  AND NOT EXISTS (
    SELECT 1
    FROM public.rider_leg_pricing q
    WHERE q.leg = 'post'
      AND q.service_type = 'food'
      AND q.is_active = true
      AND q.geo_level = p.geo_level
      AND q.geo_ref_id = p.geo_ref_id
      AND q.min_km <= 0
      AND (q.vehicle_type IS NULL OR q.vehicle_type = '2_wheeler')
  );

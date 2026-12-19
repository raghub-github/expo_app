-- Idempotent. Safe to run more than once.
-- Rider registration uses the existing riders row. No new table.
-- area_manager_id is the team leader the rider app contacts.

ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS area_manager_id INTEGER NULL;

ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS locality_code TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'fk_rider_area_manager'
  ) THEN
    ALTER TABLE public.riders
      ADD CONSTRAINT fk_rider_area_manager
      FOREIGN KEY (area_manager_id)
      REFERENCES public.area_managers (id)
      ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS riders_area_manager_id_idx
  ON public.riders USING btree (area_manager_id)
  WHERE area_manager_id IS NOT NULL;

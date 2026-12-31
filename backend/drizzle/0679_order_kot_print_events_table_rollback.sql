-- Rollback for 0679_order_kot_print_events_table.sql
--
-- Intentionally does nothing. 0679 creates nothing in production: the table was
-- created by 0439 and holds the manual KOT print audit trail, so dropping it
-- here would destroy audit records. 0439's own rollback owns the table.
--
-- In a disposable test database only, the table can be removed with:
--   DROP TABLE IF EXISTS public.order_kot_print_events;
SELECT 1;

-- GENERATED FILE — do not edit by hand.
-- Production schema subset for the real-PostgreSQL CI tests (no data, grants or policies).
-- Source server version: 17.12. Regenerate: backend/scripts/ci-db/build-pg-fixture.mjs
-- Seed tables: 26; extracted tables: 92; functions: 83; types: 71.
-- Load order: scripts/dev-db/bootstrap.sql, this file, scripts/dev-db/post-load.sql, then pending migrations.

SET client_min_messages = warning;
SET check_function_bodies = false;

-- Types
CREATE TYPE public.ac_type AS ENUM ('AC', 'Non-AC');
CREATE TYPE public.area_manager_status AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TYPE public.area_manager_type AS ENUM ('MERCHANT', 'RIDER');
CREATE TYPE public.billing_cycle_type AS ENUM ('MONTHLY', 'YEARLY', 'QUARTERLY', 'SEMI_YEARLY');
CREATE TYPE public.customer_gender AS ENUM ('MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY');
CREATE TYPE public.customer_hearing_accessibility AS ENUM ('deaf', 'hard_of_hearing', 'none');
CREATE TYPE public.customer_mobility_accessibility AS ENUM ('wheelchair_or_mobility_aid', 'physical_disability_mobility', 'none');
CREATE TYPE public.customer_status AS ENUM ('ACTIVE', 'SUSPENDED', 'BLOCKED', 'DEACTIVATED', 'PENDING_VERIFICATION');
CREATE TYPE public.customer_trust_tier AS ENUM ('PREMIUM', 'VERY_GOOD', 'GOOD', 'BAD', 'VERY_BAD', 'FRAUD');
CREATE TYPE public.customer_vision_accessibility AS ENUM ('blind', 'visual_impairment', 'none');
CREATE TYPE public.day_of_week AS ENUM ('MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY');
CREATE TYPE public.delivery_initiator_type AS ENUM ('customer', 'merchant', 'system', 'agent');
CREATE TYPE public.duty_status AS ENUM ('ON', 'OFF', 'AUTO_OFF');
CREATE TYPE public.food_order_status AS ENUM ('placed', 'confirmed', 'preparing', 'ready_for_pickup', 'picked_up', 'out_for_delivery', 'delivered', 'cancelled');
CREATE TYPE public.fuel_type AS ENUM ('petrol', 'diesel', 'cng', 'electric', 'hybrid');
CREATE TYPE public.kyc_status AS ENUM ('PENDING', 'REJECTED', 'APPROVED', 'REVIEW');
CREATE TYPE public.merchant_menu_approval_status AS ENUM ('pending', 'approved', 'rejected', 'auto_approved');
CREATE TYPE public.merchant_menu_item_approval_status AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TYPE public.merchant_type AS ENUM ('LOCAL', 'BRAND', 'CHAIN', 'FRANCHISE');
CREATE TYPE public.onboarding_stage AS ENUM ('MOBILE_VERIFIED', 'KYC', 'PAYMENT', 'APPROVAL', 'ACTIVE');
CREATE TYPE public.order_event_type AS ENUM ('PLACED', 'ACCEPTED', 'PREPARING', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED', 'RIDER_ASSIGNED', 'RIDER_AT_PICKUP', 'ETA_UPDATED');
CREATE TYPE public.order_pickup_token_status AS ENUM ('ACTIVE', 'USED', 'EXPIRED', 'INVALIDATED');
CREATE TYPE public.order_source_type AS ENUM ('internal', 'swiggy', 'zomato', 'rapido', 'ondc', 'shiprocket', 'other');
CREATE TYPE public.order_status_type AS ENUM ('assigned', 'accepted', 'reached_store', 'picked_up', 'in_transit', 'delivered', 'cancelled', 'failed', 'created', 'bill_ready', 'payment_initiated_at', 'payment_done', 'pymt_assign_rx', 'dispatch_ready', 'dispatched', 'rto_initiated', 'rto_in_transit', 'rto_delivered', 'rto_lost', 'rejected', 'reached_user');
CREATE TYPE public.order_type AS ENUM ('food', 'parcel', 'person_ride');
CREATE TYPE public.parent_approval_status AS ENUM ('APPROVED', 'REJECTED', 'BLOCKED', 'SUSPENDED');
CREATE TYPE public.payment_calculation_mode AS ENUM ('FIXED', 'PERCENTAGE', 'HYBRID');
CREATE TYPE public.payment_mode_type AS ENUM ('cash', 'online', 'wallet', 'upi', 'card', 'netbanking', 'cod', 'other');
CREATE TYPE public.payment_status_type AS ENUM ('pending', 'processing', 'completed', 'failed', 'refunded', 'partially_refunded', 'cancelled');
CREATE TYPE public.payment_wallet_party_type AS ENUM ('MERCHANT', 'RIDER', 'PLATFORM', 'CUSTOMER');
CREATE TYPE public.payout_request_status_type AS ENUM ('PENDING', 'APPROVED', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED', 'REVERSED', 'SUCCESS');
CREATE TYPE public.payout_status AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED', 'ON_HOLD');
CREATE TYPE public.provider_type AS ENUM ('internal', 'swiggy', 'zomato', 'rapido', 'uber', 'dunzo', 'other');
CREATE TYPE public.rider_assignment_status AS ENUM ('pending', 'assigned', 'accepted', 'rejected', 'cancelled', 'completed', 'failed', 'unassigned');
CREATE TYPE public.rider_availability_status AS ENUM ('ONLINE', 'BUSY', 'OFFLINE');
CREATE TYPE public.rider_status AS ENUM ('INACTIVE', 'ACTIVE', 'BLOCKED', 'BANNED');
CREATE TYPE public.rider_subscription_status AS ENUM ('active', 'paused', 'expired', 'cancelled');
CREATE TYPE public.risk_level AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');
CREATE TYPE public.service_type AS ENUM ('FOOD', 'PARCEL', 'RIDE', 'ALL');
CREATE TYPE public.store_approval_status AS ENUM ('DRAFT', 'SUBMITTED', 'PENDING', 'UNDER_VERIFICATION', 'APPROVED', 'REJECTED', 'BLOCKED', 'DELISTED', 'SUSPENDED');
CREATE TYPE public.store_operational_status AS ENUM ('OPEN', 'CLOSED');
CREATE TYPE public.store_status AS ENUM ('DRAFT', 'SUBMITTED', 'UNDER_VERIFICATION', 'APPROVED', 'REJECTED', 'ACTIVE', 'INACTIVE', 'DELISTED', 'BLOCKED', 'PENDING');
CREATE TYPE public.store_type AS ENUM ('GENERAL', 'FOOD', 'GROCERY', 'RESTAURANT', 'CLOUD_KITCHEN', 'WAREHOUSE', 'STORE', 'GARAGE', 'PHARMA', 'STATIONERY', 'CAFE', 'BAKERY', 'OTHERS', 'ELECTRONICS_ECOMMERCE', 'FASHION');
CREATE TYPE public.subscription_billing_cycle AS ENUM ('daily', 'monthly', 'semi_yearly', 'yearly', 'weekly');
CREATE TYPE public.subscription_payment_status_type AS ENUM ('PENDING', 'PAID', 'FAILED', 'REFUNDED', 'REFUND_PENDING');
CREATE TYPE public.subscription_plan_audience AS ENUM ('RIDER', 'CUSTOMER');
CREATE TYPE public.subscription_plan_type AS ENUM ('MERCHANT', 'RIDER', 'CUSTOMER');
CREATE TYPE public.subscription_status_type AS ENUM ('ACTIVE', 'INACTIVE', 'EXPIRED', 'CANCELLED', 'PENDING_PAYMENT', 'UPGRADED', 'REFUNDED');
CREATE TYPE public.system_user_role_type AS ENUM ('SUPER_ADMIN', 'ADMIN', 'AGENT', 'AREA_MANAGER_MERCHANT', 'AREA_MANAGER_RIDER', 'SALES_TEAM', 'ADVERTISEMENT_TEAM', 'AUDIT_TEAM', 'COMPLIANCE_TEAM', 'SUPPORT_L1', 'SUPPORT_L2', 'SUPPORT_L3', 'FINANCE_TEAM', 'OPERATIONS_TEAM', 'DEVELOPER', 'READ_ONLY', 'MANAGER', 'SUPERVISOR', 'TEAM_LEAD', 'COORDINATOR', 'ANALYST', 'SPECIALIST', 'CONSULTANT', 'INTERN', 'TRAINEE', 'QA_ENGINEER', 'PRODUCT_MANAGER', 'PROJECT_MANAGER', 'HR_TEAM', 'MARKETING_TEAM', 'CUSTOMER_SUCCESS', 'DATA_ANALYST', 'BUSINESS_ANALYST');
CREATE TYPE public.system_user_status AS ENUM ('ACTIVE', 'SUSPENDED', 'DISABLED', 'PENDING_ACTIVATION', 'LOCKED');
CREATE TYPE public.ticket_category AS ENUM ('order_related', 'non_order', 'other');
CREATE TYPE public.ticket_section AS ENUM ('customer', 'rider', 'merchant', 'system', 'other', 'CORPORATE');
CREATE TYPE public.ticket_service_type AS ENUM ('food', 'parcel', 'person_ride', 'other', 'GENERAL', 'all');
CREATE TYPE public.ticket_source_role AS ENUM ('customer', 'customer_pickup', 'customer_drop', 'rider', 'rider_3pl', 'merchant', 'system', 'provider', 'WEB_FORM');
CREATE TYPE public.ticket_status AS ENUM ('open', 'in_progress', 'resolved', 'closed');
CREATE TYPE public.unified_ticket_category AS ENUM ('ORDER', 'PAYMENT', 'DELIVERY', 'REFUND', 'ACCOUNT', 'TECHNICAL', 'EARNINGS', 'VERIFICATION', 'COMPLAINT', 'FEEDBACK', 'OTHER');
CREATE TYPE public.unified_ticket_priority AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'URGENT', 'CRITICAL');
CREATE TYPE public.unified_ticket_service_type AS ENUM ('FOOD', 'PARCEL', 'RIDE', 'GENERAL');
CREATE TYPE public.unified_ticket_source AS ENUM ('CUSTOMER', 'RIDER', 'MERCHANT', 'SYSTEM', 'EMAIL', 'AGENT', 'WHATSAPP', 'CALL', 'OTHER_CORPORATE', 'CUSTOMER_WEBSITE');
CREATE TYPE public.unified_ticket_status AS ENUM ('OPEN', 'IN_PROGRESS', 'WAITING_FOR_USER', 'WAITING_FOR_MERCHANT', 'WAITING_FOR_RIDER', 'RESOLVED', 'CLOSED', 'ESCALATED', 'REOPENED', 'CANCELLED', 'PENDING', 'PROVISIONALLY_RESOLVED', 'REJECTED', 'SNOOZED');
CREATE TYPE public.unified_ticket_title AS ENUM ('ORDER_DELAYED', 'ORDER_NOT_RECEIVED', 'WRONG_ITEM_DELIVERED', 'ITEM_MISSING', 'ORDER_CANCELLED_WRONG', 'PAYMENT_ISSUE', 'REFUND_NOT_PROCESSED', 'ORDER_DAMAGED', 'ORDER_QUALITY_ISSUE', 'RIDER_NOT_ARRIVED', 'RIDER_BEHAVIOUR_ISSUE', 'MERCHANT_NOT_PREPARING', 'DELIVERY_ADDRESS_WRONG', 'ORDER_NOT_ASSIGNED', 'ORDER_REASSIGNMENT_NEEDED', 'ACCOUNT_ISSUE', 'PAYMENT_METHOD_ISSUE', 'WALLET_ISSUE', 'COUPON_NOT_APPLYING', 'APP_TECHNICAL_ISSUE', 'PROFILE_UPDATE_ISSUE', 'ADDRESS_MANAGEMENT_ISSUE', 'NOTIFICATION_NOT_RECEIVING', 'EARNINGS_NOT_CREDITED', 'WALLET_WITHDRAWAL_ISSUE', 'APP_CRASH_OR_BUG', 'LOCATION_TRACKING_ISSUE', 'RIDER_ORDER_NOT_RECEIVING', 'ONBOARDING_ISSUE', 'DOCUMENT_VERIFICATION_ISSUE', 'DUTY_LOG_ISSUE', 'RATING_DISPUTE', 'PAYOUT_DELAYED', 'PAYOUT_NOT_RECEIVED', 'SETTLEMENT_DISPUTE', 'COMMISSION_DISPUTE', 'MENU_UPDATE_ISSUE', 'STORE_STATUS_ISSUE', 'MERCHANT_ORDER_NOT_RECEIVING', 'MERCHANT_APP_TECHNICAL_ISSUE', 'VERIFICATION_ISSUE', 'OTHER', 'FEEDBACK', 'COMPLAINT', 'SUGGESTION', 'CORPORATE_WEB', 'CUSTOMER_ORDER_CANCEL_REQUEST', 'CUSTOMER_ORDER_MODIFY_REQUEST', 'CUSTOMER_ORDER_NOT_RECEIVED', 'CUSTOMER_ORDER_DELAYED', 'CUSTOMER_MISSING_ITEM', 'CUSTOMER_WRONG_ITEM', 'CUSTOMER_DAMAGED_ITEM', 'CUSTOMER_FOOD_QUALITY', 'CUSTOMER_RIDER_ISSUE', 'CUSTOMER_REFUND_REQUEST', 'CUSTOMER_PAYMENT_FAILED', 'CUSTOMER_DOUBLE_CHARGE', 'CUSTOMER_REFUND_STATUS', 'CUSTOMER_COUPON_ISSUE', 'CUSTOMER_WALLET_ISSUE', 'CUSTOMER_LOGIN_ISSUE', 'CUSTOMER_OTP_NOT_RECEIVED', 'CUSTOMER_PROFILE_UPDATE', 'CUSTOMER_ADDRESS_ISSUE', 'CUSTOMER_ACCOUNT_DELETE', 'CUSTOMER_APP_CRASH', 'CUSTOMER_APP_BUG', 'CUSTOMER_NOTIFICATIONS_ISSUE', 'CUSTOMER_SAFETY_CONCERN', 'CUSTOMER_FEEDBACK', 'CUSTOMER_OTHER', 'CUSTOMER_GENERAL_QUERY', 'CUSTOMER_RIDE_CANCELLATION_FEE', 'CUSTOMER_RIDE_SAFETY_CONCERN', 'CUSTOMER_RIDE_CAPTAIN_ISSUE', 'CUSTOMER_RIDE_REFUND_REQUEST', 'CUSTOMER_RIDE_REFUND_STATUS', 'CUSTOMER_RIDE_FARE_ISSUE', 'CUSTOMER_RIDE_OTHER');
CREATE TYPE public.unified_ticket_type AS ENUM ('ORDER_RELATED', 'NON_ORDER_RELATED');
CREATE TYPE public.veg_non_veg_type AS ENUM ('veg', 'non_veg', 'mixed', 'na');
CREATE TYPE public.vehicle_category AS ENUM ('Auto', 'Bike', 'Cab', 'Taxi', 'Bicycle', 'Scooter');
CREATE TYPE public.vehicle_type AS ENUM ('bike', 'car', 'bicycle', 'scooter', 'auto', 'taxi', 'e_rickshaw', 'ev_car', 'other', 'ev_bike', 'cycle', 'cng_auto', 'ev_auto');
CREATE TYPE public.wallet_balance_type AS ENUM ('AVAILABLE', 'PENDING', 'HOLD', 'RESERVE', 'LOCKED');
CREATE TYPE public.wallet_entry_type AS ENUM ('earning', 'penalty', 'onboarding_fee', 'adjustment', 'refund', 'bonus', 'referral_bonus', 'withdrawal', 'subscription_fee', 'purchase', 'cod_order', 'other', 'incentive', 'surge', 'failed_withdrawal_revert', 'penalty_reversal', 'cancellation_payout', 'manual_add', 'manual_deduct');
CREATE TYPE public.wallet_reference_type AS ENUM ('ORDER', 'WITHDRAWAL', 'SUBSCRIPTION', 'PENALTY', 'SYSTEM', 'ADMIN', 'REFUND', 'ONBOARDING');
CREATE TYPE public.wallet_status_type AS ENUM ('ACTIVE', 'SUSPENDED', 'FROZEN', 'BLOCKED');
CREATE TYPE public.wallet_transaction_category AS ENUM ('ORDER_EARNING', 'ORDER_ADJUSTMENT', 'REFUND_REVERSAL', 'FAILED_WITHDRAWAL_REVERSAL', 'BONUS', 'CASHBACK', 'MANUAL_CREDIT', 'SUBSCRIPTION_REFUND', 'WITHDRAWAL', 'PENALTY', 'SUBSCRIPTION_FEE', 'COMMISSION_DEDUCTION', 'ADJUSTMENT', 'REFUND_TO_CUSTOMER', 'MANUAL_DEBIT', 'TAX_ADJUSTMENT', 'ORDER_LOCK', 'ORDER_RELEASE', 'TDS_DEBIT', 'GST_DEBIT', 'GST_CREDIT', 'WITHDRAWAL_REVERSAL', 'REFUND_DEBIT', 'PENALTY_REVERSAL', 'ADJUSTMENT_CREDIT', 'ADJUSTMENT_DEBIT', 'COMMISSION_DEBIT', 'HOLD_LOCK', 'HOLD_RELEASE', 'FAILED_SETTLEMENT_REVERSAL', 'ONBOARDING_FEE', 'SUBSCRIPTION_DEBIT', 'SETTLEMENT_REVERSAL', 'CHARGEBACK', 'PAYOUT_HOLD', 'PAYOUT_RELEASE');
CREATE TYPE public.wallet_transaction_direction AS ENUM ('CREDIT', 'DEBIT');

-- Functions (trigger functions and the functions they call)
CREATE OR REPLACE FUNCTION public.assign_order_pickup_token()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_kot text;
BEGIN
  BEGIN
    v_kot := gm_allocate_kot_number(NEW.merchant_store_id);
  EXCEPTION WHEN undefined_function THEN
    v_kot := NULL;
  END;

  INSERT INTO order_pickup_tokens (
    order_id, merchant_id, store_id, token, status, generated_at, expires_at, kot_number, kot_version
  )
  VALUES (
    NEW.id,
    NEW.merchant_parent_id,
    NEW.merchant_store_id,
    gm_generate_pickup_token(),
    'ACTIVE',
    now(),
    NULL,
    v_kot,
    1
  )
  ON CONFLICT (order_id) DO NOTHING;

  RETURN NEW;
EXCEPTION WHEN undefined_column THEN
  -- Pre-0439 DBs without kot_number
  INSERT INTO order_pickup_tokens (
    order_id, merchant_id, store_id, token, status, generated_at, expires_at
  )
  VALUES (
    NEW.id,
    NEW.merchant_parent_id,
    NEW.merchant_store_id,
    gm_generate_pickup_token(),
    'ACTIVE',
    now(),
    NULL
  )
  ON CONFLICT (order_id) DO NOTHING;
  RETURN NEW;
END
$function$;
CREATE OR REPLACE FUNCTION public.assign_orders_tax_invoice_number()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.tax_invoice_number IS NULL THEN
      NEW.tax_invoice_number :=
        'GM/' || gm_financial_year(COALESCE(NEW.created_at, now())) || '/' ||
        lpad(nextval('orders_tax_invoice_seq')::text, 6, '0');
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    -- Once set, the invoice number can NEVER change (GST/accounting requirement).
    IF OLD.tax_invoice_number IS NOT NULL THEN
      NEW.tax_invoice_number := OLD.tax_invoice_number;
    END IF;
  END IF;
  RETURN NEW;
END
$function$;
CREATE OR REPLACE FUNCTION public.auto_generate_rider_referral_code()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- Only generate referral code if it's NULL or empty
  IF NEW.referral_code IS NULL OR TRIM(NEW.referral_code) = '' THEN
    NEW.referral_code := generate_unique_rider_referral_code();
    RAISE NOTICE 'Auto-generated referral code for rider ID %: %', NEW.id, NEW.referral_code;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.auto_verify_commission_plan_on_payment_capture()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  sid BIGINT;
  is_captured BOOLEAN;
  was_captured BOOLEAN;
BEGIN
  sid := NEW.merchant_store_id;
  IF sid IS NULL THEN
    RETURN NEW;
  END IF;

  is_captured := (
    LOWER(COALESCE(NEW.status, '')) = 'captured'
    OR LOWER(COALESCE(NEW.razorpay_status, '')) = 'captured'
  );

  IF NOT is_captured THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    was_captured := (
      LOWER(COALESCE(OLD.status, '')) = 'captured'
      OR LOWER(COALESCE(OLD.razorpay_status, '')) = 'captured'
    );
    -- Already captured with same store → no-op (idempotent).
    IF was_captured AND OLD.merchant_store_id IS NOT DISTINCT FROM NEW.merchant_store_id THEN
      RETURN NEW;
    END IF;
  END IF;

  IF to_regclass('public.store_verification_steps') IS NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.store_verification_steps (
    store_id,
    step_number,
    verified_at,
    verified_by,
    verified_by_name,
    notes
  )
  VALUES (
    sid,
    7,
    COALESCE(NEW.captured_at, now()),
    NULL,
    'System (payment captured)',
    'AUTO_FROM_PAYMENT_CAPTURED'
  )
  ON CONFLICT (store_id, step_number) DO NOTHING;

  -- Open rejection would still show "Action required" even with a verified row.
  IF to_regclass('public.store_verification_step_rejections') IS NOT NULL THEN
    DELETE FROM public.store_verification_step_rejections
    WHERE store_id = sid
      AND step_number = 7;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.cascade_parent_merchant_id_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- Only process if parent_merchant_id actually changed
  IF OLD.parent_merchant_id IS DISTINCT FROM NEW.parent_merchant_id THEN
    -- Update merchant_stores
    UPDATE merchant_stores
    SET parent_merchant_id = NEW.parent_merchant_id
    WHERE parent_id = NEW.id;
    
    -- Update merchant_coupons
    UPDATE merchant_coupons
    SET parent_merchant_id = NEW.parent_merchant_id
    WHERE parent_id = NEW.id;
    
    -- Update merchant_store_commission_rules
    UPDATE merchant_store_commission_rules
    SET parent_merchant_id = NEW.parent_merchant_id
    WHERE parent_id = NEW.id;
    
    -- Update merchant_store_payouts
    UPDATE merchant_store_payouts
    SET parent_merchant_id = NEW.parent_merchant_id
    WHERE parent_id = NEW.id;
    
    -- Update merchant_users
    UPDATE merchant_users
    SET parent_merchant_id = NEW.parent_merchant_id
    WHERE parent_id = NEW.id;
    
    -- Update orders (if column exists)
    IF EXISTS (
      SELECT 1 FROM information_schema.columns 
      WHERE table_name = 'orders' 
      AND column_name = 'merchant_parent_id'
    ) THEN
      UPDATE orders
      SET parent_merchant_id = NEW.parent_merchant_id
      WHERE merchant_parent_id = NEW.id;
    END IF;
    
    -- Update tickets (if table and column exist)
    IF EXISTS (
      SELECT 1 FROM information_schema.tables 
      WHERE table_name = 'tickets'
    ) AND EXISTS (
      SELECT 1 FROM information_schema.columns 
      WHERE table_name = 'tickets' 
      AND column_name = 'merchant_parent_id'
    ) THEN
      UPDATE tickets
      SET parent_merchant_id = NEW.parent_merchant_id
      WHERE merchant_parent_id = NEW.id;
    END IF;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.cascade_parent_status_to_stores()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_store_record RECORD;
BEGIN
  -- Only process if approval_status changed to SUSPENDED or BLOCKED
  IF NEW.approval_status IN ('SUSPENDED'::parent_approval_status, 'BLOCKED'::parent_approval_status) 
     AND (OLD.approval_status IS NULL OR OLD.approval_status IS DISTINCT FROM NEW.approval_status) THEN
    
    -- Update all child stores
    FOR v_store_record IN 
      SELECT id, approval_status, operational_status 
      FROM merchant_stores 
      WHERE parent_id = NEW.id 
        AND deleted_at IS NULL
    LOOP
      -- Only update if store is not already suspended
      IF v_store_record.approval_status != 'SUSPENDED'::store_approval_status THEN
        UPDATE merchant_stores
        SET 
          approval_status = 'SUSPENDED'::store_approval_status,
          operational_status = 'INACTIVE'::store_operational_status,
          is_active = FALSE,
          updated_at = NOW()
        WHERE id = v_store_record.id;
        
        -- Create status history entry for the store
        INSERT INTO merchant_store_status_history (
          store_id,
          from_status,
          to_status,
          from_approval_status,
          to_approval_status,
          from_operational_status,
          to_operational_status,
          changed_by,
          changed_by_id,
          change_reason,
          created_at
        ) VALUES (
          v_store_record.id,
          v_store_record.approval_status::text || '_' || v_store_record.operational_status::text,
          'SUSPENDED_INACTIVE',
          v_store_record.approval_status,
          'SUSPENDED'::store_approval_status,
          v_store_record.operational_status,
          'INACTIVE'::store_operational_status,
          'SYSTEM',
          NULL,
          'Parent merchant ' || NEW.approval_status::text || ' - cascading to all stores',
          NOW()
        );
      END IF;
    END LOOP;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.cascade_purge_merchant_parent_data(p_parent_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_store_id bigint;
BEGIN
  IF to_regclass('public.merchant_onboarding_payments') IS NOT NULL THEN
    DELETE FROM public.merchant_onboarding_payments
    WHERE merchant_parent_id = p_parent_id;
  END IF;

  IF to_regclass('public.merchant_bank_verification_payouts') IS NOT NULL THEN
    DELETE FROM public.merchant_bank_verification_payouts
    WHERE merchant_parent_id = p_parent_id;
  END IF;

  IF to_regclass('public.subscription_payments') IS NOT NULL THEN
    DELETE FROM public.subscription_payments WHERE merchant_id = p_parent_id;
  END IF;

  IF to_regclass('public.merchant_subscriptions') IS NOT NULL THEN
    DELETE FROM public.merchant_subscriptions WHERE merchant_id = p_parent_id;
  END IF;

  IF to_regclass('public.merchant_store_registration_progress') IS NOT NULL THEN
    DELETE FROM public.merchant_store_registration_progress
    WHERE parent_id = p_parent_id;
  END IF;

  IF to_regclass('public.merchant_store_commission_rules') IS NOT NULL THEN
    DELETE FROM public.merchant_store_commission_rules WHERE parent_id = p_parent_id;
  END IF;

  IF to_regclass('public.merchant_store_payouts') IS NOT NULL THEN
    DELETE FROM public.merchant_store_payouts WHERE parent_id = p_parent_id;
  END IF;

  IF to_regclass('public.merchant_coupons') IS NOT NULL THEN
    DELETE FROM public.merchant_coupons WHERE parent_id = p_parent_id;
  END IF;

  IF to_regclass('public.merchant_sessions') IS NOT NULL THEN
    DELETE FROM public.merchant_sessions WHERE merchant_id = p_parent_id;
  END IF;

  IF to_regclass('public.unified_tickets') IS NOT NULL THEN
    IF to_regclass('public.unified_ticket_messages') IS NOT NULL THEN
      DELETE FROM public.unified_ticket_messages m
      WHERE m.ticket_id IN (
        SELECT t.id FROM public.unified_tickets t WHERE t.merchant_parent_id = p_parent_id
      );
    END IF;
    IF to_regclass('public.unified_ticket_activities') IS NOT NULL THEN
      DELETE FROM public.unified_ticket_activities a
      WHERE a.ticket_id IN (
        SELECT t.id FROM public.unified_tickets t WHERE t.merchant_parent_id = p_parent_id
      );
    END IF;
    IF to_regclass('public.unified_ticket_activity_audit') IS NOT NULL THEN
      DELETE FROM public.unified_ticket_activity_audit a
      WHERE a.ticket_id IN (
        SELECT t.id FROM public.unified_tickets t WHERE t.merchant_parent_id = p_parent_id
      );
    END IF;
    IF to_regclass('public.unified_ticket_merges') IS NOT NULL THEN
      DELETE FROM public.unified_ticket_merges m
      WHERE m.primary_ticket_id IN (
        SELECT t.id FROM public.unified_tickets t WHERE t.merchant_parent_id = p_parent_id
      )
         OR m.merged_ticket_id IN (
        SELECT t.id FROM public.unified_tickets t WHERE t.merchant_parent_id = p_parent_id
      );
    END IF;
    DELETE FROM public.unified_tickets WHERE merchant_parent_id = p_parent_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'orders_core'
      AND column_name = 'merchant_parent_id'
  ) THEN
    UPDATE public.orders_core
    SET merchant_parent_id = NULL, updated_at = NOW()
    WHERE merchant_parent_id = p_parent_id
      AND merchant_store_id IS NULL;
  END IF;

  -- public.orders often has NO merchant_parent_id — skip unless the column exists
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'orders'
      AND column_name = 'merchant_parent_id'
  ) THEN
    EXECUTE 'UPDATE public.orders SET merchant_parent_id = NULL WHERE merchant_parent_id = $1'
      USING p_parent_id;
  END IF;

  FOR v_store_id IN
    SELECT ms.id FROM public.merchant_stores ms WHERE ms.parent_id = p_parent_id
  LOOP
    PERFORM public.cascade_purge_merchant_store_data(v_store_id);
  END LOOP;

  IF to_regclass('public.merchant_users') IS NOT NULL THEN
    DELETE FROM public.merchant_users WHERE parent_id = p_parent_id;
  END IF;
END;
$function$;
CREATE OR REPLACE FUNCTION public.cascade_purge_merchant_store_data(p_store_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order_ids bigint[];
BEGIN
  SELECT COALESCE(array_agg(c.id), ARRAY[]::bigint[])
  INTO v_order_ids
  FROM public.orders_core c
  WHERE c.merchant_store_id = p_store_id;

  IF to_regclass('public.pending_orders') IS NOT NULL THEN
    DELETE FROM public.pending_orders WHERE merchant_store_id = p_store_id;
  END IF;

  IF to_regclass('public.restaurant_reports') IS NOT NULL THEN
    DELETE FROM public.restaurant_reports WHERE store_id = p_store_id;
  END IF;

  IF to_regclass('public.merchant_store_ratings') IS NOT NULL THEN
    DELETE FROM public.merchant_store_ratings WHERE store_id = p_store_id;
  END IF;

  IF cardinality(v_order_ids) > 0 THEN
    IF to_regclass('public.customer_ratings_given') IS NOT NULL THEN
      DELETE FROM public.customer_ratings_given
      WHERE order_id = ANY (v_order_ids)
         OR (target_type ILIKE '%merchant%' AND target_id = p_store_id);
    END IF;

    IF to_regclass('public.unified_tickets') IS NOT NULL THEN
      DELETE FROM public.unified_tickets
      WHERE order_id = ANY (v_order_ids) OR merchant_store_id = p_store_id;
    END IF;

    IF to_regclass('public.merchant_store_orders') IS NOT NULL THEN
      DELETE FROM public.merchant_store_orders
      WHERE store_id = p_store_id OR order_id = ANY (v_order_ids);
    END IF;

    IF to_regclass('public.order_item_addons') IS NOT NULL
       AND to_regclass('public.order_items') IS NOT NULL THEN
      DELETE FROM public.order_item_addons oia
      WHERE oia.order_item_id IN (
        SELECT oi.id FROM public.order_items oi WHERE oi.order_id = ANY (v_order_ids)
      );
    END IF;

    IF to_regclass('public.order_items') IS NOT NULL THEN
      DELETE FROM public.order_items WHERE order_id = ANY (v_order_ids);
    END IF;

    IF to_regclass('public.order_food_items') IS NOT NULL THEN
      DELETE FROM public.order_food_items WHERE order_id = ANY (v_order_ids);
    END IF;

    IF to_regclass('public.order_payments') IS NOT NULL THEN
      DELETE FROM public.order_payments WHERE order_id = ANY (v_order_ids);
    END IF;

    IF to_regclass('public.order_tickets') IS NOT NULL THEN
      DELETE FROM public.order_tickets WHERE order_id = ANY (v_order_ids);
    END IF;

    IF to_regclass('public.order_remarks') IS NOT NULL THEN
      DELETE FROM public.order_remarks WHERE order_id = ANY (v_order_ids);
    END IF;

    IF to_regclass('public.orders') IS NOT NULL THEN
      DELETE FROM public.orders WHERE id = ANY (v_order_ids);
    END IF;

    DELETE FROM public.orders_core WHERE id = ANY (v_order_ids);
  ELSE
    IF to_regclass('public.unified_tickets') IS NOT NULL THEN
      DELETE FROM public.unified_tickets WHERE merchant_store_id = p_store_id;
    END IF;

    IF to_regclass('public.merchant_store_orders') IS NOT NULL THEN
      DELETE FROM public.merchant_store_orders WHERE store_id = p_store_id;
    END IF;
  END IF;

  IF to_regclass('public.orders_food') IS NOT NULL THEN
    DELETE FROM public.orders_food WHERE merchant_store_id = p_store_id;
  END IF;

  IF to_regclass('public.merchant_onboarding_payments') IS NOT NULL THEN
    DELETE FROM public.merchant_onboarding_payments WHERE merchant_store_id = p_store_id;
  END IF;

  IF to_regclass('public.merchant_bank_verification_payouts') IS NOT NULL THEN
    DELETE FROM public.merchant_bank_verification_payouts
    WHERE merchant_store_id = p_store_id;
  END IF;

  IF to_regclass('public.merchant_store_registration_progress') IS NOT NULL THEN
    DELETE FROM public.merchant_store_registration_progress WHERE store_id = p_store_id;
  END IF;

  IF to_regclass('public.merchant_wallet') IS NOT NULL THEN
    IF to_regclass('public.merchant_wallet_ledger') IS NOT NULL THEN
      IF EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgname = 'trg_merchant_wallet_ledger_no_delete'
          AND tgrelid = 'public.merchant_wallet_ledger'::regclass
      ) THEN
        ALTER TABLE public.merchant_wallet_ledger DISABLE TRIGGER trg_merchant_wallet_ledger_no_delete;
      END IF;
      IF EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgname = 'trg_merchant_wallet_ledger_no_update'
          AND tgrelid = 'public.merchant_wallet_ledger'::regclass
      ) THEN
        ALTER TABLE public.merchant_wallet_ledger DISABLE TRIGGER trg_merchant_wallet_ledger_no_update;
      END IF;

      DELETE FROM public.merchant_wallet_ledger mwl
      WHERE mwl.wallet_id IN (
        SELECT w.id FROM public.merchant_wallet w WHERE w.merchant_store_id = p_store_id
      );

      IF EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgname = 'trg_merchant_wallet_ledger_no_delete'
          AND tgrelid = 'public.merchant_wallet_ledger'::regclass
      ) THEN
        ALTER TABLE public.merchant_wallet_ledger ENABLE TRIGGER trg_merchant_wallet_ledger_no_delete;
      END IF;
      IF EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgname = 'trg_merchant_wallet_ledger_no_update'
          AND tgrelid = 'public.merchant_wallet_ledger'::regclass
      ) THEN
        ALTER TABLE public.merchant_wallet_ledger ENABLE TRIGGER trg_merchant_wallet_ledger_no_update;
      END IF;
    END IF;

    IF to_regclass('public.merchant_wallet_transactions') IS NOT NULL THEN
      DELETE FROM public.merchant_wallet_transactions mwt
      WHERE mwt.wallet_id IN (
        SELECT w.id FROM public.merchant_wallet w WHERE w.merchant_store_id = p_store_id
      );
    END IF;

    IF to_regclass('public.merchant_payout_requests') IS NOT NULL THEN
      DELETE FROM public.merchant_payout_requests pr
      WHERE pr.wallet_id IN (
        SELECT w.id FROM public.merchant_wallet w WHERE w.merchant_store_id = p_store_id
      );
    END IF;

    DELETE FROM public.merchant_wallet WHERE merchant_store_id = p_store_id;
  END IF;

  IF to_regclass('public.merchant_subscriptions') IS NOT NULL THEN
    IF to_regclass('public.subscription_payments') IS NOT NULL THEN
      DELETE FROM public.subscription_payments sp
      WHERE sp.store_id = p_store_id
         OR sp.merchant_id IN (
           SELECT ms.parent_id FROM public.merchant_stores ms WHERE ms.id = p_store_id
         );
    END IF;
    DELETE FROM public.merchant_subscriptions WHERE store_id = p_store_id;
  END IF;

  -- Menu / docs / hours / bank accounts cascade from merchant_stores in most schemas
  DELETE FROM public.merchant_stores WHERE id = p_store_id;
END;
$function$;
CREATE OR REPLACE FUNCTION public.check_store_submission_complete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- If onboarding is not completed and approval_status is not DRAFT, set to DRAFT
  IF NEW.onboarding_completed = FALSE 
     AND NEW.approval_status != 'DRAFT'::store_approval_status THEN
    NEW.approval_status := 'DRAFT'::store_approval_status;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.compute_merchant_acceptance_deadline(p_store_id bigint, p_created_at timestamp with time zone DEFAULT now())
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
AS $function$
  SELECT p_created_at
    + make_interval(
         secs => public.compute_merchant_acceptance_window_seconds(p_store_id)::double precision
       );
$function$;
CREATE OR REPLACE FUNCTION public.compute_merchant_acceptance_window_seconds(p_store_id bigint)
 RETURNS integer
 LANGUAGE sql
 STABLE
AS $function$
  SELECT COALESCE(
    (
      SELECT GREATEST(
        60,
        LEAST(
          10800,
          GREATEST(1, LEAST(180, COALESCE(p.acceptance_window_minutes, 5))) * 60
        )
      )::int
      FROM public.merchant_stores s
      LEFT JOIN public.platform_food_acceptance_settings_by_store_type p
        ON p.store_type = COALESCE(s.store_type::text, 'GENERAL')
      WHERE s.id = p_store_id
      LIMIT 1
    ),
    300
  );
$function$;
CREATE OR REPLACE FUNCTION public.create_customer_profile_history()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  changed_field TEXT;
  old_val TEXT;
  new_val TEXT;
BEGIN
  -- Track specific field changes
  IF OLD.full_name IS DISTINCT FROM NEW.full_name THEN
    INSERT INTO customer_profiles_history (customer_id, field_name, old_value, new_value, changed_by)
    VALUES (NEW.id, 'full_name', OLD.full_name, NEW.full_name, 'CUSTOMER');
  END IF;
  
  IF OLD.email IS DISTINCT FROM NEW.email THEN
    INSERT INTO customer_profiles_history (customer_id, field_name, old_value, new_value, changed_by)
    VALUES (NEW.id, 'email', OLD.email, NEW.email, 'CUSTOMER');
  END IF;
  
  IF OLD.primary_mobile IS DISTINCT FROM NEW.primary_mobile THEN
    INSERT INTO customer_profiles_history (customer_id, field_name, old_value, new_value, changed_by)
    VALUES (NEW.id, 'primary_mobile', OLD.primary_mobile, NEW.primary_mobile, 'CUSTOMER');
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.create_merchant_store_status_history()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_has_new_columns BOOLEAN;
BEGIN
  -- Check if either approval_status or operational_status changed
  IF (OLD.approval_status IS DISTINCT FROM NEW.approval_status) 
     OR (OLD.operational_status IS DISTINCT FROM NEW.operational_status) THEN
    
    -- Check if new columns exist in status_history table
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns 
      WHERE table_name = 'merchant_store_status_history' 
      AND column_name = 'from_approval_status'
    ) INTO v_has_new_columns;
    
    -- Insert status history
    -- Now operational_status is enum type, so no casting needed
    IF v_has_new_columns THEN
      INSERT INTO merchant_store_status_history (
        store_id,
        from_status,
        to_status,
        from_approval_status,
        to_approval_status,
        from_operational_status,
        to_operational_status,
        changed_by,
        changed_by_id,
        created_at
      ) VALUES (
        NEW.id,
        OLD.status,  -- store_status enum (ACTIVE/INACTIVE)
        NEW.status,  -- store_status enum (ACTIVE/INACTIVE)
        OLD.approval_status,  -- store_approval_status enum
        NEW.approval_status,  -- store_approval_status enum
        OLD.operational_status,  -- store_operational_status enum (OPEN/CLOSED)
        NEW.operational_status,  -- store_operational_status enum (OPEN/CLOSED)
        'SYSTEM',
        NULL,
        NOW()
      );
    ELSE
      -- Fallback to old format if new columns don't exist
      INSERT INTO merchant_store_status_history (
        store_id,
        from_status,
        to_status,
        changed_by,
        changed_by_id,
        created_at
      ) VALUES (
        NEW.id,
        OLD.status,  -- store_status enum (ACTIVE/INACTIVE)
        NEW.status,  -- store_status enum (ACTIVE/INACTIVE)
        'SYSTEM',
        NULL,
        NOW()
      );
    END IF;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.create_order_status_history()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status THEN
    INSERT INTO order_status_history (
      order_id,
      from_status,
      to_status,
      changed_by,
      changed_by_id,
      created_at
    ) VALUES (
      NEW.id,
      OLD.status,
      NEW.status,
      'system', -- Can be overridden by application
      NULL,
      NOW()
    );
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.customers_set_trust_tier()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  ts numeric;
BEGIN
  ts := COALESCE(NEW.trust_score, 5::numeric);
  NEW.trust_score := ts;
  NEW.trust_tier := public.customers_trust_tier_from_score(ts);
  IF NEW.trust_tier = 'FRAUD'::public.customer_trust_tier THEN
    NEW.fraud_score := LEAST(100::numeric, GREATEST(0::numeric, ts));
  ELSE
    NEW.fraud_score := 0::numeric;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.customers_trust_tier_from_score(score numeric)
 RETURNS customer_trust_tier
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE
    WHEN score IS NULL THEN 'VERY_GOOD'::public.customer_trust_tier
    WHEN score >= 0::numeric AND score <= 10::numeric THEN 'PREMIUM'::public.customer_trust_tier
    WHEN score <= 25::numeric THEN 'VERY_GOOD'::public.customer_trust_tier
    WHEN score <= 45::numeric THEN 'GOOD'::public.customer_trust_tier
    WHEN score <= 65::numeric THEN 'BAD'::public.customer_trust_tier
    WHEN score <= 85::numeric THEN 'VERY_BAD'::public.customer_trust_tier
    ELSE 'FRAUD'::public.customer_trust_tier
  END;
$function$;
CREATE OR REPLACE FUNCTION public.enforce_onboarding_before_online()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  -- Only enforce when status is being set to ON
  if new.status = 'ON' then
    -- Check rider onboarding / kyc / status
    perform 1
    from riders r
    where r.id = new.rider_id
      and r.status = 'ACTIVE'
      and r.kyc_status = 'APPROVED'
      and r.onboarding_stage = 'ACTIVE';

    -- If no such rider found, block the change
    if not found then
      raise exception
        'Rider % cannot be set ONLINE until onboarding is complete (status=ACTIVE, kyc=APPROVED, onboarding_stage=ACTIVE)',
        new.rider_id;
    end if;
  end if;

  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION public.enforce_rider_id_minimum_4_digits()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- If somehow an ID < 1000 is being inserted, raise an error
  -- This should not happen if sequence is properly configured
  IF NEW.id < 1000 THEN
    RAISE EXCEPTION 'Rider ID must be at least 4 digits (>= 1000). Received: %. Please check the riders_id_seq sequence configuration.', NEW.id;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.enforce_store_status_rule()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- Enforce: store_status = ACTIVE ONLY when approval_status = APPROVED
  -- For all other approval statuses, store_status must be INACTIVE
  -- IMPORTANT: Status cannot be set directly - it's always derived from approval_status
  
  -- If approval_status changed, update status accordingly
  IF (OLD.approval_status IS DISTINCT FROM NEW.approval_status) OR TG_OP = 'INSERT' THEN
    IF NEW.approval_status = 'APPROVED'::store_approval_status THEN
      -- When approved, set status to ACTIVE
      NEW.status := 'ACTIVE'::store_status;
    ELSE
      -- For all other approval statuses, set status to INACTIVE
      NEW.status := 'INACTIVE'::store_status;
    END IF;
  ELSIF (OLD.status IS DISTINCT FROM NEW.status) AND (OLD.approval_status IS NOT DISTINCT FROM NEW.approval_status) THEN
    -- If someone tries to change status directly without changing approval_status, revert it
    -- Status must always match approval_status
    IF NEW.approval_status = 'APPROVED'::store_approval_status THEN
      NEW.status := 'ACTIVE'::store_status;
    ELSE
      NEW.status := 'INACTIVE'::store_status;
    END IF;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.enqueue_unified_ticket_automation_job()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  INSERT INTO public.ticket_automation_jobs (ticket_id, trigger_event, status, run_after)
  VALUES (NEW.id, 'ticket_created', 'pending', NOW());
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.ensure_single_active_vehicle()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.is_active = TRUE THEN
    UPDATE rider_vehicles
    SET is_active = FALSE
    WHERE rider_id = NEW.rider_id
      AND id != NEW.id
      AND is_active = TRUE;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.food_finalize_wait_on_ready()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  ready_ts TIMESTAMPTZ;
  became_ready BOOLEAN;
BEGIN
  became_ready :=
    (NEW.order_status = 'READY_FOR_PICKUP' AND OLD.order_status IS DISTINCT FROM 'READY_FOR_PICKUP')
    OR (NEW.prepared_at IS NOT NULL AND OLD.prepared_at IS NULL);

  IF NOT became_ready THEN
    RETURN NEW;
  END IF;

  ready_ts := COALESCE(NEW.prepared_at, NOW());

  IF NEW.rider_reached_pickup_at IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.rider_reached_pickup_at >= ready_ts THEN
    IF NEW.pickup_wait_seconds IS NULL THEN
      NEW.pickup_wait_seconds := 0;
    END IF;
  ELSIF NEW.pickup_wait_seconds IS NULL THEN
    NEW.pickup_wait_seconds := GREATEST(
      0,
      EXTRACT(EPOCH FROM (ready_ts - NEW.rider_reached_pickup_at))::INTEGER
    );
  END IF;

  IF NEW.pickup_timer_started_at IS NULL THEN
    NEW.pickup_timer_started_at := ready_ts;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.food_start_pickup_timer_on_rider_reach()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.rider_reached_pickup_at IS NULL
     OR OLD.rider_reached_pickup_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.prepared_at IS NOT NULL
     AND NEW.order_status IN ('READY_FOR_PICKUP', 'OUT_FOR_DELIVERY') THEN
    IF NEW.pickup_wait_seconds IS NULL THEN
      NEW.pickup_wait_seconds := 0;
    END IF;
    IF NEW.pickup_timer_started_at IS NULL THEN
      NEW.pickup_timer_started_at := NEW.rider_reached_pickup_at;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.generate_formatted_order_id()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
  next_num BIGINT;
  formatted_id TEXT;
BEGIN
  -- Get the next sequential number (start from 100001)
  SELECT COALESCE(MAX(CAST(SUBSTRING(formatted_order_id FROM 4) AS BIGINT)), 100000) + 1
  INTO next_num
  FROM orders_core
  WHERE formatted_order_id IS NOT NULL 
    AND formatted_order_id ~ '^GMF[0-9]+$';
  
  -- Format as GMF + 6-digit number (e.g., GMF100001)
  formatted_id := 'GMF' || LPAD(next_num::TEXT, 6, '0');
  
  RETURN formatted_id;
END;
$function$;
CREATE OR REPLACE FUNCTION public.generate_formatted_order_id(order_id bigint)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
BEGIN
  RETURN 'ORD-' || TO_CHAR(NOW(), 'YYYY') || '-' || LPAD(order_id::TEXT, 6, '0');
END;
$function$;
CREATE OR REPLACE FUNCTION public.generate_formatted_order_id(order_type_val text)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
  prefix TEXT;
  next_num BIGINT;
  formatted_id TEXT;
  lock_key BIGINT;
BEGIN
  prefix := public.get_order_id_prefix(order_type_val);
  -- Serialize per-prefix so concurrent inserts cannot pick the same next number.
  lock_key := hashtext(prefix)::bigint;
  PERFORM pg_advisory_xact_lock(lock_key);

  IF order_type_val = 'food' THEN
    SELECT COALESCE(MAX(CAST(SUBSTRING(formatted_order_id FROM 4) AS BIGINT)), 100000) + 1
    INTO next_num
    FROM public.orders_core
    WHERE formatted_order_id IS NOT NULL
      AND formatted_order_id ~ ('^' || prefix || '[0-9]+$');

    formatted_id := prefix || LPAD(next_num::TEXT, 6, '0');
  ELSE
    SELECT COALESCE(MAX(CAST(SUBSTRING(formatted_order_id FROM 4) AS BIGINT)), 10000) + 1
    INTO next_num
    FROM public.orders_core
    WHERE formatted_order_id IS NOT NULL
      AND formatted_order_id ~ ('^' || prefix || '[0-9]+$');

    formatted_id := prefix || LPAD(next_num::TEXT, 5, '0');
  END IF;

  RETURN formatted_id;
END;
$function$;
CREATE OR REPLACE FUNCTION public.generate_four_digit_otp()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_otp text;
BEGIN
  v_otp := lpad((floor(random() * 9000) + 1000)::text, 4, '0');
  RETURN v_otp;
END;
$function$;
CREATE OR REPLACE FUNCTION public.generate_ticket_id()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  year_part TEXT;
  sequence_num INTEGER;
  ticket_prefix TEXT := 'TKT';
BEGIN
  year_part := TO_CHAR(NOW(), 'YYYY');
  
  -- Get next sequence number for this year
  SELECT COALESCE(MAX(CAST(SUBSTRING(ticket_id FROM '\d+$') AS INTEGER)), 0) + 1
  INTO sequence_num
  FROM unified_tickets
  WHERE ticket_id LIKE ticket_prefix || '-' || year_part || '-%';
  
  -- Generate ticket ID: TKT-YYYY-NNNNNN
  NEW.ticket_id := ticket_prefix || '-' || year_part || '-' || LPAD(sequence_num::TEXT, 6, '0');
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.generate_unique_order_otps(p_order_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_pickup text;
  v_delivery text;
  v_rto text;
  v_token text;
  v_formatted text;
  v_core_text text;
BEGIN
  IF (SELECT pickup_otp FROM public.orders_core WHERE id = p_order_id) IS NOT NULL THEN
    RETURN;
  END IF;

  LOOP
    v_pickup := public.generate_four_digit_otp();
    v_delivery := public.generate_four_digit_otp();
    v_rto := public.generate_four_digit_otp();
    EXIT WHEN v_pickup <> v_delivery AND v_pickup <> v_rto AND v_delivery <> v_rto;
  END LOOP;

  SELECT order_id, formatted_order_id
  INTO v_core_text, v_formatted
  FROM public.orders_core
  WHERE id = p_order_id;

  v_token := 'PV-' || upper(
    COALESCE(NULLIF(btrim(v_formatted), ''), NULLIF(btrim(v_core_text), ''), 'ORD' || p_order_id::text)
  ) || '-' || substr(md5(p_order_id::text || ':' || COALESCE(v_core_text, '')), 1, 10);

  UPDATE public.orders_core
  SET pickup_otp = v_pickup, delivery_otp = v_delivery, rto_otp = v_rto, updated_at = now()
  WHERE id = p_order_id;

  UPDATE public.orders_food
  SET
    pickup_otp = v_pickup,
    delivery_otp = v_delivery,
    rto_otp = v_rto,
    pickup_verification_token = COALESCE(pickup_verification_token, v_token),
    updated_at = now()
  WHERE order_id = p_order_id
     OR core_order_id = v_core_text;

  INSERT INTO public.order_food_otps (order_id, otp_code, otp_type)
  VALUES
    (p_order_id, v_pickup, 'PICKUP'),
    (p_order_id, v_delivery, 'DELIVERY'),
    (p_order_id, v_rto, 'RTO')
  ON CONFLICT (order_id, otp_type) DO UPDATE SET
    otp_code = EXCLUDED.otp_code,
    attempt_count = 0,
    updated_at = now();
END;
$function$;
CREATE OR REPLACE FUNCTION public.generate_unique_rider_referral_code()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_code TEXT;
  v_exists BOOLEAN;
  v_attempts INTEGER := 0;
  v_max_attempts INTEGER := 100;
  v_chars TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- Excludes confusing chars (0, O, I, 1)
  v_code_length INTEGER := 6; -- Length of random part (total will be "RIDER" + 6 chars = 11 chars)
  v_random_part TEXT := '';
  v_i INTEGER;
BEGIN
  -- Generate referral code with format: RIDER + random alphanumeric
  LOOP
    -- Generate random alphanumeric part
    v_random_part := '';
    FOR v_i IN 1..v_code_length LOOP
      v_random_part := v_random_part || substr(v_chars, floor(random() * length(v_chars) + 1)::INTEGER, 1);
    END LOOP;
    
    -- Combine prefix with random part
    v_code := 'RIDER' || v_random_part;
    
    -- Check if code already exists
    SELECT EXISTS (
      SELECT 1 FROM riders 
      WHERE referral_code = v_code
    ) INTO v_exists;
    
    -- If code doesn't exist, we're done
    EXIT WHEN NOT v_exists;
    
    -- Increment attempts counter
    v_attempts := v_attempts + 1;
    
    -- Safety check to prevent infinite loop
    IF v_attempts >= v_max_attempts THEN
      -- Fallback: Use rider ID + timestamp for uniqueness
      v_code := 'RIDER' || to_char(EXTRACT(EPOCH FROM NOW())::BIGINT, 'FM9999999999') || 
                substr(v_chars, floor(random() * length(v_chars) + 1)::INTEGER, 1);
      EXIT;
    END IF;
  END LOOP;
  
  RETURN v_code;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_order_id_prefix(order_type_val text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
BEGIN
  CASE order_type_val
    WHEN 'food' THEN RETURN 'GMF';
    WHEN 'parcel' THEN RETURN 'GMC';
    WHEN 'person_ride' THEN RETURN 'GMP';
    WHEN 'ride' THEN RETURN 'GMP';
    WHEN '3pl' THEN RETURN 'GM3';
    ELSE RETURN 'GMF';
  END CASE;
END;
$function$;
CREATE OR REPLACE FUNCTION public.gm_allocate_kot_number(p_store_id bigint)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_next bigint;
BEGIN
  IF p_store_id IS NULL THEN
    RETURN 'K-' || lpad((floor(random() * 9999) + 1)::text, 4, '0');
  END IF;

  INSERT INTO store_kot_counters (store_id, last_value, updated_at)
  VALUES (p_store_id, 1, now())
  ON CONFLICT (store_id) DO UPDATE
    SET last_value = store_kot_counters.last_value + 1,
        updated_at = now()
  RETURNING last_value INTO v_next;

  RETURN 'K-' || lpad(v_next::text, 4, '0');
END
$function$;
CREATE OR REPLACE FUNCTION public.gm_expire_order_pickup_token(p_order_core_id bigint)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
BEGIN
  UPDATE order_pickup_tokens
  SET status = 'EXPIRED',
      expires_at = COALESCE(expires_at, now()),
      updated_at = now()
  WHERE order_id = p_order_core_id
    AND status IN ('ACTIVE', 'USED', 'EXPIRED');
END
$function$;
CREATE OR REPLACE FUNCTION public.gm_financial_year(ts timestamp with time zone)
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  SELECT CASE
    WHEN EXTRACT(MONTH FROM (ts AT TIME ZONE 'Asia/Kolkata')) >= 4
      THEN to_char((ts AT TIME ZONE 'Asia/Kolkata'), 'YYYY') || '-' ||
           to_char(((ts AT TIME ZONE 'Asia/Kolkata') + interval '1 year'), 'YY')
    ELSE to_char(((ts AT TIME ZONE 'Asia/Kolkata') - interval '1 year'), 'YYYY') || '-' ||
         to_char((ts AT TIME ZONE 'Asia/Kolkata'), 'YY')
  END
$function$;
CREATE OR REPLACE FUNCTION public.gm_generate_pickup_token()
 RETURNS text
 LANGUAGE sql
AS $function$
  SELECT replace(replace(replace(encode(gen_random_bytes(24), 'base64'), '+', '-'), '/', '_'), '=', '')
$function$;
CREATE OR REPLACE FUNCTION public.handle_orders_food_cancellation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_order_core_id BIGINT;
BEGIN
  -- Only process if status changed to CANCELLED
  IF NEW.order_status = 'CANCELLED' AND (OLD.order_status IS NULL OR OLD.order_status != 'CANCELLED') THEN
    v_order_core_id := NEW.order_id;
    
    -- Update orders_core with cancellation details
    UPDATE orders_core
    SET 
      cancelled_at = COALESCE(NEW.cancelled_at, NOW()),
      cancelled_by = NEW.cancelled_by,
      cancelled_by_id = NEW.cancelled_by_id,
      cancelled_by_type = COALESCE(NEW.cancelled_by_type, 'store'),
      cancellation_reason_id = NEW.cancellation_reason_id,
      cancellation_details = NEW.cancellation_details,
      status = 'cancelled'::order_status_type,
      current_status = 'CANCELLED',
      updated_at = NOW()
    WHERE id = v_order_core_id;
    
    -- Set cancelled_at if not set
    IF NEW.cancelled_at IS NULL THEN
      NEW.cancelled_at := NOW();
    END IF;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.log_ticket_activity()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_actor_type public.unified_ticket_source;
  v_actor_id   BIGINT;
  v_actor_name TEXT;
  v_has_actor  BOOLEAN;
BEGIN
  -- An API-driven change stamps the acting user on the same UPDATE, so a fresh
  -- last_updated_at is what distinguishes "a person did this" from a background
  -- job or a direct SQL edit.
  v_has_actor := NEW.last_updated_by_user_id IS NOT NULL
                 AND NEW.last_updated_at IS DISTINCT FROM OLD.last_updated_at;

  IF v_has_actor THEN
    v_actor_type := 'AGENT'::public.unified_ticket_source;
    v_actor_id   := NEW.last_updated_by_user_id;
    v_actor_name := COALESCE(NEW.last_updated_by_name, NEW.last_updated_by_email, 'Agent');
  ELSE
    v_actor_type := 'SYSTEM'::public.unified_ticket_source;
    v_actor_id   := NULL;
    v_actor_name := 'System';
  END IF;

  IF OLD.status IS DISTINCT FROM NEW.status THEN
    INSERT INTO public.unified_ticket_activities (
      ticket_id, activity_type, activity_description, actor_type, actor_id, actor_name, old_value, new_value
    ) VALUES (
      NEW.id,
      'STATUS_CHANGED',
      'Status changed from ' || COALESCE(OLD.status::text, '-') || ' to ' || COALESCE(NEW.status::text, '-'),
      v_actor_type, v_actor_id, v_actor_name,
      jsonb_build_object('status', OLD.status),
      jsonb_build_object('status', NEW.status)
    );
  END IF;

  IF OLD.priority IS DISTINCT FROM NEW.priority THEN
    INSERT INTO public.unified_ticket_activities (
      ticket_id, activity_type, activity_description, actor_type, actor_id, actor_name, old_value, new_value
    ) VALUES (
      NEW.id,
      'PRIORITY_CHANGED',
      'Priority changed from ' || COALESCE(OLD.priority::text, '-') || ' to ' || COALESCE(NEW.priority::text, '-'),
      v_actor_type, v_actor_id, v_actor_name,
      jsonb_build_object('priority', OLD.priority),
      jsonb_build_object('priority', NEW.priority)
    );
  END IF;

  IF OLD.assigned_to_agent_id IS DISTINCT FROM NEW.assigned_to_agent_id THEN
    INSERT INTO public.unified_ticket_activities (
      ticket_id, activity_type, activity_description, actor_type, actor_id, actor_name, old_value, new_value
    ) VALUES (
      NEW.id,
      CASE WHEN NEW.assigned_to_agent_id IS NOT NULL THEN 'ASSIGNED' ELSE 'UNASSIGNED' END,
      CASE WHEN NEW.assigned_to_agent_id IS NOT NULL
        THEN 'Assigned to ' || COALESCE(NEW.assigned_to_agent_name, 'agent')
        ELSE 'Unassigned'
      END,
      v_actor_type, v_actor_id, v_actor_name,
      jsonb_build_object('assigned_to_agent_id', OLD.assigned_to_agent_id),
      jsonb_build_object('assigned_to_agent_id', NEW.assigned_to_agent_id)
    );
  END IF;

  IF OLD.group_id IS DISTINCT FROM NEW.group_id THEN
    INSERT INTO public.unified_ticket_activities (
      ticket_id, activity_type, activity_description, actor_type, actor_id, actor_name, old_value, new_value
    ) VALUES (
      NEW.id,
      'GROUP_CHANGED',
      'Group changed from ' || COALESCE(OLD.group_id::text, '-') || ' to ' || COALESCE(NEW.group_id::text, '-'),
      v_actor_type, v_actor_id, v_actor_name,
      jsonb_build_object('group_id', OLD.group_id),
      jsonb_build_object('group_id', NEW.group_id)
    );
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.merchant_store_bank_accounts_set_primary()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- When a row is marked primary for a store, clear primary flag on all
  -- other rows for the same store before the UNIQUE index is checked.
  IF NEW.is_primary = TRUE THEN
    UPDATE merchant_store_bank_accounts
    SET is_primary = FALSE
    WHERE store_id = NEW.store_id
      AND id <> NEW.id
      AND is_primary = TRUE;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.merchant_stores_force_closed_when_delisted()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.delisted_at IS NOT NULL
     OR UPPER(COALESCE(NEW.approval_status::text, '')) = 'DELISTED' THEN
    NEW.is_active := FALSE;
    NEW.is_accepting_orders := FALSE;
    NEW.is_available := FALSE;
    NEW.operational_status := 'CLOSED'::store_operational_status;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.merchant_stores_search_vector_fn()
 RETURNS trigger
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
BEGIN
  NEW.search_vector := to_tsvector('simple',
    coalesce(NEW.store_name, '') || ' ' ||
    coalesce(NEW.store_display_name, '') || ' ' ||
    coalesce(array_to_string(NEW.cuisine_types, ' '), '')
  );
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.merchant_wallet_ledger_deny_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'merchant_wallet_ledger is immutable (operation=%)', TG_OP;
END;
$function$;
CREATE OR REPLACE FUNCTION public.order_timelines_insert_created()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  INSERT INTO public.order_timelines (order_id, status, previous_status, actor_type, occurred_at)
  VALUES (NEW.id, 'Created', NULL, 'system', NEW.created_at);
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.orders_core_sync_delivery_economics()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.delivery_fee_gross := COALESCE(
    NULLIF(NEW.billing_snapshot ->> 'delivery_fee_gross', '')::numeric,
    NULLIF(NEW.billing_snapshot ->> 'delivery_fee', '')::numeric,
    NEW.fare_amount,
    0
  );
  NEW.delivery_subsidy := COALESCE(
    NULLIF(NEW.billing_snapshot ->> 'delivery_subsidy', '')::numeric,
    0
  );
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.orders_food_otp_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_core_pk bigint;
BEGIN
  v_core_pk := public.orders_food_resolve_core_pk(NEW.order_id, NEW.core_order_id);
  IF v_core_pk IS NOT NULL THEN
    PERFORM public.generate_unique_order_otps(v_core_pk);
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.orders_food_resolve_core_pk(p_order_id bigint, p_core_order_id text)
 RETURNS bigint
 LANGUAGE sql
 STABLE
AS $function$
  SELECT COALESCE(
    p_order_id,
    (SELECT id FROM public.orders_core WHERE order_id = p_core_order_id LIMIT 1)
  );
$function$;
CREATE OR REPLACE FUNCTION public.purge_offer_records_for_deleted_core_order()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_digits bigint;
  v_offer_ids bigint[];
BEGIN
  v_digits := NULLIF(regexp_replace(COALESCE(OLD.order_id, ''), '\D', '', 'g'), '')::bigint;

  SELECT COALESCE(array_agg(DISTINCT x.offer_id), ARRAY[]::bigint[])
  INTO v_offer_ids
  FROM (
    SELECT oa.merchant_offer_id AS offer_id
    FROM public.offer_order_applications oa
    WHERE oa.merchant_offer_id IS NOT NULL
      AND (oa.order_id = OLD.id OR (v_digits IS NOT NULL AND oa.order_id = v_digits))
    UNION
    SELECT u.offer_id
    FROM public.merchant_offer_usages u
    WHERE u.offer_id IS NOT NULL
      AND (u.order_id = OLD.id OR (v_digits IS NOT NULL AND u.order_id = v_digits))
  ) x;

  DELETE FROM public.offer_order_applications oa
  WHERE oa.order_id = OLD.id
     OR (v_digits IS NOT NULL AND oa.order_id = v_digits);

  DELETE FROM public.merchant_offer_usages u
  WHERE u.order_id = OLD.id
     OR (v_digits IS NOT NULL AND u.order_id = v_digits);

  IF to_regclass('public.platform_offer_usages') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM public.platform_offer_usages pou
      WHERE pou.order_id = $1
         OR pou.order_id_text = $2
         OR ($3::bigint IS NOT NULL AND pou.order_id = $3)
    $q$ USING OLD.id, OLD.order_id, v_digits;
  END IF;

  IF cardinality(v_offer_ids) > 0 THEN
    UPDATE public.merchant_offers mo
    SET current_uses = COALESCE((
      SELECT COUNT(DISTINCT oa.order_id)::int
      FROM public.offer_order_applications oa
      WHERE oa.merchant_offer_id = mo.id
        AND oa.offer_source = 'MERCHANT'
    ), 0)
    WHERE mo.id = ANY(v_offer_ids);
  END IF;

  RETURN OLD;
END;
$function$;
CREATE OR REPLACE FUNCTION public.push_food_order_from_orders_core()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_raw TEXT;
  v_order_status TEXT;
  v_item_count INTEGER;
  v_delivery_list jsonb;
  v_merchant_list jsonb;
  v_scheduled boolean;
  v_window_secs INTEGER;
  v_deadline TIMESTAMPTZ;
BEGIN
  IF NEW.order_id IS NOT NULL AND NEW.order_type = 'food' THEN
    v_raw := UPPER(COALESCE(NULLIF(TRIM(NEW.current_status), ''), 'PLACED'));

    v_order_status := CASE
      WHEN v_raw IN (
        'PLACED', 'ORDER_RECEIVED', 'ORDER_PLACED', 'NEW', 'CREATED',
        'BILL READY', 'PAYMENT INITIATED AT', 'PYMT ASSIGN RX', 'PAYMENT DONE'
      ) THEN 'CREATED'
      WHEN v_raw = 'ACCEPTED' THEN 'ACCEPTED'
      WHEN v_raw = 'PREPARING' THEN 'PREPARING'
      WHEN v_raw = 'READY_FOR_PICKUP' THEN 'READY_FOR_PICKUP'
      WHEN v_raw IN ('OUT_FOR_DELIVERY', 'PICKED_UP', 'IN_TRANSIT', 'ON_THE_WAY') THEN 'OUT_FOR_DELIVERY'
      WHEN v_raw = 'DELIVERED' THEN 'DELIVERED'
      WHEN v_raw IN ('RTO', 'FAILED') THEN 'RTO'
      WHEN v_raw = 'CANCELLED' THEN 'CANCELLED'
      ELSE 'CREATED'
    END;

    SELECT COALESCE(SUM((elem->>'quantity')::int), 0)::int
    INTO v_item_count
    FROM jsonb_array_elements(COALESCE(NEW.items, '[]'::jsonb)) elem;

    v_delivery_list := COALESCE(NEW.delivery_instructions_list, '[]'::jsonb);
    IF v_delivery_list = '[]'::jsonb AND NEW.checkout_metadata IS NOT NULL THEN
      v_delivery_list := COALESCE(
        (
          SELECT jsonb_agg(trimmed)
          FROM (
            SELECT trim(both from elem) AS trimmed
            FROM unnest(
              ARRAY[
                NULLIF(trim(NEW.checkout_metadata->>'deliveryInstructions'), ''),
                CASE WHEN (NEW.checkout_metadata->>'leaveAtDoor')::boolean IS TRUE THEN 'Leave at door' END,
                CASE WHEN (NEW.checkout_metadata->>'dontRingBell')::boolean IS TRUE THEN 'Do not ring bell' END,
                CASE WHEN (NEW.checkout_metadata->>'avoidCalling')::boolean IS TRUE THEN 'Avoid calling' END
              ]
            ) AS elem
            WHERE elem IS NOT NULL AND trim(elem) <> ''
          ) s
        ),
        '[]'::jsonb
      );
    END IF;

    v_merchant_list := COALESCE(NEW.merchant_instructions_list, '[]'::jsonb);
    IF v_merchant_list = '[]'::jsonb AND NEW.checkout_metadata IS NOT NULL THEN
      v_merchant_list := COALESCE(
        (
          SELECT jsonb_agg(trimmed)
          FROM (
            SELECT trim(both from elem) AS trimmed
            FROM unnest(
              ARRAY[
                NULLIF(trim(NEW.checkout_metadata->>'restaurantNote'), ''),
                CASE WHEN (NEW.checkout_metadata->>'skipCutlery')::boolean IS TRUE THEN 'Don''t send cutlery' END
              ]
            ) AS elem
            WHERE elem IS NOT NULL AND trim(elem) <> ''
          ) s
        ),
        '[]'::jsonb
      );
    END IF;

    v_scheduled := COALESCE(
      NEW.is_scheduled_order,
      (
        NEW.checkout_metadata IS NOT NULL
        AND NULLIF(trim(NEW.checkout_metadata->>'scheduledDeliverySummary'), '') IS NOT NULL
      ),
      false
    );

    v_window_secs := public.compute_merchant_acceptance_window_seconds(NEW.merchant_store_id);
    v_deadline := public.compute_merchant_acceptance_deadline(NEW.merchant_store_id, now());

    IF EXISTS (
      SELECT 1 FROM public.orders_food
      WHERE order_id = NEW.id
         OR (NEW.order_id IS NOT NULL AND core_order_id = NEW.order_id)
    ) THEN
      UPDATE public.orders_food SET
        order_id = NEW.id,
        core_order_id = NEW.order_id,
        merchant_store_id = NEW.merchant_store_id,
        merchant_parent_id = NEW.merchant_parent_id,
        customer_id = NEW.customer_id,
        food_items_count = COALESCE(NULLIF(v_item_count, 0), food_items_count),
        food_items_total_value = NEW.grand_total,
        items = COALESCE(NEW.items, items),
        delivery_instructions_list = v_delivery_list,
        merchant_instructions_list = v_merchant_list,
        is_scheduled_order = v_scheduled,
        delivery_instructions = (
          SELECT string_agg(value, ' | ')
          FROM jsonb_array_elements_text(v_delivery_list) AS t(value)
        ),
        order_status = CASE
          WHEN UPPER(COALESCE(orders_food.order_status, '')) IN ('CANCELLED', 'DELIVERED', 'RTO')
            AND v_order_status = 'CREATED'
          THEN orders_food.order_status
          ELSE v_order_status
        END,
        formatted_order_id = COALESCE(NEW.formatted_order_id, formatted_order_id),
        merchant_acceptance_window_seconds = COALESCE(
          orders_food.merchant_acceptance_window_seconds,
          v_window_secs
        ),
        merchant_acceptance_deadline_at = COALESCE(
          orders_food.merchant_acceptance_deadline_at,
          v_deadline
        ),
        updated_at = now()
      WHERE order_id = NEW.id
         OR (NEW.order_id IS NOT NULL AND core_order_id = NEW.order_id);
    ELSE
      INSERT INTO public.orders_food (
        order_id,
        core_order_id,
        merchant_store_id,
        merchant_parent_id,
        customer_id,
        food_items_count,
        food_items_total_value,
        items,
        delivery_instructions_list,
        merchant_instructions_list,
        is_scheduled_order,
        delivery_instructions,
        order_status,
        formatted_order_id,
        merchant_acceptance_window_seconds,
        merchant_acceptance_deadline_at,
        created_at,
        updated_at
      )
      VALUES (
        NEW.id,
        NEW.order_id,
        NEW.merchant_store_id,
        NEW.merchant_parent_id,
        NEW.customer_id,
        NULLIF(v_item_count, 0),
        NEW.grand_total,
        NEW.items,
        v_delivery_list,
        v_merchant_list,
        v_scheduled,
        (
          SELECT string_agg(value, ' | ')
          FROM jsonb_array_elements_text(v_delivery_list) AS t(value)
        ),
        v_order_status,
        NEW.formatted_order_id,
        v_window_secs,
        v_deadline,
        now(),
        now()
      );
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.recalc_order_eta(p_order_id text, p_order_source text DEFAULT 'orders_core'::text, p_trigger_event text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_distance_km NUMERIC(8,2);
  v_eta_seconds INTEGER;
  v_status TEXT;
BEGIN
  -- Single source: orders_core (by order_id or id/formatted_order_id). core_orders is deprecated/dropped.
  SELECT distance_km, current_status INTO v_distance_km, v_status
  FROM public.orders_core
  WHERE order_id = p_order_id OR id::TEXT = p_order_id OR formatted_order_id = p_order_id
  LIMIT 1;

  v_distance_km := COALESCE(v_distance_km, 5);
  v_eta_seconds := 600;

  IF v_status IN ('PREPARING', 'ORDER_RECEIVED', 'ACCEPTED') THEN
    v_eta_seconds := 900 + (v_distance_km * 180)::INTEGER;
  ELSIF v_status = 'READY_FOR_PICKUP' THEN
    v_eta_seconds := 300 + (v_distance_km * 180)::INTEGER;
  ELSIF v_status = 'OUT_FOR_DELIVERY' THEN
    v_eta_seconds := (v_distance_km * 180)::INTEGER;
  ELSIF v_status = 'DELIVERED' THEN
    v_eta_seconds := 0;
  END IF;

  INSERT INTO public.order_eta_snapshots (order_id, order_source, eta_seconds, trigger_event, distance_km)
  VALUES (p_order_id, p_order_source, v_eta_seconds, p_trigger_event, v_distance_km);

  RETURN v_eta_seconds;
END;
$function$;
CREATE OR REPLACE FUNCTION public.refresh_store_customer_visible_menu(p_store_id bigint)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_has boolean;
BEGIN
  IF p_store_id IS NULL OR p_store_id <= 0 THEN
    RETURN;
  END IF;
  v_has := public.store_has_customer_visible_menu(p_store_id);
  UPDATE public.merchant_stores
  SET has_customer_visible_menu = v_has,
      updated_at = NOW()
  WHERE id = p_store_id
    AND has_customer_visible_menu IS DISTINCT FROM v_has;
END;
$function$;
CREATE OR REPLACE FUNCTION public.rider_vehicles_enforce_max_two()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  live_count integer;
BEGIN
  SELECT COUNT(*)::int INTO live_count
  FROM public.rider_vehicles
  WHERE rider_id = NEW.rider_id
    AND deleted_at IS NULL
    AND COALESCE(vehicle_active_status, 'active') <> 'retired';
  IF live_count > 2 THEN
    RAISE EXCEPTION 'MAX_VEHICLES'
      USING ERRCODE = 'P0001',
            HINT = 'A rider may have at most two live vehicles.';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.set_formatted_order_id()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.formatted_order_id IS NULL AND NEW.order_type IS NOT NULL THEN
    NEW.formatted_order_id := public.generate_formatted_order_id(NEW.order_type::TEXT);
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.set_order_derived_fields()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  p_lat DOUBLE PRECISION;
  p_lon DOUBLE PRECISION;
  d_lat DOUBLE PRECISION;
  d_lon DOUBLE PRECISION;
BEGIN
  -- 1) current_status: set immediately after order creation
  IF NEW.current_status IS NULL OR NEW.current_status = '' THEN
    NEW.current_status := 'CREATED';
  END IF;

  -- 2) merchant_parent_id, pickup address and coords from merchant_stores (never from frontend)
  IF NEW.merchant_store_id IS NOT NULL THEN
    SELECT ms.parent_id,
           ms.full_address,
           ms.latitude,
           ms.longitude
      INTO NEW.merchant_parent_id,
           NEW.pickup_address_normalized,
           p_lat,
           p_lon
      FROM merchant_stores ms
     WHERE ms.id = NEW.merchant_store_id;

    IF FOUND AND p_lat IS NOT NULL AND p_lon IS NOT NULL THEN
      NEW.pickup_address_geocoded := json_build_object('lat', p_lat, 'lng', p_lon)::TEXT;
    END IF;
  END IF;

  -- 3) drop_address_normalized & drop_address_geocoded from existing NEW values (already from customer address)
  IF NEW.drop_address_raw IS NOT NULL AND TRIM(NEW.drop_address_raw) != '' THEN
    NEW.drop_address_normalized := TRIM(NEW.drop_address_raw);
  END IF;
  BEGIN
    d_lat := NEW.drop_lat::DOUBLE PRECISION;
    d_lon := NEW.drop_lon::DOUBLE PRECISION;
    IF d_lat IS NOT NULL AND d_lon IS NOT NULL THEN
      NEW.drop_address_geocoded := json_build_object('lat', d_lat, 'lng', d_lon)::TEXT;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- 4) distance_km: Haversine server-side (never trust frontend)
  BEGIN
    p_lat := COALESCE(
      (SELECT ms.latitude::DOUBLE PRECISION FROM merchant_stores ms WHERE ms.id = NEW.merchant_store_id),
      NEW.pickup_lat::DOUBLE PRECISION
    );
    p_lon := COALESCE(
      (SELECT ms.longitude::DOUBLE PRECISION FROM merchant_stores ms WHERE ms.id = NEW.merchant_store_id),
      NEW.pickup_lon::DOUBLE PRECISION
    );
    d_lat := NEW.drop_lat::DOUBLE PRECISION;
    d_lon := NEW.drop_lon::DOUBLE PRECISION;
    IF p_lat IS NOT NULL AND p_lon IS NOT NULL AND d_lat IS NOT NULL AND d_lon IS NOT NULL THEN
      NEW.distance_km := ROUND(
        6371 * acos(
          LEAST(1, GREATEST(-1,
            cos(radians(p_lat)) * cos(radians(d_lat)) * cos(radians(d_lon) - radians(p_lon))
            + sin(radians(p_lat)) * sin(radians(d_lat))
          ))
        )::NUMERIC,
        2
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.store_has_customer_visible_menu(p_store_id bigint)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.merchant_menu_items mmi
    LEFT JOIN public.merchant_menu_categories c
      ON c.id = mmi.category_id
     AND c.store_id = mmi.store_id
     AND COALESCE(c.is_deleted, FALSE) = FALSE
    WHERE mmi.store_id = p_store_id
      AND COALESCE(mmi.is_deleted, FALSE) = FALSE
      AND mmi.is_active IS TRUE
      AND mmi.approval_status::text IN ('APPROVED', 'PENDING')
      AND COALESCE(mmi.is_locked_by_plan, FALSE) = FALSE
      AND NOT (
        COALESCE(mmi.out_of_stock_manual, FALSE) = TRUE
        OR (mmi.out_of_stock_until IS NOT NULL AND mmi.out_of_stock_until > NOW())
        OR (
          (COALESCE(c.out_of_stock_manual, FALSE) = TRUE
            OR (c.out_of_stock_until IS NOT NULL AND c.out_of_stock_until > NOW()))
          AND c.out_of_stock_updated_at IS NOT NULL
          AND mmi.out_of_stock_updated_at IS NOT NULL
          AND c.out_of_stock_updated_at = mmi.out_of_stock_updated_at
        )
        OR (
          COALESCE(mmi.out_of_stock_manual, FALSE) = FALSE
          AND mmi.out_of_stock_until IS NULL
          AND mmi.in_stock IS FALSE
          AND mmi.out_of_stock_updated_at IS NULL
        )
      )
  );
$function$;
CREATE OR REPLACE FUNCTION public.sync_food_pickup_on_core_in_transit()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status
     AND lower(trim(coalesce(NEW.status::text, ''))) IN ('in_transit', 'dispatched')
  THEN
    UPDATE public.orders_food
    SET
      order_status = CASE
        WHEN upper(replace(replace(trim(coalesce(order_status, '')), ' ', '_'), '-', '_'))
          IN ('DELIVERED', 'CANCELLED', 'CANCELED')
          THEN order_status
        ELSE 'OUT_FOR_DELIVERY'
      END,
      dispatched_at = COALESCE(dispatched_at, NOW()),
      rider_picked_up_at = COALESCE(rider_picked_up_at, NOW()),
      handed_over_to_rider_at = COALESCE(handed_over_to_rider_at, NOW()),
      updated_at = NOW()
    WHERE order_id = NEW.id;

    UPDATE public.order_rider_assignments
    SET
      picked_up_at = COALESCE(picked_up_at, NOW()),
      updated_at = NOW()
    WHERE (order_core_id = NEW.id OR order_id = NEW.id)
      AND rider_id IS NOT NULL
      AND cancelled_at IS NULL
      AND unassigned_at IS NULL
      AND picked_up_at IS NULL
      AND upper(coalesce(assignment_status::text, '')) NOT IN (
        'CANCELLED', 'REJECTED', 'UNASSIGNED'
      );
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_food_rider_picked_up_from_assignment()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  core_pk BIGINT;
  timer_started TIMESTAMPTZ;
BEGIN
  IF NEW.picked_up_at IS NOT NULL THEN
    core_pk := COALESCE(NEW.order_core_id, NEW.order_id);

    SELECT pickup_timer_started_at
    INTO timer_started
    FROM public.orders_food
    WHERE order_id = core_pk
    LIMIT 1;

    UPDATE public.orders_food
    SET
      rider_picked_up_at = COALESCE(rider_picked_up_at, NEW.picked_up_at),
      dispatched_at = COALESCE(dispatched_at, NEW.picked_up_at),
      rider_reached_pickup_at = COALESCE(rider_reached_pickup_at, NEW.reached_merchant_at),
      pickup_duration_seconds = CASE
        WHEN pickup_duration_seconds IS NULL AND timer_started IS NOT NULL THEN
          GREATEST(0, EXTRACT(EPOCH FROM (NEW.picked_up_at - timer_started))::INTEGER)
        ELSE pickup_duration_seconds
      END,
      updated_at = now()
    WHERE order_id = core_pk;

    UPDATE public.orders_core
    SET
      rider_picked_up_at = COALESCE(rider_picked_up_at, NEW.picked_up_at),
      actual_pickup_time = COALESCE(actual_pickup_time, NEW.picked_up_at),
      updated_at = now()
    WHERE id = core_pk;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_food_rider_reached_pickup_from_assignment()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.reached_merchant_at IS NOT NULL THEN
    UPDATE public.orders_food
    SET
      rider_reached_pickup_at = COALESCE(rider_reached_pickup_at, NEW.reached_merchant_at),
      updated_at = now()
    WHERE order_id = COALESCE(NEW.order_core_id, NEW.order_id);
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_formatted_order_id_to_food()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- Update orders_food when orders_core formatted_order_id changes
  UPDATE orders_food
  SET formatted_order_id = NEW.formatted_order_id
  WHERE order_id = NEW.id;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_merchant_coupons_parent_merchant_id()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    SELECT parent_merchant_id INTO NEW.parent_merchant_id
    FROM merchant_parents
    WHERE id = NEW.parent_id;
  ELSE
    NEW.parent_merchant_id := NULL;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_merchant_store_commission_rules_parent_merchant_id()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    SELECT parent_merchant_id INTO NEW.parent_merchant_id
    FROM merchant_parents
    WHERE id = NEW.parent_id;
  ELSE
    NEW.parent_merchant_id := NULL;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_merchant_store_payouts_parent_merchant_id()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    SELECT parent_merchant_id INTO NEW.parent_merchant_id
    FROM merchant_parents
    WHERE id = NEW.parent_id;
  ELSE
    NEW.parent_merchant_id := NULL;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_merchant_stores_parent_merchant_id()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    SELECT parent_merchant_id INTO NEW.parent_merchant_id
    FROM merchant_parents
    WHERE id = NEW.parent_id;
  ELSE
    NEW.parent_merchant_id := NULL;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_merchant_users_parent_merchant_id()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    SELECT parent_merchant_id INTO NEW.parent_merchant_id
    FROM merchant_parents
    WHERE id = NEW.parent_id;
  ELSE
    NEW.parent_merchant_id := NULL;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_orders_food_customer_rider_details()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_core_pk bigint;
  v_customer_id BIGINT;
  v_customer_name TEXT;
  v_customer_phone TEXT;
  v_customer_email TEXT;
  v_rider_id INTEGER;
  v_rider_name TEXT;
  v_rider_phone TEXT;
  v_store_name TEXT;
  v_store_phone TEXT;
  v_prep_min INTEGER;
BEGIN
  v_core_pk := public.orders_food_resolve_core_pk(NEW.order_id, NEW.core_order_id);
  IF v_core_pk IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.order_id IS NULL THEN
    NEW.order_id := v_core_pk;
  END IF;

  SELECT
    oc.customer_id,
    c.full_name,
    c.primary_mobile,
    c.email,
    oc.rider_id,
    r.name,
    r.mobile,
    COALESCE(ms.store_display_name, ms.store_name),
    COALESCE(ms.store_phones[1], ms.store_phones[2]),
    ms.avg_preparation_time_minutes
  INTO
    v_customer_id,
    v_customer_name,
    v_customer_phone,
    v_customer_email,
    v_rider_id,
    v_rider_name,
    v_rider_phone,
    v_store_name,
    v_store_phone,
    v_prep_min
  FROM orders_core oc
  LEFT JOIN customers c ON c.id = oc.customer_id
  LEFT JOIN riders r ON r.id = oc.rider_id
  LEFT JOIN merchant_stores ms ON ms.id = oc.merchant_store_id
  WHERE oc.id = v_core_pk;

  NEW.customer_id := COALESCE(NEW.customer_id, v_customer_id);
  NEW.customer_name := COALESCE(NEW.customer_name, v_customer_name);
  NEW.customer_phone := COALESCE(NEW.customer_phone, v_customer_phone);
  NEW.customer_email := COALESCE(NEW.customer_email, v_customer_email);
  NEW.rider_id := COALESCE(NEW.rider_id, v_rider_id);
  NEW.rider_name := COALESCE(NEW.rider_name, v_rider_name);
  NEW.rider_phone := COALESCE(NEW.rider_phone, v_rider_phone);
  NEW.restaurant_name := COALESCE(NEW.restaurant_name, v_store_name);
  NEW.restaurant_phone := COALESCE(NEW.restaurant_phone, v_store_phone);
  NEW.preparation_time_minutes := COALESCE(NEW.preparation_time_minutes, v_prep_min);

  IF NEW.formatted_order_id IS NULL THEN
    SELECT formatted_order_id INTO NEW.formatted_order_id
    FROM orders_core WHERE id = v_core_pk;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_orders_food_items()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_core_pk bigint;
  v_items JSONB;
  v_text_order_id text;
BEGIN
  IF NEW.items IS NOT NULL THEN
    RETURN NEW;
  END IF;

  v_core_pk := public.orders_food_resolve_core_pk(NEW.order_id, NEW.core_order_id);
  IF v_core_pk IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT items, order_id INTO v_items, v_text_order_id
  FROM orders_core WHERE id = v_core_pk;

  IF v_items IS NOT NULL THEN
    NEW.items := v_items;
    RETURN NEW;
  END IF;

  IF v_text_order_id IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'item_id', menu_item_id,
        'item_name', item_name,
        'quantity', quantity,
        'price', base_price,
        'variant', variant_name,
        'addons', COALESCE((
          SELECT jsonb_agg(addon_name ORDER BY id)
          FROM orders_core_item_addons a
          WHERE a.order_item_id = i.id
        ), '[]'::jsonb),
        'subtotal', total_price,
        'final_amount', total_price,
        'veg_non_veg', veg_nonveg
      ) ORDER BY i.id
    ), '[]'::jsonb)
    INTO v_items
    FROM orders_core_items i
    WHERE i.order_id = v_text_order_id;

    IF v_items IS NOT NULL AND v_items <> '[]'::jsonb THEN
      NEW.items := v_items;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_orders_ride_assigned_rider()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.order_type = 'person_ride'::order_type THEN
    UPDATE public.orders_ride
    SET
      assigned_rider_id = NEW.rider_id,
      rider_assigned_at = CASE
        WHEN NEW.rider_id IS NOT NULL AND (OLD.rider_id IS DISTINCT FROM NEW.rider_id)
          THEN COALESCE(rider_assigned_at, NOW())
        ELSE rider_assigned_at
      END,
      updated_at = NOW()
    WHERE order_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_pickup_token_rider()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.rider_id IS DISTINCT FROM OLD.rider_id THEN
    UPDATE order_pickup_tokens t
    SET assigned_rider_id = NEW.rider_id,
        updated_at = now()
    WHERE t.order_id = NEW.order_id;
  END IF;
  RETURN NEW;
END
$function$;
CREATE OR REPLACE FUNCTION public.sync_rider_negative_wallet_blocks_from_wallet()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  eff_food      NUMERIC;
  eff_parcel    NUMERIC;
  eff_person    NUMERIC;
  svc_thresh    NUMERIC := -50;
  global_thresh NUMERIC := -200;
  cfg_global    NUMERIC;
  cfg_service   NUMERIC;
  alloc_food    NUMERIC;
  alloc_parcel  NUMERIC;
  alloc_person  NUMERIC;
  block_reason  TEXT;
BEGIN
  -- Live Super Admin policy (newest active row), same row the backend and dashboard read.
  BEGIN
    SELECT global_block_threshold, service_negative_threshold
      INTO cfg_global, cfg_service
      FROM ride_wallet_config
     WHERE is_active = TRUE
     ORDER BY id DESC
     LIMIT 1;
  EXCEPTION WHEN undefined_table OR undefined_column THEN
    cfg_global := NULL;
    cfg_service := NULL;
  END;
  IF cfg_global IS NOT NULL AND cfg_global <= 0 THEN
    global_thresh := cfg_global;
  END IF;
  IF cfg_service IS NOT NULL AND cfg_service > 0 THEN
    svc_thresh := -cfg_service;
  END IF;

  -- Only rows this engine owns; fraud / manual / compliance blocks are kept.
  DELETE FROM rider_negative_wallet_blocks
   WHERE rider_id = NEW.rider_id
     AND reason IN ('negative_wallet', 'global_emergency');

  -- Do not block any service while total wallet balance is positive
  IF COALESCE(NEW.total_balance, 0) > 0 THEN
    RETURN NEW;
  END IF;

  alloc_food   := COALESCE(NEW.unblock_alloc_food, 0);
  alloc_parcel := COALESCE(NEW.unblock_alloc_parcel, 0);
  alloc_person := COALESCE(NEW.unblock_alloc_person_ride, 0);

  eff_food   := COALESCE(NEW.earnings_food, 0)   - COALESCE(NEW.penalties_food, 0)   + alloc_food;
  eff_parcel := COALESCE(NEW.earnings_parcel, 0) - COALESCE(NEW.penalties_parcel, 0) + alloc_parcel;
  eff_person := COALESCE(NEW.earnings_person_ride, 0) - COALESCE(NEW.penalties_person_ride, 0) + alloc_person;

  -- At or below the floor -> block ALL services (active only while ABOVE it)
  IF COALESCE(NEW.total_balance, 0) <= global_thresh THEN
    block_reason := 'global_emergency';
    INSERT INTO rider_negative_wallet_blocks (rider_id, service_type, reason)
    VALUES (NEW.rider_id, 'food', block_reason),
           (NEW.rider_id, 'parcel', block_reason),
           (NEW.rider_id, 'person_ride', block_reason)
    ON CONFLICT (rider_id, service_type) DO NOTHING;
    RETURN NEW;
  END IF;

  -- Per-service block only when total_balance <= 0 (formula unchanged)
  block_reason := 'negative_wallet';
  IF eff_food <= svc_thresh THEN
    INSERT INTO rider_negative_wallet_blocks (rider_id, service_type, reason)
    VALUES (NEW.rider_id, 'food', block_reason)
    ON CONFLICT (rider_id, service_type) DO NOTHING;
  END IF;
  IF eff_parcel <= svc_thresh THEN
    INSERT INTO rider_negative_wallet_blocks (rider_id, service_type, reason)
    VALUES (NEW.rider_id, 'parcel', block_reason)
    ON CONFLICT (rider_id, service_type) DO NOTHING;
  END IF;
  IF eff_person <= svc_thresh THEN
    INSERT INTO rider_negative_wallet_blocks (rider_id, service_type, reason)
    VALUES (NEW.rider_id, 'person_ride', block_reason)
    ON CONFLICT (rider_id, service_type) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.sync_store_id_from_progress()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    -- If store_id is being set in the progress table and there's a linked merchant_stores record
    IF NEW.store_id IS NOT NULL AND OLD.store_id IS NULL THEN
        -- Update any linked merchant_stores record to have the same store_id
        UPDATE merchant_stores 
        SET store_id = NEW.store_id
        WHERE id = (NEW.form_data->'step_store'->>'storeDbId')::bigint
        AND store_id IS NULL;
    END IF;
    
    RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.trg_expire_pickup_token_on_core_terminal()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status::text IN ('delivered', 'cancelled', 'failed') THEN
    PERFORM gm_expire_order_pickup_token(NEW.id);
  ELSIF NEW.current_status IS DISTINCT FROM OLD.current_status
     AND upper(COALESCE(NEW.current_status::text, '')) IN ('DELIVERED', 'CANCELLED') THEN
    PERFORM gm_expire_order_pickup_token(NEW.id);
  END IF;
  RETURN NEW;
END
$function$;
CREATE OR REPLACE FUNCTION public.trg_expire_pickup_token_on_food_terminal()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.order_status IS DISTINCT FROM OLD.order_status
     AND upper(COALESCE(NEW.order_status::text, '')) IN ('DELIVERED', 'CANCELLED', 'RTO') THEN
    PERFORM gm_expire_order_pickup_token(NEW.order_id);
  END IF;
  RETURN NEW;
END
$function$;
CREATE OR REPLACE FUNCTION public.trg_merchant_parents_cascade_delete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.cascade_purge_merchant_parent_data(OLD.id);
  RETURN OLD;
END;
$function$;
CREATE OR REPLACE FUNCTION public.trg_orders_food_sync_cancellation_reason()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_reason_id BIGINT;
  v_display TEXT;
  v_label TEXT;
  v_type TEXT;
  v_action_source TEXT;
  v_cancel_mode TEXT;
  v_reason_code TEXT;
  v_refund_status TEXT;
  v_refund_amount NUMERIC(10, 2);
  v_grand_total NUMERIC(12, 2);
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RETURN NEW;
  END IF;

  IF upper(COALESCE(NEW.order_status::text, '')) <> 'CANCELLED' THEN
    RETURN NEW;
  END IF;

  IF upper(COALESCE(OLD.order_status::text, '')) = 'CANCELLED' THEN
    RETURN NEW;
  END IF;

  IF NEW.cancellation_reason_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.order_cancellation_reasons ocr
    WHERE ocr.order_id = NEW.order_id
      AND ocr.created_at > NOW() - INTERVAL '2 minutes'
  ) THEN
    RETURN NEW;
  END IF;

  v_display := NULLIF(trim(COALESCE(NEW.rejected_reason, '')), '');
  IF v_display IS NULL THEN
    v_display := 'Order cancelled';
  END IF;

  v_type := NULLIF(trim(COALESCE(NEW.cancelled_by_type::text, '')), '');
  IF v_type IS NULL THEN
    v_type := 'store';
  END IF;

  v_label := NULLIF(trim(COALESCE(NEW.cancelled_by_label, '')), '');
  IF v_label IS NULL THEN
    v_label := CASE v_type
      WHEN 'system' THEN 'Auto Cancelled'
      WHEN 'admin' THEN 'Rejected by GatiMitra Team'
      WHEN 'customer' THEN 'Cancelled by customer'
      WHEN 'rider' THEN 'Cancelled by rider'
      ELSE 'Rejected by Restaurant'
    END;
  END IF;

  v_action_source := NULLIF(trim(COALESCE(NEW.cancellation_details->>'action_source', '')), '');
  IF v_action_source IS NULL THEN
    v_action_source := CASE
      WHEN lower(v_display) LIKE 'auto cancel%' THEN 'system'
      WHEN lower(v_label) LIKE 'auto cancel%' THEN 'system'
      WHEN lower(v_type) = 'system' THEN 'system'
      WHEN lower(COALESCE(NEW.cancellation_details->>'source', '')) = 'system' THEN 'system'
      ELSE 'website'
    END;
  END IF;

  v_cancel_mode := NULLIF(trim(COALESCE(NEW.cancellation_details->>'cancel_mode', '')), '');
  IF v_cancel_mode IS NULL THEN
    v_cancel_mode := CASE
      WHEN lower(v_display) LIKE 'auto cancel%' THEN 'auto'
      WHEN lower(v_label) LIKE 'auto cancel%' THEN 'auto'
      WHEN v_action_source = 'system' THEN 'auto'
      ELSE 'manual'
    END;
  END IF;

  SELECT COALESCE(c.grand_total, 0)::numeric(12, 2)
  INTO v_grand_total
  FROM public.orders_core c
  WHERE c.id = NEW.order_id;

  IF NEW.accepted_at IS NULL AND COALESCE(v_grand_total, 0) > 0 THEN
    v_refund_status := 'pending';
    v_refund_amount := v_grand_total;
  ELSE
    v_refund_status := 'no_refund';
    v_refund_amount := NULL;
  END IF;

  v_reason_code := upper(regexp_replace(COALESCE(v_display, 'STORE_CANCEL'), '[^A-Za-z0-9]+', '_', 'g'));

  INSERT INTO public.order_cancellation_reasons (
    order_id,
    cancelled_by,
    cancelled_by_id,
    reason_code,
    reason_text,
    refund_status,
    refund_amount,
    cancelled_by_type,
    cancelled_by_label,
    display_reason,
    action_source,
    cancel_mode,
    metadata
  ) VALUES (
    NEW.order_id,
    COALESCE(NULLIF(trim(NEW.cancelled_by), ''), 'merchant'),
    NEW.cancelled_by_id,
    v_reason_code,
    v_display,
    v_refund_status,
    v_refund_amount,
    v_type,
    v_label,
    v_display,
    v_action_source,
    v_cancel_mode,
    COALESCE(NEW.cancellation_details, '{}'::jsonb)
      || jsonb_build_object(
        'action_source', v_action_source,
        'cancel_mode', v_cancel_mode,
        'rejected_reason', v_display
      )
  )
  RETURNING id INTO v_reason_id;

  NEW.cancellation_reason_id := v_reason_id;

  UPDATE orders_core
  SET
    cancellation_reason_id = v_reason_id,
    cancelled_at = COALESCE(cancelled_at, NOW()),
    cancelled_by = COALESCE(cancelled_by, COALESCE(NULLIF(trim(NEW.cancelled_by), ''), 'merchant')),
    cancelled_by_type = v_type,
    status = CASE
      WHEN status IS NULL OR lower(status::text) NOT IN ('cancelled', 'failed') THEN 'cancelled'::order_status_type
      ELSE status
    END,
    current_status = CASE
      WHEN current_status IS NULL
        OR upper(COALESCE(current_status::text, '')) NOT IN ('CANCELLED', 'CANCELED', 'CANCELLED')
      THEN 'CANCELLED'
      ELSE current_status::text
    END,
    cancellation_details = COALESCE(cancellation_details, '{}'::jsonb)
      || jsonb_build_object(
        'version', 1,
        'source', v_type,
        'cancelled_by_label', v_label,
        'rejected_reason', v_display,
        'action_source', v_action_source,
        'cancel_mode', v_cancel_mode
      ),
    updated_at = NOW()
  WHERE id = NEW.order_id;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.trg_refresh_store_customer_visible_menu()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.refresh_store_customer_visible_menu(OLD.store_id);
    RETURN OLD;
  END IF;
  PERFORM public.refresh_store_customer_visible_menu(NEW.store_id);
  IF TG_OP = 'UPDATE' AND OLD.store_id IS DISTINCT FROM NEW.store_id THEN
    PERFORM public.refresh_store_customer_visible_menu(OLD.store_id);
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.trg_refresh_store_customer_visible_menu_from_category()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.refresh_store_customer_visible_menu(OLD.store_id);
    RETURN OLD;
  END IF;
  PERFORM public.refresh_store_customer_visible_menu(NEW.store_id);
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.trigger_emit_placed_on_orders_core()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.order_id IS NOT NULL THEN
    INSERT INTO public.order_events (order_id, order_source, event_type, from_status, to_status)
    VALUES (NEW.order_id, 'orders_core', 'PLACED', NULL, COALESCE(NEW.current_status, 'PLACED'));
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.trigger_recalc_eta_on_event()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  PERFORM recalc_order_eta(NEW.order_id, NEW.order_source, NEW.to_status);
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.trigger_update_wallet_from_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  delta_balance NUMERIC;
  is_credit BOOLEAN;
  svc TEXT;
BEGIN
  INSERT INTO rider_wallet (rider_id, total_balance, last_updated_at)
  VALUES (NEW.rider_id, 0, NOW())
  ON CONFLICT (rider_id) DO NOTHING;

  IF NEW.entry_type::TEXT IN ('penalty', 'penalty_reversal') THEN
    RETURN NEW;
  END IF;

  svc := NULLIF(TRIM(COALESCE(NEW.service_type::TEXT, '')), '');
  IF NEW.entry_type::TEXT = 'manual_add' AND svc IS NULL THEN
    RETURN NEW;
  END IF;

  is_credit := NEW.entry_type::TEXT IN (
    'earning', 'refund', 'bonus', 'referral_bonus', 'incentive', 'surge',
    'failed_withdrawal_revert', 'cancellation_payout', 'manual_add'
  );
  IF NEW.entry_type::TEXT = 'adjustment' THEN
    is_credit := NEW.amount >= 0;
  END IF;

  IF is_credit THEN
    delta_balance := ABS(NEW.amount);
  ELSE
    delta_balance := -ABS(NEW.amount);
  END IF;

  IF NEW.entry_type::TEXT IN (
    'onboarding_fee', 'withdrawal', 'subscription_fee', 'purchase', 'cod_order', 'manual_deduct', 'other'
  ) THEN
    delta_balance := -ABS(NEW.amount);
  END IF;

  IF NEW.entry_type::TEXT = 'earning' AND svc IS NOT NULL AND NEW.amount > 0 THEN
    IF svc = 'food' THEN
      UPDATE rider_wallet SET earnings_food = earnings_food + NEW.amount, total_balance = total_balance + NEW.amount, last_updated_at = NOW() WHERE rider_id = NEW.rider_id;
    ELSIF svc = 'parcel' THEN
      UPDATE rider_wallet SET earnings_parcel = earnings_parcel + NEW.amount, total_balance = total_balance + NEW.amount, last_updated_at = NOW() WHERE rider_id = NEW.rider_id;
    ELSIF svc = 'person_ride' THEN
      UPDATE rider_wallet SET earnings_person_ride = earnings_person_ride + NEW.amount, total_balance = total_balance + NEW.amount, last_updated_at = NOW() WHERE rider_id = NEW.rider_id;
    ELSE
      UPDATE rider_wallet SET total_balance = total_balance + NEW.amount, last_updated_at = NOW() WHERE rider_id = NEW.rider_id;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.entry_type::TEXT = 'refund' AND svc IS NOT NULL AND NEW.amount > 0 THEN
    IF svc = 'food' THEN
      UPDATE rider_wallet SET penalties_food = GREATEST(0, penalties_food - NEW.amount), total_balance = total_balance + NEW.amount, last_updated_at = NOW() WHERE rider_id = NEW.rider_id;
    ELSIF svc = 'parcel' THEN
      UPDATE rider_wallet SET penalties_parcel = GREATEST(0, penalties_parcel - NEW.amount), total_balance = total_balance + NEW.amount, last_updated_at = NOW() WHERE rider_id = NEW.rider_id;
    ELSIF svc = 'person_ride' THEN
      UPDATE rider_wallet SET penalties_person_ride = GREATEST(0, penalties_person_ride - NEW.amount), total_balance = total_balance + NEW.amount, last_updated_at = NOW() WHERE rider_id = NEW.rider_id;
    ELSE
      UPDATE rider_wallet SET total_balance = total_balance + NEW.amount, last_updated_at = NOW() WHERE rider_id = NEW.rider_id;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.entry_type::TEXT = 'manual_add' AND svc IS NOT NULL AND NEW.amount > 0 THEN
    IF svc = 'food' THEN
      UPDATE rider_wallet SET earnings_food = earnings_food + NEW.amount, total_balance = total_balance + NEW.amount, last_updated_at = NOW() WHERE rider_id = NEW.rider_id;
    ELSIF svc = 'parcel' THEN
      UPDATE rider_wallet SET earnings_parcel = earnings_parcel + NEW.amount, total_balance = total_balance + NEW.amount, last_updated_at = NOW() WHERE rider_id = NEW.rider_id;
    ELSIF svc = 'person_ride' THEN
      UPDATE rider_wallet SET earnings_person_ride = earnings_person_ride + NEW.amount, total_balance = total_balance + NEW.amount, last_updated_at = NOW() WHERE rider_id = NEW.rider_id;
    ELSE
      UPDATE rider_wallet SET total_balance = total_balance + NEW.amount, last_updated_at = NOW() WHERE rider_id = NEW.rider_id;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.entry_type::TEXT = 'withdrawal' AND NEW.amount > 0 THEN
    UPDATE rider_wallet SET total_withdrawn = total_withdrawn + NEW.amount, total_balance = total_balance - NEW.amount, last_updated_at = NOW() WHERE rider_id = NEW.rider_id;
    RETURN NEW;
  END IF;

  UPDATE rider_wallet SET total_balance = total_balance + delta_balance, last_updated_at = NOW() WHERE rider_id = NEW.rider_id;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.update_merchant_wallet_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.update_order_current_rider()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_core_id bigint;
BEGIN
  IF NEW.assignment_status NOT IN ('pending', 'assigned', 'accepted') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND COALESCE(NEW.is_active, FALSE) IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  v_core_id := COALESCE(NEW.order_core_id, NEW.order_id);

  IF v_core_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.orders_core oc WHERE oc.id = v_core_id
  ) THEN
    UPDATE public.orders_core
    SET
      rider_id = NEW.rider_id,
      updated_at = NOW()
    WHERE id = v_core_id
      AND (rider_id IS NULL OR rider_id = NEW.rider_id);
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'orders'
  ) THEN
    UPDATE public.orders
    SET
      current_rider_id = NEW.rider_id,
      updated_at = NOW()
    WHERE id = NEW.order_id;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.update_ticket_response_times()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- Update first response time
  IF NEW.first_response_at IS NULL AND NEW.status != 'OPEN' THEN
    NEW.first_response_at := NOW();
    NEW.first_response_time_minutes := EXTRACT(EPOCH FROM (NEW.first_response_at - NEW.created_at)) / 60;
  END IF;
  
  -- Update last response time
  IF NEW.status IN ('IN_PROGRESS', 'WAITING_FOR_USER', 'WAITING_FOR_MERCHANT', 'WAITING_FOR_RIDER') THEN
    NEW.last_response_at := NOW();
  END IF;
  
  -- Update resolution time
  IF NEW.resolved_at IS NOT NULL AND OLD.resolved_at IS NULL THEN
    NEW.resolution_time_minutes := EXTRACT(EPOCH FROM (NEW.resolved_at - NEW.created_at)) / 60;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.validate_single_active_assignment()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_existing_active_count INTEGER;
BEGIN
  -- Count existing active assignments for this order
  SELECT COUNT(*) INTO v_existing_active_count
  FROM public.order_rider_assignments
  WHERE order_id = NEW.order_id
    AND assignment_status IN ('pending', 'assigned', 'accepted')
    AND id != NEW.id;
  
  -- If trying to create/update to active status and another active assignment exists, raise error
  IF NEW.assignment_status IN ('pending', 'assigned', 'accepted') AND v_existing_active_count > 0 THEN
    RAISE EXCEPTION 'Order % already has an active rider assignment. Cancel existing assignment before creating new one.', NEW.order_id;
  END IF;
  
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.validate_ticket_order_type()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- For order-related tickets, ensure order_type is set
  IF NEW.ticket_type = 'ORDER_RELATED' AND NEW.order_type IS NULL THEN
    IF NEW.service_type = 'FOOD' THEN
      NEW.order_type := 'food';
    ELSIF NEW.service_type = 'PARCEL' THEN
      NEW.order_type := 'parcel';
    ELSIF NEW.service_type = 'RIDE' THEN
      NEW.order_type := 'person_ride';
    END IF;
  END IF;

  -- For non-order-related tickets: order_type and order_id must be NULL (unified_tickets_order_check)
  IF NEW.ticket_type = 'NON_ORDER_RELATED' THEN
    NEW.order_type := NULL;
    NEW.order_id := NULL;
  END IF;

  RETURN NEW;
END;
$function$;

-- Tables, partitions, sequences, constraints, indexes and triggers (pg_dump)
--
-- PostgreSQL database dump
--

\restrict TAMdjcMZNkxmteVWFaK0FXOAFbvVoJwlj2wQmx8rcK6VOQrMt1jUTzeiOY2Qwug


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_table_access_method = heap;

--
-- Name: system_users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.system_users (
    id bigint NOT NULL,
    system_user_id text NOT NULL,
    full_name text NOT NULL,
    first_name text,
    last_name text,
    email text NOT NULL,
    mobile text NOT NULL,
    alternate_mobile text,
    primary_role public.system_user_role_type NOT NULL,
    role_display_name text,
    department text,
    team text,
    reports_to_id bigint,
    manager_name text,
    status public.system_user_status DEFAULT 'PENDING_ACTIVATION'::public.system_user_status NOT NULL,
    status_reason text,
    is_email_verified boolean DEFAULT false,
    is_mobile_verified boolean DEFAULT false,
    two_factor_enabled boolean DEFAULT false,
    last_login_at timestamp with time zone,
    last_activity_at timestamp with time zone,
    login_count integer DEFAULT 0,
    failed_login_attempts integer DEFAULT 0,
    account_locked_until timestamp with time zone,
    created_by bigint,
    created_by_name text,
    approved_by bigint,
    approved_at timestamp with time zone,
    deleted_at timestamp with time zone,
    deleted_by bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    subrole text,
    subrole_other text,
    suspension_expires_at timestamp with time zone,
    can_toggle_portal boolean DEFAULT false NOT NULL,
    CONSTRAINT system_users_email_format CHECK ((email ~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}$'::text)),
    CONSTRAINT system_users_mobile_format CHECK ((mobile ~ '^\+?[0-9]{10,15}$'::text))
);


--
-- Name: area_managers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.area_managers (
    id bigint NOT NULL,
    user_id integer NOT NULL,
    manager_type public.area_manager_type NOT NULL,
    area_code text,
    locality_code text,
    city text,
    status public.area_manager_status DEFAULT 'ACTIVE'::public.area_manager_status NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    state text
);


--
-- Name: area_managers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.area_managers_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: area_managers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.area_managers_id_seq OWNED BY public.area_managers.id;


--
-- Name: billing_platform_offers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.billing_platform_offers (
    id bigint NOT NULL,
    name text,
    service_type text DEFAULT 'FOOD'::text NOT NULL,
    discount_type text DEFAULT 'PERCENTAGE'::text NOT NULL,
    value_numeric numeric(14,4),
    delivery_discount_type text,
    delivery_discount_value numeric(14,4),
    priority integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    is_hidden boolean DEFAULT false NOT NULL,
    conditions jsonb DEFAULT '{}'::jsonb NOT NULL,
    metadata jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    offer_kind text DEFAULT 'DISCOUNT'::text NOT NULL,
    funding_mode text DEFAULT 'PLATFORM_ONLY'::text NOT NULL,
    platform_share_pct numeric(5,2) DEFAULT 100 NOT NULL,
    merchant_share_pct numeric(5,2) DEFAULT 0 NOT NULL,
    max_platform_contribution numeric(14,4),
    max_merchant_contribution numeric(14,4),
    target_scope text DEFAULT 'GLOBAL'::text NOT NULL,
    geo_level text,
    geo_ids jsonb DEFAULT '[]'::jsonb NOT NULL,
    merchant_ids jsonb DEFAULT '[]'::jsonb NOT NULL,
    customer_segment text DEFAULT 'ALL'::text NOT NULL,
    min_order_amount numeric(14,4),
    max_discount_amount numeric(14,4),
    buy_qty integer,
    get_qty integer,
    is_stackable boolean DEFAULT false NOT NULL,
    exclusion_group text,
    starts_at timestamp with time zone,
    ends_at timestamp with time zone,
    budget_total numeric(14,4),
    budget_used numeric(14,4) DEFAULT 0 NOT NULL,
    offer_audience text DEFAULT 'CUSTOMER'::text NOT NULL,
    max_uses_total integer,
    max_uses_per_user integer,
    max_uses_per_day integer,
    max_uses_per_month integer,
    consume_mode text DEFAULT 'ON_PLACED'::text NOT NULL,
    restore_on_cancel boolean DEFAULT true NOT NULL,
    restore_on_refund boolean DEFAULT true NOT NULL,
    coupon_code text NOT NULL,
    promo_config jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT billing_platform_offers_budget_chk CHECK (((budget_total IS NULL) OR (budget_total >= (0)::numeric))),
    CONSTRAINT billing_platform_offers_budget_used_cap_chk CHECK (((budget_total IS NULL) OR ((budget_total)::numeric <= (0)::numeric) OR (budget_used IS NULL) OR ((budget_used)::numeric <= ((budget_total)::numeric + 0.0001)))),
    CONSTRAINT billing_platform_offers_budget_used_nonneg_chk CHECK (((budget_used IS NULL) OR ((budget_used)::numeric >= (0)::numeric))),
    CONSTRAINT billing_platform_offers_consume_mode_chk CHECK ((consume_mode = ANY (ARRAY['ON_PLACED'::text, 'ON_DELIVERED'::text]))),
    CONSTRAINT billing_platform_offers_coupon_code_format_chk CHECK ((coupon_code ~ '^[A-Z0-9_-]+$'::text)),
    CONSTRAINT billing_platform_offers_customer_segment_chk CHECK ((customer_segment = ANY (ARRAY['ALL'::text, 'NEW'::text, 'EXISTING'::text]))),
    CONSTRAINT billing_platform_offers_funding_mode_chk CHECK ((funding_mode = ANY (ARRAY['PLATFORM_ONLY'::text, 'MERCHANT_ONLY'::text, 'CO_FUNDED'::text, 'PLATFORM_SHARE'::text]))),
    CONSTRAINT billing_platform_offers_offer_audience_chk CHECK ((offer_audience = ANY (ARRAY['CUSTOMER'::text, 'MERCHANT'::text, 'RIDER'::text]))),
    CONSTRAINT billing_platform_offers_offer_kind_chk CHECK ((offer_kind = ANY (ARRAY['DISCOUNT'::text, 'COUPON'::text, 'FREE_DELIVERY'::text, 'FLAT_DISCOUNT'::text, 'BUY_X_GET_Y'::text, 'CASHBACK'::text, 'CONVENIENCE_FEE_OFF'::text, 'SMALL_ORDER_FEE_OFF'::text, 'PACKAGING_DISCOUNT'::text, 'SURGE_DISCOUNT'::text, 'FREE_MENU_ITEM'::text, 'BUNDLE_DISCOUNT'::text, 'LOYALTY_REWARD'::text, 'SUBSCRIPTION_BENEFIT'::text, 'FLASH_SALE'::text]))),
    CONSTRAINT billing_platform_offers_share_pct_chk CHECK (((platform_share_pct >= (0)::numeric) AND (merchant_share_pct >= (0)::numeric) AND (platform_share_pct <= (100)::numeric) AND (merchant_share_pct <= (100)::numeric) AND (round((platform_share_pct + merchant_share_pct), 2) = (100)::numeric))),
    CONSTRAINT billing_platform_offers_target_scope_chk CHECK ((target_scope = ANY (ARRAY['GLOBAL'::text, 'GEO'::text, 'MERCHANT'::text, 'GEO_MERCHANT'::text]))),
    CONSTRAINT billing_platform_offers_time_window_chk CHECK (((ends_at IS NULL) OR (starts_at IS NULL) OR (starts_at <= ends_at)))
);


--
-- Name: billing_platform_offers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.billing_platform_offers_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: billing_platform_offers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.billing_platform_offers_id_seq OWNED BY public.billing_platform_offers.id;


--
-- Name: orders_core_item_addons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orders_core_item_addons (
    id bigint NOT NULL,
    order_item_id bigint NOT NULL,
    addon_id bigint,
    addon_name text,
    addon_price numeric(12,2),
    quantity integer DEFAULT 1,
    created_at timestamp with time zone DEFAULT now(),
    menu_addon_id text,
    customization_id text,
    menu_addon_pk bigint
);


--
-- Name: core_order_item_addons_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.core_order_item_addons_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: core_order_item_addons_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.core_order_item_addons_id_seq OWNED BY public.orders_core_item_addons.id;


--
-- Name: orders_core_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orders_core_items (
    id bigint NOT NULL,
    order_id text NOT NULL,
    menu_item_id bigint NOT NULL,
    item_name text NOT NULL,
    category_name text,
    veg_nonveg text,
    variant_id bigint,
    variant_name text,
    quantity integer NOT NULL,
    base_price numeric(12,2) NOT NULL,
    addon_price numeric(12,2) DEFAULT 0,
    total_price numeric(12,2) NOT NULL,
    item_snapshot jsonb,
    created_at timestamp with time zone DEFAULT now(),
    is_discount_eligible boolean,
    effective_unit_price numeric(12,2),
    effective_line_total numeric(12,2),
    offer_discount_amount numeric(12,2),
    applied_offer_id bigint,
    applied_offer_label text,
    applied_offer_type text,
    ineligibility_reason text,
    special_instructions text
);


--
-- Name: core_order_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.core_order_items_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: core_order_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.core_order_items_id_seq OWNED BY public.orders_core_items.id;


--
-- Name: cuisine_master; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cuisine_master (
    id bigint NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    is_default boolean DEFAULT true NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    display_order integer DEFAULT 0 NOT NULL,
    metadata jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: cuisine_master_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.cuisine_master_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: cuisine_master_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.cuisine_master_id_seq OWNED BY public.cuisine_master.id;


--
-- Name: customer_profiles_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customer_profiles_history (
    id bigint NOT NULL,
    customer_id bigint NOT NULL,
    field_name text NOT NULL,
    old_value text,
    new_value text,
    change_reason text,
    changed_by text NOT NULL,
    changed_by_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: customer_profiles_history_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.customer_profiles_history_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: customer_profiles_history_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.customer_profiles_history_id_seq OWNED BY public.customer_profiles_history.id;


--
-- Name: customer_ratings_given; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customer_ratings_given (
    id bigint NOT NULL,
    customer_id bigint NOT NULL,
    order_id bigint,
    service_type public.service_type NOT NULL,
    target_type text NOT NULL,
    target_id bigint,
    overall_rating smallint NOT NULL,
    food_quality_rating smallint,
    delivery_rating smallint,
    packaging_rating smallint,
    review_title text,
    review_text text,
    review_images text[],
    review_tags text[],
    helpful_count integer DEFAULT 0,
    not_helpful_count integer DEFAULT 0,
    merchant_response text,
    merchant_responded_at timestamp with time zone,
    is_verified boolean DEFAULT false,
    is_featured boolean DEFAULT false,
    is_flagged boolean DEFAULT false,
    flag_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT customer_ratings_given_delivery_rating_check CHECK (((delivery_rating >= 1) AND (delivery_rating <= 5))),
    CONSTRAINT customer_ratings_given_food_quality_range CHECK (((food_quality_rating IS NULL) OR ((food_quality_rating >= 1) AND (food_quality_rating <= 5)))),
    CONSTRAINT customer_ratings_given_food_quality_rating_check CHECK (((food_quality_rating >= 1) AND (food_quality_rating <= 5))),
    CONSTRAINT customer_ratings_given_overall_rating_check CHECK (((overall_rating >= 1) AND (overall_rating <= 5))),
    CONSTRAINT customer_ratings_given_overall_rating_range CHECK (((overall_rating >= 1) AND (overall_rating <= 5))),
    CONSTRAINT customer_ratings_given_packaging_rating_check CHECK (((packaging_rating >= 1) AND (packaging_rating <= 5))),
    CONSTRAINT customer_ratings_given_rating_range CHECK (((overall_rating >= 1) AND (overall_rating <= 5)))
);


--
-- Name: customer_ratings_given_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.customer_ratings_given_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: customer_ratings_given_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.customer_ratings_given_id_seq OWNED BY public.customer_ratings_given.id;


--
-- Name: customers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customers (
    id bigint NOT NULL,
    customer_id text NOT NULL,
    full_name text NOT NULL,
    email text,
    email_verified boolean DEFAULT false,
    primary_mobile text NOT NULL,
    primary_mobile_normalized text,
    primary_mobile_country_code text DEFAULT '+91'::text,
    mobile_verified boolean DEFAULT true,
    alternate_mobile text,
    whatsapp_number text,
    gender public.customer_gender,
    date_of_birth date,
    profile_image_url text,
    bio text,
    preferred_language text DEFAULT 'en'::text,
    referral_code text,
    referred_by text,
    referrer_customer_id bigint,
    account_status public.customer_status DEFAULT 'ACTIVE'::public.customer_status NOT NULL,
    status_reason text,
    risk_flag public.risk_level DEFAULT 'LOW'::public.risk_level,
    trust_score numeric(5,2) DEFAULT 5.0,
    fraud_score numeric(5,2) DEFAULT 0.0,
    wallet_balance numeric(14,2) DEFAULT 0.0,
    wallet_locked_amount numeric(14,2) DEFAULT 0.0,
    is_identity_verified boolean DEFAULT false,
    is_email_verified boolean DEFAULT false,
    is_mobile_verified boolean DEFAULT true,
    last_login_at timestamp with time zone,
    last_order_at timestamp with time zone,
    last_activity_at timestamp with time zone,
    deleted_at timestamp with time zone,
    deleted_by integer,
    deletion_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_via text DEFAULT 'app'::text,
    updated_by text,
    age_group text,
    profile_completed boolean DEFAULT false,
    sms_permission boolean DEFAULT false,
    location_permission boolean DEFAULT false,
    contacts_permission boolean DEFAULT false,
    sessions_invalid_before timestamp with time zone,
    address_line1 text,
    address_line2 text,
    city text,
    state text,
    pincode text,
    country text,
    latitude numeric(10,7),
    longitude numeric(10,7),
    email_verified_at timestamp with time zone,
    customer_uuid uuid NOT NULL,
    is_global_active boolean DEFAULT true NOT NULL,
    work_phone text,
    facebook_id text,
    twitter_id text,
    time_zone text,
    contact_tags text[],
    job_title text,
    unique_external_id text,
    twitter_verified boolean DEFAULT false,
    twitter_follower_count integer,
    trust_tier public.customer_trust_tier,
    gmitra_plus_active boolean DEFAULT false NOT NULL,
    hearing_accessibility public.customer_hearing_accessibility DEFAULT 'none'::public.customer_hearing_accessibility NOT NULL,
    vision_accessibility public.customer_vision_accessibility DEFAULT 'none'::public.customer_vision_accessibility NOT NULL,
    mobility_accessibility public.customer_mobility_accessibility DEFAULT 'none'::public.customer_mobility_accessibility NOT NULL,
    legal_consent_pack_version text,
    legal_consent_at timestamp with time zone,
    CONSTRAINT customers_fraud_score_range CHECK (((fraud_score >= (0)::numeric) AND (fraud_score <= (100)::numeric))),
    CONSTRAINT customers_mobile_format CHECK ((primary_mobile ~ '^\+?[0-9]{10,15}$'::text)),
    CONSTRAINT customers_trust_score_range CHECK (((trust_score >= (0)::numeric) AND (trust_score <= (100)::numeric))),
    CONSTRAINT customers_wallet_balance_positive CHECK ((wallet_balance >= (0)::numeric))
);


--
-- Name: customers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.customers_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: customers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.customers_id_seq OWNED BY public.customers.id;


--
-- Name: duty_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.duty_logs (
    id bigint NOT NULL,
    rider_id integer NOT NULL,
    status public.duty_status NOT NULL,
    "timestamp" timestamp with time zone DEFAULT now() NOT NULL,
    service_types jsonb DEFAULT '[]'::jsonb,
    vehicle_id bigint,
    lat double precision,
    lon double precision,
    session_id text,
    device_id text,
    metadata jsonb DEFAULT '{}'::jsonb
);


--
-- Name: duty_logs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.duty_logs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: duty_logs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.duty_logs_id_seq OWNED BY public.duty_logs.id;


--
-- Name: event_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_outbox (
    id bigint NOT NULL,
    topic text NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    published_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text
);


--
-- Name: event_outbox_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.event_outbox_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: event_outbox_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.event_outbox_id_seq OWNED BY public.event_outbox.id;


--
-- Name: flash_sale_redemptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.flash_sale_redemptions (
    id bigint NOT NULL,
    platform_offer_id bigint NOT NULL,
    offer_kind text DEFAULT 'FLASH_SALE'::text NOT NULL,
    service_type text DEFAULT 'FOOD'::text NOT NULL,
    store_id bigint,
    item_ids jsonb DEFAULT '[]'::jsonb NOT NULL,
    customer_id bigint NOT NULL,
    order_id bigint,
    order_id_text text,
    original_item_price numeric(14,4),
    flash_sale_price numeric(14,4),
    subsidy_amount numeric(14,4) DEFAULT 0 NOT NULL,
    campaign_budget_total numeric(14,4),
    consumed_budget numeric(14,4) DEFAULT 0 NOT NULL,
    status text DEFAULT 'reserved'::text NOT NULL,
    idempotency_key text,
    snapshot_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    consumed_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    refunded_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT flash_sale_redemptions_status_chk CHECK ((status = ANY (ARRAY['reserved'::text, 'consumed'::text, 'cancelled'::text, 'refunded'::text, 'expired'::text])))
);


--
-- Name: flash_sale_redemptions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.flash_sale_redemptions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: flash_sale_redemptions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.flash_sale_redemptions_id_seq OWNED BY public.flash_sale_redemptions.id;


--
-- Name: merchant_bank_verification_payouts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_bank_verification_payouts (
    id bigint NOT NULL,
    merchant_parent_id bigint NOT NULL,
    merchant_store_id bigint NOT NULL,
    bank_account_id bigint,
    account_type text NOT NULL,
    amount_paise integer DEFAULT 100 NOT NULL,
    beneficiary_name text NOT NULL,
    account_number_masked text,
    ifsc_code text,
    bank_name text,
    upi_id text,
    razorpay_contact_id text,
    razorpay_fund_account_id text,
    razorpay_payout_id text,
    razorpay_status text,
    status text DEFAULT 'pending'::text NOT NULL,
    attempted_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    failure_reason text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT merchant_bank_verification_payouts_account_type_check CHECK ((account_type = ANY (ARRAY['bank'::text, 'upi'::text]))),
    CONSTRAINT merchant_bank_verification_payouts_amount_paise_check CHECK ((amount_paise >= 0)),
    CONSTRAINT merchant_bank_verification_payouts_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'success'::text, 'failed'::text, 'reversed'::text])))
);


--
-- Name: merchant_bank_verification_payouts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_bank_verification_payouts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_bank_verification_payouts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_bank_verification_payouts_id_seq OWNED BY public.merchant_bank_verification_payouts.id;


--
-- Name: merchant_coupons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_coupons (
    id bigint NOT NULL,
    coupon_id text NOT NULL,
    store_id bigint,
    parent_id bigint,
    coupon_code text NOT NULL,
    coupon_description text,
    coupon_type text NOT NULL,
    discount_value numeric(10,2),
    discount_percentage numeric(5,2),
    max_discount_amount numeric(10,2),
    min_order_amount numeric(10,2),
    applicable_service_types public.service_type[],
    max_uses_total integer,
    max_uses_per_user integer,
    current_uses integer DEFAULT 0,
    valid_from timestamp with time zone NOT NULL,
    valid_till timestamp with time zone NOT NULL,
    is_active boolean DEFAULT true,
    coupon_metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    parent_merchant_id text,
    CONSTRAINT check_store_or_parent CHECK ((((store_id IS NOT NULL) AND (parent_id IS NULL)) OR ((store_id IS NULL) AND (parent_id IS NOT NULL))))
);


--
-- Name: merchant_coupons_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_coupons_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_coupons_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_coupons_id_seq OWNED BY public.merchant_coupons.id;


--
-- Name: merchant_menu_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_menu_categories (
    id bigint NOT NULL,
    menu_id bigint,
    parent_category_id bigint,
    category_name text NOT NULL,
    description text,
    image_url text,
    display_order integer DEFAULT 0,
    availability_mode text DEFAULT 'always'::text,
    is_active boolean DEFAULT true,
    is_deleted boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    store_id bigint,
    category_description text,
    category_image_url text,
    category_metadata jsonb DEFAULT '{}'::jsonb,
    approval_status public.merchant_menu_approval_status DEFAULT 'auto_approved'::public.merchant_menu_approval_status,
    approved_at timestamp with time zone,
    approved_by text,
    rejection_reason text,
    cuisine_id bigint,
    out_of_stock_manual boolean DEFAULT false NOT NULL,
    out_of_stock_until timestamp with time zone,
    out_of_stock_updated_at timestamp with time zone,
    is_locked_by_plan boolean DEFAULT false NOT NULL,
    locked_reason text,
    locked_at timestamp with time zone,
    locked_by text,
    unlocked_by text,
    unlocked_at timestamp with time zone,
    admin_lock_override boolean DEFAULT false NOT NULL
);


--
-- Name: merchant_menu_categories_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_menu_categories_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_menu_categories_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_menu_categories_id_seq OWNED BY public.merchant_menu_categories.id;


--
-- Name: merchant_menu_item_images; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_menu_item_images (
    id bigint NOT NULL,
    item_id bigint,
    image_url text NOT NULL,
    is_primary boolean DEFAULT false,
    width integer,
    height integer,
    moderation_status text DEFAULT 'approved'::text,
    created_at timestamp with time zone DEFAULT now(),
    menu_item_id bigint,
    r2_key text,
    format text,
    display_order integer DEFAULT 0,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    rejection_reason text,
    moderated_at timestamp with time zone,
    moderated_by text
);


--
-- Name: merchant_menu_item_images_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_menu_item_images_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_menu_item_images_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_menu_item_images_id_seq OWNED BY public.merchant_menu_item_images.id;


--
-- Name: merchant_menu_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_menu_items (
    id bigint NOT NULL,
    store_id bigint NOT NULL,
    category_id bigint,
    item_name text NOT NULL,
    short_name text,
    description text,
    food_type text,
    cuisine_type text,
    base_price numeric(10,2) NOT NULL,
    selling_price numeric(10,2) NOT NULL,
    preparation_time integer DEFAULT 15,
    serves integer DEFAULT 1,
    is_veg boolean,
    is_egg boolean,
    is_popular boolean DEFAULT false,
    is_recommended boolean DEFAULT false,
    is_best_seller boolean DEFAULT false,
    is_new boolean DEFAULT false,
    is_chef_special boolean DEFAULT false,
    calories integer,
    nutrition jsonb,
    is_active boolean DEFAULT true,
    is_deleted boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    in_stock boolean DEFAULT true,
    display_order integer DEFAULT 0,
    packaging_charges numeric(10,2) DEFAULT 0,
    tax_group_id text,
    discount_flat numeric(10,2) DEFAULT 0,
    dynamic_pricing jsonb DEFAULT '{}'::jsonb,
    seasonal_flag boolean DEFAULT false,
    approval_status public.merchant_menu_item_approval_status DEFAULT 'PENDING'::public.merchant_menu_item_approval_status,
    approved_at timestamp with time zone,
    approved_by text,
    serves_label text,
    item_size_value numeric(10,2),
    item_size_unit text,
    available_for_delivery boolean DEFAULT true,
    weight_per_serving numeric(10,2),
    weight_per_serving_unit text DEFAULT 'grams'::text,
    calories_kcal numeric(10,2),
    protein numeric(10,2),
    protein_unit text DEFAULT 'mg'::text,
    carbohydrates numeric(10,2),
    carbohydrates_unit text DEFAULT 'mg'::text,
    fat numeric(10,2),
    fat_unit text DEFAULT 'mg'::text,
    fibre numeric(10,2),
    fibre_unit text DEFAULT 'mg'::text,
    item_tags text[] DEFAULT '{}'::text[],
    item_id text NOT NULL,
    item_description text,
    item_image_url text,
    has_customizations boolean DEFAULT false,
    has_addons boolean DEFAULT false,
    has_variants boolean DEFAULT false,
    spice_level text,
    discount_percentage numeric(5,2) DEFAULT 0,
    tax_percentage numeric(5,2) DEFAULT 0,
    available_quantity integer,
    low_stock_threshold integer,
    preparation_time_minutes integer DEFAULT 15,
    item_metadata jsonb DEFAULT '{}'::jsonb,
    nutritional_info jsonb DEFAULT '{}'::jsonb,
    allergens text[],
    rejection_reason text,
    out_of_stock_manual boolean DEFAULT false NOT NULL,
    out_of_stock_until timestamp with time zone,
    out_of_stock_updated_at timestamp with time zone,
    is_locked_by_plan boolean DEFAULT false NOT NULL,
    locked_reason text,
    locked_at timestamp with time zone,
    locked_by text,
    unlocked_by text,
    unlocked_at timestamp with time zone,
    admin_lock_override boolean DEFAULT false NOT NULL,
    expiry_date date,
    size_preset text,
    CONSTRAINT chk_menu_items_base_price_non_negative CHECK ((base_price >= (0)::numeric)),
    CONSTRAINT chk_menu_items_selling_price_non_negative CHECK ((selling_price >= (0)::numeric)),
    CONSTRAINT merchant_menu_items_size_preset_chk CHECK (((size_preset IS NULL) OR (size_preset = ANY (ARRAY['REGULAR'::text, 'STANDARD'::text, 'PREMIUM'::text]))))
);


--
-- Name: merchant_menu_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_menu_items_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_menu_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_menu_items_id_seq OWNED BY public.merchant_menu_items.id;


--
-- Name: merchant_menus; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_menus (
    id bigint NOT NULL,
    store_id bigint NOT NULL,
    menu_name text NOT NULL,
    description text,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: merchant_menus_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_menus_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_menus_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_menus_id_seq OWNED BY public.merchant_menus.id;


--
-- Name: merchant_offer_applicability; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_offer_applicability (
    id bigint NOT NULL,
    offer_id bigint NOT NULL,
    menu_item_id bigint,
    category_id bigint,
    applicability_type text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    applies_to_variants boolean DEFAULT false,
    CONSTRAINT check_applicability_scope CHECK ((((menu_item_id IS NOT NULL) AND (category_id IS NULL)) OR ((menu_item_id IS NULL) AND (category_id IS NOT NULL)) OR ((menu_item_id IS NULL) AND (category_id IS NULL) AND (applicability_type = ANY (ARRAY['ALL'::text, 'CART'::text, 'DELIVERY'::text, 'SPECIFIC_ITEMS_SET'::text, 'CATEGORY'::text])))))
);


--
-- Name: merchant_offer_applicability_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_offer_applicability_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_offer_applicability_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_offer_applicability_id_seq OWNED BY public.merchant_offer_applicability.id;


--
-- Name: merchant_offer_usages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_offer_usages (
    id bigint NOT NULL,
    offer_id bigint NOT NULL,
    user_id bigint NOT NULL,
    order_id bigint,
    used_at timestamp with time zone DEFAULT now() NOT NULL,
    discount_amount numeric(10,2) DEFAULT 0 NOT NULL,
    is_reversed boolean DEFAULT false NOT NULL,
    reversed_at timestamp with time zone
);


--
-- Name: merchant_offer_usages_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_offer_usages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_offer_usages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_offer_usages_id_seq OWNED BY public.merchant_offer_usages.id;


--
-- Name: merchant_offers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_offers (
    id bigint NOT NULL,
    offer_id text NOT NULL,
    store_id bigint NOT NULL,
    offer_title text NOT NULL,
    offer_description text,
    offer_image_url text,
    offer_terms text,
    offer_type text NOT NULL,
    offer_sub_type text,
    discount_value numeric(10,2),
    discount_percentage numeric(5,2),
    max_discount_amount numeric(10,2),
    min_order_amount numeric(10,2),
    max_order_amount numeric(10,2),
    min_items integer,
    applicable_on_days public.day_of_week[],
    applicable_time_start time without time zone,
    applicable_time_end time without time zone,
    buy_quantity integer,
    get_quantity integer,
    max_uses_total integer,
    max_uses_per_user integer,
    current_uses integer DEFAULT 0,
    valid_from timestamp with time zone NOT NULL,
    valid_till timestamp with time zone NOT NULL,
    is_active boolean DEFAULT true,
    is_featured boolean DEFAULT false,
    display_priority integer DEFAULT 0,
    offer_metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by integer,
    coupon_code text,
    auto_apply boolean DEFAULT true,
    is_stackable boolean DEFAULT false,
    priority integer DEFAULT 0,
    per_order_limit integer DEFAULT 1,
    first_order_only boolean DEFAULT false,
    new_user_only boolean DEFAULT false,
    user_segment jsonb DEFAULT '{}'::jsonb,
    max_discount_per_order numeric(10,2),
    usage_reset_period text,
    updated_by integer,
    created_by_name text,
    updated_by_name text,
    updated_by_at timestamp with time zone,
    created_source_platform text DEFAULT 'MERCHANT_APP'::text NOT NULL,
    updated_source_platform text,
    created_by_role text DEFAULT 'MERCHANT'::text NOT NULL,
    updated_by_role text,
    created_by_user_id bigint,
    updated_by_user_id bigint,
    created_by_org_id bigint,
    managed_by_agent bigint,
    approved_by_admin bigint,
    approval_status text DEFAULT 'AUTO_APPROVED'::text NOT NULL,
    approval_note text,
    lifecycle_status text DEFAULT 'ACTIVE'::text NOT NULL,
    published_at timestamp with time zone,
    disabled_at timestamp with time zone,
    disabled_reason text,
    CONSTRAINT merchant_offers_approval_status_chk CHECK ((approval_status = ANY (ARRAY['PENDING'::text, 'AUTO_APPROVED'::text, 'APPROVED'::text, 'REJECTED'::text]))),
    CONSTRAINT merchant_offers_created_by_role_chk CHECK ((created_by_role = ANY (ARRAY['MERCHANT'::text, 'AGENT'::text, 'ADMIN'::text, 'SYSTEM'::text]))),
    CONSTRAINT merchant_offers_created_source_platform_chk CHECK ((created_source_platform = ANY (ARRAY['MERCHANT_APP'::text, 'MERCHANT_PORTAL'::text, 'ADMIN_DASHBOARD'::text, 'AGENT_DASHBOARD'::text, 'SYSTEM'::text]))),
    CONSTRAINT merchant_offers_lifecycle_status_check CHECK ((lifecycle_status = ANY (ARRAY['DRAFT'::text, 'SCHEDULED'::text, 'ACTIVE'::text, 'DISABLED'::text, 'EXPIRED'::text]))),
    CONSTRAINT merchant_offers_offer_type_check CHECK ((offer_type = ANY (ARRAY['PERCENTAGE'::text, 'FLAT'::text, 'BUY_X_GET_Y'::text, 'BUY_N_GET_M'::text, 'FREE_ITEM'::text, 'FREE_DELIVERY'::text, 'CART_PERCENTAGE'::text, 'CART_FLAT'::text, 'TIERED'::text, 'BOGO'::text, 'BUNDLE'::text, 'COUPON'::text]))),
    CONSTRAINT merchant_offers_updated_by_role_chk CHECK (((updated_by_role IS NULL) OR (updated_by_role = ANY (ARRAY['MERCHANT'::text, 'AGENT'::text, 'ADMIN'::text, 'SYSTEM'::text])))),
    CONSTRAINT merchant_offers_updated_source_platform_chk CHECK (((updated_source_platform IS NULL) OR (updated_source_platform = ANY (ARRAY['MERCHANT_APP'::text, 'MERCHANT_PORTAL'::text, 'ADMIN_DASHBOARD'::text, 'AGENT_DASHBOARD'::text, 'SYSTEM'::text])))),
    CONSTRAINT merchant_offers_valid_window_check CHECK ((valid_till >= valid_from))
);


--
-- Name: merchant_offers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_offers_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_offers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_offers_id_seq OWNED BY public.merchant_offers.id;


--
-- Name: merchant_onboarding_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_onboarding_payments (
    id bigint NOT NULL,
    merchant_parent_id bigint NOT NULL,
    merchant_store_id bigint,
    amount_paise integer NOT NULL,
    currency text DEFAULT 'INR'::text NOT NULL,
    plan_id text,
    plan_name text,
    standard_amount_paise integer,
    promo_amount_paise integer,
    promo_label text,
    razorpay_order_id text,
    razorpay_payment_id text,
    razorpay_signature text,
    razorpay_status text,
    status text DEFAULT 'pending'::text NOT NULL,
    payer_email text,
    payer_phone text,
    payer_name text,
    ip_address text,
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    captured_at timestamp with time zone,
    failed_at timestamp with time zone,
    failure_reason text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    subtotal_paise integer,
    gst_percent_applied numeric(6,2),
    gst_amount_paise integer,
    CONSTRAINT merchant_onboarding_payments_amount_paise_check CHECK ((amount_paise >= 0)),
    CONSTRAINT merchant_onboarding_payments_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'created'::text, 'authorized'::text, 'captured'::text, 'failed'::text, 'refunded'::text, 'partially_refunded'::text, 'cancelled'::text])))
);


--
-- Name: merchant_onboarding_payments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_onboarding_payments_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_onboarding_payments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_onboarding_payments_id_seq OWNED BY public.merchant_onboarding_payments.id;


--
-- Name: merchant_parents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_parents (
    id bigint NOT NULL,
    parent_merchant_id text NOT NULL,
    parent_name text NOT NULL,
    merchant_type public.merchant_type DEFAULT 'LOCAL'::public.merchant_type NOT NULL,
    owner_name text NOT NULL,
    owner_email text,
    registered_phone text NOT NULL,
    registered_phone_normalized text,
    alternate_phone text,
    brand_name text,
    business_category text,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    registration_status text DEFAULT 'VERIFIED'::text NOT NULL,
    address_line1 text,
    city text,
    state text,
    pincode text,
    approval_status public.parent_approval_status DEFAULT 'APPROVED'::public.parent_approval_status NOT NULL,
    store_logo text,
    supabase_user_id uuid,
    created_by_name text,
    company_domains text[],
    CONSTRAINT merchant_parents_phone_format CHECK ((registered_phone ~ '^\+?[0-9]{10,15}$'::text)),
    CONSTRAINT merchant_parents_registration_status_check CHECK ((registration_status = ANY (ARRAY['VERIFIED'::text, 'SUSPENDED'::text])))
);


--
-- Name: merchant_parents_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_parents_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_parents_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_parents_id_seq OWNED BY public.merchant_parents.id;


--
-- Name: merchant_payout_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_payout_requests (
    id bigint NOT NULL,
    wallet_id bigint NOT NULL,
    amount numeric(14,2) NOT NULL,
    status public.payout_request_status_type DEFAULT 'PENDING'::public.payout_request_status_type NOT NULL,
    commission_percentage numeric(5,2) DEFAULT 0 NOT NULL,
    commission_amount numeric(14,2) DEFAULT 0 NOT NULL,
    net_payout_amount numeric(14,2) NOT NULL,
    hold_ledger_id bigint,
    debit_ledger_id bigint,
    bank_account_id bigint,
    utr_reference text,
    failure_reason text,
    requested_at timestamp with time zone DEFAULT now() NOT NULL,
    approved_at timestamp with time zone,
    processed_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    requested_by_id uuid,
    requested_by_email text,
    approved_by_system_user_id bigint,
    rejected_by_system_user_id bigint,
    rejection_reason text,
    retry_count integer DEFAULT 0 NOT NULL,
    next_retry_at timestamp with time zone,
    risk_score numeric(5,2) DEFAULT 0,
    payment_payout_rule_id bigint,
    idempotency_key text,
    pg_transaction_id text,
    CONSTRAINT merchant_payout_requests_amount_check CHECK ((amount > (0)::numeric))
);


--
-- Name: merchant_payout_requests_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_payout_requests_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_payout_requests_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_payout_requests_id_seq OWNED BY public.merchant_payout_requests.id;


--
-- Name: merchant_plans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_plans (
    id bigint NOT NULL,
    plan_name text NOT NULL,
    plan_code text NOT NULL,
    description text,
    price numeric(10,2) DEFAULT 0 NOT NULL,
    billing_cycle public.billing_cycle_type DEFAULT 'MONTHLY'::public.billing_cycle_type NOT NULL,
    max_menu_items integer,
    max_cuisines integer,
    max_menu_categories integer,
    image_upload_allowed boolean DEFAULT false,
    max_image_uploads integer DEFAULT 0,
    analytics_access boolean DEFAULT false,
    advanced_analytics boolean DEFAULT false,
    priority_support boolean DEFAULT false,
    marketing_automation boolean DEFAULT false,
    custom_api_integrations boolean DEFAULT false,
    dedicated_account_manager boolean DEFAULT false,
    display_order integer DEFAULT 0,
    is_active boolean DEFAULT true,
    is_popular boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    max_menu_subcategories integer,
    gst_percent numeric(6,2) DEFAULT 0 NOT NULL,
    plan_type public.subscription_plan_type NOT NULL,
    commission_percent_override numeric(5,2),
    commission_benefit_active boolean DEFAULT false NOT NULL,
    sheet_badge_label text,
    sheet_headline text,
    sheet_cta_label text,
    benefits_json jsonb DEFAULT '[]'::jsonb NOT NULL
);


--
-- Name: merchant_plans_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_plans_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_plans_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_plans_id_seq OWNED BY public.merchant_plans.id;


--
-- Name: merchant_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    merchant_id bigint NOT NULL,
    device_id text NOT NULL,
    refresh_token_hash text,
    expires_at timestamp with time zone NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone,
    logged_out_at timestamp with time zone,
    user_agent text,
    ip_address text,
    device_label text,
    login_method text
);


--
-- Name: merchant_store_bank_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_store_bank_accounts (
    id bigint NOT NULL,
    store_id bigint NOT NULL,
    account_holder_name text NOT NULL,
    account_number text,
    account_number_encrypted text,
    ifsc_code text,
    bank_name text,
    branch_name text,
    account_type text,
    is_verified boolean DEFAULT false,
    verified_by integer,
    verified_at timestamp with time zone,
    verification_method text,
    upi_id text,
    upi_verified boolean DEFAULT false,
    is_primary boolean DEFAULT false,
    is_active boolean DEFAULT true,
    bank_metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    razorpay_contact_id text,
    razorpay_fund_account_id text,
    bank_proof_r2_key text,
    upi_qr_r2_key text,
    beneficiary_name text,
    verification_response jsonb,
    attempt_count integer DEFAULT 0 NOT NULL,
    last_attempt_at timestamp with time zone,
    razorpay_validation_id text,
    payout_method text,
    bank_proof_type text,
    bank_proof_file_url text,
    upi_qr_screenshot_url text,
    is_disabled boolean DEFAULT false NOT NULL,
    verification_status text
);


--
-- Name: merchant_store_bank_accounts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_store_bank_accounts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_store_bank_accounts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_store_bank_accounts_id_seq OWNED BY public.merchant_store_bank_accounts.id;


--
-- Name: merchant_store_commission_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_store_commission_rules (
    id bigint NOT NULL,
    store_id bigint,
    parent_id bigint,
    service_type public.service_type NOT NULL,
    commission_type text NOT NULL,
    commission_value numeric(10,2) NOT NULL,
    min_order_value numeric(10,2),
    max_order_value numeric(10,2),
    applicable_cities text[],
    effective_from timestamp with time zone NOT NULL,
    effective_to timestamp with time zone,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by integer,
    parent_merchant_id text,
    priority smallint DEFAULT 100 NOT NULL,
    source_kind text DEFAULT 'MANUAL_OVERRIDE'::text NOT NULL,
    approved_by integer,
    reason text,
    CONSTRAINT check_store_or_parent_commission CHECK ((((store_id IS NOT NULL) AND (parent_id IS NULL)) OR ((store_id IS NULL) AND (parent_id IS NOT NULL)))),
    CONSTRAINT merchant_store_commission_rules_source_kind_check CHECK ((source_kind = ANY (ARRAY['MANUAL_OVERRIDE'::text, 'PROMOTIONAL'::text, 'SUBSCRIPTION_BENEFIT'::text])))
);


--
-- Name: merchant_store_commission_rules_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_store_commission_rules_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_store_commission_rules_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_store_commission_rules_id_seq OWNED BY public.merchant_store_commission_rules.id;


--
-- Name: merchant_store_payouts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_store_payouts (
    id bigint NOT NULL,
    payout_id text NOT NULL,
    store_id bigint NOT NULL,
    parent_id bigint,
    bank_account_id bigint,
    payout_amount numeric(12,2) NOT NULL,
    processing_fee numeric(10,2) DEFAULT 0,
    tds_deducted numeric(10,2) DEFAULT 0,
    adjustment_amount numeric(10,2) DEFAULT 0,
    net_payout_amount numeric(12,2) NOT NULL,
    period_start_date date NOT NULL,
    period_end_date date NOT NULL,
    total_orders_count integer DEFAULT 0,
    completed_orders_count integer DEFAULT 0,
    bank_account_holder text,
    bank_account_number text,
    bank_ifsc_code text,
    bank_name text,
    upi_id text,
    transaction_id text,
    utr_number text,
    pg_transaction_id text,
    status public.payout_status DEFAULT 'PENDING'::public.payout_status NOT NULL,
    failure_reason text,
    requested_at timestamp with time zone DEFAULT now() NOT NULL,
    processed_at timestamp with time zone,
    completed_at timestamp with time zone,
    failed_at timestamp with time zone,
    requested_by integer,
    processed_by integer,
    payout_metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    parent_merchant_id text,
    CONSTRAINT merchant_store_payouts_amount_positive CHECK ((payout_amount > (0)::numeric)),
    CONSTRAINT merchant_store_payouts_net_amount_non_negative CHECK ((net_payout_amount >= (0)::numeric)),
    CONSTRAINT merchant_store_payouts_net_amount_positive CHECK ((net_payout_amount >= (0)::numeric))
);


--
-- Name: merchant_store_payouts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_store_payouts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_store_payouts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_store_payouts_id_seq OWNED BY public.merchant_store_payouts.id;


--
-- Name: merchant_store_ratings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_store_ratings (
    id bigint NOT NULL,
    store_id bigint NOT NULL,
    order_id bigint,
    customer_id bigint,
    rating smallint NOT NULL,
    food_rating smallint,
    service_rating smallint,
    packaging_rating smallint,
    review_text text,
    review_title text,
    review_images text[],
    helpful_count integer DEFAULT 0,
    not_helpful_count integer DEFAULT 0,
    merchant_response text,
    merchant_responded_at timestamp with time zone,
    is_verified boolean DEFAULT false,
    is_flagged boolean DEFAULT false,
    flag_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    store_review_tags jsonb DEFAULT '[]'::jsonb NOT NULL,
    rider_review_tags jsonb DEFAULT '[]'::jsonb NOT NULL,
    rider_review_text text,
    merchant_responses jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT merchant_store_ratings_food_rating_check CHECK (((food_rating >= 1) AND (food_rating <= 5))),
    CONSTRAINT merchant_store_ratings_packaging_rating_check CHECK (((packaging_rating >= 1) AND (packaging_rating <= 5))),
    CONSTRAINT merchant_store_ratings_rating_check CHECK (((rating >= 1) AND (rating <= 5))),
    CONSTRAINT merchant_store_ratings_service_rating_check CHECK (((service_rating >= 1) AND (service_rating <= 5)))
);


--
-- Name: merchant_store_ratings_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_store_ratings_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_store_ratings_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_store_ratings_id_seq OWNED BY public.merchant_store_ratings.id;


--
-- Name: merchant_store_registration_progress; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_store_registration_progress (
    id bigint NOT NULL,
    parent_id bigint NOT NULL,
    store_id bigint,
    current_step integer DEFAULT 1 NOT NULL,
    total_steps integer DEFAULT 9,
    completed_steps integer DEFAULT 0,
    step_1_completed boolean DEFAULT false,
    step_2_completed boolean DEFAULT false,
    step_3_completed boolean DEFAULT false,
    step_4_completed boolean DEFAULT false,
    step_5_completed boolean DEFAULT false,
    step_6_completed boolean DEFAULT false,
    form_data jsonb DEFAULT '{}'::jsonb,
    registration_status text DEFAULT 'IN_PROGRESS'::text,
    completed_at timestamp with time zone,
    abandoned_at timestamp with time zone,
    abandonment_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_step_completed_at timestamp with time zone,
    step_payloads jsonb DEFAULT '{}'::jsonb NOT NULL,
    menu_upload_mode text,
    menu_upload_files jsonb DEFAULT '[]'::jsonb NOT NULL,
    step_7_completed boolean DEFAULT false,
    step_8_completed boolean DEFAULT false,
    step_9_completed boolean DEFAULT false,
    CONSTRAINT merchant_store_registration_progress_menu_upload_mode_check CHECK (((menu_upload_mode IS NULL) OR (menu_upload_mode = ANY (ARRAY['IMAGE'::text, 'CSV'::text, 'MANUAL'::text]))))
);


--
-- Name: merchant_store_registration_progress_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_store_registration_progress_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_store_registration_progress_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_store_registration_progress_id_seq OWNED BY public.merchant_store_registration_progress.id;


--
-- Name: merchant_store_self_delivery_riders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_store_self_delivery_riders (
    id bigint NOT NULL,
    store_id bigint NOT NULL,
    rider_name text NOT NULL,
    rider_mobile text NOT NULL,
    rider_email text,
    vehicle_number text,
    is_primary boolean DEFAULT false,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: merchant_store_self_delivery_riders_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_store_self_delivery_riders_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_store_self_delivery_riders_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_store_self_delivery_riders_id_seq OWNED BY public.merchant_store_self_delivery_riders.id;


--
-- Name: merchant_store_status_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_store_status_history (
    id bigint NOT NULL,
    store_id bigint NOT NULL,
    from_status public.store_status,
    to_status public.store_status NOT NULL,
    change_reason text,
    change_notes text,
    changed_by text NOT NULL,
    changed_by_id integer,
    changed_by_name text,
    status_metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    from_approval_status public.store_approval_status,
    to_approval_status public.store_approval_status,
    from_operational_status public.store_operational_status,
    to_operational_status public.store_operational_status
);


--
-- Name: merchant_store_status_history_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_store_status_history_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_store_status_history_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_store_status_history_id_seq OWNED BY public.merchant_store_status_history.id;


--
-- Name: merchant_stores; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_stores (
    id bigint NOT NULL,
    store_id text NOT NULL,
    parent_id bigint NOT NULL,
    store_name text NOT NULL,
    store_display_name text,
    store_description text,
    store_email text,
    store_phones text[],
    full_address text NOT NULL,
    landmark text,
    city text NOT NULL,
    state text NOT NULL,
    postal_code text NOT NULL,
    country text DEFAULT 'IN'::text,
    latitude numeric(10,8),
    longitude numeric(11,8),
    banner_url text,
    gallery_images text[],
    cuisine_types text[],
    avg_preparation_time_minutes integer DEFAULT 30,
    min_order_amount numeric(10,2) DEFAULT 0,
    delivery_radius_km numeric(5,2),
    is_pure_veg boolean DEFAULT false,
    accepts_online_payment boolean DEFAULT true,
    accepts_cash boolean DEFAULT true,
    status public.store_status DEFAULT 'INACTIVE'::public.store_status NOT NULL,
    approval_status public.store_approval_status DEFAULT 'DRAFT'::public.store_approval_status NOT NULL,
    approval_reason text,
    approved_by integer,
    approved_at timestamp with time zone,
    rejected_reason text,
    current_onboarding_step integer DEFAULT 1,
    onboarding_completed boolean DEFAULT false,
    onboarding_completed_at timestamp with time zone,
    is_active boolean DEFAULT false,
    is_accepting_orders boolean DEFAULT false,
    is_available boolean DEFAULT false,
    last_activity_at timestamp with time zone,
    deleted_at timestamp with time zone,
    deleted_by integer,
    delist_reason text,
    delisted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by integer,
    updated_by integer,
    store_type public.store_type,
    operational_status public.store_operational_status DEFAULT 'CLOSED'::public.store_operational_status,
    parent_merchant_id text,
    area_manager_id bigint,
    search_vector tsvector,
    custom_store_type text,
    packaging_charge_amount numeric(10,2),
    packaging_charge_last_updated_at timestamp with time zone,
    delivery_charge_per_km numeric(10,2),
    delivery_charge_per_km_last_updated_at timestamp with time zone,
    owner_full_name text,
    avg_prep_time_actual_minutes integer,
    prep_delay_pct numeric(5,2),
    prep_reliability_score numeric(5,4),
    prep_samples_count integer DEFAULT 0 NOT NULL,
    live_schedule_phase text,
    next_open_at timestamp with time zone,
    next_close_at timestamp with time zone,
    manual_override_active boolean DEFAULT false NOT NULL,
    live_status_updated_at timestamp with time zone,
    offer_pricing_cache_version bigint DEFAULT 1 NOT NULL,
    has_customer_visible_menu boolean DEFAULT false NOT NULL,
    banner_video_url text,
    public_slug text,
    food_categories text[],
    CONSTRAINT merchant_stores_delivery_charge_per_km_range CHECK (((delivery_charge_per_km IS NULL) OR ((delivery_charge_per_km >= (10)::numeric) AND (delivery_charge_per_km <= (15)::numeric)))),
    CONSTRAINT merchant_stores_latitude_valid CHECK (((latitude IS NULL) OR ((latitude >= ('-90'::integer)::numeric) AND (latitude <= (90)::numeric)))),
    CONSTRAINT merchant_stores_live_schedule_phase_check CHECK (((live_schedule_phase IS NULL) OR (live_schedule_phase = ANY (ARRAY['OFF_DAY'::text, 'BREAK'::text, 'PRE_BREAK'::text, 'WITHIN_SLOT'::text, 'OUTSIDE_HOURS'::text, 'NO_HOURS'::text])))),
    CONSTRAINT merchant_stores_longitude_valid CHECK (((longitude IS NULL) OR ((longitude >= ('-180'::integer)::numeric) AND (longitude <= (180)::numeric)))),
    CONSTRAINT merchant_stores_min_order_valid CHECK ((min_order_amount >= (0)::numeric)),
    CONSTRAINT merchant_stores_packaging_charge_amount_range CHECK (((packaging_charge_amount IS NULL) OR ((packaging_charge_amount >= (5)::numeric) AND (packaging_charge_amount <= (15)::numeric)))),
    CONSTRAINT merchant_stores_prep_time_positive CHECK ((avg_preparation_time_minutes > 0))
);


--
-- Name: merchant_stores_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_stores_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_stores_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_stores_id_seq OWNED BY public.merchant_stores.id;


--
-- Name: merchant_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_subscriptions (
    id bigint NOT NULL,
    merchant_id bigint NOT NULL,
    store_id bigint,
    plan_id bigint NOT NULL,
    subscription_status public.subscription_status_type DEFAULT 'INACTIVE'::public.subscription_status_type NOT NULL,
    payment_status public.subscription_payment_status_type DEFAULT 'PENDING'::public.subscription_payment_status_type NOT NULL,
    start_date timestamp with time zone NOT NULL,
    expiry_date timestamp with time zone NOT NULL,
    is_active boolean DEFAULT false,
    auto_renew boolean DEFAULT false,
    last_payment_date timestamp with time zone,
    next_billing_date timestamp with time zone,
    cancelled_at timestamp with time zone,
    cancellation_reason text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    auto_pay_enabled_at timestamp with time zone,
    auto_pay_disabled_at timestamp with time zone,
    last_auto_pay_attempt timestamp with time zone,
    auto_pay_failure_count integer DEFAULT 0,
    razorpay_customer_id text,
    razorpay_subscription_id text,
    payment_method text,
    payment_method_details jsonb DEFAULT '{}'::jsonb,
    auto_pay_enabled_by bigint,
    auto_pay_disabled_by bigint,
    next_auto_pay_date timestamp with time zone,
    upgraded_from bigint,
    credit_applied numeric(10,2) DEFAULT 0,
    billing_start_at timestamp with time zone,
    billing_end_at timestamp with time zone,
    plan_name_snapshot text,
    plan_code_snapshot text,
    billing_cycle_snapshot text,
    plan_list_price_paise bigint,
    plan_benefits_snapshot jsonb,
    CONSTRAINT auto_renew_next_billing_check CHECK (((auto_renew = false) OR ((auto_renew = true) AND (next_billing_date IS NOT NULL))))
);


--
-- Name: merchant_subscriptions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_subscriptions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_subscriptions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_subscriptions_id_seq OWNED BY public.merchant_subscriptions.id;


--
-- Name: merchant_users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_users (
    id bigint NOT NULL,
    user_id text NOT NULL,
    parent_id bigint,
    name text NOT NULL,
    email text NOT NULL,
    mobile text NOT NULL,
    password_hash text,
    last_login_at timestamp with time zone,
    login_count integer DEFAULT 0,
    role text DEFAULT 'STORE_MANAGER'::text NOT NULL,
    is_active boolean DEFAULT true,
    is_verified boolean DEFAULT false,
    user_metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    parent_merchant_id text
);


--
-- Name: merchant_users_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_users_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_users_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_users_id_seq OWNED BY public.merchant_users.id;


--
-- Name: merchant_wallet; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_wallet (
    id bigint NOT NULL,
    merchant_store_id bigint NOT NULL,
    merchant_parent_id bigint,
    available_balance numeric(14,2) DEFAULT 0 NOT NULL,
    pending_balance numeric(14,2) DEFAULT 0 NOT NULL,
    hold_balance numeric(14,2) DEFAULT 0 NOT NULL,
    reserve_balance numeric(14,2) DEFAULT 0 NOT NULL,
    total_earned numeric(14,2) DEFAULT 0 NOT NULL,
    total_withdrawn numeric(14,2) DEFAULT 0 NOT NULL,
    total_penalty numeric(14,2) DEFAULT 0 NOT NULL,
    total_commission_deducted numeric(14,2) DEFAULT 0 NOT NULL,
    status public.wallet_status_type DEFAULT 'ACTIVE'::public.wallet_status_type NOT NULL,
    version integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    pending_settlement numeric(14,2) DEFAULT 0 NOT NULL,
    lifetime_credit numeric(14,2) DEFAULT 0 NOT NULL,
    lifetime_debit numeric(14,2) DEFAULT 0 NOT NULL,
    settlement_paused boolean DEFAULT false NOT NULL,
    frozen_reason text,
    frozen_at timestamp with time zone,
    frozen_by_system_user_id bigint,
    last_settlement_at timestamp with time zone,
    locked_balance numeric(14,2) DEFAULT 0 NOT NULL,
    CONSTRAINT merchant_wallet_available_balance_check CHECK ((available_balance >= '-99999999.99'::numeric)),
    CONSTRAINT merchant_wallet_hold_balance_check CHECK ((hold_balance >= (0)::numeric)),
    CONSTRAINT merchant_wallet_pending_balance_check CHECK ((pending_balance >= (0)::numeric)),
    CONSTRAINT merchant_wallet_reserve_balance_check CHECK ((reserve_balance >= (0)::numeric))
);

ALTER TABLE ONLY public.merchant_wallet REPLICA IDENTITY FULL;


--
-- Name: merchant_wallet_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_wallet_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_wallet_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_wallet_id_seq OWNED BY public.merchant_wallet.id;


--
-- Name: merchant_wallet_ledger; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_wallet_ledger (
    id bigint NOT NULL,
    wallet_id bigint NOT NULL,
    direction public.wallet_transaction_direction NOT NULL,
    category public.wallet_transaction_category NOT NULL,
    balance_type public.wallet_balance_type NOT NULL,
    amount numeric(14,2) NOT NULL,
    balance_after numeric(14,2) NOT NULL,
    reference_type public.wallet_reference_type NOT NULL,
    reference_id bigint,
    reference_extra text,
    idempotency_key text,
    description text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    balance_before numeric(14,2),
    gst_amount numeric(12,2) DEFAULT 0,
    commission_amount numeric(12,2) DEFAULT 0,
    tds_amount numeric(12,2) DEFAULT 0,
    order_id bigint,
    status text DEFAULT 'COMPLETED'::text,
    CONSTRAINT merchant_wallet_ledger_amount_check CHECK ((amount > (0)::numeric))
);


--
-- Name: merchant_wallet_ledger_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_wallet_ledger_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_wallet_ledger_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_wallet_ledger_id_seq OWNED BY public.merchant_wallet_ledger.id;


--
-- Name: merchant_wallet_transactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_wallet_transactions (
    id bigint NOT NULL,
    wallet_id bigint NOT NULL,
    ledger_id bigint,
    direction public.wallet_transaction_direction NOT NULL,
    category public.wallet_transaction_category NOT NULL,
    amount numeric(14,2) NOT NULL,
    reference_type public.wallet_reference_type NOT NULL,
    reference_id bigint,
    reference_extra text,
    idempotency_key text,
    description text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    order_id bigint,
    CONSTRAINT merchant_wallet_transactions_amount_check CHECK ((amount > (0)::numeric))
);


--
-- Name: merchant_wallet_transactions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_wallet_transactions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: merchant_wallet_transactions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.merchant_wallet_transactions_id_seq OWNED BY public.merchant_wallet_transactions.id;


--
-- Name: offer_order_applications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.offer_order_applications (
    id bigint NOT NULL,
    order_id bigint NOT NULL,
    offer_source text NOT NULL,
    merchant_offer_id bigint,
    platform_offer_id bigint,
    offer_type text NOT NULL,
    offer_title text NOT NULL,
    coupon_code text,
    discount_amount numeric(10,2) DEFAULT 0 NOT NULL,
    platform_share numeric(10,2) DEFAULT 0 NOT NULL,
    merchant_share numeric(10,2) DEFAULT 0 NOT NULL,
    funding_mode text DEFAULT 'MERCHANT_ONLY'::text NOT NULL,
    snapshot_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    platform_contribution numeric(10,2),
    merchant_contribution numeric(10,2),
    CONSTRAINT offer_order_applications_funding_mode_chk CHECK ((funding_mode = ANY (ARRAY['PLATFORM_ONLY'::text, 'MERCHANT_ONLY'::text, 'CO_FUNDED'::text, 'PLATFORM_SHARE'::text]))),
    CONSTRAINT offer_order_applications_source_chk CHECK ((offer_source = ANY (ARRAY['MERCHANT'::text, 'PLATFORM'::text, 'COUPON'::text])))
);


--
-- Name: offer_order_applications_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.offer_order_applications_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: offer_order_applications_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.offer_order_applications_id_seq OWNED BY public.offer_order_applications.id;


--
-- Name: order_cancellation_reason_catalog; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_cancellation_reason_catalog (
    id bigint NOT NULL,
    attribute text NOT NULL,
    label text NOT NULL,
    reason_code text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    channel text DEFAULT 'web'::text NOT NULL,
    service_type text,
    CONSTRAINT order_cancellation_reason_catalog_channel_check CHECK ((channel = ANY (ARRAY['web'::text, 'app'::text]))),
    CONSTRAINT order_cancellation_reason_catalog_service_type_check CHECK (((service_type IS NULL) OR (service_type = ANY (ARRAY['food'::text, 'person_ride'::text, 'parcel'::text]))))
);


--
-- Name: order_cancellation_reason_catalog_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_cancellation_reason_catalog_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_cancellation_reason_catalog_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_cancellation_reason_catalog_id_seq OWNED BY public.order_cancellation_reason_catalog.id;


--
-- Name: order_cancellation_reasons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_cancellation_reasons (
    id bigint NOT NULL,
    order_id bigint NOT NULL,
    cancelled_by text NOT NULL,
    cancelled_by_id integer,
    reason_code text NOT NULL,
    reason_text text,
    refund_status text DEFAULT 'pending'::text,
    refund_amount numeric(10,2),
    penalty_applied boolean DEFAULT false,
    penalty_amount numeric(10,2),
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    catalog_reason_id bigint,
    cancelled_by_type text,
    cancelled_by_label text,
    display_reason text,
    attribute text,
    rejection_label text,
    action_source text,
    cancel_mode text
);


--
-- Name: order_cancellation_reasons_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_cancellation_reasons_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_cancellation_reasons_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_cancellation_reasons_id_seq OWNED BY public.order_cancellation_reasons.id;


--
-- Name: order_eta_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_eta_snapshots (
    id bigint NOT NULL,
    order_id text NOT NULL,
    order_source text DEFAULT 'orders_core'::text NOT NULL,
    eta_seconds integer NOT NULL,
    eta_at timestamp with time zone DEFAULT now() NOT NULL,
    trigger_event text,
    distance_km numeric(8,2),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT order_eta_snapshots_order_source_check CHECK ((order_source = ANY (ARRAY['core_orders'::text, 'orders_core'::text])))
);


--
-- Name: order_eta_snapshots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_eta_snapshots_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_eta_snapshots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_eta_snapshots_id_seq OWNED BY public.order_eta_snapshots.id;


--
-- Name: order_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_events (
    id bigint NOT NULL,
    order_id text NOT NULL,
    event text DEFAULT 'PLACED'::text NOT NULL,
    actor_type text,
    actor_id integer,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    provider_event_id text,
    synced_to_provider boolean DEFAULT false,
    provider_sync_error text,
    event_type public.order_event_type DEFAULT 'PLACED'::public.order_event_type NOT NULL,
    order_source text DEFAULT 'orders_core'::text NOT NULL,
    from_status text,
    to_status text DEFAULT 'PLACED'::text NOT NULL,
    payload jsonb
);


--
-- Name: order_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_events_id_seq OWNED BY public.order_events.id;


--
-- Name: order_food_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_food_items (
    id bigint NOT NULL,
    order_id bigint NOT NULL,
    item_name text NOT NULL,
    quantity integer DEFAULT 1 NOT NULL,
    unit_price numeric(10,2) NOT NULL,
    total_price numeric(10,2) NOT NULL,
    special_instructions text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT order_food_items_quantity_positive CHECK ((quantity > 0)),
    CONSTRAINT order_food_items_total_price_non_negative CHECK ((total_price >= (0)::numeric)),
    CONSTRAINT order_food_items_unit_price_non_negative CHECK ((unit_price >= (0)::numeric))
);


--
-- Name: order_food_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_food_items_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_food_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_food_items_id_seq OWNED BY public.order_food_items.id;


--
-- Name: order_food_otps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_food_otps (
    id bigint NOT NULL,
    order_id bigint NOT NULL,
    otp_code text NOT NULL,
    otp_type text NOT NULL,
    verified_at timestamp with time zone,
    verified_by text,
    attempt_count integer DEFAULT 0 NOT NULL,
    locked_until timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT order_food_otps_otp_type_check CHECK ((otp_type = ANY (ARRAY['PICKUP'::text, 'DELIVERY'::text, 'RTO'::text])))
);


--
-- Name: order_food_otps_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_food_otps_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_food_otps_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_food_otps_id_seq OWNED BY public.order_food_otps.id;


--
-- Name: order_item_addons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_item_addons (
    id bigint NOT NULL,
    order_item_id bigint NOT NULL,
    addon_id bigint,
    addon_name text NOT NULL,
    addon_type text,
    addon_price numeric(10,2) DEFAULT 0,
    quantity integer DEFAULT 1,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: order_item_addons_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_item_addons_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_item_addons_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_item_addons_id_seq OWNED BY public.order_item_addons.id;


--
-- Name: order_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_items (
    id bigint NOT NULL,
    order_id bigint NOT NULL,
    item_type text NOT NULL,
    item_name text NOT NULL,
    quantity integer DEFAULT 1 NOT NULL,
    unit_price numeric(10,2),
    total_price numeric(10,2),
    description text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    item_id bigint,
    merchant_menu_id bigint,
    item_title text,
    item_description text,
    item_image_url text,
    item_category text,
    item_subcategory text,
    tax_percentage numeric(5,2) DEFAULT 0,
    tax_amount numeric(10,2) DEFAULT 0,
    merchant_offer jsonb DEFAULT '{}'::jsonb,
    platform_offer jsonb DEFAULT '{}'::jsonb,
    final_item_price numeric(10,2),
    discount_amount numeric(10,2) DEFAULT 0,
    is_veg boolean,
    spice_level text,
    customizations text,
    item_weight_kg numeric(5,2),
    item_value numeric(10,2),
    item_metadata jsonb DEFAULT '{}'::jsonb,
    merchant_menu_item_id bigint,
    CONSTRAINT order_items_quantity_positive CHECK ((quantity > 0)),
    CONSTRAINT order_items_total_price_positive CHECK ((total_price >= (0)::numeric)),
    CONSTRAINT order_items_unit_price_non_negative CHECK ((unit_price >= (0)::numeric)),
    CONSTRAINT order_items_unit_price_positive CHECK ((unit_price >= (0)::numeric))
);


--
-- Name: order_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_items_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_items_id_seq OWNED BY public.order_items.id;


--
-- Name: order_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_payments (
    id bigint NOT NULL,
    order_id bigint NOT NULL,
    payment_attempt_no integer DEFAULT 1 NOT NULL,
    payment_source text,
    payment_mode public.payment_mode_type NOT NULL,
    transaction_id text,
    mp_transaction_id text,
    pg_transaction_id text,
    pg_name text,
    pg_order_id text,
    pg_payment_id text,
    pg_signature text,
    payment_status public.payment_status_type DEFAULT 'pending'::public.payment_status_type NOT NULL,
    payment_amount numeric(12,2) NOT NULL,
    payment_fee numeric(10,2) DEFAULT 0,
    net_amount numeric(12,2),
    coupon_code text,
    coupon_type text,
    coupon_value numeric(10,2),
    coupon_max_discount numeric(10,2),
    coupon_discount_applied numeric(10,2) DEFAULT 0,
    is_refunded boolean DEFAULT false,
    refunded_amount numeric(12,2) DEFAULT 0,
    refund_transaction_id text,
    pg_response jsonb DEFAULT '{}'::jsonb,
    payment_metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT order_payments_amount_positive CHECK ((payment_amount > (0)::numeric)),
    CONSTRAINT order_payments_attempt_positive CHECK ((payment_attempt_no > 0)),
    CONSTRAINT order_payments_payment_amount_positive CHECK ((payment_amount > (0)::numeric)),
    CONSTRAINT order_payments_payment_attempt_positive CHECK ((payment_attempt_no > 0))
);


--
-- Name: order_payments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_payments_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_payments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_payments_id_seq OWNED BY public.order_payments.id;


--
-- Name: order_pickup_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_pickup_tokens (
    id bigint NOT NULL,
    order_id bigint NOT NULL,
    merchant_id bigint,
    store_id bigint,
    token text NOT NULL,
    status public.order_pickup_token_status DEFAULT 'ACTIVE'::public.order_pickup_token_status NOT NULL,
    assigned_rider_id bigint,
    generated_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone,
    used_at timestamp with time zone,
    scanned_at timestamp with time zone,
    scanned_by_rider_id bigint,
    scanned_device text,
    invalidated_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    kot_number text,
    kot_version integer DEFAULT 1 NOT NULL,
    last_kot_printed_at timestamp with time zone,
    kot_print_count integer DEFAULT 0 NOT NULL
);


--
-- Name: order_pickup_tokens_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.order_pickup_tokens ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.order_pickup_tokens_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: order_remarks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_remarks (
    id bigint NOT NULL,
    order_id bigint NOT NULL,
    actor_type text NOT NULL,
    actor_id bigint,
    actor_name text,
    action_taken text,
    remark text NOT NULL,
    remark_category text,
    remark_priority text DEFAULT 'normal'::text,
    visible_to text[],
    is_internal boolean DEFAULT false,
    remark_metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_edited_at timestamp with time zone,
    last_edited_by_actor_type text,
    last_edited_by_actor_id bigint,
    last_edited_by_actor_name text
);


--
-- Name: order_remarks_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_remarks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_remarks_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_remarks_id_seq OWNED BY public.order_remarks.id;


--
-- Name: order_rider_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_rider_assignments (
    id bigint NOT NULL,
    order_id bigint NOT NULL,
    rider_id integer NOT NULL,
    rider_name text,
    rider_mobile text,
    rider_vehicle_type text,
    rider_vehicle_number text,
    delivery_provider text,
    provider_rider_id text,
    assignment_status public.rider_assignment_status DEFAULT 'pending'::public.rider_assignment_status NOT NULL,
    assignment_method text,
    assignment_score numeric(5,2),
    distance_to_pickup_km numeric(6,2),
    estimated_arrival_minutes integer,
    assigned_at timestamp with time zone,
    accepted_at timestamp with time zone,
    rejected_at timestamp with time zone,
    reached_merchant_at timestamp with time zone,
    picked_up_at timestamp with time zone,
    delivered_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    cancellation_reason text,
    cancellation_reason_code text,
    cancelled_by text,
    cancelled_by_id bigint,
    distance_to_merchant_km numeric(6,2),
    distance_to_customer_km numeric(6,2),
    total_distance_km numeric(6,2),
    rider_earning numeric(10,2),
    commission_amount numeric(10,2),
    tip_amount numeric(10,2) DEFAULT 0,
    assignment_metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    provider_assignment_id text,
    provider_assignment_status text,
    synced_to_provider boolean DEFAULT false,
    provider_sync_error text,
    provider_sync_retry_count integer DEFAULT 0,
    provider_response jsonb DEFAULT '{}'::jsonb,
    provider_metadata jsonb DEFAULT '{}'::jsonb,
    order_core_id bigint,
    order_id_text text,
    assignment_sequence integer DEFAULT 1 NOT NULL,
    service_type text DEFAULT 'food'::text NOT NULL,
    unassigned_at timestamp with time zone,
    is_active boolean DEFAULT false NOT NULL,
    merchant_rider_in_uniform boolean,
    merchant_uniform_reported_at timestamp with time zone,
    reached_customer_at timestamp with time zone,
    rider_merchant_rating smallint,
    rider_merchant_feedback_tags jsonb,
    rider_merchant_feedback_at timestamp with time zone,
    rider_merchant_feedback_skipped boolean DEFAULT false NOT NULL,
    reached_merchant_skipped boolean DEFAULT false NOT NULL,
    picked_up_actor_type text,
    picked_up_actor_label text,
    customer_rider_in_uniform boolean,
    customer_uniform_reported_at timestamp with time zone,
    rider_merchant_feedback_messages text[],
    pickup_acknowledged boolean DEFAULT false NOT NULL,
    pickup_acknowledged_at timestamp with time zone,
    pickup_acknowledged_by integer,
    pickup_acknowledgement_version integer DEFAULT 1 NOT NULL,
    vehicle_id bigint,
    CONSTRAINT order_rider_assignments_distance_positive CHECK (((distance_to_pickup_km IS NULL) OR (distance_to_pickup_km >= (0)::numeric))),
    CONSTRAINT order_rider_assignments_earning_positive CHECK (((rider_earning IS NULL) OR (rider_earning >= (0)::numeric))),
    CONSTRAINT order_rider_assignments_rider_merchant_rating_check CHECK (((rider_merchant_rating IS NULL) OR ((rider_merchant_rating >= 1) AND (rider_merchant_rating <= 5))))
);


--
-- Name: order_rider_assignments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_rider_assignments_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_rider_assignments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_rider_assignments_id_seq OWNED BY public.order_rider_assignments.id;


--
-- Name: order_status_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_status_history (
    id bigint NOT NULL,
    order_id bigint NOT NULL,
    from_status public.order_status_type,
    to_status public.order_status_type NOT NULL,
    changed_by text NOT NULL,
    changed_by_id integer,
    reason text,
    location_lat double precision,
    location_lon double precision,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    synced_to_provider boolean DEFAULT false,
    provider_status text
);


--
-- Name: order_status_history_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_status_history_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_status_history_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_status_history_id_seq OWNED BY public.order_status_history.id;


--
-- Name: order_timelines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_timelines (
    id bigint NOT NULL,
    order_id bigint NOT NULL,
    status text NOT NULL,
    previous_status text,
    actor_type text NOT NULL,
    actor_id bigint,
    actor_name text,
    status_message text,
    metadata jsonb DEFAULT '{}'::jsonb,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    expected_by_at timestamp with time zone
);


--
-- Name: order_timelines_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_timelines_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_timelines_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_timelines_id_seq OWNED BY public.order_timelines.id;


--
-- Name: orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orders (
    id bigint NOT NULL,
    order_type public.order_type NOT NULL,
    external_ref text,
    rider_id integer,
    merchant_id integer,
    customer_id integer,
    pickup_address text NOT NULL,
    drop_address text NOT NULL,
    pickup_lat double precision NOT NULL,
    pickup_lon double precision NOT NULL,
    drop_lat double precision NOT NULL,
    drop_lon double precision NOT NULL,
    distance_km numeric(10,2),
    eta_seconds integer,
    fare_amount numeric(10,2),
    commission_amount numeric(10,2),
    rider_earning numeric(10,2),
    status public.order_status_type DEFAULT 'assigned'::public.order_status_type NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    cancellation_reason_id bigint,
    restaurant_name text,
    restaurant_phone text,
    preparation_time_minutes integer,
    food_items_count integer,
    food_items_total_value numeric(10,2),
    requires_utensils boolean DEFAULT false,
    delivery_instructions text,
    package_weight_kg numeric(5,2),
    package_length_cm numeric(5,2),
    package_width_cm numeric(5,2),
    package_height_cm numeric(5,2),
    package_value numeric(10,2),
    is_fragile boolean DEFAULT false,
    is_cod boolean DEFAULT false,
    cod_amount numeric(10,2),
    requires_signature boolean DEFAULT false,
    requires_otp_verification boolean DEFAULT false,
    insurance_required boolean DEFAULT false,
    insurance_amount numeric(10,2),
    package_description text,
    passenger_name text,
    passenger_phone text,
    passenger_count integer DEFAULT 1,
    ride_type text,
    vehicle_type_required text,
    base_fare numeric(10,2),
    distance_fare numeric(10,2),
    time_fare numeric(10,2),
    surge_multiplier numeric(3,2) DEFAULT 1.0,
    toll_charges numeric(10,2) DEFAULT 0,
    parking_charges numeric(10,2) DEFAULT 0,
    waiting_charges numeric(10,2) DEFAULT 0,
    scheduled_ride boolean DEFAULT false,
    scheduled_pickup_time timestamp with time zone,
    return_trip boolean DEFAULT false,
    return_pickup_address text,
    return_pickup_lat double precision,
    return_pickup_lon double precision,
    return_pickup_time timestamp with time zone,
    priority text DEFAULT 'normal'::text,
    special_requirements text[],
    contact_person_name text,
    contact_person_phone text,
    estimated_pickup_time timestamp with time zone,
    estimated_delivery_time timestamp with time zone,
    actual_pickup_time timestamp with time zone,
    actual_delivery_time timestamp with time zone,
    delivery_proof_url text,
    delivery_proof_type text,
    customer_rating smallint,
    customer_feedback text,
    food_order_status public.food_order_status,
    source public.provider_type DEFAULT 'internal'::public.provider_type NOT NULL,
    provider_order_id text,
    provider_reference text,
    synced_with_provider boolean DEFAULT false,
    last_sync_at timestamp with time zone,
    sync_status text,
    sync_error text,
    provider_metadata jsonb DEFAULT '{}'::jsonb,
    provider_fare_amount numeric(10,2),
    provider_commission numeric(10,2),
    created_via text DEFAULT 'app'::text,
    created_by_user_id integer,
    assigned_via text DEFAULT 'auto'::text,
    provider_status text,
    provider_status_updated_at timestamp with time zone,
    swiggy_order_id text,
    swiggy_restaurant_id text,
    swiggy_customer_id text,
    swiggy_delivery_partner_id text,
    zomato_order_id text,
    zomato_restaurant_id text,
    zomato_customer_id text,
    zomato_delivery_partner_id text,
    rapido_booking_id text,
    rapido_rider_id text,
    rapido_customer_id text,
    rapido_trip_id text
);


--
-- Name: orders_core; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orders_core (
    id bigint NOT NULL,
    order_uuid uuid DEFAULT gen_random_uuid() NOT NULL,
    order_type public.order_type NOT NULL,
    order_source public.order_source_type DEFAULT 'internal'::public.order_source_type NOT NULL,
    external_ref text,
    rider_id integer,
    customer_id bigint,
    merchant_store_id bigint,
    merchant_parent_id bigint,
    pickup_address_raw text NOT NULL,
    pickup_address_normalized text,
    pickup_address_geocoded text,
    pickup_lat numeric(9,6) NOT NULL,
    pickup_lon numeric(9,6) NOT NULL,
    drop_address_raw text NOT NULL,
    drop_address_normalized text,
    drop_address_geocoded text,
    drop_lat numeric(9,6) NOT NULL,
    drop_lon numeric(9,6) NOT NULL,
    distance_km numeric(10,2),
    eta_seconds integer,
    pickup_address_deviation_meters numeric(8,2),
    drop_address_deviation_meters numeric(8,2),
    distance_mismatch_flagged boolean DEFAULT false NOT NULL,
    fare_amount numeric(10,2),
    commission_amount numeric(10,2),
    rider_earning numeric(10,2),
    status public.order_status_type DEFAULT 'assigned'::public.order_status_type NOT NULL,
    current_status text,
    payment_status public.payment_status_type DEFAULT 'pending'::public.payment_status_type,
    payment_method public.payment_mode_type,
    risk_flagged boolean DEFAULT false NOT NULL,
    risk_reason text,
    is_bulk_order boolean DEFAULT false NOT NULL,
    bulk_order_group_id text,
    cancellation_reason_id bigint,
    cancelled_at timestamp with time zone,
    cancelled_by text,
    cancelled_by_id bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    estimated_pickup_time timestamp with time zone,
    estimated_delivery_time timestamp with time zone,
    actual_pickup_time timestamp with time zone,
    actual_delivery_time timestamp with time zone,
    items jsonb,
    cancelled_by_type text,
    cancellation_details jsonb,
    formatted_order_id text,
    delivery_latitude numeric(10,7),
    delivery_longitude numeric(10,7),
    delivery_address text,
    item_total numeric(12,2) DEFAULT 0,
    addon_total numeric(12,2) DEFAULT 0,
    grand_total numeric(12,2),
    tip_amount numeric(12,2) DEFAULT 0,
    placed_at timestamp with time zone,
    manual_status_updated_by_email text,
    eta_breached_at timestamp with time zone,
    eta_breached_timeline_id bigint,
    first_eta_at timestamp with time zone,
    billing_snapshot jsonb,
    billing_ruleset_version integer,
    order_id text,
    donation_amount numeric(12,2),
    checkout_metadata jsonb,
    delivery_type text DEFAULT 'delivery'::text NOT NULL,
    eta_min_minutes integer,
    eta_max_minutes integer,
    promised_delivery_at timestamp with time zone,
    eta_generated_at timestamp with time zone,
    eta_buffer_minutes integer,
    eta_prep_minutes integer,
    eta_rider_assignment_minutes integer,
    eta_rider_to_store_minutes integer,
    eta_store_to_customer_minutes integer,
    eta_traffic_delay_minutes integer,
    eta_weather_delay_minutes integer,
    eta_congestion_delay_minutes integer,
    eta_route_distance_km numeric(10,2),
    eta_confidence_score numeric(5,2),
    eta_version integer DEFAULT 1 NOT NULL,
    eta_mapbox_route_id text,
    eta_route_snapshot jsonb,
    eta_metadata jsonb,
    pickup_otp text,
    delivery_otp text,
    rto_otp text,
    prep_ready_by_at timestamp with time zone,
    prep_time_minutes integer,
    prep_delay_minutes integer DEFAULT 0 NOT NULL,
    prepared_late_minutes integer,
    handed_over_to_rider_at timestamp with time zone,
    rider_picked_up_at timestamp with time zone,
    eta_food_prep_minutes integer,
    eta_kitchen_load_buffer_minutes integer,
    eta_pickup_buffer_minutes integer,
    eta_apartment_buffer_minutes integer,
    eta_rider_arrival_minutes integer,
    eta_critical_path_minutes integer,
    eta_traffic_multiplier numeric(5,3),
    eta_weather_multiplier numeric(5,3),
    eta_peak_hour_multiplier numeric(5,3),
    eta_weather_state text,
    eta_peak_window text,
    eta_drop_context text,
    eta_engine_version text,
    eta_v2_metadata jsonb,
    actual_delivered_at timestamp with time zone,
    eta_prediction_error_minutes integer,
    delivery_instructions_list jsonb DEFAULT '[]'::jsonb NOT NULL,
    merchant_instructions_list jsonb DEFAULT '[]'::jsonb NOT NULL,
    is_scheduled_order boolean DEFAULT false NOT NULL,
    prep_delay_use_count integer DEFAULT 0 NOT NULL,
    default_system_kpt_minutes integer,
    delivery_initiator public.delivery_initiator_type DEFAULT 'customer'::public.delivery_initiator_type,
    promised_eta_minutes integer,
    current_eta_minutes integer,
    expected_ready_at timestamp with time zone,
    actual_ready_at timestamp with time zone,
    reached_store_at timestamp with time zone,
    merchant_delayed boolean DEFAULT false NOT NULL,
    merchant_delay_minutes integer DEFAULT 0 NOT NULL,
    merchant_delay_reason text,
    rider_wait_minutes integer,
    live_eta_updated_at timestamp with time zone,
    live_promised_delivery_at timestamp with time zone,
    alternate_contact_name text,
    alternate_contact_phone text,
    alternate_contact_set_at timestamp with time zone,
    delivery_primary_contact_name text,
    delivery_primary_contact_phone text,
    dispatch_manual_hold boolean DEFAULT false NOT NULL,
    total_ctm numeric(12,2) DEFAULT 0,
    merchant_precision_discount numeric(12,2) DEFAULT 0 NOT NULL,
    tax_invoice_number text,
    delivery_fee_gross numeric(10,2),
    delivery_subsidy numeric(10,2),
    routed_to_system_user_id bigint,
    routed_to_email text,
    routed_to_at timestamp with time zone,
    total_refunded numeric(12,2) DEFAULT 0,
    rider_pre_pickup_allowance numeric(10,2) DEFAULT 0 NOT NULL,
    rider_pickup_distance_meters integer,
    pickup_otp_radius_notified_at timestamp with time zone,
    delivery_otp_radius_notified_at timestamp with time zone,
    rider_pre_pickup_funding text,
    rider_post_pickup_amount numeric(10,2),
    rider_post_pickup_funding text,
    CONSTRAINT orders_core_cancelled_by_type_check CHECK (((cancelled_by_type IS NULL) OR (cancelled_by_type = ANY (ARRAY['store'::text, 'customer'::text, 'system'::text, 'rider'::text, 'admin'::text])))),
    CONSTRAINT orders_core_delivery_latitude_valid CHECK (((delivery_latitude IS NULL) OR ((delivery_latitude >= ('-90'::integer)::numeric) AND (delivery_latitude <= (90)::numeric)))),
    CONSTRAINT orders_core_delivery_longitude_valid CHECK (((delivery_longitude IS NULL) OR ((delivery_longitude >= ('-180'::integer)::numeric) AND (delivery_longitude <= (180)::numeric)))),
    CONSTRAINT orders_core_delivery_type_check CHECK ((delivery_type = ANY (ARRAY['delivery'::text, 'self_pickup'::text]))),
    CONSTRAINT orders_core_rider_post_pickup_amount_nonneg CHECK (((rider_post_pickup_amount IS NULL) OR (rider_post_pickup_amount >= (0)::numeric))),
    CONSTRAINT orders_core_rider_post_pickup_funding_check CHECK (((rider_post_pickup_funding IS NULL) OR (rider_post_pickup_funding = ANY (ARRAY['company'::text, 'customer'::text, 'shared'::text])))),
    CONSTRAINT orders_core_rider_pre_pickup_funding_check CHECK (((rider_pre_pickup_funding IS NULL) OR (rider_pre_pickup_funding = ANY (ARRAY['company'::text, 'customer'::text, 'shared'::text]))))
);

ALTER TABLE ONLY public.orders_core REPLICA IDENTITY FULL;


--
-- Name: orders_core_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.orders_core_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: orders_core_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.orders_core_id_seq OWNED BY public.orders_core.id;


--
-- Name: orders_food; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orders_food (
    id bigint NOT NULL,
    order_id bigint,
    merchant_store_id bigint,
    merchant_parent_id bigint,
    restaurant_name text,
    restaurant_phone text,
    preparation_time_minutes integer,
    food_items_count integer,
    food_items_total_value numeric(12,2),
    items jsonb,
    requires_utensils boolean DEFAULT false,
    is_fragile boolean DEFAULT false NOT NULL,
    is_high_value boolean DEFAULT false NOT NULL,
    veg_non_veg public.veg_non_veg_type,
    delivery_instructions text,
    customer_id bigint,
    customer_name text,
    customer_phone text,
    customer_email text,
    rider_id integer,
    rider_name text,
    rider_phone text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    order_status text DEFAULT 'CREATED'::text NOT NULL,
    accepted_at timestamp with time zone,
    prepared_at timestamp with time zone,
    dispatched_at timestamp with time zone,
    delivered_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    rejected_reason text,
    cancelled_by text,
    cancelled_by_id bigint,
    cancelled_by_type text,
    cancellation_reason_id bigint,
    cancellation_details jsonb,
    is_rto boolean DEFAULT false NOT NULL,
    rto_at timestamp with time zone,
    formatted_order_id text,
    merchant_self_delivery_rider_id bigint,
    core_order_id text,
    preparing_at timestamp with time zone,
    accepted_by_label text,
    cancelled_by_label text,
    pickup_otp text,
    delivery_otp text,
    rto_otp text,
    prep_ready_by_at timestamp with time zone,
    prep_time_source text,
    prep_delay_minutes integer DEFAULT 0 NOT NULL,
    prepared_late_minutes integer,
    handed_over_to_rider_at timestamp with time zone,
    rider_picked_up_at timestamp with time zone,
    delivery_instructions_list jsonb DEFAULT '[]'::jsonb NOT NULL,
    merchant_instructions_list jsonb DEFAULT '[]'::jsonb NOT NULL,
    is_scheduled_order boolean DEFAULT false NOT NULL,
    prep_delay_use_count integer DEFAULT 0 NOT NULL,
    rider_reached_pickup_at timestamp with time zone,
    pickup_wait_seconds integer,
    pickup_timer_started_at timestamp with time zone,
    pickup_duration_seconds integer,
    pickup_verification_token text,
    customer_packaging_feedback text,
    customer_packaging_reported_at timestamp with time zone,
    expected_ready_at timestamp with time zone,
    last_prep_delay_minutes_added integer,
    merchant_acceptance_deadline_at timestamp with time zone,
    merchant_acceptance_window_seconds integer,
    merchant_acceptance_timeout_processed_at timestamp with time zone,
    acceptance_source text,
    decision_device_id text,
    decision_user_id text,
    CONSTRAINT orders_food_cancelled_by_type_check CHECK (((cancelled_by_type IS NULL) OR (cancelled_by_type = ANY (ARRAY['store'::text, 'customer'::text, 'system'::text, 'rider'::text, 'admin'::text])))),
    CONSTRAINT orders_food_customer_packaging_feedback_check CHECK (((customer_packaging_feedback IS NULL) OR (customer_packaging_feedback = ANY (ARRAY['good'::text, 'not_good'::text])))),
    CONSTRAINT orders_food_order_status_check CHECK (((order_status IS NULL) OR (order_status = ANY (ARRAY['CREATED'::text, 'ACCEPTED'::text, 'PREPARING'::text, 'READY_FOR_PICKUP'::text, 'OUT_FOR_DELIVERY'::text, 'DELIVERED'::text, 'RTO'::text, 'CANCELLED'::text]))))
);

ALTER TABLE ONLY public.orders_food REPLICA IDENTITY FULL;


--
-- Name: orders_food_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.orders_food_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: orders_food_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.orders_food_id_seq OWNED BY public.orders_food.id;


--
-- Name: orders_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.orders_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: orders_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.orders_id_seq OWNED BY public.orders.id;


--
-- Name: orders_ride; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orders_ride (
    id bigint NOT NULL,
    order_id bigint NOT NULL,
    passenger_name text,
    passenger_phone text,
    passenger_count integer DEFAULT 1,
    ride_type text,
    vehicle_type_required text,
    waiting_charges numeric(10,2) DEFAULT 0,
    toll_charges numeric(10,2) DEFAULT 0,
    parking_charges numeric(10,2) DEFAULT 0,
    scheduled_ride boolean DEFAULT false,
    scheduled_pickup_time timestamp with time zone,
    return_trip boolean DEFAULT false,
    return_pickup_address text,
    return_pickup_lat numeric(9,6),
    return_pickup_lon numeric(9,6),
    return_pickup_time timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    booked_for_self boolean DEFAULT true NOT NULL,
    pickup_distance_from_booker_km numeric(8,2),
    far_pickup_prompt_shown boolean DEFAULT false NOT NULL,
    far_pickup_acknowledged boolean DEFAULT false NOT NULL,
    intermediate_stops jsonb DEFAULT '[]'::jsonb NOT NULL,
    estimated_fare numeric(10,2) DEFAULT 0 NOT NULL,
    final_fare numeric(10,2),
    amount_collected numeric(10,2) DEFAULT 0 NOT NULL,
    currency text DEFAULT 'INR'::text NOT NULL,
    payment_method text,
    assigned_rider_id integer,
    rider_assigned_at timestamp with time zone,
    search_started_at timestamp with time zone,
    search_expires_at timestamp with time zone,
    cancelled_by_type text,
    cancelled_at timestamp with time zone,
    cancellation_reason_code text,
    cancellation_reason_text text,
    cancel_mode text,
    rider_reached_pickup_at timestamp with time zone,
    pickup_otp_verified_at timestamp with time zone,
    customer_tip_amount numeric(10,2) DEFAULT 0 NOT NULL,
    dispatch_retry_count integer DEFAULT 0 NOT NULL,
    search_extended_until timestamp with time zone,
    tip_boost_applied boolean DEFAULT false NOT NULL,
    higher_dispatch_priority boolean DEFAULT false NOT NULL,
    awaiting_tip_boost boolean DEFAULT false NOT NULL,
    pickup_address text,
    pickup_lat numeric(9,6),
    pickup_lon numeric(9,6),
    drop_address text,
    drop_lat numeric(9,6),
    drop_lon numeric(9,6),
    stop_1_address text,
    stop_1_lat numeric(9,6),
    stop_1_lon numeric(9,6),
    stop_2_address text,
    stop_2_lat numeric(9,6),
    stop_2_lon numeric(9,6),
    pickup_otp text,
    prebook_tip_amount numeric(10,2) DEFAULT 0 NOT NULL,
    search_boost_tip_1 numeric(10,2) DEFAULT 0 NOT NULL,
    search_boost_tip_2 numeric(10,2) DEFAULT 0 NOT NULL,
    pickup_wait_seconds integer,
    admin_rider_payment_cleared_at timestamp with time zone,
    accept_payout_snapshot jsonb,
    cash_collected_at timestamp with time zone,
    cash_collected_by_rider_id integer,
    settlement_id text,
    CONSTRAINT orders_ride_cancel_mode_check CHECK (((cancel_mode IS NULL) OR (cancel_mode = ANY (ARRAY['manual'::text, 'auto'::text, 'timeout'::text])))),
    CONSTRAINT orders_ride_cancelled_by_type_check CHECK (((cancelled_by_type IS NULL) OR (cancelled_by_type = ANY (ARRAY['customer'::text, 'rider'::text, 'system'::text, 'admin'::text])))),
    CONSTRAINT orders_ride_guest_passenger_name CHECK (((booked_for_self = true) OR (passenger_name IS NOT NULL))),
    CONSTRAINT orders_ride_intermediate_stops_max_two CHECK (((jsonb_typeof(intermediate_stops) = 'array'::text) AND (jsonb_array_length(intermediate_stops) <= 2))),
    CONSTRAINT orders_ride_passenger_count_positive CHECK (((passenger_count IS NULL) OR (passenger_count >= 1)))
);


--
-- Name: orders_ride_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.orders_ride_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: orders_ride_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.orders_ride_id_seq OWNED BY public.orders_ride.id;


--
-- Name: orders_tax_invoice_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.orders_tax_invoice_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: payment_payout_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payment_payout_rules (
    id bigint NOT NULL,
    rule_code text NOT NULL,
    rule_name text NOT NULL,
    party_type public.payment_wallet_party_type DEFAULT 'MERCHANT'::public.payment_wallet_party_type NOT NULL,
    min_payout_amount numeric(14,2) DEFAULT 100 NOT NULL,
    max_payout_amount numeric(14,2),
    requires_admin_approval boolean DEFAULT true NOT NULL,
    auto_approve_below numeric(14,2),
    max_daily_payout numeric(14,2),
    max_retries integer DEFAULT 3 NOT NULL,
    retry_delay_minutes integer DEFAULT 30 NOT NULL,
    commission_at_payout boolean DEFAULT false NOT NULL,
    payout_commission_mode public.payment_calculation_mode,
    payout_commission_value numeric(12,4),
    is_active boolean DEFAULT true NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    effective_from timestamp with time zone DEFAULT now() NOT NULL,
    effective_to timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: payment_payout_rules_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.payment_payout_rules_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: payment_payout_rules_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.payment_payout_rules_id_seq OWNED BY public.payment_payout_rules.id;


--
-- Name: pending_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pending_orders (
    id bigint NOT NULL,
    pending_id text NOT NULL,
    customer_id bigint NOT NULL,
    merchant_store_id bigint NOT NULL,
    merchant_parent_id bigint,
    items_snapshot jsonb NOT NULL,
    address_id_used bigint,
    payment_method text NOT NULL,
    tip_amount numeric(12,2) DEFAULT 0,
    donation_amount numeric(12,2) DEFAULT 0,
    item_total numeric(12,2) NOT NULL,
    addon_total numeric(12,2) DEFAULT 0 NOT NULL,
    grand_total numeric(12,2) NOT NULL,
    currency text DEFAULT 'INR'::text,
    delivery_address text,
    drop_lat numeric(9,6),
    drop_lon numeric(9,6),
    pickup_address_normalized text,
    pickup_lat numeric(9,6),
    pickup_lon numeric(9,6),
    distance_km numeric(8,2),
    razorpay_order_id text,
    finalized_order_id text,
    finalized_at timestamp with time zone,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    billing_snapshot jsonb,
    billing_ruleset_version integer,
    coupon_code text,
    checkout_metadata jsonb,
    payment_state text DEFAULT 'created'::text NOT NULL,
    payment_started_at timestamp with time zone,
    payment_confirm_by timestamp with time zone,
    payment_verified_at timestamp with time zone,
    razorpay_payment_id text,
    payment_failure_code text,
    payment_failure_message text,
    refund_status text,
    refund_reference text,
    refund_initiated_at timestamp with time zone,
    last_gateway_payload jsonb,
    idempotency_key text,
    delivery_type text DEFAULT 'delivery'::text NOT NULL,
    gati_cash_applied numeric(12,2) DEFAULT 0 NOT NULL,
    missed_offer_discount numeric(12,2) DEFAULT 0 NOT NULL,
    missed_offer_wallet_add numeric(12,2) DEFAULT 0 NOT NULL,
    CONSTRAINT pending_orders_delivery_type_check CHECK ((delivery_type = ANY (ARRAY['delivery'::text, 'self_pickup'::text]))),
    CONSTRAINT pending_orders_gati_cash_applied_check CHECK ((gati_cash_applied >= (0)::numeric)),
    CONSTRAINT pending_orders_missed_offer_discount_check CHECK ((missed_offer_discount >= (0)::numeric)),
    CONSTRAINT pending_orders_missed_offer_wallet_add_check CHECK ((missed_offer_wallet_add >= (0)::numeric))
);


--
-- Name: pending_orders_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.pending_orders_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: pending_orders_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.pending_orders_id_seq OWNED BY public.pending_orders.id;


--
-- Name: platform_food_acceptance_settings_by_store_type; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.platform_food_acceptance_settings_by_store_type (
    store_type text NOT NULL,
    acceptance_window_minutes integer DEFAULT 5 NOT NULL,
    alert_sound_enabled boolean DEFAULT true NOT NULL,
    alert_sound_url text,
    alert_sound_repeat_count integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    alert_sound_url_2 text,
    alert_sound_url_3 text,
    CONSTRAINT platform_food_acceptance_settings_by_store_type_repeat_check CHECK (((alert_sound_repeat_count >= 0) AND (alert_sound_repeat_count <= 25))),
    CONSTRAINT platform_food_acceptance_settings_by_store_type_window_check CHECK (((acceptance_window_minutes >= 1) AND (acceptance_window_minutes <= 180)))
);


--
-- Name: platform_offer_usages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.platform_offer_usages (
    id bigint NOT NULL,
    platform_offer_id bigint NOT NULL,
    customer_id bigint NOT NULL,
    order_id bigint,
    order_id_text text,
    status text DEFAULT 'reserved'::text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    consumed_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    refunded_at timestamp with time zone,
    expired_at timestamp with time zone,
    discount_amount numeric(14,4) DEFAULT 0 NOT NULL,
    consumed_budget numeric(14,4) DEFAULT 0 NOT NULL,
    usage_count integer DEFAULT 1 NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    order_sale_amount numeric(14,4),
    benefit_family text,
    CONSTRAINT platform_offer_usages_status_chk CHECK ((status = ANY (ARRAY['reserved'::text, 'consumed'::text, 'cancelled'::text, 'refunded'::text, 'expired'::text])))
);


--
-- Name: platform_offer_usages_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.platform_offer_usages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: platform_offer_usages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.platform_offer_usages_id_seq OWNED BY public.platform_offer_usages.id;


--
-- Name: restaurant_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.restaurant_reports (
    id bigint NOT NULL,
    customer_id bigint NOT NULL,
    store_id bigint NOT NULL,
    report_type text NOT NULL,
    description text,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: restaurant_reports_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.restaurant_reports_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: restaurant_reports_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.restaurant_reports_id_seq OWNED BY public.restaurant_reports.id;


--
-- Name: ride_wallet_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ride_wallet_config (
    id bigint NOT NULL,
    service_negative_threshold numeric(10,2) DEFAULT 50 NOT NULL,
    global_block_threshold numeric(10,2) DEFAULT '-200'::integer NOT NULL,
    cash_settlement_enabled boolean DEFAULT true NOT NULL,
    auto_unblock_on_zero boolean DEFAULT true NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    updated_by_system_user_id integer,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    commission_on_toll boolean DEFAULT false NOT NULL,
    min_wallet_balance numeric(10,2) DEFAULT 200 NOT NULL,
    min_balance_mode text DEFAULT 'warn'::text NOT NULL,
    CONSTRAINT ride_wallet_config_min_balance_mode_check CHECK ((min_balance_mode = ANY (ARRAY['off'::text, 'warn'::text, 'enforce'::text]))),
    CONSTRAINT ride_wallet_config_min_wallet_balance_check CHECK ((min_wallet_balance >= (0)::numeric))
);


--
-- Name: ride_wallet_config_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ride_wallet_config_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ride_wallet_config_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ride_wallet_config_id_seq OWNED BY public.ride_wallet_config.id;


--
-- Name: riders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.riders (
    id integer NOT NULL,
    mobile text NOT NULL,
    country_code text DEFAULT '+91'::text NOT NULL,
    name text,
    aadhaar_number text,
    pan_number text,
    dob date,
    selfie_url text,
    onboarding_stage public.onboarding_stage DEFAULT 'MOBILE_VERIFIED'::public.onboarding_stage NOT NULL,
    kyc_status public.kyc_status DEFAULT 'PENDING'::public.kyc_status NOT NULL,
    status public.rider_status DEFAULT 'INACTIVE'::public.rider_status NOT NULL,
    city text,
    state text,
    pincode text,
    address text,
    lat double precision,
    lon double precision,
    referral_code text,
    referred_by integer,
    default_language text DEFAULT 'en'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    vehicle_choice text,
    preferred_service_types jsonb DEFAULT '[]'::jsonb,
    deleted_at timestamp with time zone,
    deleted_by integer,
    created_by integer,
    updated_by integer,
    area_manager_id integer,
    locality_code text,
    availability_status public.rider_availability_status DEFAULT 'OFFLINE'::public.rider_availability_status NOT NULL,
    emergency_contacts jsonb DEFAULT '[]'::jsonb NOT NULL,
    subscription_dues_outstanding numeric(10,2) DEFAULT 0 NOT NULL,
    subscription_dispatch_blocked boolean DEFAULT false NOT NULL,
    subscription_dispatch_blocked_at timestamp with time zone,
    subscription_negative_since timestamp with time zone,
    last_rider_income_at timestamp with time zone,
    subscription_penalty_streak_days integer DEFAULT 0 NOT NULL,
    subscription_penalty_last_date date,
    onboarding_progress jsonb DEFAULT '{}'::jsonb NOT NULL,
    last_completed_step text,
    next_required_step text,
    onboarding_progress_pct integer DEFAULT 0 NOT NULL,
    active_vehicle_id bigint,
    pan_skip_override boolean DEFAULT false NOT NULL,
    pan_skip_reason text,
    pan_skip_enabled_by integer,
    pan_skip_enabled_by_email text,
    pan_skip_enabled_by_name text,
    pan_skip_enabled_at timestamp with time zone,
    district text,
    region text,
    state_id uuid,
    region_id uuid,
    district_id uuid,
    location_source text,
    location_other_state text,
    location_other_district text,
    registered_city text,
    registered_state text,
    registered_region text,
    registered_district text,
    registered_pincode text,
    registered_address text,
    registered_lat double precision,
    registered_lon double precision,
    registered_state_id uuid,
    registered_region_id uuid,
    registered_district_id uuid,
    CONSTRAINT riders_lat_valid CHECK (((lat IS NULL) OR ((lat >= ('-90'::integer)::double precision) AND (lat <= (90)::double precision)))),
    CONSTRAINT riders_latitude_valid CHECK (((lat IS NULL) OR ((lat >= ('-90'::integer)::double precision) AND (lat <= (90)::double precision)))),
    CONSTRAINT riders_location_source_check CHECK (((location_source IS NULL) OR (location_source = ANY (ARRAY['gps_auto'::text, 'manual_select'::text, 'manual_other'::text, 'duty_update'::text, 'system_backfill'::text])))),
    CONSTRAINT riders_lon_valid CHECK (((lon IS NULL) OR ((lon >= ('-180'::integer)::double precision) AND (lon <= (180)::double precision)))),
    CONSTRAINT riders_longitude_valid CHECK (((lon IS NULL) OR ((lon >= ('-180'::integer)::double precision) AND (lon <= (180)::double precision)))),
    CONSTRAINT riders_referred_by_not_self CHECK (((referred_by IS NULL) OR (referred_by <> id)))
);


--
-- Name: wallet_ledger; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wallet_ledger (
    id bigint NOT NULL,
    rider_id integer NOT NULL,
    entry_type public.wallet_entry_type NOT NULL,
    amount numeric(10,2) NOT NULL,
    balance numeric(10,2),
    ref text,
    ref_type text,
    description text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    service_type text,
    performed_by_type text DEFAULT 'system'::text,
    performed_by_id integer,
    CONSTRAINT wallet_ledger_amount_non_negative CHECK ((amount >= (0)::numeric))
)
PARTITION BY HASH (rider_id);


--
-- Name: rider_negative_wallet_blocks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rider_negative_wallet_blocks (
    id bigint NOT NULL,
    rider_id integer NOT NULL,
    service_type text NOT NULL,
    reason text DEFAULT 'negative_wallet'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT rider_negative_wallet_blocks_service_type_check CHECK ((service_type = ANY (ARRAY['food'::text, 'parcel'::text, 'person_ride'::text])))
);


--
-- Name: rider_negative_wallet_blocks_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.rider_negative_wallet_blocks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: rider_negative_wallet_blocks_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.rider_negative_wallet_blocks_id_seq OWNED BY public.rider_negative_wallet_blocks.id;


--
-- Name: rider_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rider_subscriptions (
    id bigint NOT NULL,
    rider_id bigint NOT NULL,
    plan_id bigint NOT NULL,
    price_id bigint,
    billing_cycle public.subscription_billing_cycle NOT NULL,
    start_date timestamp with time zone NOT NULL,
    end_date timestamp with time zone NOT NULL,
    amount_paid numeric(10,2),
    status public.rider_subscription_status DEFAULT 'active'::public.rider_subscription_status NOT NULL,
    auto_wallet_deduction boolean DEFAULT false NOT NULL,
    last_deduction_at timestamp with time zone,
    next_deduction_at timestamp with time zone,
    razorpay_order_id text,
    razorpay_payment_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    gst_percent_applied numeric(5,2),
    gst_amount numeric(10,2),
    subtotal_amount numeric(10,2),
    last_accept_fee_on_date date
);


--
-- Name: rider_subscriptions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.rider_subscriptions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: rider_subscriptions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.rider_subscriptions_id_seq OWNED BY public.rider_subscriptions.id;


--
-- Name: rider_vehicles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rider_vehicles (
    id bigint NOT NULL,
    rider_id integer NOT NULL,
    vehicle_type public.vehicle_type NOT NULL,
    registration_number text NOT NULL,
    make text,
    model text,
    year integer,
    color text,
    insurance_expiry date,
    rc_document_url text,
    insurance_document_url text,
    verified boolean DEFAULT false,
    verified_at timestamp with time zone,
    verified_by integer,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    vehicle_number text,
    fuel_type public.fuel_type,
    vehicle_category public.vehicle_category,
    ac_type public.ac_type,
    service_types jsonb DEFAULT '[]'::jsonb,
    is_commercial boolean DEFAULT false NOT NULL,
    registration_state text,
    permit_expiry date,
    vehicle_active_status text DEFAULT 'active'::text NOT NULL,
    seating_capacity integer,
    deleted_at timestamp with time zone,
    deleted_by integer,
    created_by integer,
    updated_by integer,
    ownership_type text,
    limitation_flags jsonb DEFAULT '{}'::jsonb,
    chassis_number text,
    engine_number text,
    fitness_expiry date,
    puc_expiry date,
    rc_owner_name text,
    cashfree_rc_payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    replaced_by_vehicle_id bigint
);


--
-- Name: rider_vehicles_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.rider_vehicles_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: rider_vehicles_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.rider_vehicles_id_seq OWNED BY public.rider_vehicles.id;


--
-- Name: rider_wallet; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rider_wallet (
    id bigint NOT NULL,
    rider_id integer NOT NULL,
    total_balance numeric(10,2) DEFAULT 0 NOT NULL,
    earnings_food numeric(10,2) DEFAULT 0 NOT NULL,
    earnings_parcel numeric(10,2) DEFAULT 0 NOT NULL,
    earnings_person_ride numeric(10,2) DEFAULT 0 NOT NULL,
    penalties_food numeric(10,2) DEFAULT 0 NOT NULL,
    penalties_parcel numeric(10,2) DEFAULT 0 NOT NULL,
    penalties_person_ride numeric(10,2) DEFAULT 0 NOT NULL,
    total_withdrawn numeric(10,2) DEFAULT 0 NOT NULL,
    last_updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    is_frozen boolean DEFAULT false NOT NULL,
    frozen_at timestamp with time zone,
    frozen_by_system_user_id integer,
    unblock_alloc_food numeric(10,2) DEFAULT 0 NOT NULL,
    unblock_alloc_parcel numeric(10,2) DEFAULT 0 NOT NULL,
    unblock_alloc_person_ride numeric(10,2) DEFAULT 0 NOT NULL,
    negative_used_food numeric(10,2) DEFAULT 0 NOT NULL,
    negative_used_parcel numeric(10,2) DEFAULT 0 NOT NULL,
    negative_used_person_ride numeric(10,2) DEFAULT 0 NOT NULL,
    freeze_reason text
);


--
-- Name: rider_wallet_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.rider_wallet_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: rider_wallet_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.rider_wallet_id_seq OWNED BY public.rider_wallet.id;


--
-- Name: riders_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.riders ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.riders_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: store_kot_counters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.store_kot_counters (
    store_id bigint NOT NULL,
    last_value bigint DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: store_onboarding_commission_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.store_onboarding_commission_config (
    id smallint DEFAULT 1 NOT NULL,
    plan_name text NOT NULL,
    show_recommended_badge boolean DEFAULT true NOT NULL,
    standard_onboarding_fee numeric(12,2) NOT NULL,
    discounted_onboarding_fee numeric(12,2) NOT NULL,
    discount_percent numeric(6,2) NOT NULL,
    base_service_fee_percent numeric(6,2) NOT NULL,
    discount_period_label text DEFAULT 'for limited time'::text NOT NULL,
    base_service_fee_period_label text DEFAULT 'for initial period'::text NOT NULL,
    features jsonb DEFAULT '[]'::jsonb NOT NULL,
    alert_notice text NOT NULL,
    footer_note text NOT NULL,
    support_contact text NOT NULL,
    pay_button_text text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    gst_percent numeric(6,2) DEFAULT 18 NOT NULL,
    CONSTRAINT store_onboarding_commission_config_singleton CHECK ((id = 1))
);


--
-- Name: store_verification_step_rejections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.store_verification_step_rejections (
    store_id bigint NOT NULL,
    step_number smallint NOT NULL,
    rejected_at timestamp with time zone DEFAULT now() NOT NULL,
    rejection_reason text NOT NULL,
    step_label text,
    rejected_by integer,
    rejected_by_name text,
    email_sent boolean DEFAULT false NOT NULL,
    email_skip_reason text,
    merchant_resubmitted_at timestamp with time zone,
    step_rejection_detail jsonb,
    rejection_round integer DEFAULT 1 NOT NULL,
    CONSTRAINT store_verification_step_rejections_step_check CHECK (((step_number >= 1) AND (step_number <= 8)))
);


--
-- Name: store_verification_steps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.store_verification_steps (
    id bigint NOT NULL,
    store_id bigint NOT NULL,
    step_number smallint NOT NULL,
    verified_at timestamp with time zone DEFAULT now() NOT NULL,
    verified_by integer,
    verified_by_name text,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT store_verification_steps_step_number_check CHECK (((step_number >= 1) AND (step_number <= 8)))
);


--
-- Name: store_verification_steps_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.store_verification_steps_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: store_verification_steps_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.store_verification_steps_id_seq OWNED BY public.store_verification_steps.id;


--
-- Name: subscription_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.subscription_payments (
    id bigint NOT NULL,
    merchant_id bigint NOT NULL,
    store_id bigint,
    subscription_id bigint NOT NULL,
    plan_id bigint NOT NULL,
    amount numeric(10,2) NOT NULL,
    payment_gateway text,
    payment_gateway_id text,
    payment_gateway_response jsonb,
    payment_status public.subscription_payment_status_type DEFAULT 'PENDING'::public.subscription_payment_status_type NOT NULL,
    payment_date timestamp with time zone DEFAULT now(),
    billing_period_start timestamp with time zone,
    billing_period_end timestamp with time zone,
    refunded_at timestamp with time zone,
    refund_amount numeric(10,2),
    refund_reason text,
    notes text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    subtotal_paise integer,
    gst_percent_applied numeric(6,2),
    gst_amount_paise integer,
    total_paise integer,
    plan_name_snapshot text,
    plan_code_snapshot text,
    billing_cycle_snapshot text,
    plan_list_price_paise bigint,
    plan_benefits_snapshot jsonb
);


--
-- Name: subscription_payments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.subscription_payments_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: subscription_payments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.subscription_payments_id_seq OWNED BY public.subscription_payments.id;


--
-- Name: subscription_plan_benefits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.subscription_plan_benefits (
    id bigint NOT NULL,
    plan_id bigint NOT NULL,
    benefit_key text NOT NULL,
    benefit_value text NOT NULL,
    display_label text,
    display_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: subscription_plan_benefits_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.subscription_plan_benefits_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: subscription_plan_benefits_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.subscription_plan_benefits_id_seq OWNED BY public.subscription_plan_benefits.id;


--
-- Name: subscription_plan_prices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.subscription_plan_prices (
    id bigint NOT NULL,
    plan_id bigint NOT NULL,
    billing_cycle public.subscription_billing_cycle NOT NULL,
    amount numeric(10,2) NOT NULL,
    auto_wallet_deduction boolean DEFAULT false NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    gst_percent numeric(5,2) DEFAULT 18 NOT NULL,
    CONSTRAINT subscription_plan_prices_amount_check CHECK ((amount >= (0)::numeric))
);


--
-- Name: subscription_plan_prices_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.subscription_plan_prices_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: subscription_plan_prices_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.subscription_plan_prices_id_seq OWNED BY public.subscription_plan_prices.id;


--
-- Name: subscription_plans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.subscription_plans (
    id bigint NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    description text,
    badge_text text,
    badge_color text DEFAULT '#7C3AED'::text,
    headline text,
    cta_label text DEFAULT 'Subscribe now'::text,
    is_active boolean DEFAULT true NOT NULL,
    display_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    default_billing_cycle public.subscription_billing_cycle DEFAULT 'monthly'::public.subscription_billing_cycle,
    plan_audience public.subscription_plan_audience DEFAULT 'RIDER'::public.subscription_plan_audience NOT NULL,
    is_featured boolean DEFAULT false NOT NULL,
    free_delivery_enabled boolean DEFAULT false NOT NULL,
    max_free_delivery_radius_km numeric(6,2) DEFAULT 7.00 NOT NULL,
    discount_percentage numeric(5,2),
    cashback_enabled boolean DEFAULT false NOT NULL,
    cashback_percentage numeric(5,2),
    priority_support boolean DEFAULT false NOT NULL
);


--
-- Name: subscription_plans_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.subscription_plans_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: subscription_plans_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.subscription_plans_id_seq OWNED BY public.subscription_plans.id;


--
-- Name: system_users_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.system_users_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: system_users_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.system_users_id_seq OWNED BY public.system_users.id;


--
-- Name: ticket_automation_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_automation_jobs (
    id bigint NOT NULL,
    ticket_id bigint,
    agent_user_id bigint,
    trigger_event text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 5 NOT NULL,
    run_after timestamp with time zone DEFAULT now() NOT NULL,
    last_error text,
    locked_at timestamp with time zone,
    locked_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    idempotency_key text,
    CONSTRAINT ticket_automation_jobs_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'completed'::text, 'failed'::text, 'dead'::text]))),
    CONSTRAINT ticket_automation_jobs_target_check CHECK ((((trigger_event = 'agent_went_online'::text) AND (agent_user_id IS NOT NULL) AND (ticket_id IS NULL)) OR ((trigger_event = 'agent_went_offline'::text) AND (agent_user_id IS NOT NULL) AND (ticket_id IS NULL)) OR ((trigger_event <> ALL (ARRAY['agent_went_online'::text, 'agent_went_offline'::text])) AND (ticket_id IS NOT NULL)))),
    CONSTRAINT ticket_automation_jobs_trigger_check CHECK ((trigger_event = ANY (ARRAY['ticket_created'::text, 'ticket_updated'::text, 'ticket_reopened'::text, 'agent_went_online'::text, 'agent_went_offline'::text])))
);


--
-- Name: ticket_automation_jobs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ticket_automation_jobs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ticket_automation_jobs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ticket_automation_jobs_id_seq OWNED BY public.ticket_automation_jobs.id;


--
-- Name: ticket_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_groups (
    id bigint NOT NULL,
    group_code text NOT NULL,
    group_name text NOT NULL,
    group_description text,
    parent_group_id bigint,
    group_level integer DEFAULT 1 NOT NULL,
    display_order integer DEFAULT 0,
    service_type public.ticket_service_type,
    ticket_section public.ticket_section,
    is_active boolean DEFAULT true NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    ticket_category public.ticket_category,
    source_role public.ticket_source_role
);


--
-- Name: ticket_groups_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ticket_groups_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ticket_groups_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ticket_groups_id_seq OWNED BY public.ticket_groups.id;


--
-- Name: tickets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tickets (
    id bigint NOT NULL,
    rider_id integer NOT NULL,
    order_id bigint,
    category text NOT NULL,
    priority text DEFAULT 'medium'::text NOT NULL,
    subject text NOT NULL,
    message text NOT NULL,
    status public.ticket_status DEFAULT 'open'::public.ticket_status NOT NULL,
    assigned_to integer,
    resolution text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone
);


--
-- Name: tickets_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tickets_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tickets_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tickets_id_seq OWNED BY public.tickets.id;


--
-- Name: unified_ticket_activities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.unified_ticket_activities (
    id bigint NOT NULL,
    ticket_id bigint NOT NULL,
    activity_type text NOT NULL,
    activity_description text NOT NULL,
    actor_type public.unified_ticket_source NOT NULL,
    actor_id bigint,
    actor_name text,
    old_value jsonb,
    new_value jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: unified_ticket_activities_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.unified_ticket_activities_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: unified_ticket_activities_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.unified_ticket_activities_id_seq OWNED BY public.unified_ticket_activities.id;


--
-- Name: unified_ticket_activity_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.unified_ticket_activity_audit (
    id bigint NOT NULL,
    ticket_id bigint NOT NULL,
    activity_type text NOT NULL,
    activity_category text NOT NULL,
    activity_description text NOT NULL,
    actor_user_id bigint,
    actor_type text,
    actor_id bigint,
    actor_name text,
    actor_role text,
    assigned_to_user_id bigint,
    assigned_to_name text,
    assigned_by_type text,
    previous_assignee_user_id bigint,
    previous_assignee_name text,
    old_status text,
    new_status text,
    status_change_reason text,
    old_priority text,
    new_priority text,
    priority_change_reason text,
    old_group_id bigint,
    new_group_id bigint,
    reopened_by_user_id bigint,
    reopened_reason text,
    reopened_from_status text,
    reopened_to_status text,
    response_message_id bigint,
    response_type text,
    is_first_response boolean DEFAULT false,
    resolved_by_user_id bigint,
    resolution_type text,
    resolution_notes text,
    unassigned_by_user_id bigint,
    unassignment_reason text,
    old_value jsonb,
    new_value jsonb,
    changed_fields text[],
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    actor_email text,
    batch_id text,
    update_source text,
    is_manual_override boolean DEFAULT false NOT NULL
);


--
-- Name: unified_ticket_activity_audit_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.unified_ticket_activity_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: unified_ticket_activity_audit_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.unified_ticket_activity_audit_id_seq OWNED BY public.unified_ticket_activity_audit.id;


--
-- Name: unified_ticket_merges; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.unified_ticket_merges (
    id bigint NOT NULL,
    primary_ticket_id bigint NOT NULL,
    merged_ticket_id bigint NOT NULL,
    merged_by_user_id bigint,
    merged_by_email text,
    reason text,
    merged_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT unified_ticket_merges_check CHECK ((primary_ticket_id <> merged_ticket_id))
);


--
-- Name: unified_ticket_merges_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.unified_ticket_merges_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: unified_ticket_merges_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.unified_ticket_merges_id_seq OWNED BY public.unified_ticket_merges.id;


--
-- Name: unified_ticket_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.unified_ticket_messages (
    id bigint NOT NULL,
    ticket_id bigint NOT NULL,
    message_text text NOT NULL,
    message_type text DEFAULT 'TEXT'::text NOT NULL,
    sender_type public.unified_ticket_source NOT NULL,
    sender_id bigint,
    sender_name text,
    sender_email text,
    sender_mobile text,
    attachments text[],
    is_internal_note boolean DEFAULT false,
    internal_note_for_agent_id integer,
    is_read boolean DEFAULT false,
    read_at timestamp with time zone,
    read_by integer,
    email_message_id text,
    email_in_reply_to text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    email_recipient_to text,
    email_recipient_cc text,
    email_recipient_bcc text,
    outbound_email_status text
);

ALTER TABLE ONLY public.unified_ticket_messages REPLICA IDENTITY FULL;


--
-- Name: unified_ticket_messages_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.unified_ticket_messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: unified_ticket_messages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.unified_ticket_messages_id_seq OWNED BY public.unified_ticket_messages.id;


--
-- Name: unified_tickets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.unified_tickets (
    id bigint NOT NULL,
    ticket_id text NOT NULL,
    ticket_type public.unified_ticket_type NOT NULL,
    ticket_source public.unified_ticket_source NOT NULL,
    service_type public.unified_ticket_service_type NOT NULL,
    ticket_title public.unified_ticket_title NOT NULL,
    ticket_category public.unified_ticket_category NOT NULL,
    order_id bigint,
    customer_id bigint,
    rider_id integer,
    merchant_store_id bigint,
    merchant_parent_id bigint,
    raised_by_type public.unified_ticket_source NOT NULL,
    raised_by_id bigint,
    raised_by_name text,
    raised_by_mobile text,
    raised_by_email text,
    subject text NOT NULL,
    description text NOT NULL,
    attachments text[],
    priority public.unified_ticket_priority DEFAULT 'MEDIUM'::public.unified_ticket_priority NOT NULL,
    status public.unified_ticket_status DEFAULT 'OPEN'::public.unified_ticket_status NOT NULL,
    assigned_to_agent_id integer,
    assigned_to_agent_name text,
    assigned_at timestamp with time zone,
    auto_assigned boolean DEFAULT false,
    resolution text,
    resolution_time_minutes integer,
    resolved_at timestamp with time zone,
    resolved_by integer,
    resolved_by_name text,
    escalated boolean DEFAULT false,
    escalated_at timestamp with time zone,
    escalated_to integer,
    escalated_reason text,
    escalation_level integer DEFAULT 0,
    first_response_at timestamp with time zone,
    first_response_time_minutes integer,
    last_response_at timestamp with time zone,
    last_response_by_type public.unified_ticket_source,
    last_response_by_id bigint,
    follow_up_required boolean DEFAULT false,
    follow_up_date timestamp with time zone,
    follow_up_notes text,
    satisfaction_rating smallint,
    satisfaction_feedback text,
    satisfaction_collected_at timestamp with time zone,
    parent_ticket_id bigint,
    related_ticket_ids bigint[],
    tags text[],
    email_message_id text,
    email_thread_id text,
    email_from_address text,
    email_subject text,
    auto_generated boolean DEFAULT false,
    auto_generation_rule text,
    auto_generation_metadata jsonb DEFAULT '{}'::jsonb,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone,
    order_type text,
    group_id bigint,
    sla_due_at timestamp with time zone,
    reopened_at timestamp with time zone,
    buyer_np_name text,
    seller_np_name text,
    logistics_np_name text,
    igm_action_triggered text,
    igm_short_resolution text,
    igm_long_resolution text,
    igm_refund_amount numeric(12,2),
    gro_details text,
    is_spam boolean DEFAULT false NOT NULL,
    association_type text,
    internal_notes text,
    agent_interaction_count integer,
    customer_interaction_count integer,
    assignment_type text,
    reopen_count integer DEFAULT 0 NOT NULL,
    snoozed_until timestamp with time zone,
    snooze_reason text,
    last_updated_by_user_id bigint,
    last_updated_by_name text,
    last_updated_by_email text,
    last_updated_at timestamp with time zone,
    last_update_source text,
    CONSTRAINT unified_tickets_order_check CHECK ((((ticket_type = 'ORDER_RELATED'::public.unified_ticket_type) AND (order_id IS NOT NULL)) OR ((ticket_type = 'NON_ORDER_RELATED'::public.unified_ticket_type) AND (order_id IS NULL)))),
    CONSTRAINT unified_tickets_raised_by_check CHECK ((((raised_by_type = 'CUSTOMER'::public.unified_ticket_source) AND (raised_by_id IS NOT NULL) AND (customer_id IS NOT NULL)) OR ((raised_by_type = 'CUSTOMER_WEBSITE'::public.unified_ticket_source) AND (raised_by_id IS NULL) AND (customer_id IS NULL) AND (raised_by_name IS NOT NULL) AND (btrim(raised_by_name) <> ''::text) AND (((raised_by_mobile IS NOT NULL) AND (btrim(raised_by_mobile) <> ''::text)) OR ((raised_by_email IS NOT NULL) AND (btrim(raised_by_email) <> ''::text)))) OR ((raised_by_type = 'RIDER'::public.unified_ticket_source) AND (raised_by_id IS NOT NULL) AND (rider_id IS NOT NULL)) OR ((raised_by_type = 'RIDER'::public.unified_ticket_source) AND (rider_id IS NULL) AND (raised_by_id IS NULL) AND (raised_by_name IS NOT NULL) AND (btrim(raised_by_name) <> ''::text) AND (((raised_by_mobile IS NOT NULL) AND (btrim(raised_by_mobile) <> ''::text)) OR ((raised_by_email IS NOT NULL) AND (btrim(raised_by_email) <> ''::text)))) OR ((raised_by_type = 'MERCHANT'::public.unified_ticket_source) AND (raised_by_id IS NOT NULL) AND ((merchant_store_id IS NOT NULL) OR (merchant_parent_id IS NOT NULL))) OR (raised_by_type = ANY (ARRAY['SYSTEM'::public.unified_ticket_source, 'EMAIL'::public.unified_ticket_source, 'AGENT'::public.unified_ticket_source, 'WHATSAPP'::public.unified_ticket_source, 'CALL'::public.unified_ticket_source, 'OTHER_CORPORATE'::public.unified_ticket_source])))),
    CONSTRAINT unified_tickets_satisfaction_rating_check CHECK (((satisfaction_rating >= 1) AND (satisfaction_rating <= 5)))
);

ALTER TABLE ONLY public.unified_tickets REPLICA IDENTITY FULL;


--
-- Name: unified_tickets_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.unified_tickets_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: unified_tickets_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.unified_tickets_id_seq OWNED BY public.unified_tickets.id;


--
-- Name: user_app_category; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_app_category (
    id bigint NOT NULL,
    name text NOT NULL,
    image_url text,
    store_type public.store_type DEFAULT 'FOOD'::public.store_type NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    display_order integer DEFAULT 0 NOT NULL,
    CONSTRAINT user_app_category_status_check CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text])))
);


--
-- Name: user_app_category_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.user_app_category_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: user_app_category_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.user_app_category_id_seq OWNED BY public.user_app_category.id;


--
-- Name: user_app_category_meta; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_app_category_meta (
    store_type public.store_type NOT NULL,
    all_tab_label text DEFAULT 'All'::text NOT NULL,
    all_tab_image_url text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: wallet_ledger_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.wallet_ledger_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: wallet_ledger_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.wallet_ledger_id_seq OWNED BY public.wallet_ledger.id;


--
-- Name: wallet_ledger_0; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wallet_ledger_0 (
    id bigint DEFAULT nextval('public.wallet_ledger_id_seq'::regclass) NOT NULL,
    rider_id integer NOT NULL,
    entry_type public.wallet_entry_type NOT NULL,
    amount numeric(10,2) NOT NULL,
    balance numeric(10,2),
    ref text,
    ref_type text,
    description text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    service_type text,
    performed_by_type text DEFAULT 'system'::text,
    performed_by_id integer,
    CONSTRAINT wallet_ledger_amount_non_negative CHECK ((amount >= (0)::numeric))
);


--
-- Name: wallet_ledger_1; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wallet_ledger_1 (
    id bigint DEFAULT nextval('public.wallet_ledger_id_seq'::regclass) NOT NULL,
    rider_id integer NOT NULL,
    entry_type public.wallet_entry_type NOT NULL,
    amount numeric(10,2) NOT NULL,
    balance numeric(10,2),
    ref text,
    ref_type text,
    description text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    service_type text,
    performed_by_type text DEFAULT 'system'::text,
    performed_by_id integer,
    CONSTRAINT wallet_ledger_amount_non_negative CHECK ((amount >= (0)::numeric))
);


--
-- Name: wallet_ledger_2; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wallet_ledger_2 (
    id bigint DEFAULT nextval('public.wallet_ledger_id_seq'::regclass) NOT NULL,
    rider_id integer NOT NULL,
    entry_type public.wallet_entry_type NOT NULL,
    amount numeric(10,2) NOT NULL,
    balance numeric(10,2),
    ref text,
    ref_type text,
    description text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    service_type text,
    performed_by_type text DEFAULT 'system'::text,
    performed_by_id integer,
    CONSTRAINT wallet_ledger_amount_non_negative CHECK ((amount >= (0)::numeric))
);


--
-- Name: wallet_ledger_3; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wallet_ledger_3 (
    id bigint DEFAULT nextval('public.wallet_ledger_id_seq'::regclass) NOT NULL,
    rider_id integer NOT NULL,
    entry_type public.wallet_entry_type NOT NULL,
    amount numeric(10,2) NOT NULL,
    balance numeric(10,2),
    ref text,
    ref_type text,
    description text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    service_type text,
    performed_by_type text DEFAULT 'system'::text,
    performed_by_id integer,
    CONSTRAINT wallet_ledger_amount_non_negative CHECK ((amount >= (0)::numeric))
);


--
-- Name: wallet_ledger_0; Type: TABLE ATTACH; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wallet_ledger ATTACH PARTITION public.wallet_ledger_0 FOR VALUES WITH (modulus 4, remainder 0);


--
-- Name: wallet_ledger_1; Type: TABLE ATTACH; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wallet_ledger ATTACH PARTITION public.wallet_ledger_1 FOR VALUES WITH (modulus 4, remainder 1);


--
-- Name: wallet_ledger_2; Type: TABLE ATTACH; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wallet_ledger ATTACH PARTITION public.wallet_ledger_2 FOR VALUES WITH (modulus 4, remainder 2);


--
-- Name: wallet_ledger_3; Type: TABLE ATTACH; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wallet_ledger ATTACH PARTITION public.wallet_ledger_3 FOR VALUES WITH (modulus 4, remainder 3);


--
-- Name: area_managers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.area_managers ALTER COLUMN id SET DEFAULT nextval('public.area_managers_id_seq'::regclass);


--
-- Name: billing_platform_offers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_platform_offers ALTER COLUMN id SET DEFAULT nextval('public.billing_platform_offers_id_seq'::regclass);


--
-- Name: cuisine_master id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cuisine_master ALTER COLUMN id SET DEFAULT nextval('public.cuisine_master_id_seq'::regclass);


--
-- Name: customer_profiles_history id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_profiles_history ALTER COLUMN id SET DEFAULT nextval('public.customer_profiles_history_id_seq'::regclass);


--
-- Name: customer_ratings_given id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_ratings_given ALTER COLUMN id SET DEFAULT nextval('public.customer_ratings_given_id_seq'::regclass);


--
-- Name: customers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers ALTER COLUMN id SET DEFAULT nextval('public.customers_id_seq'::regclass);


--
-- Name: duty_logs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.duty_logs ALTER COLUMN id SET DEFAULT nextval('public.duty_logs_id_seq'::regclass);


--
-- Name: event_outbox id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_outbox ALTER COLUMN id SET DEFAULT nextval('public.event_outbox_id_seq'::regclass);


--
-- Name: flash_sale_redemptions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.flash_sale_redemptions ALTER COLUMN id SET DEFAULT nextval('public.flash_sale_redemptions_id_seq'::regclass);


--
-- Name: merchant_bank_verification_payouts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_bank_verification_payouts ALTER COLUMN id SET DEFAULT nextval('public.merchant_bank_verification_payouts_id_seq'::regclass);


--
-- Name: merchant_coupons id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_coupons ALTER COLUMN id SET DEFAULT nextval('public.merchant_coupons_id_seq'::regclass);


--
-- Name: merchant_menu_categories id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menu_categories ALTER COLUMN id SET DEFAULT nextval('public.merchant_menu_categories_id_seq'::regclass);


--
-- Name: merchant_menu_item_images id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menu_item_images ALTER COLUMN id SET DEFAULT nextval('public.merchant_menu_item_images_id_seq'::regclass);


--
-- Name: merchant_menu_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menu_items ALTER COLUMN id SET DEFAULT nextval('public.merchant_menu_items_id_seq'::regclass);


--
-- Name: merchant_menus id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menus ALTER COLUMN id SET DEFAULT nextval('public.merchant_menus_id_seq'::regclass);


--
-- Name: merchant_offer_applicability id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_offer_applicability ALTER COLUMN id SET DEFAULT nextval('public.merchant_offer_applicability_id_seq'::regclass);


--
-- Name: merchant_offer_usages id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_offer_usages ALTER COLUMN id SET DEFAULT nextval('public.merchant_offer_usages_id_seq'::regclass);


--
-- Name: merchant_offers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_offers ALTER COLUMN id SET DEFAULT nextval('public.merchant_offers_id_seq'::regclass);


--
-- Name: merchant_onboarding_payments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_onboarding_payments ALTER COLUMN id SET DEFAULT nextval('public.merchant_onboarding_payments_id_seq'::regclass);


--
-- Name: merchant_parents id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_parents ALTER COLUMN id SET DEFAULT nextval('public.merchant_parents_id_seq'::regclass);


--
-- Name: merchant_payout_requests id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_payout_requests ALTER COLUMN id SET DEFAULT nextval('public.merchant_payout_requests_id_seq'::regclass);


--
-- Name: merchant_plans id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_plans ALTER COLUMN id SET DEFAULT nextval('public.merchant_plans_id_seq'::regclass);


--
-- Name: merchant_store_bank_accounts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_bank_accounts ALTER COLUMN id SET DEFAULT nextval('public.merchant_store_bank_accounts_id_seq'::regclass);


--
-- Name: merchant_store_commission_rules id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_commission_rules ALTER COLUMN id SET DEFAULT nextval('public.merchant_store_commission_rules_id_seq'::regclass);


--
-- Name: merchant_store_payouts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_payouts ALTER COLUMN id SET DEFAULT nextval('public.merchant_store_payouts_id_seq'::regclass);


--
-- Name: merchant_store_ratings id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_ratings ALTER COLUMN id SET DEFAULT nextval('public.merchant_store_ratings_id_seq'::regclass);


--
-- Name: merchant_store_registration_progress id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_registration_progress ALTER COLUMN id SET DEFAULT nextval('public.merchant_store_registration_progress_id_seq'::regclass);


--
-- Name: merchant_store_self_delivery_riders id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_self_delivery_riders ALTER COLUMN id SET DEFAULT nextval('public.merchant_store_self_delivery_riders_id_seq'::regclass);


--
-- Name: merchant_store_status_history id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_status_history ALTER COLUMN id SET DEFAULT nextval('public.merchant_store_status_history_id_seq'::regclass);


--
-- Name: merchant_stores id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_stores ALTER COLUMN id SET DEFAULT nextval('public.merchant_stores_id_seq'::regclass);


--
-- Name: merchant_subscriptions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_subscriptions ALTER COLUMN id SET DEFAULT nextval('public.merchant_subscriptions_id_seq'::regclass);


--
-- Name: merchant_users id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_users ALTER COLUMN id SET DEFAULT nextval('public.merchant_users_id_seq'::regclass);


--
-- Name: merchant_wallet id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet ALTER COLUMN id SET DEFAULT nextval('public.merchant_wallet_id_seq'::regclass);


--
-- Name: merchant_wallet_ledger id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet_ledger ALTER COLUMN id SET DEFAULT nextval('public.merchant_wallet_ledger_id_seq'::regclass);


--
-- Name: merchant_wallet_transactions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet_transactions ALTER COLUMN id SET DEFAULT nextval('public.merchant_wallet_transactions_id_seq'::regclass);


--
-- Name: offer_order_applications id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.offer_order_applications ALTER COLUMN id SET DEFAULT nextval('public.offer_order_applications_id_seq'::regclass);


--
-- Name: order_cancellation_reason_catalog id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_cancellation_reason_catalog ALTER COLUMN id SET DEFAULT nextval('public.order_cancellation_reason_catalog_id_seq'::regclass);


--
-- Name: order_cancellation_reasons id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_cancellation_reasons ALTER COLUMN id SET DEFAULT nextval('public.order_cancellation_reasons_id_seq'::regclass);


--
-- Name: order_eta_snapshots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_eta_snapshots ALTER COLUMN id SET DEFAULT nextval('public.order_eta_snapshots_id_seq'::regclass);


--
-- Name: order_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_events ALTER COLUMN id SET DEFAULT nextval('public.order_events_id_seq'::regclass);


--
-- Name: order_food_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_food_items ALTER COLUMN id SET DEFAULT nextval('public.order_food_items_id_seq'::regclass);


--
-- Name: order_food_otps id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_food_otps ALTER COLUMN id SET DEFAULT nextval('public.order_food_otps_id_seq'::regclass);


--
-- Name: order_item_addons id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_item_addons ALTER COLUMN id SET DEFAULT nextval('public.order_item_addons_id_seq'::regclass);


--
-- Name: order_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items ALTER COLUMN id SET DEFAULT nextval('public.order_items_id_seq'::regclass);


--
-- Name: order_payments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_payments ALTER COLUMN id SET DEFAULT nextval('public.order_payments_id_seq'::regclass);


--
-- Name: order_remarks id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_remarks ALTER COLUMN id SET DEFAULT nextval('public.order_remarks_id_seq'::regclass);


--
-- Name: order_rider_assignments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_rider_assignments ALTER COLUMN id SET DEFAULT nextval('public.order_rider_assignments_id_seq'::regclass);


--
-- Name: order_status_history id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_status_history ALTER COLUMN id SET DEFAULT nextval('public.order_status_history_id_seq'::regclass);


--
-- Name: order_timelines id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_timelines ALTER COLUMN id SET DEFAULT nextval('public.order_timelines_id_seq'::regclass);


--
-- Name: orders id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders ALTER COLUMN id SET DEFAULT nextval('public.orders_id_seq'::regclass);


--
-- Name: orders_core id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core ALTER COLUMN id SET DEFAULT nextval('public.orders_core_id_seq'::regclass);


--
-- Name: orders_core_item_addons id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core_item_addons ALTER COLUMN id SET DEFAULT nextval('public.core_order_item_addons_id_seq'::regclass);


--
-- Name: orders_core_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core_items ALTER COLUMN id SET DEFAULT nextval('public.core_order_items_id_seq'::regclass);


--
-- Name: orders_food id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_food ALTER COLUMN id SET DEFAULT nextval('public.orders_food_id_seq'::regclass);


--
-- Name: orders_ride id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_ride ALTER COLUMN id SET DEFAULT nextval('public.orders_ride_id_seq'::regclass);


--
-- Name: payment_payout_rules id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_payout_rules ALTER COLUMN id SET DEFAULT nextval('public.payment_payout_rules_id_seq'::regclass);


--
-- Name: pending_orders id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pending_orders ALTER COLUMN id SET DEFAULT nextval('public.pending_orders_id_seq'::regclass);


--
-- Name: platform_offer_usages id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.platform_offer_usages ALTER COLUMN id SET DEFAULT nextval('public.platform_offer_usages_id_seq'::regclass);


--
-- Name: restaurant_reports id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.restaurant_reports ALTER COLUMN id SET DEFAULT nextval('public.restaurant_reports_id_seq'::regclass);


--
-- Name: ride_wallet_config id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ride_wallet_config ALTER COLUMN id SET DEFAULT nextval('public.ride_wallet_config_id_seq'::regclass);


--
-- Name: rider_negative_wallet_blocks id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_negative_wallet_blocks ALTER COLUMN id SET DEFAULT nextval('public.rider_negative_wallet_blocks_id_seq'::regclass);


--
-- Name: rider_subscriptions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_subscriptions ALTER COLUMN id SET DEFAULT nextval('public.rider_subscriptions_id_seq'::regclass);


--
-- Name: rider_vehicles id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_vehicles ALTER COLUMN id SET DEFAULT nextval('public.rider_vehicles_id_seq'::regclass);


--
-- Name: rider_wallet id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_wallet ALTER COLUMN id SET DEFAULT nextval('public.rider_wallet_id_seq'::regclass);


--
-- Name: store_verification_steps id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.store_verification_steps ALTER COLUMN id SET DEFAULT nextval('public.store_verification_steps_id_seq'::regclass);


--
-- Name: subscription_payments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_payments ALTER COLUMN id SET DEFAULT nextval('public.subscription_payments_id_seq'::regclass);


--
-- Name: subscription_plan_benefits id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_plan_benefits ALTER COLUMN id SET DEFAULT nextval('public.subscription_plan_benefits_id_seq'::regclass);


--
-- Name: subscription_plan_prices id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_plan_prices ALTER COLUMN id SET DEFAULT nextval('public.subscription_plan_prices_id_seq'::regclass);


--
-- Name: subscription_plans id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_plans ALTER COLUMN id SET DEFAULT nextval('public.subscription_plans_id_seq'::regclass);


--
-- Name: system_users id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_users ALTER COLUMN id SET DEFAULT nextval('public.system_users_id_seq'::regclass);


--
-- Name: ticket_automation_jobs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_automation_jobs ALTER COLUMN id SET DEFAULT nextval('public.ticket_automation_jobs_id_seq'::regclass);


--
-- Name: ticket_groups id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_groups ALTER COLUMN id SET DEFAULT nextval('public.ticket_groups_id_seq'::regclass);


--
-- Name: tickets id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets ALTER COLUMN id SET DEFAULT nextval('public.tickets_id_seq'::regclass);


--
-- Name: unified_ticket_activities id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_activities ALTER COLUMN id SET DEFAULT nextval('public.unified_ticket_activities_id_seq'::regclass);


--
-- Name: unified_ticket_activity_audit id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_activity_audit ALTER COLUMN id SET DEFAULT nextval('public.unified_ticket_activity_audit_id_seq'::regclass);


--
-- Name: unified_ticket_merges id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_merges ALTER COLUMN id SET DEFAULT nextval('public.unified_ticket_merges_id_seq'::regclass);


--
-- Name: unified_ticket_messages id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_messages ALTER COLUMN id SET DEFAULT nextval('public.unified_ticket_messages_id_seq'::regclass);


--
-- Name: unified_tickets id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_tickets ALTER COLUMN id SET DEFAULT nextval('public.unified_tickets_id_seq'::regclass);


--
-- Name: user_app_category id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_app_category ALTER COLUMN id SET DEFAULT nextval('public.user_app_category_id_seq'::regclass);


--
-- Name: wallet_ledger id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wallet_ledger ALTER COLUMN id SET DEFAULT nextval('public.wallet_ledger_id_seq'::regclass);


--
-- Name: area_managers area_managers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.area_managers
    ADD CONSTRAINT area_managers_pkey PRIMARY KEY (id);


--
-- Name: billing_platform_offers billing_platform_offers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_platform_offers
    ADD CONSTRAINT billing_platform_offers_pkey PRIMARY KEY (id);


--
-- Name: orders_core_item_addons core_order_item_addons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core_item_addons
    ADD CONSTRAINT core_order_item_addons_pkey PRIMARY KEY (id);


--
-- Name: orders_core_items core_order_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core_items
    ADD CONSTRAINT core_order_items_pkey PRIMARY KEY (id);


--
-- Name: cuisine_master cuisine_master_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cuisine_master
    ADD CONSTRAINT cuisine_master_pkey PRIMARY KEY (id);


--
-- Name: cuisine_master cuisine_master_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cuisine_master
    ADD CONSTRAINT cuisine_master_slug_key UNIQUE (slug);


--
-- Name: customer_profiles_history customer_profiles_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_profiles_history
    ADD CONSTRAINT customer_profiles_history_pkey PRIMARY KEY (id);


--
-- Name: customer_ratings_given customer_ratings_given_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_ratings_given
    ADD CONSTRAINT customer_ratings_given_pkey PRIMARY KEY (id);


--
-- Name: customers customers_customer_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_customer_id_key UNIQUE (customer_id);


--
-- Name: customers customers_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_email_key UNIQUE (email);


--
-- Name: customers customers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_pkey PRIMARY KEY (id);


--
-- Name: customers customers_primary_mobile_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_primary_mobile_key UNIQUE (primary_mobile);


--
-- Name: customers customers_referral_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_referral_code_key UNIQUE (referral_code);


--
-- Name: duty_logs duty_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.duty_logs
    ADD CONSTRAINT duty_logs_pkey PRIMARY KEY (id);


--
-- Name: duty_logs duty_logs_service_types_check; Type: CHECK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE public.duty_logs
    ADD CONSTRAINT duty_logs_service_types_check CHECK ((((status = 'ON'::public.duty_status) AND (COALESCE(jsonb_array_length(service_types), 0) > 0)) OR (status <> 'ON'::public.duty_status))) NOT VALID;


--
-- Name: event_outbox event_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_outbox
    ADD CONSTRAINT event_outbox_pkey PRIMARY KEY (id);


--
-- Name: flash_sale_redemptions flash_sale_redemptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.flash_sale_redemptions
    ADD CONSTRAINT flash_sale_redemptions_pkey PRIMARY KEY (id);


--
-- Name: merchant_bank_verification_payouts merchant_bank_verification_payouts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_bank_verification_payouts
    ADD CONSTRAINT merchant_bank_verification_payouts_pkey PRIMARY KEY (id);


--
-- Name: merchant_bank_verification_payouts merchant_bank_verification_payouts_razorpay_payout_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_bank_verification_payouts
    ADD CONSTRAINT merchant_bank_verification_payouts_razorpay_payout_id_key UNIQUE (razorpay_payout_id);


--
-- Name: merchant_coupons merchant_coupons_coupon_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_coupons
    ADD CONSTRAINT merchant_coupons_coupon_code_key UNIQUE (coupon_code);


--
-- Name: merchant_coupons merchant_coupons_coupon_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_coupons
    ADD CONSTRAINT merchant_coupons_coupon_id_key UNIQUE (coupon_id);


--
-- Name: merchant_coupons merchant_coupons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_coupons
    ADD CONSTRAINT merchant_coupons_pkey PRIMARY KEY (id);


--
-- Name: merchant_menu_categories merchant_menu_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menu_categories
    ADD CONSTRAINT merchant_menu_categories_pkey PRIMARY KEY (id);


--
-- Name: merchant_menu_item_images merchant_menu_item_images_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menu_item_images
    ADD CONSTRAINT merchant_menu_item_images_pkey PRIMARY KEY (id);


--
-- Name: merchant_menu_items merchant_menu_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menu_items
    ADD CONSTRAINT merchant_menu_items_pkey PRIMARY KEY (id);


--
-- Name: merchant_menus merchant_menus_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menus
    ADD CONSTRAINT merchant_menus_pkey PRIMARY KEY (id);


--
-- Name: merchant_offer_applicability merchant_offer_applicability_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_offer_applicability
    ADD CONSTRAINT merchant_offer_applicability_pkey PRIMARY KEY (id);


--
-- Name: merchant_offer_usages merchant_offer_usages_offer_user_order_uq; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_offer_usages
    ADD CONSTRAINT merchant_offer_usages_offer_user_order_uq UNIQUE (offer_id, user_id, order_id);


--
-- Name: merchant_offer_usages merchant_offer_usages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_offer_usages
    ADD CONSTRAINT merchant_offer_usages_pkey PRIMARY KEY (id);


--
-- Name: merchant_offers merchant_offers_offer_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_offers
    ADD CONSTRAINT merchant_offers_offer_id_key UNIQUE (offer_id);


--
-- Name: merchant_offers merchant_offers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_offers
    ADD CONSTRAINT merchant_offers_pkey PRIMARY KEY (id);


--
-- Name: merchant_onboarding_payments merchant_onboarding_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_onboarding_payments
    ADD CONSTRAINT merchant_onboarding_payments_pkey PRIMARY KEY (id);


--
-- Name: merchant_onboarding_payments merchant_onboarding_payments_razorpay_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_onboarding_payments
    ADD CONSTRAINT merchant_onboarding_payments_razorpay_order_id_key UNIQUE (razorpay_order_id);


--
-- Name: merchant_onboarding_payments merchant_onboarding_payments_razorpay_payment_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_onboarding_payments
    ADD CONSTRAINT merchant_onboarding_payments_razorpay_payment_id_key UNIQUE (razorpay_payment_id);


--
-- Name: merchant_parents merchant_parents_parent_merchant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_parents
    ADD CONSTRAINT merchant_parents_parent_merchant_id_key UNIQUE (parent_merchant_id);


--
-- Name: merchant_parents merchant_parents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_parents
    ADD CONSTRAINT merchant_parents_pkey PRIMARY KEY (id);


--
-- Name: merchant_parents merchant_parents_registered_phone_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_parents
    ADD CONSTRAINT merchant_parents_registered_phone_key UNIQUE (registered_phone);


--
-- Name: merchant_payout_requests merchant_payout_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_payout_requests
    ADD CONSTRAINT merchant_payout_requests_pkey PRIMARY KEY (id);


--
-- Name: merchant_plans merchant_plans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_plans
    ADD CONSTRAINT merchant_plans_pkey PRIMARY KEY (id);


--
-- Name: merchant_sessions merchant_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_sessions
    ADD CONSTRAINT merchant_sessions_pkey PRIMARY KEY (id);


--
-- Name: merchant_store_bank_accounts merchant_store_bank_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_bank_accounts
    ADD CONSTRAINT merchant_store_bank_accounts_pkey PRIMARY KEY (id);


--
-- Name: merchant_store_commission_rules merchant_store_commission_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_commission_rules
    ADD CONSTRAINT merchant_store_commission_rules_pkey PRIMARY KEY (id);


--
-- Name: merchant_store_payouts merchant_store_payouts_payout_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_payouts
    ADD CONSTRAINT merchant_store_payouts_payout_id_key UNIQUE (payout_id);


--
-- Name: merchant_store_payouts merchant_store_payouts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_payouts
    ADD CONSTRAINT merchant_store_payouts_pkey PRIMARY KEY (id);


--
-- Name: merchant_store_ratings merchant_store_ratings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_ratings
    ADD CONSTRAINT merchant_store_ratings_pkey PRIMARY KEY (id);


--
-- Name: merchant_store_registration_progress merchant_store_registration_progress_parent_id_store_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_registration_progress
    ADD CONSTRAINT merchant_store_registration_progress_parent_id_store_id_key UNIQUE (parent_id, store_id);


--
-- Name: merchant_store_registration_progress merchant_store_registration_progress_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_registration_progress
    ADD CONSTRAINT merchant_store_registration_progress_pkey PRIMARY KEY (id);


--
-- Name: merchant_store_self_delivery_riders merchant_store_self_delivery_riders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_self_delivery_riders
    ADD CONSTRAINT merchant_store_self_delivery_riders_pkey PRIMARY KEY (id);


--
-- Name: merchant_store_status_history merchant_store_status_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_status_history
    ADD CONSTRAINT merchant_store_status_history_pkey PRIMARY KEY (id);


--
-- Name: merchant_stores merchant_stores_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_stores
    ADD CONSTRAINT merchant_stores_pkey PRIMARY KEY (id);


--
-- Name: merchant_stores merchant_stores_store_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_stores
    ADD CONSTRAINT merchant_stores_store_id_key UNIQUE (store_id);


--
-- Name: merchant_subscriptions merchant_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_subscriptions
    ADD CONSTRAINT merchant_subscriptions_pkey PRIMARY KEY (id);


--
-- Name: merchant_users merchant_users_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_users
    ADD CONSTRAINT merchant_users_email_key UNIQUE (email);


--
-- Name: merchant_users merchant_users_mobile_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_users
    ADD CONSTRAINT merchant_users_mobile_key UNIQUE (mobile);


--
-- Name: merchant_users merchant_users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_users
    ADD CONSTRAINT merchant_users_pkey PRIMARY KEY (id);


--
-- Name: merchant_users merchant_users_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_users
    ADD CONSTRAINT merchant_users_user_id_key UNIQUE (user_id);


--
-- Name: merchant_wallet_ledger merchant_wallet_ledger_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet_ledger
    ADD CONSTRAINT merchant_wallet_ledger_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: merchant_wallet_ledger merchant_wallet_ledger_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet_ledger
    ADD CONSTRAINT merchant_wallet_ledger_pkey PRIMARY KEY (id);


--
-- Name: merchant_wallet merchant_wallet_merchant_store_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet
    ADD CONSTRAINT merchant_wallet_merchant_store_id_key UNIQUE (merchant_store_id);


--
-- Name: merchant_wallet merchant_wallet_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet
    ADD CONSTRAINT merchant_wallet_pkey PRIMARY KEY (id);


--
-- Name: merchant_wallet_transactions merchant_wallet_transactions_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet_transactions
    ADD CONSTRAINT merchant_wallet_transactions_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: merchant_wallet_transactions merchant_wallet_transactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet_transactions
    ADD CONSTRAINT merchant_wallet_transactions_pkey PRIMARY KEY (id);


--
-- Name: offer_order_applications offer_order_applications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.offer_order_applications
    ADD CONSTRAINT offer_order_applications_pkey PRIMARY KEY (id);


--
-- Name: order_cancellation_reason_catalog order_cancellation_reason_catalog_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_cancellation_reason_catalog
    ADD CONSTRAINT order_cancellation_reason_catalog_pkey PRIMARY KEY (id);


--
-- Name: order_cancellation_reason_catalog order_cancellation_reason_catalog_reason_code_uq; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_cancellation_reason_catalog
    ADD CONSTRAINT order_cancellation_reason_catalog_reason_code_uq UNIQUE (reason_code);


--
-- Name: order_cancellation_reasons order_cancellation_reasons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_cancellation_reasons
    ADD CONSTRAINT order_cancellation_reasons_pkey PRIMARY KEY (id);


--
-- Name: order_eta_snapshots order_eta_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_eta_snapshots
    ADD CONSTRAINT order_eta_snapshots_pkey PRIMARY KEY (id);


--
-- Name: order_events order_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_events
    ADD CONSTRAINT order_events_pkey PRIMARY KEY (id);


--
-- Name: order_food_items order_food_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_food_items
    ADD CONSTRAINT order_food_items_pkey PRIMARY KEY (id);


--
-- Name: order_food_otps order_food_otps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_food_otps
    ADD CONSTRAINT order_food_otps_pkey PRIMARY KEY (id);


--
-- Name: order_item_addons order_item_addons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_item_addons
    ADD CONSTRAINT order_item_addons_pkey PRIMARY KEY (id);


--
-- Name: order_items order_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT order_items_pkey PRIMARY KEY (id);


--
-- Name: order_payments order_payments_order_id_payment_attempt_no_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_payments
    ADD CONSTRAINT order_payments_order_id_payment_attempt_no_key UNIQUE (order_id, payment_attempt_no);


--
-- Name: order_payments order_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_payments
    ADD CONSTRAINT order_payments_pkey PRIMARY KEY (id);


--
-- Name: order_payments order_payments_transaction_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_payments
    ADD CONSTRAINT order_payments_transaction_id_key UNIQUE (transaction_id);


--
-- Name: order_pickup_tokens order_pickup_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_pickup_tokens
    ADD CONSTRAINT order_pickup_tokens_pkey PRIMARY KEY (id);


--
-- Name: order_remarks order_remarks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_remarks
    ADD CONSTRAINT order_remarks_pkey PRIMARY KEY (id);


--
-- Name: order_rider_assignments order_rider_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_rider_assignments
    ADD CONSTRAINT order_rider_assignments_pkey PRIMARY KEY (id);


--
-- Name: order_status_history order_status_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_status_history
    ADD CONSTRAINT order_status_history_pkey PRIMARY KEY (id);


--
-- Name: order_timelines order_timelines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_timelines
    ADD CONSTRAINT order_timelines_pkey PRIMARY KEY (id);


--
-- Name: orders_core orders_core_formatted_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core
    ADD CONSTRAINT orders_core_formatted_order_id_key UNIQUE (formatted_order_id);


--
-- Name: orders_core orders_core_order_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core
    ADD CONSTRAINT orders_core_order_id_unique UNIQUE (order_id);


--
-- Name: orders_core orders_core_order_uuid_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core
    ADD CONSTRAINT orders_core_order_uuid_key UNIQUE (order_uuid);


--
-- Name: orders_core orders_core_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core
    ADD CONSTRAINT orders_core_pkey PRIMARY KEY (id);


--
-- Name: orders_food orders_food_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_food
    ADD CONSTRAINT orders_food_order_id_key UNIQUE (order_id);


--
-- Name: orders_food orders_food_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_food
    ADD CONSTRAINT orders_food_pkey PRIMARY KEY (id);


--
-- Name: orders orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_pkey PRIMARY KEY (id);


--
-- Name: orders_ride orders_ride_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_ride
    ADD CONSTRAINT orders_ride_order_id_key UNIQUE (order_id);


--
-- Name: orders_ride orders_ride_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_ride
    ADD CONSTRAINT orders_ride_pkey PRIMARY KEY (id);


--
-- Name: payment_payout_rules payment_payout_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_payout_rules
    ADD CONSTRAINT payment_payout_rules_pkey PRIMARY KEY (id);


--
-- Name: payment_payout_rules payment_payout_rules_rule_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_payout_rules
    ADD CONSTRAINT payment_payout_rules_rule_code_key UNIQUE (rule_code);


--
-- Name: pending_orders pending_orders_pending_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pending_orders
    ADD CONSTRAINT pending_orders_pending_id_key UNIQUE (pending_id);


--
-- Name: pending_orders pending_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pending_orders
    ADD CONSTRAINT pending_orders_pkey PRIMARY KEY (id);


--
-- Name: platform_food_acceptance_settings_by_store_type platform_food_acceptance_settings_by_store_type_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.platform_food_acceptance_settings_by_store_type
    ADD CONSTRAINT platform_food_acceptance_settings_by_store_type_pkey PRIMARY KEY (store_type);


--
-- Name: platform_offer_usages platform_offer_usages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.platform_offer_usages
    ADD CONSTRAINT platform_offer_usages_pkey PRIMARY KEY (id);


--
-- Name: restaurant_reports restaurant_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.restaurant_reports
    ADD CONSTRAINT restaurant_reports_pkey PRIMARY KEY (id);


--
-- Name: ride_wallet_config ride_wallet_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ride_wallet_config
    ADD CONSTRAINT ride_wallet_config_pkey PRIMARY KEY (id);


--
-- Name: rider_negative_wallet_blocks rider_negative_wallet_blocks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_negative_wallet_blocks
    ADD CONSTRAINT rider_negative_wallet_blocks_pkey PRIMARY KEY (id);


--
-- Name: rider_negative_wallet_blocks rider_negative_wallet_blocks_rider_id_service_type_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_negative_wallet_blocks
    ADD CONSTRAINT rider_negative_wallet_blocks_rider_id_service_type_key UNIQUE (rider_id, service_type);


--
-- Name: rider_subscriptions rider_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_subscriptions
    ADD CONSTRAINT rider_subscriptions_pkey PRIMARY KEY (id);


--
-- Name: rider_vehicles rider_vehicles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_vehicles
    ADD CONSTRAINT rider_vehicles_pkey PRIMARY KEY (id);


--
-- Name: rider_wallet rider_wallet_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_wallet
    ADD CONSTRAINT rider_wallet_pkey PRIMARY KEY (id);


--
-- Name: rider_wallet rider_wallet_rider_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_wallet
    ADD CONSTRAINT rider_wallet_rider_id_key UNIQUE (rider_id);


--
-- Name: riders riders_mobile_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.riders
    ADD CONSTRAINT riders_mobile_key UNIQUE (mobile);


--
-- Name: riders riders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.riders
    ADD CONSTRAINT riders_pkey PRIMARY KEY (id);


--
-- Name: riders riders_referral_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.riders
    ADD CONSTRAINT riders_referral_code_key UNIQUE (referral_code);


--
-- Name: store_kot_counters store_kot_counters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.store_kot_counters
    ADD CONSTRAINT store_kot_counters_pkey PRIMARY KEY (store_id);


--
-- Name: store_onboarding_commission_config store_onboarding_commission_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.store_onboarding_commission_config
    ADD CONSTRAINT store_onboarding_commission_config_pkey PRIMARY KEY (id);


--
-- Name: store_verification_step_rejections store_verification_step_rejections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.store_verification_step_rejections
    ADD CONSTRAINT store_verification_step_rejections_pkey PRIMARY KEY (store_id, step_number);


--
-- Name: store_verification_steps store_verification_steps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.store_verification_steps
    ADD CONSTRAINT store_verification_steps_pkey PRIMARY KEY (id);


--
-- Name: store_verification_steps store_verification_steps_store_step_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.store_verification_steps
    ADD CONSTRAINT store_verification_steps_store_step_unique UNIQUE (store_id, step_number);


--
-- Name: subscription_payments subscription_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_payments
    ADD CONSTRAINT subscription_payments_pkey PRIMARY KEY (id);


--
-- Name: subscription_plan_benefits subscription_plan_benefits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_plan_benefits
    ADD CONSTRAINT subscription_plan_benefits_pkey PRIMARY KEY (id);


--
-- Name: subscription_plan_benefits subscription_plan_benefits_plan_key_uniq; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_plan_benefits
    ADD CONSTRAINT subscription_plan_benefits_plan_key_uniq UNIQUE (plan_id, benefit_key);


--
-- Name: subscription_plan_prices subscription_plan_prices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_plan_prices
    ADD CONSTRAINT subscription_plan_prices_pkey PRIMARY KEY (id);


--
-- Name: subscription_plan_prices subscription_plan_prices_plan_cycle_uniq; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_plan_prices
    ADD CONSTRAINT subscription_plan_prices_plan_cycle_uniq UNIQUE (plan_id, billing_cycle);


--
-- Name: subscription_plans subscription_plans_code_uniq; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_plans
    ADD CONSTRAINT subscription_plans_code_uniq UNIQUE (code);


--
-- Name: subscription_plans subscription_plans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_plans
    ADD CONSTRAINT subscription_plans_pkey PRIMARY KEY (id);


--
-- Name: system_users system_users_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_users
    ADD CONSTRAINT system_users_email_key UNIQUE (email);


--
-- Name: system_users system_users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_users
    ADD CONSTRAINT system_users_pkey PRIMARY KEY (id);


--
-- Name: system_users system_users_system_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_users
    ADD CONSTRAINT system_users_system_user_id_key UNIQUE (system_user_id);


--
-- Name: ticket_automation_jobs ticket_automation_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_automation_jobs
    ADD CONSTRAINT ticket_automation_jobs_pkey PRIMARY KEY (id);


--
-- Name: ticket_groups ticket_groups_group_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_groups
    ADD CONSTRAINT ticket_groups_group_code_key UNIQUE (group_code);


--
-- Name: ticket_groups ticket_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_groups
    ADD CONSTRAINT ticket_groups_pkey PRIMARY KEY (id);


--
-- Name: tickets tickets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_pkey PRIMARY KEY (id);


--
-- Name: unified_ticket_activities unified_ticket_activities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_activities
    ADD CONSTRAINT unified_ticket_activities_pkey PRIMARY KEY (id);


--
-- Name: unified_ticket_activity_audit unified_ticket_activity_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_activity_audit
    ADD CONSTRAINT unified_ticket_activity_audit_pkey PRIMARY KEY (id);


--
-- Name: unified_ticket_merges unified_ticket_merges_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_merges
    ADD CONSTRAINT unified_ticket_merges_pkey PRIMARY KEY (id);


--
-- Name: unified_ticket_messages unified_ticket_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_messages
    ADD CONSTRAINT unified_ticket_messages_pkey PRIMARY KEY (id);


--
-- Name: unified_tickets unified_tickets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_tickets
    ADD CONSTRAINT unified_tickets_pkey PRIMARY KEY (id);


--
-- Name: unified_tickets unified_tickets_ticket_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_tickets
    ADD CONSTRAINT unified_tickets_ticket_id_key UNIQUE (ticket_id);


--
-- Name: user_app_category_meta user_app_category_meta_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_app_category_meta
    ADD CONSTRAINT user_app_category_meta_pkey PRIMARY KEY (store_type);


--
-- Name: user_app_category user_app_category_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_app_category
    ADD CONSTRAINT user_app_category_pkey PRIMARY KEY (id);


--
-- Name: wallet_ledger wallet_ledger_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wallet_ledger
    ADD CONSTRAINT wallet_ledger_pkey PRIMARY KEY (id, rider_id);


--
-- Name: wallet_ledger_0 wallet_ledger_0_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wallet_ledger_0
    ADD CONSTRAINT wallet_ledger_0_pkey PRIMARY KEY (id, rider_id);


--
-- Name: wallet_ledger_1 wallet_ledger_1_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wallet_ledger_1
    ADD CONSTRAINT wallet_ledger_1_pkey PRIMARY KEY (id, rider_id);


--
-- Name: wallet_ledger_2 wallet_ledger_2_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wallet_ledger_2
    ADD CONSTRAINT wallet_ledger_2_pkey PRIMARY KEY (id, rider_id);


--
-- Name: wallet_ledger_3 wallet_ledger_3_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wallet_ledger_3
    ADD CONSTRAINT wallet_ledger_3_pkey PRIMARY KEY (id, rider_id);


--
-- Name: area_managers_area_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX area_managers_area_code_idx ON public.area_managers USING btree (area_code);


--
-- Name: area_managers_city_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX area_managers_city_idx ON public.area_managers USING btree (city);


--
-- Name: area_managers_locality_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX area_managers_locality_code_idx ON public.area_managers USING btree (locality_code);


--
-- Name: area_managers_manager_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX area_managers_manager_type_idx ON public.area_managers USING btree (manager_type);


--
-- Name: area_managers_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX area_managers_state_idx ON public.area_managers USING btree (state) WHERE (state IS NOT NULL);


--
-- Name: area_managers_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX area_managers_status_idx ON public.area_managers USING btree (status);


--
-- Name: area_managers_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX area_managers_user_id_idx ON public.area_managers USING btree (user_id);


--
-- Name: billing_platform_offers_coupon_code_lower_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX billing_platform_offers_coupon_code_lower_uidx ON public.billing_platform_offers USING btree (lower(coupon_code));


--
-- Name: billing_platform_offers_flash_sale_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX billing_platform_offers_flash_sale_active_idx ON public.billing_platform_offers USING btree (is_active, id) WHERE ((is_active = true) AND (COALESCE(is_hidden, false) = false) AND (upper(offer_kind) = 'FLASH_SALE'::text));


--
-- Name: billing_platform_offers_geo_ids_gin_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX billing_platform_offers_geo_ids_gin_idx ON public.billing_platform_offers USING gin (geo_ids);


--
-- Name: billing_platform_offers_merchant_ids_gin_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX billing_platform_offers_merchant_ids_gin_idx ON public.billing_platform_offers USING gin (merchant_ids);


--
-- Name: billing_platform_offers_segment_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX billing_platform_offers_segment_idx ON public.billing_platform_offers USING btree (customer_segment, is_active);


--
-- Name: billing_platform_offers_service_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX billing_platform_offers_service_active_idx ON public.billing_platform_offers USING btree (service_type, is_active, priority);


--
-- Name: billing_platform_offers_service_scope_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX billing_platform_offers_service_scope_active_idx ON public.billing_platform_offers USING btree (service_type, target_scope, is_active, priority);


--
-- Name: billing_platform_offers_time_window_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX billing_platform_offers_time_window_idx ON public.billing_platform_offers USING btree (starts_at, ends_at);


--
-- Name: core_order_item_addons_order_item_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX core_order_item_addons_order_item_id_idx ON public.orders_core_item_addons USING btree (order_item_id);


--
-- Name: core_order_items_menu_item_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX core_order_items_menu_item_id_idx ON public.orders_core_items USING btree (menu_item_id);


--
-- Name: core_order_items_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX core_order_items_order_id_idx ON public.orders_core_items USING btree (order_id);


--
-- Name: customer_profiles_history_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_profiles_history_created_at_idx ON public.customer_profiles_history USING btree (created_at);


--
-- Name: customer_profiles_history_customer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_profiles_history_customer_id_idx ON public.customer_profiles_history USING btree (customer_id);


--
-- Name: customer_profiles_history_field_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_profiles_history_field_name_idx ON public.customer_profiles_history USING btree (field_name);


--
-- Name: customer_ratings_given_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_ratings_given_created_at_idx ON public.customer_ratings_given USING btree (created_at);


--
-- Name: customer_ratings_given_customer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_ratings_given_customer_id_idx ON public.customer_ratings_given USING btree (customer_id);


--
-- Name: customer_ratings_given_is_flagged_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_ratings_given_is_flagged_idx ON public.customer_ratings_given USING btree (is_flagged) WHERE (is_flagged = true);


--
-- Name: customer_ratings_given_merchant_rating_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_ratings_given_merchant_rating_idx ON public.customer_ratings_given USING btree (target_type, target_id, overall_rating, created_at DESC) WHERE (target_type = 'MERCHANT'::text);


--
-- Name: customer_ratings_given_merchant_response_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_ratings_given_merchant_response_idx ON public.customer_ratings_given USING btree (merchant_responded_at) WHERE (merchant_responded_at IS NOT NULL);


--
-- Name: customer_ratings_given_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_ratings_given_order_id_idx ON public.customer_ratings_given USING btree (order_id);


--
-- Name: customer_ratings_given_overall_rating_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_ratings_given_overall_rating_idx ON public.customer_ratings_given USING btree (overall_rating);


--
-- Name: customer_ratings_given_service_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_ratings_given_service_type_idx ON public.customer_ratings_given USING btree (service_type);


--
-- Name: customer_ratings_given_target_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_ratings_given_target_idx ON public.customer_ratings_given USING btree (target_type, target_id);


--
-- Name: customer_ratings_given_target_merchant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customer_ratings_given_target_merchant_idx ON public.customer_ratings_given USING btree (target_type, target_id) WHERE (target_type = 'MERCHANT'::text);


--
-- Name: customers_account_status_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_account_status_created_at_idx ON public.customers USING btree (account_status, created_at DESC) WHERE (deleted_at IS NULL);


--
-- Name: customers_account_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_account_status_idx ON public.customers USING btree (account_status);


--
-- Name: customers_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_active_idx ON public.customers USING btree (account_status, created_at) WHERE (account_status = 'ACTIVE'::public.customer_status);


--
-- Name: customers_active_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_active_lookup_idx ON public.customers USING btree (account_status, created_at DESC) WHERE (deleted_at IS NULL);


--
-- Name: customers_contact_tags_gin_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_contact_tags_gin_idx ON public.customers USING gin (contact_tags) WHERE (contact_tags IS NOT NULL);


--
-- Name: customers_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_created_at_idx ON public.customers USING btree (created_at);


--
-- Name: customers_customer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_customer_id_idx ON public.customers USING btree (customer_id);


--
-- Name: customers_customer_uuid_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX customers_customer_uuid_key ON public.customers USING btree (customer_uuid);


--
-- Name: customers_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_email_idx ON public.customers USING btree (email) WHERE (email IS NOT NULL);


--
-- Name: customers_fraud_score_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_fraud_score_idx ON public.customers USING btree (fraud_score);


--
-- Name: customers_global_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_global_active_idx ON public.customers USING btree (is_global_active) WHERE (deleted_at IS NULL);


--
-- Name: customers_gmitra_plus_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_gmitra_plus_active_idx ON public.customers USING btree (gmitra_plus_active) WHERE (deleted_at IS NULL);


--
-- Name: customers_is_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_is_active_idx ON public.customers USING btree (account_status) WHERE ((account_status = 'ACTIVE'::public.customer_status) AND (deleted_at IS NULL));


--
-- Name: customers_last_activity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_last_activity_idx ON public.customers USING btree (last_activity_at DESC) WHERE (last_activity_at IS NOT NULL);


--
-- Name: customers_last_order_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_last_order_at_idx ON public.customers USING btree (last_order_at) WHERE (last_order_at IS NOT NULL);


--
-- Name: customers_legal_consent_pack_version_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_legal_consent_pack_version_idx ON public.customers USING btree (legal_consent_pack_version) WHERE (legal_consent_pack_version IS NOT NULL);


--
-- Name: customers_mobile_search_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_mobile_search_idx ON public.customers USING btree (primary_mobile);


--
-- Name: customers_primary_mobile_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_primary_mobile_idx ON public.customers USING btree (primary_mobile);


--
-- Name: customers_referral_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_referral_code_idx ON public.customers USING btree (referral_code) WHERE (referral_code IS NOT NULL);


--
-- Name: customers_risk_flag_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_risk_flag_idx ON public.customers USING btree (risk_flag);


--
-- Name: customers_trust_score_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_trust_score_idx ON public.customers USING btree (trust_score);


--
-- Name: customers_trust_tier_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_trust_tier_idx ON public.customers USING btree (trust_tier) WHERE (deleted_at IS NULL);


--
-- Name: customers_unique_external_id_active_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX customers_unique_external_id_active_uidx ON public.customers USING btree (unique_external_id) WHERE ((unique_external_id IS NOT NULL) AND (deleted_at IS NULL));


--
-- Name: duty_logs_rider_created_desc_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX duty_logs_rider_created_desc_idx ON public.duty_logs USING btree (rider_id, "timestamp" DESC);


--
-- Name: duty_logs_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX duty_logs_rider_id_idx ON public.duty_logs USING btree (rider_id);


--
-- Name: duty_logs_rider_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX duty_logs_rider_status_idx ON public.duty_logs USING btree (rider_id, status);


--
-- Name: duty_logs_rider_status_service_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX duty_logs_rider_status_service_idx ON public.duty_logs USING btree (rider_id, status, "timestamp" DESC) WHERE (status = 'ON'::public.duty_status);


--
-- Name: duty_logs_rider_timestamp_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX duty_logs_rider_timestamp_idx ON public.duty_logs USING btree (rider_id, "timestamp" DESC);


--
-- Name: duty_logs_service_types_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX duty_logs_service_types_idx ON public.duty_logs USING gin (service_types);


--
-- Name: duty_logs_session_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX duty_logs_session_id_idx ON public.duty_logs USING btree (session_id) WHERE (session_id IS NOT NULL);


--
-- Name: duty_logs_timestamp_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX duty_logs_timestamp_idx ON public.duty_logs USING btree ("timestamp");


--
-- Name: flash_sale_redemptions_customer_offer_nostore_active_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX flash_sale_redemptions_customer_offer_nostore_active_uidx ON public.flash_sale_redemptions USING btree (customer_id, platform_offer_id) WHERE ((status = ANY (ARRAY['reserved'::text, 'consumed'::text])) AND (store_id IS NULL));


--
-- Name: flash_sale_redemptions_customer_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX flash_sale_redemptions_customer_status_idx ON public.flash_sale_redemptions USING btree (customer_id, status);


--
-- Name: flash_sale_redemptions_customer_store_offer_active_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX flash_sale_redemptions_customer_store_offer_active_uidx ON public.flash_sale_redemptions USING btree (customer_id, store_id, platform_offer_id) WHERE ((status = ANY (ARRAY['reserved'::text, 'consumed'::text])) AND (store_id IS NOT NULL));


--
-- Name: flash_sale_redemptions_customer_store_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX flash_sale_redemptions_customer_store_status_idx ON public.flash_sale_redemptions USING btree (customer_id, store_id, status) WHERE (store_id IS NOT NULL);


--
-- Name: flash_sale_redemptions_idempotency_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX flash_sale_redemptions_idempotency_uidx ON public.flash_sale_redemptions USING btree (idempotency_key) WHERE ((idempotency_key IS NOT NULL) AND (length(TRIM(BOTH FROM idempotency_key)) > 0));


--
-- Name: flash_sale_redemptions_offer_applied_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX flash_sale_redemptions_offer_applied_idx ON public.flash_sale_redemptions USING btree (platform_offer_id, applied_at DESC);


--
-- Name: flash_sale_redemptions_offer_order_text_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX flash_sale_redemptions_offer_order_text_uidx ON public.flash_sale_redemptions USING btree (platform_offer_id, order_id_text) WHERE ((order_id_text IS NOT NULL) AND (length(TRIM(BOTH FROM order_id_text)) > 0));


--
-- Name: flash_sale_redemptions_offer_order_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX flash_sale_redemptions_offer_order_uidx ON public.flash_sale_redemptions USING btree (platform_offer_id, order_id) WHERE (order_id IS NOT NULL);


--
-- Name: idx_active_offer_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_active_offer_lookup ON public.merchant_offers USING btree (store_id, is_active, valid_from, valid_till) WHERE (is_active = true);


--
-- Name: idx_event_outbox_topic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_event_outbox_topic ON public.event_outbox USING btree (topic, created_at DESC);


--
-- Name: idx_event_outbox_unpublished; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_event_outbox_unpublished ON public.event_outbox USING btree (created_at) WHERE (published_at IS NULL);


--
-- Name: idx_item_images_item; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_item_images_item ON public.merchant_menu_item_images USING btree (item_id);


--
-- Name: idx_menu_categories_menu; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_menu_categories_menu ON public.merchant_menu_categories USING btree (menu_id);


--
-- Name: idx_menu_categories_parent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_menu_categories_parent ON public.merchant_menu_categories USING btree (parent_category_id);


--
-- Name: idx_menu_items_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_menu_items_category ON public.merchant_menu_items USING btree (category_id);


--
-- Name: idx_menu_items_store; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_menu_items_store ON public.merchant_menu_items USING btree (store_id);


--
-- Name: idx_merchant_menus_store; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_menus_store ON public.merchant_menus USING btree (store_id);


--
-- Name: idx_merchant_offers_store_valid_window; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_offers_store_valid_window ON public.merchant_offers USING btree (store_id, valid_from, valid_till) WHERE (is_active = true);


--
-- Name: idx_merchant_offers_v3_draft; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_offers_v3_draft ON public.merchant_offers USING btree (store_id, lifecycle_status) WHERE (lifecycle_status = 'DRAFT'::text);


--
-- Name: idx_merchant_offers_v3_runtime_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_offers_v3_runtime_lookup ON public.merchant_offers USING btree (store_id, lifecycle_status, is_active, valid_from, valid_till, priority DESC, display_priority DESC) WHERE (lifecycle_status = ANY (ARRAY['ACTIVE'::text, 'SCHEDULED'::text]));


--
-- Name: idx_merchant_stores_search_vector; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_stores_search_vector ON public.merchant_stores USING gin (search_vector);


--
-- Name: idx_msc_rules_active_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_msc_rules_active_lookup ON public.merchant_store_commission_rules USING btree (store_id, is_active, effective_from DESC) WHERE (is_active = true);


--
-- Name: idx_msc_rules_active_parent_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_msc_rules_active_parent_lookup ON public.merchant_store_commission_rules USING btree (parent_id, is_active, effective_from DESC) WHERE (is_active = true);


--
-- Name: idx_ocs_item_addons_menu_addon_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ocs_item_addons_menu_addon_id ON public.orders_core_item_addons USING btree (menu_addon_id) WHERE (menu_addon_id IS NOT NULL);


--
-- Name: idx_orders_core_actual_delivered_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_core_actual_delivered_at ON public.orders_core USING btree (actual_delivered_at) WHERE (actual_delivered_at IS NOT NULL);


--
-- Name: idx_orders_core_items_menu_item_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_core_items_menu_item_order ON public.orders_core_items USING btree (menu_item_id, order_id);


--
-- Name: idx_orders_core_live_eta_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_core_live_eta_active ON public.orders_core USING btree (live_eta_updated_at) WHERE ((order_type = 'food'::public.order_type) AND (status <> ALL (ARRAY['delivered'::public.order_status_type, 'cancelled'::public.order_status_type, 'failed'::public.order_status_type])));


--
-- Name: idx_orders_core_promised_delivery_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_core_promised_delivery_at ON public.orders_core USING btree (promised_delivery_at) WHERE (promised_delivery_at IS NOT NULL);


--
-- Name: idx_orders_food_acceptance_timeout_worker; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_food_acceptance_timeout_worker ON public.orders_food USING btree (merchant_acceptance_deadline_at) WHERE ((cancelled_at IS NULL) AND (accepted_at IS NULL) AND (merchant_acceptance_deadline_at IS NOT NULL) AND (upper(COALESCE(order_status, ''::text)) = ANY (ARRAY['CREATED'::text, 'NEW'::text, 'PLACED'::text])));


--
-- Name: idx_orders_food_merchant_acceptance_deadline; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_food_merchant_acceptance_deadline ON public.orders_food USING btree (merchant_acceptance_deadline_at) WHERE ((cancelled_at IS NULL) AND (upper(COALESCE(order_status, ''::text)) = ANY (ARRAY['CREATED'::text, 'NEW'::text, 'PLACED'::text])) AND (merchant_acceptance_deadline_at IS NOT NULL));


--
-- Name: idx_restaurant_reports_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_restaurant_reports_created_at ON public.restaurant_reports USING btree (created_at DESC);


--
-- Name: idx_restaurant_reports_customer_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_restaurant_reports_customer_id ON public.restaurant_reports USING btree (customer_id);


--
-- Name: idx_restaurant_reports_store_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_restaurant_reports_store_id ON public.restaurant_reports USING btree (store_id);


--
-- Name: merchant_bank_verification_payouts_attempted_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_bank_verification_payouts_attempted_at_idx ON public.merchant_bank_verification_payouts USING btree (attempted_at DESC);


--
-- Name: merchant_bank_verification_payouts_bank_account_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_bank_verification_payouts_bank_account_id_idx ON public.merchant_bank_verification_payouts USING btree (bank_account_id) WHERE (bank_account_id IS NOT NULL);


--
-- Name: merchant_bank_verification_payouts_merchant_parent_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_bank_verification_payouts_merchant_parent_id_idx ON public.merchant_bank_verification_payouts USING btree (merchant_parent_id);


--
-- Name: merchant_bank_verification_payouts_merchant_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_bank_verification_payouts_merchant_store_id_idx ON public.merchant_bank_verification_payouts USING btree (merchant_store_id);


--
-- Name: merchant_bank_verification_payouts_parent_attempted_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_bank_verification_payouts_parent_attempted_idx ON public.merchant_bank_verification_payouts USING btree (merchant_parent_id, attempted_at);


--
-- Name: merchant_bank_verification_payouts_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_bank_verification_payouts_status_idx ON public.merchant_bank_verification_payouts USING btree (status);


--
-- Name: merchant_coupons_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_coupons_active_idx ON public.merchant_coupons USING btree (store_id, is_active, valid_till) WHERE (is_active = true);


--
-- Name: merchant_coupons_coupon_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_coupons_coupon_code_idx ON public.merchant_coupons USING btree (coupon_code);


--
-- Name: merchant_coupons_coupon_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_coupons_coupon_id_idx ON public.merchant_coupons USING btree (coupon_id);


--
-- Name: merchant_coupons_is_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_coupons_is_active_idx ON public.merchant_coupons USING btree (is_active) WHERE (is_active = true);


--
-- Name: merchant_coupons_parent_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_coupons_parent_id_idx ON public.merchant_coupons USING btree (parent_id);


--
-- Name: merchant_coupons_parent_merchant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_coupons_parent_merchant_id_idx ON public.merchant_coupons USING btree (parent_merchant_id);


--
-- Name: merchant_coupons_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_coupons_store_id_idx ON public.merchant_coupons USING btree (store_id);


--
-- Name: merchant_coupons_valid_from_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_coupons_valid_from_idx ON public.merchant_coupons USING btree (valid_from);


--
-- Name: merchant_coupons_valid_till_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_coupons_valid_till_idx ON public.merchant_coupons USING btree (valid_till);


--
-- Name: merchant_menu_categories_approval_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_categories_approval_idx ON public.merchant_menu_categories USING btree (store_id, approval_status) WHERE (approval_status = ANY (ARRAY['pending'::public.merchant_menu_approval_status, 'approved'::public.merchant_menu_approval_status]));


--
-- Name: merchant_menu_categories_oos_manual_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_categories_oos_manual_idx ON public.merchant_menu_categories USING btree (store_id, id) WHERE (out_of_stock_manual = true);


--
-- Name: merchant_menu_categories_oos_until_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_categories_oos_until_idx ON public.merchant_menu_categories USING btree (store_id, out_of_stock_until) WHERE (out_of_stock_until IS NOT NULL);


--
-- Name: merchant_menu_categories_parent_category_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_categories_parent_category_id_idx ON public.merchant_menu_categories USING btree (parent_category_id) WHERE (parent_category_id IS NOT NULL);


--
-- Name: merchant_menu_categories_plan_locked_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_categories_plan_locked_idx ON public.merchant_menu_categories USING btree (store_id) WHERE (is_locked_by_plan = true);


--
-- Name: merchant_menu_categories_store_display_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_categories_store_display_idx ON public.merchant_menu_categories USING btree (store_id, display_order) WHERE (is_active = true);


--
-- Name: merchant_menu_categories_store_not_deleted_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_categories_store_not_deleted_idx ON public.merchant_menu_categories USING btree (store_id) WHERE (COALESCE(is_deleted, false) = false);


--
-- Name: merchant_menu_item_images_is_primary_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_item_images_is_primary_idx ON public.merchant_menu_item_images USING btree (menu_item_id, is_primary) WHERE (is_primary = true);


--
-- Name: merchant_menu_item_images_menu_item_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_item_images_menu_item_id_idx ON public.merchant_menu_item_images USING btree (menu_item_id);


--
-- Name: merchant_menu_items_admin_override_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_items_admin_override_idx ON public.merchant_menu_items USING btree (store_id) WHERE (admin_lock_override = true);


--
-- Name: merchant_menu_items_approval_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_items_approval_idx ON public.merchant_menu_items USING btree (store_id, approval_status) WHERE (approval_status = ANY (ARRAY['PENDING'::public.merchant_menu_item_approval_status, 'APPROVED'::public.merchant_menu_item_approval_status]));


--
-- Name: merchant_menu_items_approval_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_items_approval_status_idx ON public.merchant_menu_items USING btree (store_id, approval_status) WHERE (approval_status = 'APPROVED'::public.merchant_menu_item_approval_status);


--
-- Name: merchant_menu_items_category_display_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_items_category_display_order_idx ON public.merchant_menu_items USING btree (category_id, display_order) WHERE (category_id IS NOT NULL);


--
-- Name: merchant_menu_items_is_deleted_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_items_is_deleted_idx ON public.merchant_menu_items USING btree (is_deleted) WHERE (is_deleted = false);


--
-- Name: merchant_menu_items_item_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_menu_items_item_id_key ON public.merchant_menu_items USING btree (item_id);


--
-- Name: merchant_menu_items_not_deleted_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_items_not_deleted_idx ON public.merchant_menu_items USING btree (store_id, is_deleted) WHERE (is_deleted IS FALSE);


--
-- Name: merchant_menu_items_oos_manual_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_items_oos_manual_idx ON public.merchant_menu_items USING btree (store_id, id) WHERE (out_of_stock_manual = true);


--
-- Name: merchant_menu_items_oos_until_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_items_oos_until_idx ON public.merchant_menu_items USING btree (store_id, out_of_stock_until) WHERE (out_of_stock_until IS NOT NULL);


--
-- Name: merchant_menu_items_plan_locked_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_items_plan_locked_idx ON public.merchant_menu_items USING btree (store_id) WHERE (is_locked_by_plan = true);


--
-- Name: merchant_menu_items_store_active_stock_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_items_store_active_stock_idx ON public.merchant_menu_items USING btree (store_id, is_active, in_stock);


--
-- Name: merchant_menu_items_store_category_item_name_ci_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_menu_items_store_category_item_name_ci_uniq ON public.merchant_menu_items USING btree (store_id, COALESCE(category_id, (0)::bigint), lower(TRIM(BOTH FROM item_name))) WHERE (((is_deleted IS NULL) OR (is_deleted = false)) AND (item_name IS NOT NULL));


--
-- Name: merchant_menu_items_store_unlocked_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_menu_items_store_unlocked_active_idx ON public.merchant_menu_items USING btree (store_id) WHERE ((is_deleted = false) AND (is_locked_by_plan = false));


--
-- Name: merchant_offer_applicability_category_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offer_applicability_category_id_idx ON public.merchant_offer_applicability USING btree (category_id);


--
-- Name: merchant_offer_applicability_menu_item_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offer_applicability_menu_item_id_idx ON public.merchant_offer_applicability USING btree (menu_item_id);


--
-- Name: merchant_offer_applicability_offer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offer_applicability_offer_id_idx ON public.merchant_offer_applicability USING btree (offer_id);


--
-- Name: merchant_offer_usages_offer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offer_usages_offer_id_idx ON public.merchant_offer_usages USING btree (offer_id);


--
-- Name: merchant_offer_usages_offer_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offer_usages_offer_user_idx ON public.merchant_offer_usages USING btree (offer_id, user_id);


--
-- Name: merchant_offer_usages_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offer_usages_order_id_idx ON public.merchant_offer_usages USING btree (order_id) WHERE (order_id IS NOT NULL);


--
-- Name: merchant_offer_usages_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offer_usages_user_id_idx ON public.merchant_offer_usages USING btree (user_id);


--
-- Name: merchant_offers_approval_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_approval_status_idx ON public.merchant_offers USING btree (approval_status);


--
-- Name: merchant_offers_approved_by_admin_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_approved_by_admin_idx ON public.merchant_offers USING btree (approved_by_admin) WHERE (approved_by_admin IS NOT NULL);


--
-- Name: merchant_offers_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_created_by_idx ON public.merchant_offers USING btree (created_by) WHERE (created_by IS NOT NULL);


--
-- Name: merchant_offers_created_by_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_created_by_org_id_idx ON public.merchant_offers USING btree (created_by_org_id) WHERE (created_by_org_id IS NOT NULL);


--
-- Name: merchant_offers_created_by_role_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_created_by_role_idx ON public.merchant_offers USING btree (created_by_role);


--
-- Name: merchant_offers_created_by_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_created_by_user_id_idx ON public.merchant_offers USING btree (created_by_user_id) WHERE (created_by_user_id IS NOT NULL);


--
-- Name: merchant_offers_created_source_platform_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_created_source_platform_idx ON public.merchant_offers USING btree (created_source_platform);


--
-- Name: merchant_offers_is_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_is_active_idx ON public.merchant_offers USING btree (is_active) WHERE (is_active = true);


--
-- Name: merchant_offers_is_featured_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_is_featured_idx ON public.merchant_offers USING btree (is_featured) WHERE (is_featured = true);


--
-- Name: merchant_offers_managed_by_agent_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_managed_by_agent_idx ON public.merchant_offers USING btree (managed_by_agent) WHERE (managed_by_agent IS NOT NULL);


--
-- Name: merchant_offers_offer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_offer_id_idx ON public.merchant_offers USING btree (offer_id);


--
-- Name: merchant_offers_offer_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_offer_type_idx ON public.merchant_offers USING btree (offer_type);


--
-- Name: merchant_offers_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_store_id_idx ON public.merchant_offers USING btree (store_id);


--
-- Name: merchant_offers_valid_from_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_valid_from_idx ON public.merchant_offers USING btree (valid_from);


--
-- Name: merchant_offers_valid_till_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_valid_till_idx ON public.merchant_offers USING btree (valid_till);


--
-- Name: merchant_offers_validity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_offers_validity_idx ON public.merchant_offers USING btree (valid_from, valid_till);


--
-- Name: merchant_onboarding_payments_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_onboarding_payments_created_at_idx ON public.merchant_onboarding_payments USING btree (created_at DESC);


--
-- Name: merchant_onboarding_payments_merchant_parent_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_onboarding_payments_merchant_parent_id_idx ON public.merchant_onboarding_payments USING btree (merchant_parent_id);


--
-- Name: merchant_onboarding_payments_merchant_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_onboarding_payments_merchant_store_id_idx ON public.merchant_onboarding_payments USING btree (merchant_store_id) WHERE (merchant_store_id IS NOT NULL);


--
-- Name: merchant_onboarding_payments_razorpay_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_onboarding_payments_razorpay_order_id_idx ON public.merchant_onboarding_payments USING btree (razorpay_order_id) WHERE (razorpay_order_id IS NOT NULL);


--
-- Name: merchant_onboarding_payments_razorpay_payment_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_onboarding_payments_razorpay_payment_id_idx ON public.merchant_onboarding_payments USING btree (razorpay_payment_id) WHERE (razorpay_payment_id IS NOT NULL);


--
-- Name: merchant_onboarding_payments_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_onboarding_payments_status_idx ON public.merchant_onboarding_payments USING btree (status);


--
-- Name: merchant_parents_approval_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_parents_approval_status_idx ON public.merchant_parents USING btree (approval_status);


--
-- Name: merchant_parents_company_domains_gin_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_parents_company_domains_gin_idx ON public.merchant_parents USING gin (company_domains) WHERE (company_domains IS NOT NULL);


--
-- Name: merchant_parents_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_parents_email_idx ON public.merchant_parents USING btree (owner_email) WHERE (owner_email IS NOT NULL);


--
-- Name: merchant_parents_is_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_parents_is_active_idx ON public.merchant_parents USING btree (is_active) WHERE (is_active = true);


--
-- Name: merchant_parents_merchant_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_parents_merchant_type_idx ON public.merchant_parents USING btree (merchant_type);


--
-- Name: merchant_parents_parent_merchant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_parents_parent_merchant_id_idx ON public.merchant_parents USING btree (parent_merchant_id);


--
-- Name: merchant_parents_registered_phone_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_parents_registered_phone_idx ON public.merchant_parents USING btree (registered_phone);


--
-- Name: merchant_parents_supabase_user_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_parents_supabase_user_id_key ON public.merchant_parents USING btree (supabase_user_id) WHERE (supabase_user_id IS NOT NULL);


--
-- Name: merchant_payout_requests_idempotency_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_payout_requests_idempotency_idx ON public.merchant_payout_requests USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: merchant_payout_requests_pg_transaction_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_payout_requests_pg_transaction_id_idx ON public.merchant_payout_requests USING btree (pg_transaction_id) WHERE (pg_transaction_id IS NOT NULL);


--
-- Name: merchant_payout_requests_requested_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_payout_requests_requested_at_idx ON public.merchant_payout_requests USING btree (requested_at DESC);


--
-- Name: merchant_payout_requests_requested_by_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_payout_requests_requested_by_id_idx ON public.merchant_payout_requests USING btree (requested_by_id) WHERE (requested_by_id IS NOT NULL);


--
-- Name: merchant_payout_requests_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_payout_requests_status_idx ON public.merchant_payout_requests USING btree (status);


--
-- Name: merchant_payout_requests_wallet_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_payout_requests_wallet_id_idx ON public.merchant_payout_requests USING btree (wallet_id);


--
-- Name: merchant_payout_requests_wallet_status_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_payout_requests_wallet_status_pending_idx ON public.merchant_payout_requests USING btree (wallet_id, status) WHERE (status = 'PENDING'::public.payout_request_status_type);


--
-- Name: merchant_payout_requests_wallet_status_requested_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_payout_requests_wallet_status_requested_idx ON public.merchant_payout_requests USING btree (wallet_id, status, requested_at DESC);


--
-- Name: merchant_plans_is_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_plans_is_active_idx ON public.merchant_plans USING btree (is_active);


--
-- Name: merchant_plans_plan_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_plans_plan_code_idx ON public.merchant_plans USING btree (plan_code);


--
-- Name: merchant_plans_plan_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_plans_plan_type_idx ON public.merchant_plans USING btree (plan_type);


--
-- Name: merchant_plans_type_code_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_plans_type_code_uniq ON public.merchant_plans USING btree (plan_type, plan_code);


--
-- Name: merchant_plans_type_name_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_plans_type_name_uniq ON public.merchant_plans USING btree (plan_type, plan_name);


--
-- Name: merchant_sessions_expires_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_sessions_expires_at_idx ON public.merchant_sessions USING btree (expires_at) WHERE (is_active = true);


--
-- Name: merchant_sessions_merchant_active_seen_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_sessions_merchant_active_seen_idx ON public.merchant_sessions USING btree (merchant_id, last_seen_at DESC) WHERE (is_active = true);


--
-- Name: merchant_sessions_merchant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_sessions_merchant_id_idx ON public.merchant_sessions USING btree (merchant_id) WHERE (is_active = true);


--
-- Name: merchant_sessions_merchant_logged_out_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_sessions_merchant_logged_out_idx ON public.merchant_sessions USING btree (merchant_id, logged_out_at DESC) WHERE (is_active = false);


--
-- Name: merchant_sessions_one_active_per_device; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_sessions_one_active_per_device ON public.merchant_sessions USING btree (device_id) WHERE (is_active = true);


--
-- Name: merchant_store_bank_accounts_is_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_bank_accounts_is_active_idx ON public.merchant_store_bank_accounts USING btree (is_active) WHERE (is_active = true);


--
-- Name: merchant_store_bank_accounts_is_primary_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_bank_accounts_is_primary_idx ON public.merchant_store_bank_accounts USING btree (is_primary) WHERE (is_primary = true);


--
-- Name: merchant_store_bank_accounts_is_verified_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_bank_accounts_is_verified_idx ON public.merchant_store_bank_accounts USING btree (is_verified);


--
-- Name: merchant_store_bank_accounts_one_primary_per_store; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_store_bank_accounts_one_primary_per_store ON public.merchant_store_bank_accounts USING btree (store_id) WHERE (is_primary = true);


--
-- Name: merchant_store_bank_accounts_payout_method_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_bank_accounts_payout_method_idx ON public.merchant_store_bank_accounts USING btree (store_id, payout_method);


--
-- Name: merchant_store_bank_accounts_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_bank_accounts_store_id_idx ON public.merchant_store_bank_accounts USING btree (store_id);


--
-- Name: merchant_store_bank_accounts_upi_verified_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_bank_accounts_upi_verified_idx ON public.merchant_store_bank_accounts USING btree (store_id) WHERE (upi_verified = true);


--
-- Name: merchant_store_commission_rules_effective_from_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_commission_rules_effective_from_idx ON public.merchant_store_commission_rules USING btree (effective_from);


--
-- Name: merchant_store_commission_rules_is_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_commission_rules_is_active_idx ON public.merchant_store_commission_rules USING btree (is_active) WHERE (is_active = true);


--
-- Name: merchant_store_commission_rules_parent_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_commission_rules_parent_id_idx ON public.merchant_store_commission_rules USING btree (parent_id);


--
-- Name: merchant_store_commission_rules_parent_merchant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_commission_rules_parent_merchant_id_idx ON public.merchant_store_commission_rules USING btree (parent_merchant_id);


--
-- Name: merchant_store_commission_rules_service_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_commission_rules_service_type_idx ON public.merchant_store_commission_rules USING btree (service_type);


--
-- Name: merchant_store_commission_rules_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_commission_rules_store_id_idx ON public.merchant_store_commission_rules USING btree (store_id);


--
-- Name: merchant_store_payouts_bank_account_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_payouts_bank_account_id_idx ON public.merchant_store_payouts USING btree (bank_account_id) WHERE (bank_account_id IS NOT NULL);


--
-- Name: merchant_store_payouts_parent_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_payouts_parent_id_idx ON public.merchant_store_payouts USING btree (parent_id);


--
-- Name: merchant_store_payouts_parent_merchant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_payouts_parent_merchant_id_idx ON public.merchant_store_payouts USING btree (parent_merchant_id);


--
-- Name: merchant_store_payouts_payout_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_store_payouts_payout_id_idx ON public.merchant_store_payouts USING btree (payout_id);


--
-- Name: merchant_store_payouts_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_payouts_pending_idx ON public.merchant_store_payouts USING btree (status, requested_at) WHERE (status = 'PENDING'::public.payout_status);


--
-- Name: merchant_store_payouts_period_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_payouts_period_idx ON public.merchant_store_payouts USING btree (period_start_date, period_end_date);


--
-- Name: merchant_store_payouts_requested_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_payouts_requested_at_idx ON public.merchant_store_payouts USING btree (requested_at);


--
-- Name: merchant_store_payouts_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_payouts_status_idx ON public.merchant_store_payouts USING btree (status);


--
-- Name: merchant_store_payouts_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_payouts_store_id_idx ON public.merchant_store_payouts USING btree (store_id);


--
-- Name: merchant_store_ratings_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_ratings_created_at_idx ON public.merchant_store_ratings USING btree (created_at);


--
-- Name: merchant_store_ratings_customer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_ratings_customer_id_idx ON public.merchant_store_ratings USING btree (customer_id);


--
-- Name: merchant_store_ratings_merchant_response_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_ratings_merchant_response_idx ON public.merchant_store_ratings USING btree (merchant_responded_at) WHERE (merchant_responded_at IS NOT NULL);


--
-- Name: merchant_store_ratings_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_ratings_order_id_idx ON public.merchant_store_ratings USING btree (order_id);


--
-- Name: merchant_store_ratings_rating_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_ratings_rating_idx ON public.merchant_store_ratings USING btree (rating);


--
-- Name: merchant_store_ratings_store_id_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_ratings_store_id_created_idx ON public.merchant_store_ratings USING btree (store_id, created_at DESC);


--
-- Name: merchant_store_ratings_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_ratings_store_id_idx ON public.merchant_store_ratings USING btree (store_id);


--
-- Name: merchant_store_registration_progress_parent_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_registration_progress_parent_id_idx ON public.merchant_store_registration_progress USING btree (parent_id);


--
-- Name: merchant_store_registration_progress_parent_single_active_draft; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_store_registration_progress_parent_single_active_draft ON public.merchant_store_registration_progress USING btree (parent_id) WHERE ((store_id IS NULL) AND (registration_status = ANY (ARRAY['IN_PROGRESS'::text, 'DRAFT'::text])));


--
-- Name: merchant_store_registration_progress_parent_status_step_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_registration_progress_parent_status_step_idx ON public.merchant_store_registration_progress USING btree (parent_id, registration_status, current_step);


--
-- Name: merchant_store_registration_progress_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_registration_progress_status_idx ON public.merchant_store_registration_progress USING btree (registration_status);


--
-- Name: merchant_store_registration_progress_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_registration_progress_store_id_idx ON public.merchant_store_registration_progress USING btree (store_id);


--
-- Name: merchant_store_registration_progress_store_id_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_registration_progress_store_id_status_idx ON public.merchant_store_registration_progress USING btree (store_id, registration_status);


--
-- Name: merchant_store_self_delivery_riders_is_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_self_delivery_riders_is_active_idx ON public.merchant_store_self_delivery_riders USING btree (store_id, is_active) WHERE (is_active = true);


--
-- Name: merchant_store_self_delivery_riders_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_self_delivery_riders_store_id_idx ON public.merchant_store_self_delivery_riders USING btree (store_id);


--
-- Name: merchant_store_status_history_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_status_history_created_at_idx ON public.merchant_store_status_history USING btree (created_at);


--
-- Name: merchant_store_status_history_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_status_history_store_id_idx ON public.merchant_store_status_history USING btree (store_id);


--
-- Name: merchant_store_status_history_to_approval_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_status_history_to_approval_status_idx ON public.merchant_store_status_history USING btree (to_approval_status);


--
-- Name: merchant_store_status_history_to_operational_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_status_history_to_operational_status_idx ON public.merchant_store_status_history USING btree (to_operational_status);


--
-- Name: merchant_store_status_history_to_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_store_status_history_to_status_idx ON public.merchant_store_status_history USING btree (to_status);


--
-- Name: merchant_stores_approval_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_approval_status_idx ON public.merchant_stores USING btree (approval_status);


--
-- Name: merchant_stores_area_manager_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_area_manager_id_idx ON public.merchant_stores USING btree (area_manager_id) WHERE (area_manager_id IS NOT NULL);


--
-- Name: merchant_stores_city_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_city_idx ON public.merchant_stores USING btree (city);


--
-- Name: merchant_stores_has_customer_visible_menu_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_has_customer_visible_menu_idx ON public.merchant_stores USING btree (has_customer_visible_menu) WHERE (has_customer_visible_menu = true);


--
-- Name: merchant_stores_is_accepting_orders_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_is_accepting_orders_idx ON public.merchant_stores USING btree (is_accepting_orders) WHERE (is_accepting_orders = true);


--
-- Name: merchant_stores_is_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_is_active_idx ON public.merchant_stores USING btree (is_active) WHERE (is_active = true);


--
-- Name: merchant_stores_live_schedule_phase_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_live_schedule_phase_idx ON public.merchant_stores USING btree (live_schedule_phase) WHERE (live_schedule_phase IS NOT NULL);


--
-- Name: merchant_stores_live_status_updated_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_live_status_updated_at_idx ON public.merchant_stores USING btree (live_status_updated_at) WHERE (live_status_updated_at IS NOT NULL);


--
-- Name: merchant_stores_location_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_location_idx ON public.merchant_stores USING btree (latitude, longitude) WHERE ((latitude IS NOT NULL) AND (longitude IS NOT NULL));


--
-- Name: merchant_stores_parent_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_parent_id_idx ON public.merchant_stores USING btree (parent_id);


--
-- Name: merchant_stores_parent_merchant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_parent_merchant_id_idx ON public.merchant_stores USING btree (parent_merchant_id);


--
-- Name: merchant_stores_parent_status_onboarding_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_parent_status_onboarding_idx ON public.merchant_stores USING btree (parent_id, approval_status, onboarding_completed, current_onboarding_step);


--
-- Name: merchant_stores_postal_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_postal_code_idx ON public.merchant_stores USING btree (postal_code);


--
-- Name: merchant_stores_public_slug_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_public_slug_lookup_idx ON public.merchant_stores USING btree (public_slug) WHERE ((public_slug IS NOT NULL) AND (deleted_at IS NULL));


--
-- Name: merchant_stores_public_slug_unique_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_stores_public_slug_unique_idx ON public.merchant_stores USING btree (public_slug) WHERE (public_slug IS NOT NULL);


--
-- Name: merchant_stores_review_queue_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_review_queue_idx ON public.merchant_stores USING btree (approval_status, created_at) WHERE (approval_status = ANY (ARRAY['DRAFT'::public.store_approval_status, 'SUBMITTED'::public.store_approval_status, 'REJECTED'::public.store_approval_status]));


--
-- Name: merchant_stores_status_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_status_active_idx ON public.merchant_stores USING btree (status, is_active) WHERE ((status = 'ACTIVE'::public.store_status) AND (is_active = true));


--
-- Name: merchant_stores_status_approval_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_status_approval_idx ON public.merchant_stores USING btree (status, approval_status) WHERE ((status = 'ACTIVE'::public.store_status) AND (approval_status = 'APPROVED'::public.store_approval_status));


--
-- Name: merchant_stores_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_store_id_idx ON public.merchant_stores USING btree (store_id);


--
-- Name: merchant_stores_store_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_stores_store_type_idx ON public.merchant_stores USING btree (store_type) WHERE (store_type IS NOT NULL);


--
-- Name: merchant_subscriptions_auto_renew_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_subscriptions_auto_renew_idx ON public.merchant_subscriptions USING btree (auto_renew) WHERE ((auto_renew = true) AND (is_active = true));


--
-- Name: merchant_subscriptions_is_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_subscriptions_is_active_idx ON public.merchant_subscriptions USING btree (is_active);


--
-- Name: merchant_subscriptions_merchant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_subscriptions_merchant_id_idx ON public.merchant_subscriptions USING btree (merchant_id);


--
-- Name: merchant_subscriptions_next_auto_pay_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_subscriptions_next_auto_pay_date_idx ON public.merchant_subscriptions USING btree (next_auto_pay_date) WHERE ((auto_renew = true) AND (is_active = true));


--
-- Name: merchant_subscriptions_next_billing_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_subscriptions_next_billing_date_idx ON public.merchant_subscriptions USING btree (next_billing_date) WHERE ((auto_renew = true) AND (is_active = true) AND (subscription_status = 'ACTIVE'::public.subscription_status_type));


--
-- Name: merchant_subscriptions_plan_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_subscriptions_plan_id_idx ON public.merchant_subscriptions USING btree (plan_id);


--
-- Name: merchant_subscriptions_razorpay_subscription_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_subscriptions_razorpay_subscription_id_idx ON public.merchant_subscriptions USING btree (razorpay_subscription_id) WHERE (razorpay_subscription_id IS NOT NULL);


--
-- Name: merchant_subscriptions_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_subscriptions_status_idx ON public.merchant_subscriptions USING btree (subscription_status);


--
-- Name: merchant_subscriptions_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_subscriptions_store_id_idx ON public.merchant_subscriptions USING btree (store_id);


--
-- Name: merchant_users_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_users_email_idx ON public.merchant_users USING btree (email);


--
-- Name: merchant_users_is_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_users_is_active_idx ON public.merchant_users USING btree (is_active) WHERE (is_active = true);


--
-- Name: merchant_users_mobile_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_users_mobile_idx ON public.merchant_users USING btree (mobile);


--
-- Name: merchant_users_parent_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_users_parent_id_idx ON public.merchant_users USING btree (parent_id);


--
-- Name: merchant_users_parent_merchant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_users_parent_merchant_id_idx ON public.merchant_users USING btree (parent_merchant_id);


--
-- Name: merchant_users_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_users_user_id_idx ON public.merchant_users USING btree (user_id);


--
-- Name: merchant_wallet_frozen_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_wallet_frozen_idx ON public.merchant_wallet USING btree (id) WHERE (status = 'FROZEN'::public.wallet_status_type);


--
-- Name: merchant_wallet_ledger_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_wallet_ledger_created_at_idx ON public.merchant_wallet_ledger USING btree (created_at);


--
-- Name: merchant_wallet_ledger_idempotency_key_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_wallet_ledger_idempotency_key_idx ON public.merchant_wallet_ledger USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: merchant_wallet_ledger_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_wallet_ledger_order_id_idx ON public.merchant_wallet_ledger USING btree (order_id) WHERE (order_id IS NOT NULL);


--
-- Name: merchant_wallet_ledger_reference_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_wallet_ledger_reference_idx ON public.merchant_wallet_ledger USING btree (reference_type, reference_id) WHERE (reference_id IS NOT NULL);


--
-- Name: merchant_wallet_ledger_wallet_category_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_wallet_ledger_wallet_category_created_idx ON public.merchant_wallet_ledger USING btree (wallet_id, category, created_at DESC);


--
-- Name: merchant_wallet_ledger_wallet_id_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_wallet_ledger_wallet_id_created_idx ON public.merchant_wallet_ledger USING btree (wallet_id, created_at DESC);


--
-- Name: merchant_wallet_merchant_parent_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_wallet_merchant_parent_id_idx ON public.merchant_wallet USING btree (merchant_parent_id) WHERE (merchant_parent_id IS NOT NULL);


--
-- Name: merchant_wallet_merchant_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_wallet_merchant_store_id_idx ON public.merchant_wallet USING btree (merchant_store_id);


--
-- Name: merchant_wallet_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_wallet_status_idx ON public.merchant_wallet USING btree (status);


--
-- Name: merchant_wallet_transactions_idempotency_key_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX merchant_wallet_transactions_idempotency_key_idx ON public.merchant_wallet_transactions USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: merchant_wallet_transactions_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_wallet_transactions_order_id_idx ON public.merchant_wallet_transactions USING btree (order_id) WHERE (order_id IS NOT NULL);


--
-- Name: merchant_wallet_transactions_reference_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_wallet_transactions_reference_idx ON public.merchant_wallet_transactions USING btree (reference_type, reference_id) WHERE (reference_id IS NOT NULL);


--
-- Name: merchant_wallet_transactions_wallet_id_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX merchant_wallet_transactions_wallet_id_created_idx ON public.merchant_wallet_transactions USING btree (wallet_id, created_at DESC);


--
-- Name: offer_order_applications_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX offer_order_applications_created_at_idx ON public.offer_order_applications USING btree (created_at DESC);


--
-- Name: offer_order_applications_merchant_offer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX offer_order_applications_merchant_offer_id_idx ON public.offer_order_applications USING btree (merchant_offer_id) WHERE (merchant_offer_id IS NOT NULL);


--
-- Name: offer_order_applications_offer_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX offer_order_applications_offer_source_idx ON public.offer_order_applications USING btree (offer_source);


--
-- Name: offer_order_applications_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX offer_order_applications_order_id_idx ON public.offer_order_applications USING btree (order_id);


--
-- Name: offer_order_applications_platform_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX offer_order_applications_platform_created_idx ON public.offer_order_applications USING btree (platform_offer_id, created_at DESC) WHERE ((offer_source = 'PLATFORM'::text) AND (platform_offer_id IS NOT NULL));


--
-- Name: offer_order_applications_platform_offer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX offer_order_applications_platform_offer_id_idx ON public.offer_order_applications USING btree (platform_offer_id) WHERE (platform_offer_id IS NOT NULL);


--
-- Name: one_active_subscription_per_store; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX one_active_subscription_per_store ON public.merchant_subscriptions USING btree (merchant_id, COALESCE(store_id, ('-1'::integer)::bigint)) WHERE (subscription_status = 'ACTIVE'::public.subscription_status_type);


--
-- Name: order_cancellation_reason_catalog_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_cancellation_reason_catalog_active_idx ON public.order_cancellation_reason_catalog USING btree (is_active) WHERE (is_active = true);


--
-- Name: order_cancellation_reason_catalog_app_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_cancellation_reason_catalog_app_active_idx ON public.order_cancellation_reason_catalog USING btree (channel, attribute, service_type) WHERE ((channel = 'app'::text) AND (is_active = true));


--
-- Name: order_cancellation_reason_catalog_attribute_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_cancellation_reason_catalog_attribute_idx ON public.order_cancellation_reason_catalog USING btree (attribute);


--
-- Name: order_cancellation_reason_catalog_channel_attr_label_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX order_cancellation_reason_catalog_channel_attr_label_uq ON public.order_cancellation_reason_catalog USING btree (channel, attribute, label);


--
-- Name: order_cancellation_reason_catalog_channel_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_cancellation_reason_catalog_channel_idx ON public.order_cancellation_reason_catalog USING btree (channel);


--
-- Name: order_cancellation_reasons_cancelled_by_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_cancellation_reasons_cancelled_by_id_idx ON public.order_cancellation_reasons USING btree (cancelled_by_id) WHERE (cancelled_by_id IS NOT NULL);


--
-- Name: order_cancellation_reasons_cancelled_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_cancellation_reasons_cancelled_by_idx ON public.order_cancellation_reasons USING btree (cancelled_by);


--
-- Name: order_cancellation_reasons_cancelled_by_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_cancellation_reasons_cancelled_by_type_idx ON public.order_cancellation_reasons USING btree (cancelled_by_type) WHERE (cancelled_by_type IS NOT NULL);


--
-- Name: order_cancellation_reasons_catalog_reason_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_cancellation_reasons_catalog_reason_id_idx ON public.order_cancellation_reasons USING btree (catalog_reason_id) WHERE (catalog_reason_id IS NOT NULL);


--
-- Name: order_cancellation_reasons_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_cancellation_reasons_created_at_idx ON public.order_cancellation_reasons USING btree (created_at);


--
-- Name: order_cancellation_reasons_created_at_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_cancellation_reasons_created_at_order_id_idx ON public.order_cancellation_reasons USING btree (order_id, created_at DESC);


--
-- Name: order_cancellation_reasons_order_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_cancellation_reasons_order_created_idx ON public.order_cancellation_reasons USING btree (order_id, created_at DESC);


--
-- Name: order_cancellation_reasons_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_cancellation_reasons_order_id_idx ON public.order_cancellation_reasons USING btree (order_id);


--
-- Name: order_cancellation_reasons_reason_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_cancellation_reasons_reason_code_idx ON public.order_cancellation_reasons USING btree (reason_code);


--
-- Name: order_cancellation_reasons_refund_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_cancellation_reasons_refund_status_idx ON public.order_cancellation_reasons USING btree (refund_status);


--
-- Name: order_eta_snapshots_order_id_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_eta_snapshots_order_id_created_idx ON public.order_eta_snapshots USING btree (order_id, created_at DESC);


--
-- Name: order_events_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_events_created_at_idx ON public.order_events USING btree (created_at);


--
-- Name: order_events_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_events_event_idx ON public.order_events USING btree (event);


--
-- Name: order_events_event_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_events_event_type_idx ON public.order_events USING btree (event_type);


--
-- Name: order_events_order_created_asc_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_events_order_created_asc_idx ON public.order_events USING btree (order_id, created_at);


--
-- Name: order_events_order_created_desc_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_events_order_created_desc_idx ON public.order_events USING btree (order_id, created_at DESC);


--
-- Name: order_events_order_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_events_order_event_idx ON public.order_events USING btree (order_id, event);


--
-- Name: order_events_order_id_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_events_order_id_created_idx ON public.order_events USING btree (order_id, created_at DESC);


--
-- Name: order_events_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_events_order_id_idx ON public.order_events USING btree (order_id);


--
-- Name: order_events_provider_event_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_events_provider_event_id_idx ON public.order_events USING btree (provider_event_id) WHERE (provider_event_id IS NOT NULL);


--
-- Name: order_events_synced_to_provider_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_events_synced_to_provider_idx ON public.order_events USING btree (synced_to_provider);


--
-- Name: order_food_items_item_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_food_items_item_name_idx ON public.order_food_items USING btree (item_name);


--
-- Name: order_food_items_order_id_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_food_items_order_id_created_idx ON public.order_food_items USING btree (order_id, created_at);


--
-- Name: order_food_items_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_food_items_order_id_idx ON public.order_food_items USING btree (order_id);


--
-- Name: order_food_otps_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_food_otps_order_id_idx ON public.order_food_otps USING btree (order_id);


--
-- Name: order_food_otps_order_id_otp_type_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX order_food_otps_order_id_otp_type_key ON public.order_food_otps USING btree (order_id, otp_type);


--
-- Name: order_item_addons_addon_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_item_addons_addon_id_idx ON public.order_item_addons USING btree (addon_id) WHERE (addon_id IS NOT NULL);


--
-- Name: order_item_addons_addon_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_item_addons_addon_type_idx ON public.order_item_addons USING btree (addon_type) WHERE (addon_type IS NOT NULL);


--
-- Name: order_item_addons_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_item_addons_created_at_idx ON public.order_item_addons USING btree (created_at);


--
-- Name: order_item_addons_order_item_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_item_addons_order_item_id_idx ON public.order_item_addons USING btree (order_item_id);


--
-- Name: order_items_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_items_created_at_idx ON public.order_items USING btree (created_at);


--
-- Name: order_items_food_items_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_items_food_items_idx ON public.order_items USING btree (order_id, is_veg) WHERE (item_type = 'food_item'::text);


--
-- Name: order_items_high_value_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_items_high_value_idx ON public.order_items USING btree (order_id, final_item_price DESC) WHERE (final_item_price > (1000)::numeric);


--
-- Name: order_items_is_veg_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_items_is_veg_idx ON public.order_items USING btree (is_veg) WHERE (is_veg IS NOT NULL);


--
-- Name: order_items_item_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_items_item_category_idx ON public.order_items USING btree (item_category) WHERE (item_category IS NOT NULL);


--
-- Name: order_items_item_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_items_item_id_idx ON public.order_items USING btree (item_id) WHERE (item_id IS NOT NULL);


--
-- Name: order_items_item_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_items_item_type_idx ON public.order_items USING btree (item_type);


--
-- Name: order_items_merchant_menu_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_items_merchant_menu_id_idx ON public.order_items USING btree (merchant_menu_id) WHERE (merchant_menu_id IS NOT NULL);


--
-- Name: order_items_merchant_menu_item_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_items_merchant_menu_item_id_idx ON public.order_items USING btree (merchant_menu_item_id);


--
-- Name: order_items_order_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_items_order_created_idx ON public.order_items USING btree (order_id, created_at);


--
-- Name: order_items_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_items_order_id_idx ON public.order_items USING btree (order_id);


--
-- Name: order_items_order_type_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_items_order_type_category_idx ON public.order_items USING btree (order_id, item_type, item_category) WHERE (item_type IS NOT NULL);


--
-- Name: order_items_order_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_items_order_type_idx ON public.order_items USING btree (order_id, item_type);


--
-- Name: order_payments_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_created_at_idx ON public.order_payments USING btree (created_at);


--
-- Name: order_payments_failed_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_failed_idx ON public.order_payments USING btree (order_id, created_at DESC) WHERE (payment_status = 'failed'::public.payment_status_type);


--
-- Name: order_payments_gateway_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_gateway_idx ON public.order_payments USING btree (pg_name, payment_status, created_at DESC) WHERE (pg_name IS NOT NULL);


--
-- Name: order_payments_is_refunded_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_is_refunded_idx ON public.order_payments USING btree (is_refunded) WHERE (is_refunded = true);


--
-- Name: order_payments_mp_transaction_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_mp_transaction_id_idx ON public.order_payments USING btree (mp_transaction_id) WHERE (mp_transaction_id IS NOT NULL);


--
-- Name: order_payments_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_order_id_idx ON public.order_payments USING btree (order_id);


--
-- Name: order_payments_order_status_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_order_status_created_idx ON public.order_payments USING btree (order_id, payment_status, created_at DESC);


--
-- Name: order_payments_order_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_order_status_idx ON public.order_payments USING btree (order_id, payment_status);


--
-- Name: order_payments_payment_mode_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_payment_mode_idx ON public.order_payments USING btree (payment_mode);


--
-- Name: order_payments_payment_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_payment_status_idx ON public.order_payments USING btree (payment_status);


--
-- Name: order_payments_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_pending_idx ON public.order_payments USING btree (payment_status, created_at) WHERE (payment_status = ANY (ARRAY['pending'::public.payment_status_type, 'processing'::public.payment_status_type]));


--
-- Name: order_payments_pg_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_pg_name_idx ON public.order_payments USING btree (pg_name) WHERE (pg_name IS NOT NULL);


--
-- Name: order_payments_pg_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_pg_order_id_idx ON public.order_payments USING btree (pg_order_id) WHERE (pg_order_id IS NOT NULL);


--
-- Name: order_payments_pg_payment_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_pg_payment_id_idx ON public.order_payments USING btree (pg_payment_id) WHERE (pg_payment_id IS NOT NULL);


--
-- Name: order_payments_pg_transaction_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_pg_transaction_id_idx ON public.order_payments USING btree (pg_transaction_id) WHERE (pg_transaction_id IS NOT NULL);


--
-- Name: order_payments_refunded_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_refunded_idx ON public.order_payments USING btree (order_id, created_at DESC) WHERE (is_refunded = true);


--
-- Name: order_payments_transaction_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_payments_transaction_id_idx ON public.order_payments USING btree (transaction_id) WHERE (transaction_id IS NOT NULL);


--
-- Name: order_pickup_tokens_order_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX order_pickup_tokens_order_uq ON public.order_pickup_tokens USING btree (order_id);


--
-- Name: order_pickup_tokens_rider_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_pickup_tokens_rider_idx ON public.order_pickup_tokens USING btree (assigned_rider_id) WHERE (assigned_rider_id IS NOT NULL);


--
-- Name: order_pickup_tokens_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_pickup_tokens_status_idx ON public.order_pickup_tokens USING btree (status);


--
-- Name: order_pickup_tokens_store_kot_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX order_pickup_tokens_store_kot_uq ON public.order_pickup_tokens USING btree (store_id, kot_number) WHERE ((kot_number IS NOT NULL) AND (store_id IS NOT NULL));


--
-- Name: order_pickup_tokens_token_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX order_pickup_tokens_token_uq ON public.order_pickup_tokens USING btree (token);


--
-- Name: order_remarks_actor_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_remarks_actor_id_idx ON public.order_remarks USING btree (actor_id) WHERE (actor_id IS NOT NULL);


--
-- Name: order_remarks_actor_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_remarks_actor_type_idx ON public.order_remarks USING btree (actor_type);


--
-- Name: order_remarks_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_remarks_created_at_idx ON public.order_remarks USING btree (created_at);


--
-- Name: order_remarks_is_internal_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_remarks_is_internal_idx ON public.order_remarks USING btree (is_internal) WHERE (is_internal = true);


--
-- Name: order_remarks_order_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_remarks_order_created_idx ON public.order_remarks USING btree (order_id, created_at DESC);


--
-- Name: order_remarks_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_remarks_order_id_idx ON public.order_remarks USING btree (order_id);


--
-- Name: order_remarks_remark_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_remarks_remark_category_idx ON public.order_remarks USING btree (remark_category);


--
-- Name: order_rider_assignments_active_assignment_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_active_assignment_idx ON public.order_rider_assignments USING btree (order_id, assignment_status) WHERE (assignment_status = ANY (ARRAY['pending'::public.rider_assignment_status, 'assigned'::public.rider_assignment_status, 'accepted'::public.rider_assignment_status]));


--
-- Name: order_rider_assignments_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_active_idx ON public.order_rider_assignments USING btree (order_core_id) WHERE (is_active = true);


--
-- Name: order_rider_assignments_active_unique_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX order_rider_assignments_active_unique_idx ON public.order_rider_assignments USING btree (order_id, rider_id, assignment_status) WHERE (assignment_status = ANY (ARRAY['pending'::public.rider_assignment_status, 'assigned'::public.rider_assignment_status, 'accepted'::public.rider_assignment_status]));


--
-- Name: order_rider_assignments_assignment_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_assignment_status_idx ON public.order_rider_assignments USING btree (assignment_status);


--
-- Name: order_rider_assignments_completed_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_completed_idx ON public.order_rider_assignments USING btree (rider_id, delivered_at DESC) WHERE ((assignment_status = 'completed'::public.rider_assignment_status) AND (delivered_at IS NOT NULL));


--
-- Name: order_rider_assignments_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_created_at_idx ON public.order_rider_assignments USING btree (created_at);


--
-- Name: order_rider_assignments_customer_uniform_feedback_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_customer_uniform_feedback_idx ON public.order_rider_assignments USING btree (order_core_id, customer_uniform_reported_at DESC NULLS LAST) WHERE (customer_rider_in_uniform IS NOT NULL);


--
-- Name: order_rider_assignments_delivery_provider_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_delivery_provider_idx ON public.order_rider_assignments USING btree (delivery_provider) WHERE (delivery_provider IS NOT NULL);


--
-- Name: order_rider_assignments_one_active_per_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX order_rider_assignments_one_active_per_order_idx ON public.order_rider_assignments USING btree (order_core_id) WHERE ((is_active = true) AND (order_core_id IS NOT NULL));


--
-- Name: order_rider_assignments_order_core_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_order_core_id_idx ON public.order_rider_assignments USING btree (order_core_id, created_at DESC);


--
-- Name: order_rider_assignments_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_order_id_idx ON public.order_rider_assignments USING btree (order_id);


--
-- Name: order_rider_assignments_order_id_text_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_order_id_text_idx ON public.order_rider_assignments USING btree (order_id_text, created_at DESC);


--
-- Name: order_rider_assignments_pickup_ack_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_pickup_ack_idx ON public.order_rider_assignments USING btree (order_core_id, rider_id, pickup_acknowledged) WHERE ((is_active = true) AND (pickup_acknowledged = true));


--
-- Name: order_rider_assignments_provider_assignment_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_provider_assignment_id_idx ON public.order_rider_assignments USING btree (provider_assignment_id) WHERE (provider_assignment_id IS NOT NULL);


--
-- Name: order_rider_assignments_provider_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_provider_idx ON public.order_rider_assignments USING btree (delivery_provider, assignment_status, created_at DESC) WHERE ((delivery_provider IS NOT NULL) AND (delivery_provider <> 'internal'::text));


--
-- Name: order_rider_assignments_provider_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_provider_rider_id_idx ON public.order_rider_assignments USING btree (provider_rider_id) WHERE (provider_rider_id IS NOT NULL);


--
-- Name: order_rider_assignments_rejected_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_rejected_idx ON public.order_rider_assignments USING btree (rider_id, rejected_at DESC) WHERE ((assignment_status = 'rejected'::public.rider_assignment_status) AND (rejected_at IS NOT NULL));


--
-- Name: order_rider_assignments_rider_accepted_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_rider_accepted_idx ON public.order_rider_assignments USING btree (rider_id, accepted_at) WHERE (accepted_at IS NOT NULL);


--
-- Name: order_rider_assignments_rider_history_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_rider_history_idx ON public.order_rider_assignments USING btree (rider_id, updated_at DESC, id DESC) WHERE (assignment_status = ANY (ARRAY['cancelled'::public.rider_assignment_status, 'unassigned'::public.rider_assignment_status, 'rejected'::public.rider_assignment_status, 'completed'::public.rider_assignment_status]));


--
-- Name: order_rider_assignments_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_rider_id_idx ON public.order_rider_assignments USING btree (rider_id);


--
-- Name: order_rider_assignments_rider_merchant_feedback_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_rider_merchant_feedback_idx ON public.order_rider_assignments USING btree (order_core_id, rider_merchant_feedback_at DESC NULLS LAST) WHERE ((rider_merchant_feedback_at IS NOT NULL) OR (rider_merchant_feedback_skipped = true));


--
-- Name: order_rider_assignments_rider_order_core_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_rider_order_core_idx ON public.order_rider_assignments USING btree (rider_id, order_core_id, updated_at DESC);


--
-- Name: order_rider_assignments_rider_status_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_rider_status_created_idx ON public.order_rider_assignments USING btree (rider_id, assignment_status, created_at DESC) WHERE (rider_id IS NOT NULL);


--
-- Name: order_rider_assignments_synced_to_provider_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_synced_to_provider_idx ON public.order_rider_assignments USING btree (synced_to_provider);


--
-- Name: order_rider_assignments_uniform_feedback_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_uniform_feedback_idx ON public.order_rider_assignments USING btree (order_core_id, merchant_uniform_reported_at DESC NULLS LAST) WHERE (merchant_rider_in_uniform IS NOT NULL);


--
-- Name: order_rider_assignments_vehicle_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_rider_assignments_vehicle_id_idx ON public.order_rider_assignments USING btree (vehicle_id);


--
-- Name: order_status_history_changed_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_status_history_changed_by_idx ON public.order_status_history USING btree (changed_by);


--
-- Name: order_status_history_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_status_history_created_at_idx ON public.order_status_history USING btree (created_at);


--
-- Name: order_status_history_from_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_status_history_from_status_idx ON public.order_status_history USING btree (from_status) WHERE (from_status IS NOT NULL);


--
-- Name: order_status_history_order_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_status_history_order_created_idx ON public.order_status_history USING btree (order_id, created_at DESC);


--
-- Name: order_status_history_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_status_history_order_id_idx ON public.order_status_history USING btree (order_id);


--
-- Name: order_status_history_synced_to_provider_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_status_history_synced_to_provider_idx ON public.order_status_history USING btree (synced_to_provider);


--
-- Name: order_status_history_to_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_status_history_to_status_idx ON public.order_status_history USING btree (to_status);


--
-- Name: order_timelines_occurred_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_timelines_occurred_at_idx ON public.order_timelines USING btree (occurred_at);


--
-- Name: order_timelines_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_timelines_order_id_idx ON public.order_timelines USING btree (order_id);


--
-- Name: order_timelines_order_occurred_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_timelines_order_occurred_idx ON public.order_timelines USING btree (order_id, occurred_at);


--
-- Name: orders_cod_amount_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_cod_amount_idx ON public.orders USING btree (cod_amount) WHERE (cod_amount IS NOT NULL);


--
-- Name: orders_core_active_rider_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_active_rider_idx ON public.orders_core USING btree (rider_id, order_type, created_at DESC) WHERE (status <> ALL (ARRAY['delivered'::public.order_status_type, 'cancelled'::public.order_status_type, 'failed'::public.order_status_type]));


--
-- Name: orders_core_cancelled_by_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_cancelled_by_type_idx ON public.orders_core USING btree (cancelled_by_type) WHERE (cancelled_by_type IS NOT NULL);


--
-- Name: orders_core_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_created_at_idx ON public.orders_core USING btree (created_at);


--
-- Name: orders_core_customer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_customer_id_idx ON public.orders_core USING btree (customer_id) WHERE (customer_id IS NOT NULL);


--
-- Name: orders_core_delivery_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_delivery_type_idx ON public.orders_core USING btree (delivery_type, placed_at);


--
-- Name: orders_core_dispatch_manual_hold_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_dispatch_manual_hold_idx ON public.orders_core USING btree (dispatch_manual_hold) WHERE ((dispatch_manual_hold = true) AND (rider_id IS NULL));


--
-- Name: orders_core_distance_mismatch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_distance_mismatch_idx ON public.orders_core USING btree (distance_mismatch_flagged) WHERE (distance_mismatch_flagged = true);


--
-- Name: orders_core_eta_breached_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_eta_breached_at_idx ON public.orders_core USING btree (eta_breached_at) WHERE (eta_breached_at IS NOT NULL);


--
-- Name: orders_core_formatted_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_formatted_order_id_idx ON public.orders_core USING btree (formatted_order_id) WHERE (formatted_order_id IS NOT NULL);


--
-- Name: orders_core_item_addons_order_item_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_item_addons_order_item_id_idx ON public.orders_core_item_addons USING btree (order_item_id);


--
-- Name: orders_core_items_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_items_idx ON public.orders_core USING gin (items) WHERE (items IS NOT NULL);


--
-- Name: orders_core_items_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_items_order_id_idx ON public.orders_core_items USING btree (order_id);


--
-- Name: orders_core_order_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_order_source_idx ON public.orders_core USING btree (order_source);


--
-- Name: orders_core_order_type_customer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_order_type_customer_id_idx ON public.orders_core USING btree (order_type, customer_id) WHERE (customer_id IS NOT NULL);


--
-- Name: orders_core_order_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_order_type_idx ON public.orders_core USING btree (order_type);


--
-- Name: orders_core_order_uuid_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_order_uuid_idx ON public.orders_core USING btree (order_uuid);


--
-- Name: orders_core_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_rider_id_idx ON public.orders_core USING btree (rider_id);


--
-- Name: orders_core_rider_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_rider_status_idx ON public.orders_core USING btree (rider_id, status);


--
-- Name: orders_core_rider_type_status_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_rider_type_status_created_idx ON public.orders_core USING btree (rider_id, order_type, status, created_at DESC) WHERE (rider_id IS NOT NULL);


--
-- Name: orders_core_risk_flagged_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_risk_flagged_idx ON public.orders_core USING btree (risk_flagged) WHERE (risk_flagged = true);


--
-- Name: orders_core_routed_to_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_routed_to_email_idx ON public.orders_core USING btree (routed_to_email) WHERE (routed_to_email IS NOT NULL);


--
-- Name: orders_core_routed_to_system_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_routed_to_system_user_id_idx ON public.orders_core USING btree (routed_to_system_user_id) WHERE (routed_to_system_user_id IS NOT NULL);


--
-- Name: orders_core_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_status_idx ON public.orders_core USING btree (status);


--
-- Name: orders_core_tax_invoice_number_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX orders_core_tax_invoice_number_uq ON public.orders_core USING btree (tax_invoice_number) WHERE (tax_invoice_number IS NOT NULL);


--
-- Name: orders_core_type_status_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_core_type_status_created_idx ON public.orders_core USING btree (order_type, status, created_at DESC);


--
-- Name: orders_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_created_at_idx ON public.orders USING btree (created_at);


--
-- Name: orders_estimated_delivery_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_estimated_delivery_time_idx ON public.orders USING btree (estimated_delivery_time) WHERE (estimated_delivery_time IS NOT NULL);


--
-- Name: orders_estimated_pickup_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_estimated_pickup_time_idx ON public.orders USING btree (estimated_pickup_time) WHERE (estimated_pickup_time IS NOT NULL);


--
-- Name: orders_external_ref_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_external_ref_idx ON public.orders USING btree (external_ref) WHERE (external_ref IS NOT NULL);


--
-- Name: orders_food_accepted_by_label_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_accepted_by_label_idx ON public.orders_food USING btree (accepted_by_label) WHERE (accepted_by_label IS NOT NULL);


--
-- Name: orders_food_cancelled_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_cancelled_at_idx ON public.orders_food USING btree (cancelled_at) WHERE (cancelled_at IS NOT NULL);


--
-- Name: orders_food_cancelled_by_label_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_cancelled_by_label_idx ON public.orders_food USING btree (cancelled_by_label) WHERE (cancelled_by_label IS NOT NULL);


--
-- Name: orders_food_core_order_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX orders_food_core_order_id_key ON public.orders_food USING btree (core_order_id) WHERE (core_order_id IS NOT NULL);


--
-- Name: orders_food_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_created_at_idx ON public.orders_food USING btree (created_at DESC);


--
-- Name: orders_food_customer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_customer_id_idx ON public.orders_food USING btree (customer_id) WHERE (customer_id IS NOT NULL);


--
-- Name: orders_food_customer_packaging_feedback_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_customer_packaging_feedback_idx ON public.orders_food USING btree (merchant_store_id, customer_packaging_reported_at DESC NULLS LAST) WHERE (customer_packaging_feedback IS NOT NULL);


--
-- Name: orders_food_formatted_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_formatted_order_id_idx ON public.orders_food USING btree (formatted_order_id) WHERE (formatted_order_id IS NOT NULL);


--
-- Name: orders_food_items_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_items_idx ON public.orders_food USING gin (items) WHERE (items IS NOT NULL);


--
-- Name: orders_food_merchant_self_delivery_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_merchant_self_delivery_rider_id_idx ON public.orders_food USING btree (merchant_self_delivery_rider_id) WHERE (merchant_self_delivery_rider_id IS NOT NULL);


--
-- Name: orders_food_merchant_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_merchant_store_id_idx ON public.orders_food USING btree (merchant_store_id) WHERE (merchant_store_id IS NOT NULL);


--
-- Name: orders_food_merchant_unaccepted_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_merchant_unaccepted_created_idx ON public.orders_food USING btree (merchant_store_id, created_at) WHERE ((upper(COALESCE(order_status, ''::text)) = ANY (ARRAY['CREATED'::text, 'NEW'::text, 'PLACED'::text])) AND (cancelled_at IS NULL));


--
-- Name: orders_food_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_order_id_idx ON public.orders_food USING btree (order_id);


--
-- Name: orders_food_order_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_order_status_idx ON public.orders USING btree (food_order_status) WHERE (food_order_status IS NOT NULL);


--
-- Name: orders_food_pickup_verification_token_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX orders_food_pickup_verification_token_uidx ON public.orders_food USING btree (pickup_verification_token) WHERE (pickup_verification_token IS NOT NULL);


--
-- Name: orders_food_prep_ready_by_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_prep_ready_by_at_idx ON public.orders_food USING btree (merchant_store_id, prep_ready_by_at) WHERE (prep_ready_by_at IS NOT NULL);


--
-- Name: orders_food_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_food_rider_id_idx ON public.orders_food USING btree (rider_id) WHERE (rider_id IS NOT NULL);


--
-- Name: orders_is_cod_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_is_cod_idx ON public.orders USING btree (is_cod) WHERE (is_cod = true);


--
-- Name: orders_order_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_order_type_idx ON public.orders USING btree (order_type);


--
-- Name: orders_order_type_priority_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_order_type_priority_idx ON public.orders USING btree (order_type, priority);


--
-- Name: orders_priority_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_priority_idx ON public.orders USING btree (priority);


--
-- Name: orders_provider_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_provider_order_id_idx ON public.orders USING btree (provider_order_id) WHERE (provider_order_id IS NOT NULL);


--
-- Name: orders_provider_reference_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_provider_reference_idx ON public.orders USING btree (provider_reference) WHERE (provider_reference IS NOT NULL);


--
-- Name: orders_provider_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_provider_status_idx ON public.orders USING btree (provider_status) WHERE (provider_status IS NOT NULL);


--
-- Name: orders_rapido_booking_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_rapido_booking_id_idx ON public.orders USING btree (rapido_booking_id) WHERE (rapido_booking_id IS NOT NULL);


--
-- Name: orders_restaurant_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_restaurant_name_idx ON public.orders USING btree (restaurant_name) WHERE (restaurant_name IS NOT NULL);


--
-- Name: orders_ride_assigned_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_ride_assigned_rider_id_idx ON public.orders_ride USING btree (assigned_rider_id) WHERE (assigned_rider_id IS NOT NULL);


--
-- Name: orders_ride_booked_for_self_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_ride_booked_for_self_idx ON public.orders_ride USING btree (booked_for_self) WHERE (booked_for_self = false);


--
-- Name: orders_ride_cancelled_by_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_ride_cancelled_by_type_idx ON public.orders_ride USING btree (cancelled_by_type, cancelled_at DESC) WHERE (cancelled_by_type IS NOT NULL);


--
-- Name: orders_ride_cash_collected_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_ride_cash_collected_idx ON public.orders_ride USING btree (cash_collected_at DESC) WHERE (cash_collected_at IS NOT NULL);


--
-- Name: orders_ride_dispatch_priority_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_ride_dispatch_priority_idx ON public.orders_ride USING btree (higher_dispatch_priority DESC, customer_tip_amount DESC) WHERE (cancelled_at IS NULL);


--
-- Name: orders_ride_far_pickup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_ride_far_pickup_idx ON public.orders_ride USING btree (far_pickup_prompt_shown, far_pickup_acknowledged) WHERE (far_pickup_prompt_shown = true);


--
-- Name: orders_ride_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_ride_order_id_idx ON public.orders_ride USING btree (order_id);


--
-- Name: orders_ride_scheduled_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_ride_scheduled_idx ON public.orders_ride USING btree (scheduled_ride, scheduled_pickup_time) WHERE (scheduled_ride = true);


--
-- Name: orders_ride_search_expires_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_ride_search_expires_idx ON public.orders_ride USING btree (search_expires_at) WHERE ((search_expires_at IS NOT NULL) AND (cancelled_at IS NULL));


--
-- Name: orders_ride_settlement_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_ride_settlement_idx ON public.orders_ride USING btree (settlement_id) WHERE (settlement_id IS NOT NULL);


--
-- Name: orders_ride_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_ride_type_idx ON public.orders USING btree (ride_type) WHERE (ride_type IS NOT NULL);


--
-- Name: orders_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_rider_id_idx ON public.orders USING btree (rider_id);


--
-- Name: orders_rider_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_rider_status_idx ON public.orders USING btree (rider_id, status);


--
-- Name: orders_scheduled_pickup_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_scheduled_pickup_time_idx ON public.orders USING btree (scheduled_pickup_time) WHERE (scheduled_pickup_time IS NOT NULL);


--
-- Name: orders_scheduled_ride_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_scheduled_ride_idx ON public.orders USING btree (scheduled_ride) WHERE (scheduled_ride = true);


--
-- Name: orders_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_source_idx ON public.orders USING btree (source);


--
-- Name: orders_source_provider_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_source_provider_order_id_idx ON public.orders USING btree (source, provider_order_id) WHERE (provider_order_id IS NOT NULL);


--
-- Name: orders_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_status_idx ON public.orders USING btree (status);


--
-- Name: orders_swiggy_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_swiggy_order_id_idx ON public.orders USING btree (swiggy_order_id) WHERE (swiggy_order_id IS NOT NULL);


--
-- Name: orders_sync_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_sync_status_idx ON public.orders USING btree (sync_status) WHERE (sync_status IS NOT NULL);


--
-- Name: orders_synced_with_provider_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_synced_with_provider_idx ON public.orders USING btree (synced_with_provider);


--
-- Name: orders_vehicle_type_required_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_vehicle_type_required_idx ON public.orders USING btree (vehicle_type_required) WHERE (vehicle_type_required IS NOT NULL);


--
-- Name: orders_zomato_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_zomato_order_id_idx ON public.orders USING btree (zomato_order_id) WHERE (zomato_order_id IS NOT NULL);


--
-- Name: pending_orders_customer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pending_orders_customer_id_idx ON public.pending_orders USING btree (customer_id);


--
-- Name: pending_orders_customer_idem_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX pending_orders_customer_idem_uidx ON public.pending_orders USING btree (customer_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: pending_orders_expires_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pending_orders_expires_at_idx ON public.pending_orders USING btree (expires_at);


--
-- Name: pending_orders_finalized_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pending_orders_finalized_order_id_idx ON public.pending_orders USING btree (finalized_order_id) WHERE (finalized_order_id IS NOT NULL);


--
-- Name: pending_orders_payment_confirm_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pending_orders_payment_confirm_by_idx ON public.pending_orders USING btree (payment_confirm_by) WHERE (finalized_order_id IS NULL);


--
-- Name: pending_orders_payment_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pending_orders_payment_state_idx ON public.pending_orders USING btree (payment_state, created_at DESC);


--
-- Name: pending_orders_pending_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pending_orders_pending_id_idx ON public.pending_orders USING btree (pending_id);


--
-- Name: pending_orders_razorpay_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pending_orders_razorpay_order_id_idx ON public.pending_orders USING btree (razorpay_order_id) WHERE (razorpay_order_id IS NOT NULL);


--
-- Name: pending_orders_razorpay_payment_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pending_orders_razorpay_payment_id_idx ON public.pending_orders USING btree (razorpay_payment_id);


--
-- Name: platform_offer_usages_benefit_family_customer_active_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX platform_offer_usages_benefit_family_customer_active_uidx ON public.platform_offer_usages USING btree (customer_id, benefit_family) WHERE ((status = ANY (ARRAY['reserved'::text, 'consumed'::text])) AND (benefit_family IS NOT NULL));


--
-- Name: platform_offer_usages_benefit_family_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX platform_offer_usages_benefit_family_idx ON public.platform_offer_usages USING btree (benefit_family) WHERE (benefit_family IS NOT NULL);


--
-- Name: platform_offer_usages_customer_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX platform_offer_usages_customer_status_idx ON public.platform_offer_usages USING btree (customer_id, status);


--
-- Name: platform_offer_usages_offer_applied_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX platform_offer_usages_offer_applied_idx ON public.platform_offer_usages USING btree (platform_offer_id, applied_at DESC);


--
-- Name: platform_offer_usages_offer_customer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX platform_offer_usages_offer_customer_idx ON public.platform_offer_usages USING btree (platform_offer_id, customer_id);


--
-- Name: platform_offer_usages_offer_order_text_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX platform_offer_usages_offer_order_text_uidx ON public.platform_offer_usages USING btree (platform_offer_id, order_id_text) WHERE ((order_id_text IS NOT NULL) AND (length(TRIM(BOTH FROM order_id_text)) > 0));


--
-- Name: platform_offer_usages_offer_order_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX platform_offer_usages_offer_order_uidx ON public.platform_offer_usages USING btree (platform_offer_id, order_id) WHERE (order_id IS NOT NULL);


--
-- Name: platform_offer_usages_offer_status_applied_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX platform_offer_usages_offer_status_applied_idx ON public.platform_offer_usages USING btree (platform_offer_id, status, applied_at);


--
-- Name: ride_wallet_config_active_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ride_wallet_config_active_uidx ON public.ride_wallet_config USING btree (is_active) WHERE (is_active = true);


--
-- Name: rider_negative_wallet_blocks_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_negative_wallet_blocks_rider_id_idx ON public.rider_negative_wallet_blocks USING btree (rider_id);


--
-- Name: rider_negative_wallet_blocks_rider_service_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_negative_wallet_blocks_rider_service_idx ON public.rider_negative_wallet_blocks USING btree (rider_id, service_type);


--
-- Name: rider_negative_wallet_blocks_service_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_negative_wallet_blocks_service_type_idx ON public.rider_negative_wallet_blocks USING btree (service_type);


--
-- Name: rider_subscriptions_rider_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_subscriptions_rider_status_idx ON public.rider_subscriptions USING btree (rider_id, status, end_date);


--
-- Name: rider_vehicles_chassis_number_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_vehicles_chassis_number_idx ON public.rider_vehicles USING btree (chassis_number) WHERE (chassis_number IS NOT NULL);


--
-- Name: rider_vehicles_deleted_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_vehicles_deleted_at_idx ON public.rider_vehicles USING btree (deleted_at) WHERE (deleted_at IS NOT NULL);


--
-- Name: rider_vehicles_engine_number_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_vehicles_engine_number_idx ON public.rider_vehicles USING btree (engine_number) WHERE (engine_number IS NOT NULL);


--
-- Name: rider_vehicles_fuel_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_vehicles_fuel_type_idx ON public.rider_vehicles USING btree (fuel_type) WHERE (fuel_type IS NOT NULL);


--
-- Name: rider_vehicles_is_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_vehicles_is_active_idx ON public.rider_vehicles USING btree (is_active);


--
-- Name: rider_vehicles_reg_normalized_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_vehicles_reg_normalized_idx ON public.rider_vehicles USING btree (upper(regexp_replace(registration_number, '[^A-Za-z0-9]'::text, ''::text, 'g'::text))) WHERE (deleted_at IS NULL);


--
-- Name: rider_vehicles_registration_number_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_vehicles_registration_number_idx ON public.rider_vehicles USING btree (registration_number);


--
-- Name: rider_vehicles_rider_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX rider_vehicles_rider_active_idx ON public.rider_vehicles USING btree (rider_id) WHERE (is_active = true);


--
-- Name: rider_vehicles_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_vehicles_rider_id_idx ON public.rider_vehicles USING btree (rider_id);


--
-- Name: rider_vehicles_rider_norm_reg_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX rider_vehicles_rider_norm_reg_uidx ON public.rider_vehicles USING btree (rider_id, upper(regexp_replace(COALESCE(registration_number, ''::text), '[^A-Za-z0-9]'::text, ''::text, 'g'::text))) WHERE ((deleted_at IS NULL) AND (COALESCE(vehicle_active_status, 'active'::text) <> 'retired'::text));


--
-- Name: rider_vehicles_service_types_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_vehicles_service_types_idx ON public.rider_vehicles USING gin (service_types);


--
-- Name: rider_vehicles_vehicle_active_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_vehicles_vehicle_active_status_idx ON public.rider_vehicles USING btree (vehicle_active_status) WHERE (vehicle_active_status IS NOT NULL);


--
-- Name: rider_vehicles_vehicle_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_vehicles_vehicle_category_idx ON public.rider_vehicles USING btree (vehicle_category) WHERE (vehicle_category IS NOT NULL);


--
-- Name: rider_vehicles_vehicle_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_vehicles_vehicle_type_idx ON public.rider_vehicles USING btree (vehicle_type);


--
-- Name: rider_vehicles_verified_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_vehicles_verified_idx ON public.rider_vehicles USING btree (verified);


--
-- Name: rider_wallet_frozen_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_wallet_frozen_by_idx ON public.rider_wallet USING btree (frozen_by_system_user_id) WHERE (frozen_by_system_user_id IS NOT NULL);


--
-- Name: rider_wallet_is_frozen_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_wallet_is_frozen_idx ON public.rider_wallet USING btree (is_frozen) WHERE (is_frozen = true);


--
-- Name: rider_wallet_negative_balance_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_wallet_negative_balance_idx ON public.rider_wallet USING btree (rider_id) WHERE (total_balance < (0)::numeric);


--
-- Name: rider_wallet_total_balance_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rider_wallet_total_balance_idx ON public.rider_wallet USING btree (total_balance);


--
-- Name: riders_aadhaar_number_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX riders_aadhaar_number_uidx ON public.riders USING btree (aadhaar_number) WHERE ((deleted_at IS NULL) AND (aadhaar_number IS NOT NULL) AND (aadhaar_number ~ '^\d{12}$'::text));


--
-- Name: riders_active_city_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_active_city_idx ON public.riders USING btree (city, status) WHERE (status = 'ACTIVE'::public.rider_status);


--
-- Name: riders_active_vehicle_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_active_vehicle_id_idx ON public.riders USING btree (active_vehicle_id);


--
-- Name: riders_area_manager_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_area_manager_id_idx ON public.riders USING btree (area_manager_id) WHERE (area_manager_id IS NOT NULL);


--
-- Name: riders_availability_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_availability_status_idx ON public.riders USING btree (availability_status);


--
-- Name: riders_city_area_manager_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_city_area_manager_idx ON public.riders USING btree (city) WHERE (city IS NOT NULL);


--
-- Name: riders_city_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_city_idx ON public.riders USING btree (city);


--
-- Name: riders_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_created_at_idx ON public.riders USING btree (created_at);


--
-- Name: riders_deleted_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_deleted_at_idx ON public.riders USING btree (deleted_at);


--
-- Name: riders_kyc_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_kyc_status_idx ON public.riders USING btree (kyc_status);


--
-- Name: riders_locality_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_locality_code_idx ON public.riders USING btree (locality_code) WHERE (locality_code IS NOT NULL);


--
-- Name: riders_mobile_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX riders_mobile_idx ON public.riders USING btree (mobile);


--
-- Name: riders_onboarding_stage_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_onboarding_stage_idx ON public.riders USING btree (onboarding_stage);


--
-- Name: riders_pan_number_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX riders_pan_number_uidx ON public.riders USING btree (upper(pan_number)) WHERE ((deleted_at IS NULL) AND (pan_number IS NOT NULL) AND (btrim(pan_number) <> ''::text));


--
-- Name: riders_pan_skip_override_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_pan_skip_override_idx ON public.riders USING btree (pan_skip_override) WHERE (pan_skip_override = true);


--
-- Name: riders_referral_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX riders_referral_code_idx ON public.riders USING btree (referral_code) WHERE (referral_code IS NOT NULL);


--
-- Name: riders_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_status_idx ON public.riders USING btree (status);


--
-- Name: riders_subscription_dispatch_blocked_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_subscription_dispatch_blocked_idx ON public.riders USING btree (subscription_dispatch_blocked) WHERE (subscription_dispatch_blocked = true);


--
-- Name: riders_vehicle_choice_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX riders_vehicle_choice_idx ON public.riders USING btree (vehicle_choice) WHERE (vehicle_choice IS NOT NULL);


--
-- Name: store_verification_step_rejections_awaiting_fix_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX store_verification_step_rejections_awaiting_fix_idx ON public.store_verification_step_rejections USING btree (store_id, step_number) WHERE (merchant_resubmitted_at IS NULL);


--
-- Name: store_verification_step_rejections_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX store_verification_step_rejections_store_id_idx ON public.store_verification_step_rejections USING btree (store_id);


--
-- Name: store_verification_steps_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX store_verification_steps_store_id_idx ON public.store_verification_steps USING btree (store_id);


--
-- Name: subscription_payments_gateway_id_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX subscription_payments_gateway_id_uq ON public.subscription_payments USING btree (payment_gateway_id) WHERE ((payment_gateway_id IS NOT NULL) AND (TRIM(BOTH FROM payment_gateway_id) <> ''::text));


--
-- Name: subscription_payments_merchant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX subscription_payments_merchant_id_idx ON public.subscription_payments USING btree (merchant_id);


--
-- Name: subscription_payments_payment_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX subscription_payments_payment_date_idx ON public.subscription_payments USING btree (payment_date);


--
-- Name: subscription_payments_payment_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX subscription_payments_payment_status_idx ON public.subscription_payments USING btree (payment_status);


--
-- Name: subscription_payments_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX subscription_payments_store_id_idx ON public.subscription_payments USING btree (store_id);


--
-- Name: subscription_payments_subscription_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX subscription_payments_subscription_id_idx ON public.subscription_payments USING btree (subscription_id);


--
-- Name: subscription_plan_benefits_plan_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX subscription_plan_benefits_plan_idx ON public.subscription_plan_benefits USING btree (plan_id, display_order);


--
-- Name: subscription_plan_prices_plan_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX subscription_plan_prices_plan_idx ON public.subscription_plan_prices USING btree (plan_id, is_active);


--
-- Name: subscription_plans_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX subscription_plans_active_idx ON public.subscription_plans USING btree (is_active, display_order);


--
-- Name: subscription_plans_customer_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX subscription_plans_customer_active_idx ON public.subscription_plans USING btree (plan_audience, is_active, display_order) WHERE (plan_audience = 'CUSTOMER'::public.subscription_plan_audience);


--
-- Name: subscription_plans_one_featured_customer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX subscription_plans_one_featured_customer_idx ON public.subscription_plans USING btree ((true)) WHERE ((plan_audience = 'CUSTOMER'::public.subscription_plan_audience) AND (is_featured = true));


--
-- Name: system_users_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX system_users_active_idx ON public.system_users USING btree (status, created_at) WHERE (status = 'ACTIVE'::public.system_user_status);


--
-- Name: system_users_department_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX system_users_department_idx ON public.system_users USING btree (department) WHERE (department IS NOT NULL);


--
-- Name: system_users_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX system_users_email_idx ON public.system_users USING btree (email);


--
-- Name: system_users_mobile_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX system_users_mobile_idx ON public.system_users USING btree (mobile);


--
-- Name: system_users_primary_role_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX system_users_primary_role_idx ON public.system_users USING btree (primary_role);


--
-- Name: system_users_reports_to_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX system_users_reports_to_id_idx ON public.system_users USING btree (reports_to_id) WHERE (reports_to_id IS NOT NULL);


--
-- Name: system_users_reports_to_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX system_users_reports_to_idx ON public.system_users USING btree (reports_to_id);


--
-- Name: system_users_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX system_users_status_idx ON public.system_users USING btree (status);


--
-- Name: system_users_subrole_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX system_users_subrole_idx ON public.system_users USING btree (subrole);


--
-- Name: system_users_suspension_expires_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX system_users_suspension_expires_at_idx ON public.system_users USING btree (suspension_expires_at) WHERE ((suspension_expires_at IS NOT NULL) AND (status = 'SUSPENDED'::public.system_user_status));


--
-- Name: system_users_system_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX system_users_system_user_id_idx ON public.system_users USING btree (system_user_id);


--
-- Name: ticket_automation_jobs_idempotency_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ticket_automation_jobs_idempotency_uidx ON public.ticket_automation_jobs USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: ticket_automation_jobs_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ticket_automation_jobs_pending_idx ON public.ticket_automation_jobs USING btree (status, run_after) WHERE (status = ANY (ARRAY['pending'::text, 'processing'::text]));


--
-- Name: ticket_groups_category_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ticket_groups_category_source_idx ON public.ticket_groups USING btree (ticket_category, source_role) WHERE ((ticket_category IS NOT NULL) OR (source_role IS NOT NULL));


--
-- Name: ticket_groups_display_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ticket_groups_display_order_idx ON public.ticket_groups USING btree (display_order);


--
-- Name: ticket_groups_group_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ticket_groups_group_code_idx ON public.ticket_groups USING btree (group_code);


--
-- Name: ticket_groups_parent_group_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ticket_groups_parent_group_id_idx ON public.ticket_groups USING btree (parent_group_id) WHERE (parent_group_id IS NOT NULL);


--
-- Name: ticket_groups_service_section_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ticket_groups_service_section_idx ON public.ticket_groups USING btree (service_type, ticket_section, is_active);


--
-- Name: tickets_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tickets_category_idx ON public.tickets USING btree (category);


--
-- Name: tickets_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tickets_created_at_idx ON public.tickets USING btree (created_at);


--
-- Name: tickets_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tickets_rider_id_idx ON public.tickets USING btree (rider_id);


--
-- Name: tickets_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tickets_status_idx ON public.tickets USING btree (status);


--
-- Name: unified_ticket_activities_activity_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_activities_activity_type_idx ON public.unified_ticket_activities USING btree (activity_type);


--
-- Name: unified_ticket_activities_actor_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_activities_actor_type_idx ON public.unified_ticket_activities USING btree (actor_type);


--
-- Name: unified_ticket_activities_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_activities_created_at_idx ON public.unified_ticket_activities USING btree (created_at);


--
-- Name: unified_ticket_activities_ticket_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_activities_ticket_id_idx ON public.unified_ticket_activities USING btree (ticket_id);


--
-- Name: unified_ticket_activity_audit_activity_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_activity_audit_activity_category_idx ON public.unified_ticket_activity_audit USING btree (activity_category, created_at DESC);


--
-- Name: unified_ticket_activity_audit_activity_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_activity_audit_activity_type_idx ON public.unified_ticket_activity_audit USING btree (activity_type, created_at DESC);


--
-- Name: unified_ticket_activity_audit_actor_type_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_activity_audit_actor_type_created_at_idx ON public.unified_ticket_activity_audit USING btree (actor_user_id, activity_type, created_at DESC) WHERE (actor_user_id IS NOT NULL);


--
-- Name: unified_ticket_activity_audit_actor_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_activity_audit_actor_user_id_idx ON public.unified_ticket_activity_audit USING btree (actor_user_id, created_at DESC) WHERE (actor_user_id IS NOT NULL);


--
-- Name: unified_ticket_activity_audit_batch_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_activity_audit_batch_id_idx ON public.unified_ticket_activity_audit USING btree (batch_id, created_at DESC) WHERE (batch_id IS NOT NULL);


--
-- Name: unified_ticket_activity_audit_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_activity_audit_created_at_idx ON public.unified_ticket_activity_audit USING btree (created_at DESC);


--
-- Name: unified_ticket_activity_audit_ticket_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_activity_audit_ticket_id_idx ON public.unified_ticket_activity_audit USING btree (ticket_id, created_at DESC);


--
-- Name: unified_ticket_activity_audit_type_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_activity_audit_type_created_at_idx ON public.unified_ticket_activity_audit USING btree (activity_type, created_at DESC);


--
-- Name: unified_ticket_merges_merged_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_merges_merged_at_idx ON public.unified_ticket_merges USING btree (merged_at DESC);


--
-- Name: unified_ticket_merges_merged_ticket_id_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX unified_ticket_merges_merged_ticket_id_uidx ON public.unified_ticket_merges USING btree (merged_ticket_id);


--
-- Name: unified_ticket_merges_primary_ticket_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_merges_primary_ticket_id_idx ON public.unified_ticket_merges USING btree (primary_ticket_id);


--
-- Name: unified_ticket_messages_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_messages_created_at_idx ON public.unified_ticket_messages USING btree (created_at);


--
-- Name: unified_ticket_messages_is_internal_note_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_messages_is_internal_note_idx ON public.unified_ticket_messages USING btree (is_internal_note);


--
-- Name: unified_ticket_messages_is_read_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_messages_is_read_idx ON public.unified_ticket_messages USING btree (is_read) WHERE (is_read = false);


--
-- Name: unified_ticket_messages_outbound_email_failed_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_messages_outbound_email_failed_idx ON public.unified_ticket_messages USING btree (ticket_id) WHERE (outbound_email_status = 'failed'::text);


--
-- Name: unified_ticket_messages_sender_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_messages_sender_id_idx ON public.unified_ticket_messages USING btree (sender_id) WHERE (sender_id IS NOT NULL);


--
-- Name: unified_ticket_messages_sender_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_messages_sender_type_idx ON public.unified_ticket_messages USING btree (sender_type);


--
-- Name: unified_ticket_messages_ticket_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_messages_ticket_created_idx ON public.unified_ticket_messages USING btree (ticket_id, created_at DESC);


--
-- Name: unified_ticket_messages_ticket_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_ticket_messages_ticket_id_idx ON public.unified_ticket_messages USING btree (ticket_id);


--
-- Name: unified_tickets_assigned_agent_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_assigned_agent_status_idx ON public.unified_tickets USING btree (assigned_to_agent_id, status) WHERE (assigned_to_agent_id IS NOT NULL);


--
-- Name: unified_tickets_assigned_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_assigned_open_idx ON public.unified_tickets USING btree (assigned_to_agent_id, status, created_at) WHERE ((assigned_to_agent_id IS NOT NULL) AND (status = 'OPEN'::public.unified_ticket_status));


--
-- Name: unified_tickets_assigned_to_agent_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_assigned_to_agent_id_idx ON public.unified_tickets USING btree (assigned_to_agent_id) WHERE (assigned_to_agent_id IS NOT NULL);


--
-- Name: unified_tickets_assignee_assigned_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_assignee_assigned_at_idx ON public.unified_tickets USING btree (assigned_to_agent_id, assigned_at DESC) WHERE ((assigned_to_agent_id IS NOT NULL) AND (assigned_at IS NOT NULL));


--
-- Name: unified_tickets_assignee_reopened_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_assignee_reopened_at_idx ON public.unified_tickets USING btree (assigned_to_agent_id, reopened_at DESC) WHERE ((assigned_to_agent_id IS NOT NULL) AND (reopened_at IS NOT NULL));


--
-- Name: unified_tickets_assignee_resolved_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_assignee_resolved_at_idx ON public.unified_tickets USING btree (assigned_to_agent_id, resolved_at DESC) WHERE ((assigned_to_agent_id IS NOT NULL) AND (resolved_at IS NOT NULL));


--
-- Name: unified_tickets_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_created_at_idx ON public.unified_tickets USING btree (created_at);


--
-- Name: unified_tickets_customer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_customer_id_idx ON public.unified_tickets USING btree (customer_id) WHERE (customer_id IS NOT NULL);


--
-- Name: unified_tickets_email_thread_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_email_thread_id_idx ON public.unified_tickets USING btree (email_thread_id) WHERE (email_thread_id IS NOT NULL);


--
-- Name: unified_tickets_export_created_at_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_export_created_at_id_idx ON public.unified_tickets USING btree (created_at DESC, id DESC);


--
-- Name: unified_tickets_group_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_group_id_idx ON public.unified_tickets USING btree (group_id) WHERE (group_id IS NOT NULL);


--
-- Name: unified_tickets_igm_action_triggered_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_igm_action_triggered_idx ON public.unified_tickets USING btree (igm_action_triggered) WHERE (igm_action_triggered IS NOT NULL);


--
-- Name: unified_tickets_last_updated_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_last_updated_by_idx ON public.unified_tickets USING btree (last_updated_by_user_id, last_updated_at DESC) WHERE (last_updated_by_user_id IS NOT NULL);


--
-- Name: unified_tickets_manual_overrides_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_manual_overrides_idx ON public.unified_tickets USING gin (((metadata -> 'manual_overrides'::text))) WHERE (metadata ? 'manual_overrides'::text);


--
-- Name: unified_tickets_merchant_parent_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_merchant_parent_id_idx ON public.unified_tickets USING btree (merchant_parent_id) WHERE (merchant_parent_id IS NOT NULL);


--
-- Name: unified_tickets_merchant_store_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_merchant_store_id_idx ON public.unified_tickets USING btree (merchant_store_id) WHERE (merchant_store_id IS NOT NULL);


--
-- Name: unified_tickets_metadata_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_metadata_idx ON public.unified_tickets USING gin (metadata);


--
-- Name: unified_tickets_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_open_idx ON public.unified_tickets USING btree (status, priority, created_at) WHERE (status = 'OPEN'::public.unified_ticket_status);


--
-- Name: unified_tickets_order_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_order_id_idx ON public.unified_tickets USING btree (order_id) WHERE (order_id IS NOT NULL);


--
-- Name: unified_tickets_order_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_order_type_idx ON public.unified_tickets USING btree (order_type) WHERE (order_type IS NOT NULL);


--
-- Name: unified_tickets_parent_ticket_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_parent_ticket_id_idx ON public.unified_tickets USING btree (parent_ticket_id) WHERE (parent_ticket_id IS NOT NULL);


--
-- Name: unified_tickets_priority_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_priority_idx ON public.unified_tickets USING btree (priority);


--
-- Name: unified_tickets_raised_by_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_raised_by_id_idx ON public.unified_tickets USING btree (raised_by_id) WHERE (raised_by_id IS NOT NULL);


--
-- Name: unified_tickets_raised_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_raised_by_idx ON public.unified_tickets USING btree (raised_by_type, raised_by_id);


--
-- Name: unified_tickets_raised_by_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_raised_by_type_idx ON public.unified_tickets USING btree (raised_by_type);


--
-- Name: unified_tickets_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_rider_id_idx ON public.unified_tickets USING btree (rider_id) WHERE (rider_id IS NOT NULL);


--
-- Name: unified_tickets_service_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_service_type_idx ON public.unified_tickets USING btree (service_type);


--
-- Name: unified_tickets_service_type_order_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_service_type_order_type_idx ON public.unified_tickets USING btree (service_type, order_type);


--
-- Name: unified_tickets_service_type_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_service_type_status_idx ON public.unified_tickets USING btree (service_type, status);


--
-- Name: unified_tickets_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_status_idx ON public.unified_tickets USING btree (status);


--
-- Name: unified_tickets_status_priority_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_status_priority_idx ON public.unified_tickets USING btree (status, priority);


--
-- Name: unified_tickets_status_snoozed_until_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_status_snoozed_until_idx ON public.unified_tickets USING btree (status, snoozed_until) WHERE (snoozed_until IS NOT NULL);


--
-- Name: unified_tickets_tags_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_tags_idx ON public.unified_tickets USING gin (tags);


--
-- Name: unified_tickets_ticket_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_ticket_category_idx ON public.unified_tickets USING btree (ticket_category);


--
-- Name: unified_tickets_ticket_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_ticket_id_idx ON public.unified_tickets USING btree (ticket_id);


--
-- Name: unified_tickets_ticket_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_ticket_source_idx ON public.unified_tickets USING btree (ticket_source);


--
-- Name: unified_tickets_ticket_source_order_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_ticket_source_order_type_idx ON public.unified_tickets USING btree (ticket_source, order_type) WHERE (order_type IS NOT NULL);


--
-- Name: unified_tickets_ticket_title_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_ticket_title_idx ON public.unified_tickets USING btree (ticket_title);


--
-- Name: unified_tickets_ticket_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_ticket_type_idx ON public.unified_tickets USING btree (ticket_type);


--
-- Name: unified_tickets_ticket_type_service_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_ticket_type_service_type_idx ON public.unified_tickets USING btree (ticket_type, service_type);


--
-- Name: unified_tickets_updated_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX unified_tickets_updated_at_idx ON public.unified_tickets USING btree (updated_at);


--
-- Name: user_app_category_store_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_app_category_store_active_idx ON public.user_app_category USING btree (store_type, id) WHERE (status = 'active'::text);


--
-- Name: user_app_category_store_display_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_app_category_store_display_idx ON public.user_app_category USING btree (store_type, display_order, id) WHERE (status = 'active'::text);


--
-- Name: ux_merchant_menu_categories_store_parent_name_live; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_merchant_menu_categories_store_parent_name_live ON public.merchant_menu_categories USING btree (store_id, COALESCE(parent_category_id, (0)::bigint), lower(TRIM(BOTH FROM category_name))) WHERE (COALESCE(is_deleted, false) = false);


--
-- Name: wallet_ledger_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_created_at_idx ON ONLY public.wallet_ledger USING btree (created_at);


--
-- Name: wallet_ledger_0_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_0_created_at_idx ON public.wallet_ledger_0 USING btree (created_at);


--
-- Name: wallet_ledger_entry_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_entry_type_idx ON ONLY public.wallet_ledger USING btree (entry_type);


--
-- Name: wallet_ledger_0_entry_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_0_entry_type_idx ON public.wallet_ledger_0 USING btree (entry_type);


--
-- Name: wallet_ledger_performed_by_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_performed_by_id_idx ON ONLY public.wallet_ledger USING btree (performed_by_id) WHERE (performed_by_id IS NOT NULL);


--
-- Name: wallet_ledger_0_performed_by_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_0_performed_by_id_idx ON public.wallet_ledger_0 USING btree (performed_by_id) WHERE (performed_by_id IS NOT NULL);


--
-- Name: wallet_ledger_performed_by_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_performed_by_type_idx ON ONLY public.wallet_ledger USING btree (performed_by_type) WHERE (performed_by_type IS NOT NULL);


--
-- Name: wallet_ledger_0_performed_by_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_0_performed_by_type_idx ON public.wallet_ledger_0 USING btree (performed_by_type) WHERE (performed_by_type IS NOT NULL);


--
-- Name: wallet_ledger_ref_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_ref_idx ON ONLY public.wallet_ledger USING btree (ref) WHERE (ref IS NOT NULL);


--
-- Name: wallet_ledger_0_ref_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_0_ref_idx ON public.wallet_ledger_0 USING btree (ref) WHERE (ref IS NOT NULL);


--
-- Name: wallet_ledger_ref_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_ref_type_idx ON ONLY public.wallet_ledger USING btree (ref_type) WHERE (ref_type IS NOT NULL);


--
-- Name: wallet_ledger_0_ref_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_0_ref_type_idx ON public.wallet_ledger_0 USING btree (ref_type) WHERE (ref_type IS NOT NULL);


--
-- Name: wallet_ledger_rider_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_rider_created_idx ON ONLY public.wallet_ledger USING btree (rider_id, created_at);


--
-- Name: wallet_ledger_0_rider_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_0_rider_id_created_at_idx ON public.wallet_ledger_0 USING btree (rider_id, created_at);


--
-- Name: wallet_ledger_rider_created_desc_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_rider_created_desc_idx ON ONLY public.wallet_ledger USING btree (rider_id, created_at DESC);


--
-- Name: wallet_ledger_0_rider_id_created_at_idx1; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_0_rider_id_created_at_idx1 ON public.wallet_ledger_0 USING btree (rider_id, created_at DESC);


--
-- Name: wallet_ledger_rider_type_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_rider_type_created_idx ON ONLY public.wallet_ledger USING btree (rider_id, entry_type, created_at DESC);


--
-- Name: wallet_ledger_0_rider_id_entry_type_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_0_rider_id_entry_type_created_at_idx ON public.wallet_ledger_0 USING btree (rider_id, entry_type, created_at DESC);


--
-- Name: wallet_ledger_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_rider_id_idx ON ONLY public.wallet_ledger USING btree (rider_id);


--
-- Name: wallet_ledger_0_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_0_rider_id_idx ON public.wallet_ledger_0 USING btree (rider_id);


--
-- Name: wallet_ledger_rider_rider_earn_ref_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX wallet_ledger_rider_rider_earn_ref_uidx ON ONLY public.wallet_ledger USING btree (rider_id, ref) WHERE ((ref IS NOT NULL) AND (ref ~ '^rider_earn:(delivery|tip):[0-9]+$'::text));


--
-- Name: wallet_ledger_0_rider_id_ref_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX wallet_ledger_0_rider_id_ref_idx ON public.wallet_ledger_0 USING btree (rider_id, ref) WHERE ((ref IS NOT NULL) AND (ref ~ '^rider_earn:(delivery|tip):[0-9]+$'::text));


--
-- Name: wallet_ledger_rider_settlement_debit_ref_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX wallet_ledger_rider_settlement_debit_ref_uidx ON ONLY public.wallet_ledger USING btree (rider_id, ref) WHERE ((ref IS NOT NULL) AND (ref ~ '^parcel_cash_settle:[0-9]+$'::text));


--
-- Name: wallet_ledger_0_rider_id_ref_idx1; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX wallet_ledger_0_rider_id_ref_idx1 ON public.wallet_ledger_0 USING btree (rider_id, ref) WHERE ((ref IS NOT NULL) AND (ref ~ '^parcel_cash_settle:[0-9]+$'::text));


--
-- Name: wallet_ledger_rider_service_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_rider_service_idx ON ONLY public.wallet_ledger USING btree (rider_id, service_type) WHERE (service_type IS NOT NULL);


--
-- Name: wallet_ledger_0_rider_id_service_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_0_rider_id_service_type_idx ON public.wallet_ledger_0 USING btree (rider_id, service_type) WHERE (service_type IS NOT NULL);


--
-- Name: wallet_ledger_service_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_service_type_idx ON ONLY public.wallet_ledger USING btree (service_type) WHERE (service_type IS NOT NULL);


--
-- Name: wallet_ledger_0_service_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_0_service_type_idx ON public.wallet_ledger_0 USING btree (service_type) WHERE (service_type IS NOT NULL);


--
-- Name: wallet_ledger_1_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_1_created_at_idx ON public.wallet_ledger_1 USING btree (created_at);


--
-- Name: wallet_ledger_1_entry_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_1_entry_type_idx ON public.wallet_ledger_1 USING btree (entry_type);


--
-- Name: wallet_ledger_1_performed_by_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_1_performed_by_id_idx ON public.wallet_ledger_1 USING btree (performed_by_id) WHERE (performed_by_id IS NOT NULL);


--
-- Name: wallet_ledger_1_performed_by_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_1_performed_by_type_idx ON public.wallet_ledger_1 USING btree (performed_by_type) WHERE (performed_by_type IS NOT NULL);


--
-- Name: wallet_ledger_1_ref_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_1_ref_idx ON public.wallet_ledger_1 USING btree (ref) WHERE (ref IS NOT NULL);


--
-- Name: wallet_ledger_1_ref_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_1_ref_type_idx ON public.wallet_ledger_1 USING btree (ref_type) WHERE (ref_type IS NOT NULL);


--
-- Name: wallet_ledger_1_rider_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_1_rider_id_created_at_idx ON public.wallet_ledger_1 USING btree (rider_id, created_at);


--
-- Name: wallet_ledger_1_rider_id_created_at_idx1; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_1_rider_id_created_at_idx1 ON public.wallet_ledger_1 USING btree (rider_id, created_at DESC);


--
-- Name: wallet_ledger_1_rider_id_entry_type_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_1_rider_id_entry_type_created_at_idx ON public.wallet_ledger_1 USING btree (rider_id, entry_type, created_at DESC);


--
-- Name: wallet_ledger_1_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_1_rider_id_idx ON public.wallet_ledger_1 USING btree (rider_id);


--
-- Name: wallet_ledger_1_rider_id_ref_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX wallet_ledger_1_rider_id_ref_idx ON public.wallet_ledger_1 USING btree (rider_id, ref) WHERE ((ref IS NOT NULL) AND (ref ~ '^rider_earn:(delivery|tip):[0-9]+$'::text));


--
-- Name: wallet_ledger_1_rider_id_ref_idx1; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX wallet_ledger_1_rider_id_ref_idx1 ON public.wallet_ledger_1 USING btree (rider_id, ref) WHERE ((ref IS NOT NULL) AND (ref ~ '^parcel_cash_settle:[0-9]+$'::text));


--
-- Name: wallet_ledger_1_rider_id_service_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_1_rider_id_service_type_idx ON public.wallet_ledger_1 USING btree (rider_id, service_type) WHERE (service_type IS NOT NULL);


--
-- Name: wallet_ledger_1_service_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_1_service_type_idx ON public.wallet_ledger_1 USING btree (service_type) WHERE (service_type IS NOT NULL);


--
-- Name: wallet_ledger_2_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_2_created_at_idx ON public.wallet_ledger_2 USING btree (created_at);


--
-- Name: wallet_ledger_2_entry_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_2_entry_type_idx ON public.wallet_ledger_2 USING btree (entry_type);


--
-- Name: wallet_ledger_2_performed_by_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_2_performed_by_id_idx ON public.wallet_ledger_2 USING btree (performed_by_id) WHERE (performed_by_id IS NOT NULL);


--
-- Name: wallet_ledger_2_performed_by_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_2_performed_by_type_idx ON public.wallet_ledger_2 USING btree (performed_by_type) WHERE (performed_by_type IS NOT NULL);


--
-- Name: wallet_ledger_2_ref_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_2_ref_idx ON public.wallet_ledger_2 USING btree (ref) WHERE (ref IS NOT NULL);


--
-- Name: wallet_ledger_2_ref_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_2_ref_type_idx ON public.wallet_ledger_2 USING btree (ref_type) WHERE (ref_type IS NOT NULL);


--
-- Name: wallet_ledger_2_rider_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_2_rider_id_created_at_idx ON public.wallet_ledger_2 USING btree (rider_id, created_at);


--
-- Name: wallet_ledger_2_rider_id_created_at_idx1; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_2_rider_id_created_at_idx1 ON public.wallet_ledger_2 USING btree (rider_id, created_at DESC);


--
-- Name: wallet_ledger_2_rider_id_entry_type_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_2_rider_id_entry_type_created_at_idx ON public.wallet_ledger_2 USING btree (rider_id, entry_type, created_at DESC);


--
-- Name: wallet_ledger_2_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_2_rider_id_idx ON public.wallet_ledger_2 USING btree (rider_id);


--
-- Name: wallet_ledger_2_rider_id_ref_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX wallet_ledger_2_rider_id_ref_idx ON public.wallet_ledger_2 USING btree (rider_id, ref) WHERE ((ref IS NOT NULL) AND (ref ~ '^rider_earn:(delivery|tip):[0-9]+$'::text));


--
-- Name: wallet_ledger_2_rider_id_ref_idx1; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX wallet_ledger_2_rider_id_ref_idx1 ON public.wallet_ledger_2 USING btree (rider_id, ref) WHERE ((ref IS NOT NULL) AND (ref ~ '^parcel_cash_settle:[0-9]+$'::text));


--
-- Name: wallet_ledger_2_rider_id_service_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_2_rider_id_service_type_idx ON public.wallet_ledger_2 USING btree (rider_id, service_type) WHERE (service_type IS NOT NULL);


--
-- Name: wallet_ledger_2_service_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_2_service_type_idx ON public.wallet_ledger_2 USING btree (service_type) WHERE (service_type IS NOT NULL);


--
-- Name: wallet_ledger_3_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_3_created_at_idx ON public.wallet_ledger_3 USING btree (created_at);


--
-- Name: wallet_ledger_3_entry_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_3_entry_type_idx ON public.wallet_ledger_3 USING btree (entry_type);


--
-- Name: wallet_ledger_3_performed_by_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_3_performed_by_id_idx ON public.wallet_ledger_3 USING btree (performed_by_id) WHERE (performed_by_id IS NOT NULL);


--
-- Name: wallet_ledger_3_performed_by_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_3_performed_by_type_idx ON public.wallet_ledger_3 USING btree (performed_by_type) WHERE (performed_by_type IS NOT NULL);


--
-- Name: wallet_ledger_3_ref_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_3_ref_idx ON public.wallet_ledger_3 USING btree (ref) WHERE (ref IS NOT NULL);


--
-- Name: wallet_ledger_3_ref_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_3_ref_type_idx ON public.wallet_ledger_3 USING btree (ref_type) WHERE (ref_type IS NOT NULL);


--
-- Name: wallet_ledger_3_rider_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_3_rider_id_created_at_idx ON public.wallet_ledger_3 USING btree (rider_id, created_at);


--
-- Name: wallet_ledger_3_rider_id_created_at_idx1; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_3_rider_id_created_at_idx1 ON public.wallet_ledger_3 USING btree (rider_id, created_at DESC);


--
-- Name: wallet_ledger_3_rider_id_entry_type_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_3_rider_id_entry_type_created_at_idx ON public.wallet_ledger_3 USING btree (rider_id, entry_type, created_at DESC);


--
-- Name: wallet_ledger_3_rider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_3_rider_id_idx ON public.wallet_ledger_3 USING btree (rider_id);


--
-- Name: wallet_ledger_3_rider_id_ref_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX wallet_ledger_3_rider_id_ref_idx ON public.wallet_ledger_3 USING btree (rider_id, ref) WHERE ((ref IS NOT NULL) AND (ref ~ '^rider_earn:(delivery|tip):[0-9]+$'::text));


--
-- Name: wallet_ledger_3_rider_id_ref_idx1; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX wallet_ledger_3_rider_id_ref_idx1 ON public.wallet_ledger_3 USING btree (rider_id, ref) WHERE ((ref IS NOT NULL) AND (ref ~ '^parcel_cash_settle:[0-9]+$'::text));


--
-- Name: wallet_ledger_3_rider_id_service_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_3_rider_id_service_type_idx ON public.wallet_ledger_3 USING btree (rider_id, service_type) WHERE (service_type IS NOT NULL);


--
-- Name: wallet_ledger_3_service_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX wallet_ledger_3_service_type_idx ON public.wallet_ledger_3 USING btree (service_type) WHERE (service_type IS NOT NULL);


--
-- Name: wallet_ledger_0_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_created_at_idx ATTACH PARTITION public.wallet_ledger_0_created_at_idx;


--
-- Name: wallet_ledger_0_entry_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_entry_type_idx ATTACH PARTITION public.wallet_ledger_0_entry_type_idx;


--
-- Name: wallet_ledger_0_performed_by_id_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_performed_by_id_idx ATTACH PARTITION public.wallet_ledger_0_performed_by_id_idx;


--
-- Name: wallet_ledger_0_performed_by_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_performed_by_type_idx ATTACH PARTITION public.wallet_ledger_0_performed_by_type_idx;


--
-- Name: wallet_ledger_0_pkey; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_pkey ATTACH PARTITION public.wallet_ledger_0_pkey;


--
-- Name: wallet_ledger_0_ref_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_ref_idx ATTACH PARTITION public.wallet_ledger_0_ref_idx;


--
-- Name: wallet_ledger_0_ref_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_ref_type_idx ATTACH PARTITION public.wallet_ledger_0_ref_type_idx;


--
-- Name: wallet_ledger_0_rider_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_created_idx ATTACH PARTITION public.wallet_ledger_0_rider_id_created_at_idx;


--
-- Name: wallet_ledger_0_rider_id_created_at_idx1; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_created_desc_idx ATTACH PARTITION public.wallet_ledger_0_rider_id_created_at_idx1;


--
-- Name: wallet_ledger_0_rider_id_entry_type_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_type_created_idx ATTACH PARTITION public.wallet_ledger_0_rider_id_entry_type_created_at_idx;


--
-- Name: wallet_ledger_0_rider_id_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_id_idx ATTACH PARTITION public.wallet_ledger_0_rider_id_idx;


--
-- Name: wallet_ledger_0_rider_id_ref_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_rider_earn_ref_uidx ATTACH PARTITION public.wallet_ledger_0_rider_id_ref_idx;


--
-- Name: wallet_ledger_0_rider_id_ref_idx1; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_settlement_debit_ref_uidx ATTACH PARTITION public.wallet_ledger_0_rider_id_ref_idx1;


--
-- Name: wallet_ledger_0_rider_id_service_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_service_idx ATTACH PARTITION public.wallet_ledger_0_rider_id_service_type_idx;


--
-- Name: wallet_ledger_0_service_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_service_type_idx ATTACH PARTITION public.wallet_ledger_0_service_type_idx;


--
-- Name: wallet_ledger_1_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_created_at_idx ATTACH PARTITION public.wallet_ledger_1_created_at_idx;


--
-- Name: wallet_ledger_1_entry_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_entry_type_idx ATTACH PARTITION public.wallet_ledger_1_entry_type_idx;


--
-- Name: wallet_ledger_1_performed_by_id_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_performed_by_id_idx ATTACH PARTITION public.wallet_ledger_1_performed_by_id_idx;


--
-- Name: wallet_ledger_1_performed_by_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_performed_by_type_idx ATTACH PARTITION public.wallet_ledger_1_performed_by_type_idx;


--
-- Name: wallet_ledger_1_pkey; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_pkey ATTACH PARTITION public.wallet_ledger_1_pkey;


--
-- Name: wallet_ledger_1_ref_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_ref_idx ATTACH PARTITION public.wallet_ledger_1_ref_idx;


--
-- Name: wallet_ledger_1_ref_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_ref_type_idx ATTACH PARTITION public.wallet_ledger_1_ref_type_idx;


--
-- Name: wallet_ledger_1_rider_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_created_idx ATTACH PARTITION public.wallet_ledger_1_rider_id_created_at_idx;


--
-- Name: wallet_ledger_1_rider_id_created_at_idx1; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_created_desc_idx ATTACH PARTITION public.wallet_ledger_1_rider_id_created_at_idx1;


--
-- Name: wallet_ledger_1_rider_id_entry_type_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_type_created_idx ATTACH PARTITION public.wallet_ledger_1_rider_id_entry_type_created_at_idx;


--
-- Name: wallet_ledger_1_rider_id_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_id_idx ATTACH PARTITION public.wallet_ledger_1_rider_id_idx;


--
-- Name: wallet_ledger_1_rider_id_ref_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_rider_earn_ref_uidx ATTACH PARTITION public.wallet_ledger_1_rider_id_ref_idx;


--
-- Name: wallet_ledger_1_rider_id_ref_idx1; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_settlement_debit_ref_uidx ATTACH PARTITION public.wallet_ledger_1_rider_id_ref_idx1;


--
-- Name: wallet_ledger_1_rider_id_service_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_service_idx ATTACH PARTITION public.wallet_ledger_1_rider_id_service_type_idx;


--
-- Name: wallet_ledger_1_service_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_service_type_idx ATTACH PARTITION public.wallet_ledger_1_service_type_idx;


--
-- Name: wallet_ledger_2_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_created_at_idx ATTACH PARTITION public.wallet_ledger_2_created_at_idx;


--
-- Name: wallet_ledger_2_entry_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_entry_type_idx ATTACH PARTITION public.wallet_ledger_2_entry_type_idx;


--
-- Name: wallet_ledger_2_performed_by_id_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_performed_by_id_idx ATTACH PARTITION public.wallet_ledger_2_performed_by_id_idx;


--
-- Name: wallet_ledger_2_performed_by_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_performed_by_type_idx ATTACH PARTITION public.wallet_ledger_2_performed_by_type_idx;


--
-- Name: wallet_ledger_2_pkey; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_pkey ATTACH PARTITION public.wallet_ledger_2_pkey;


--
-- Name: wallet_ledger_2_ref_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_ref_idx ATTACH PARTITION public.wallet_ledger_2_ref_idx;


--
-- Name: wallet_ledger_2_ref_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_ref_type_idx ATTACH PARTITION public.wallet_ledger_2_ref_type_idx;


--
-- Name: wallet_ledger_2_rider_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_created_idx ATTACH PARTITION public.wallet_ledger_2_rider_id_created_at_idx;


--
-- Name: wallet_ledger_2_rider_id_created_at_idx1; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_created_desc_idx ATTACH PARTITION public.wallet_ledger_2_rider_id_created_at_idx1;


--
-- Name: wallet_ledger_2_rider_id_entry_type_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_type_created_idx ATTACH PARTITION public.wallet_ledger_2_rider_id_entry_type_created_at_idx;


--
-- Name: wallet_ledger_2_rider_id_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_id_idx ATTACH PARTITION public.wallet_ledger_2_rider_id_idx;


--
-- Name: wallet_ledger_2_rider_id_ref_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_rider_earn_ref_uidx ATTACH PARTITION public.wallet_ledger_2_rider_id_ref_idx;


--
-- Name: wallet_ledger_2_rider_id_ref_idx1; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_settlement_debit_ref_uidx ATTACH PARTITION public.wallet_ledger_2_rider_id_ref_idx1;


--
-- Name: wallet_ledger_2_rider_id_service_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_service_idx ATTACH PARTITION public.wallet_ledger_2_rider_id_service_type_idx;


--
-- Name: wallet_ledger_2_service_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_service_type_idx ATTACH PARTITION public.wallet_ledger_2_service_type_idx;


--
-- Name: wallet_ledger_3_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_created_at_idx ATTACH PARTITION public.wallet_ledger_3_created_at_idx;


--
-- Name: wallet_ledger_3_entry_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_entry_type_idx ATTACH PARTITION public.wallet_ledger_3_entry_type_idx;


--
-- Name: wallet_ledger_3_performed_by_id_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_performed_by_id_idx ATTACH PARTITION public.wallet_ledger_3_performed_by_id_idx;


--
-- Name: wallet_ledger_3_performed_by_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_performed_by_type_idx ATTACH PARTITION public.wallet_ledger_3_performed_by_type_idx;


--
-- Name: wallet_ledger_3_pkey; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_pkey ATTACH PARTITION public.wallet_ledger_3_pkey;


--
-- Name: wallet_ledger_3_ref_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_ref_idx ATTACH PARTITION public.wallet_ledger_3_ref_idx;


--
-- Name: wallet_ledger_3_ref_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_ref_type_idx ATTACH PARTITION public.wallet_ledger_3_ref_type_idx;


--
-- Name: wallet_ledger_3_rider_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_created_idx ATTACH PARTITION public.wallet_ledger_3_rider_id_created_at_idx;


--
-- Name: wallet_ledger_3_rider_id_created_at_idx1; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_created_desc_idx ATTACH PARTITION public.wallet_ledger_3_rider_id_created_at_idx1;


--
-- Name: wallet_ledger_3_rider_id_entry_type_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_type_created_idx ATTACH PARTITION public.wallet_ledger_3_rider_id_entry_type_created_at_idx;


--
-- Name: wallet_ledger_3_rider_id_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_id_idx ATTACH PARTITION public.wallet_ledger_3_rider_id_idx;


--
-- Name: wallet_ledger_3_rider_id_ref_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_rider_earn_ref_uidx ATTACH PARTITION public.wallet_ledger_3_rider_id_ref_idx;


--
-- Name: wallet_ledger_3_rider_id_ref_idx1; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_settlement_debit_ref_uidx ATTACH PARTITION public.wallet_ledger_3_rider_id_ref_idx1;


--
-- Name: wallet_ledger_3_rider_id_service_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_rider_service_idx ATTACH PARTITION public.wallet_ledger_3_rider_id_service_type_idx;


--
-- Name: wallet_ledger_3_service_type_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.wallet_ledger_service_type_idx ATTACH PARTITION public.wallet_ledger_3_service_type_idx;


--
-- Name: order_events after_order_event_recalc_eta; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER after_order_event_recalc_eta AFTER INSERT ON public.order_events FOR EACH ROW EXECUTE FUNCTION public.trigger_recalc_eta_on_event();


--
-- Name: orders_core after_orders_core_insert_emit_placed; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER after_orders_core_insert_emit_placed AFTER INSERT ON public.orders_core FOR EACH ROW EXECUTE FUNCTION public.trigger_emit_placed_on_orders_core();


--
-- Name: orders_core after_orders_core_insert_push_food; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER after_orders_core_insert_push_food AFTER INSERT ON public.orders_core FOR EACH ROW EXECUTE FUNCTION public.push_food_order_from_orders_core();


--
-- Name: area_managers area_managers_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER area_managers_updated_at_trigger BEFORE UPDATE ON public.area_managers FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: customers customers_profile_history_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER customers_profile_history_trigger AFTER UPDATE ON public.customers FOR EACH ROW EXECUTE FUNCTION public.create_customer_profile_history();


--
-- Name: customers customers_trust_tier_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER customers_trust_tier_trigger BEFORE INSERT OR UPDATE OF trust_score ON public.customers FOR EACH ROW EXECUTE FUNCTION public.customers_set_trust_tier();


--
-- Name: customers customers_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER customers_updated_at_trigger BEFORE UPDATE ON public.customers FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: merchant_coupons merchant_coupons_sync_parent_merchant_id_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_coupons_sync_parent_merchant_id_trigger BEFORE INSERT OR UPDATE OF parent_id ON public.merchant_coupons FOR EACH ROW EXECUTE FUNCTION public.sync_merchant_coupons_parent_merchant_id();


--
-- Name: merchant_coupons merchant_coupons_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_coupons_updated_at_trigger BEFORE UPDATE ON public.merchant_coupons FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: merchant_menu_categories merchant_menu_categories_refresh_customer_visible; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_menu_categories_refresh_customer_visible AFTER UPDATE OF out_of_stock_manual, out_of_stock_until, out_of_stock_updated_at, is_deleted, is_active ON public.merchant_menu_categories FOR EACH ROW EXECUTE FUNCTION public.trg_refresh_store_customer_visible_menu_from_category();


--
-- Name: merchant_menu_items merchant_menu_items_refresh_customer_visible; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_menu_items_refresh_customer_visible AFTER INSERT OR DELETE OR UPDATE ON public.merchant_menu_items FOR EACH ROW EXECUTE FUNCTION public.trg_refresh_store_customer_visible_menu();


--
-- Name: merchant_offers merchant_offers_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_offers_updated_at_trigger BEFORE UPDATE ON public.merchant_offers FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: merchant_parents merchant_parents_cascade_delete_before; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_parents_cascade_delete_before BEFORE DELETE ON public.merchant_parents FOR EACH ROW EXECUTE FUNCTION public.trg_merchant_parents_cascade_delete();


--
-- Name: merchant_parents merchant_parents_cascade_parent_merchant_id_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_parents_cascade_parent_merchant_id_trigger AFTER UPDATE OF parent_merchant_id ON public.merchant_parents FOR EACH ROW WHEN ((old.parent_merchant_id IS DISTINCT FROM new.parent_merchant_id)) EXECUTE FUNCTION public.cascade_parent_merchant_id_update();


--
-- Name: merchant_parents merchant_parents_cascade_status_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_parents_cascade_status_trigger AFTER UPDATE OF approval_status ON public.merchant_parents FOR EACH ROW WHEN ((old.approval_status IS DISTINCT FROM new.approval_status)) EXECUTE FUNCTION public.cascade_parent_status_to_stores();


--
-- Name: merchant_parents merchant_parents_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_parents_updated_at_trigger BEFORE UPDATE ON public.merchant_parents FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: merchant_store_bank_accounts merchant_store_bank_accounts_set_primary_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_store_bank_accounts_set_primary_trigger BEFORE INSERT OR UPDATE OF is_primary ON public.merchant_store_bank_accounts FOR EACH ROW WHEN ((new.is_primary = true)) EXECUTE FUNCTION public.merchant_store_bank_accounts_set_primary();


--
-- Name: merchant_store_bank_accounts merchant_store_bank_accounts_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_store_bank_accounts_updated_at_trigger BEFORE UPDATE ON public.merchant_store_bank_accounts FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: merchant_store_commission_rules merchant_store_commission_rules_sync_parent_merchant_id_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_store_commission_rules_sync_parent_merchant_id_trigger BEFORE INSERT OR UPDATE OF parent_id ON public.merchant_store_commission_rules FOR EACH ROW EXECUTE FUNCTION public.sync_merchant_store_commission_rules_parent_merchant_id();


--
-- Name: merchant_store_payouts merchant_store_payouts_sync_parent_merchant_id_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_store_payouts_sync_parent_merchant_id_trigger BEFORE INSERT OR UPDATE OF parent_id ON public.merchant_store_payouts FOR EACH ROW EXECUTE FUNCTION public.sync_merchant_store_payouts_parent_merchant_id();


--
-- Name: merchant_store_payouts merchant_store_payouts_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_store_payouts_updated_at_trigger BEFORE UPDATE ON public.merchant_store_payouts FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: merchant_stores merchant_stores_check_submission_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_stores_check_submission_trigger BEFORE INSERT OR UPDATE OF onboarding_completed, approval_status ON public.merchant_stores FOR EACH ROW EXECUTE FUNCTION public.check_store_submission_complete();


--
-- Name: merchant_stores merchant_stores_enforce_status_rule; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_stores_enforce_status_rule BEFORE INSERT OR UPDATE OF approval_status, status ON public.merchant_stores FOR EACH ROW EXECUTE FUNCTION public.enforce_store_status_rule();


--
-- Name: merchant_stores merchant_stores_search_vector_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_stores_search_vector_trigger BEFORE INSERT OR UPDATE OF store_name, store_display_name, cuisine_types ON public.merchant_stores FOR EACH ROW EXECUTE FUNCTION public.merchant_stores_search_vector_fn();


--
-- Name: merchant_stores merchant_stores_status_history_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_stores_status_history_trigger AFTER UPDATE OF approval_status, operational_status ON public.merchant_stores FOR EACH ROW WHEN (((old.approval_status IS DISTINCT FROM new.approval_status) OR (old.operational_status IS DISTINCT FROM new.operational_status))) EXECUTE FUNCTION public.create_merchant_store_status_history();


--
-- Name: merchant_stores merchant_stores_sync_parent_merchant_id_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_stores_sync_parent_merchant_id_trigger BEFORE INSERT OR UPDATE OF parent_id ON public.merchant_stores FOR EACH ROW EXECUTE FUNCTION public.sync_merchant_stores_parent_merchant_id();


--
-- Name: merchant_stores merchant_stores_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_stores_updated_at_trigger BEFORE UPDATE ON public.merchant_stores FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: merchant_users merchant_users_sync_parent_merchant_id_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_users_sync_parent_merchant_id_trigger BEFORE INSERT OR UPDATE OF parent_id ON public.merchant_users FOR EACH ROW EXECUTE FUNCTION public.sync_merchant_users_parent_merchant_id();


--
-- Name: merchant_wallet merchant_wallet_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER merchant_wallet_updated_at_trigger BEFORE UPDATE ON public.merchant_wallet FOR EACH ROW EXECUTE FUNCTION public.update_merchant_wallet_updated_at();


--
-- Name: order_payments order_payments_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER order_payments_updated_at_trigger BEFORE UPDATE ON public.order_payments FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: order_rider_assignments order_rider_assignments_update_current_rider_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER order_rider_assignments_update_current_rider_trigger AFTER INSERT OR UPDATE OF assignment_status, is_active, rider_id ON public.order_rider_assignments FOR EACH ROW WHEN ((COALESCE(new.is_active, true) AND (new.assignment_status = ANY (ARRAY['pending'::public.rider_assignment_status, 'assigned'::public.rider_assignment_status, 'accepted'::public.rider_assignment_status])))) EXECUTE FUNCTION public.update_order_current_rider();


--
-- Name: order_rider_assignments order_rider_assignments_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER order_rider_assignments_updated_at_trigger BEFORE UPDATE ON public.order_rider_assignments FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: order_rider_assignments order_rider_assignments_validate_single_active_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER order_rider_assignments_validate_single_active_trigger BEFORE INSERT OR UPDATE ON public.order_rider_assignments FOR EACH ROW WHEN ((new.assignment_status = ANY (ARRAY['pending'::public.rider_assignment_status, 'assigned'::public.rider_assignment_status, 'accepted'::public.rider_assignment_status]))) EXECUTE FUNCTION public.validate_single_active_assignment();


--
-- Name: orders_core order_timelines_after_insert_order; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER order_timelines_after_insert_order AFTER INSERT ON public.orders_core FOR EACH ROW EXECUTE FUNCTION public.order_timelines_insert_created();


--
-- Name: orders_core orders_core_derived_fields_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER orders_core_derived_fields_trigger BEFORE INSERT ON public.orders_core FOR EACH ROW EXECUTE FUNCTION public.set_order_derived_fields();


--
-- Name: orders_core orders_core_formatted_order_id_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER orders_core_formatted_order_id_trigger BEFORE INSERT ON public.orders_core FOR EACH ROW EXECUTE FUNCTION public.set_formatted_order_id();


--
-- Name: orders_core orders_core_sync_food_pickup_on_in_transit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER orders_core_sync_food_pickup_on_in_transit AFTER UPDATE OF status ON public.orders_core FOR EACH ROW EXECUTE FUNCTION public.sync_food_pickup_on_core_in_transit();


--
-- Name: orders_core orders_core_sync_ride_assigned_rider; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER orders_core_sync_ride_assigned_rider AFTER UPDATE OF rider_id ON public.orders_core FOR EACH ROW EXECUTE FUNCTION public.sync_orders_ride_assigned_rider();


--
-- Name: orders_food orders_food_cancellation_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER orders_food_cancellation_trigger BEFORE INSERT OR UPDATE ON public.orders_food FOR EACH ROW EXECUTE FUNCTION public.handle_orders_food_cancellation();


--
-- Name: orders_food orders_food_otp_generate_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER orders_food_otp_generate_trigger AFTER INSERT ON public.orders_food FOR EACH ROW EXECUTE FUNCTION public.orders_food_otp_trigger();


--
-- Name: orders_food orders_food_sync_cancellation_reason_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER orders_food_sync_cancellation_reason_trg BEFORE UPDATE OF order_status ON public.orders_food FOR EACH ROW EXECUTE FUNCTION public.trg_orders_food_sync_cancellation_reason();


--
-- Name: orders_food orders_food_sync_customer_rider_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER orders_food_sync_customer_rider_trigger BEFORE INSERT OR UPDATE ON public.orders_food FOR EACH ROW EXECUTE FUNCTION public.sync_orders_food_customer_rider_details();


--
-- Name: orders_food orders_food_sync_items_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER orders_food_sync_items_trigger BEFORE INSERT ON public.orders_food FOR EACH ROW EXECUTE FUNCTION public.sync_orders_food_items();


--
-- Name: orders orders_status_history_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER orders_status_history_trigger AFTER UPDATE OF status ON public.orders FOR EACH ROW WHEN ((old.status IS DISTINCT FROM new.status)) EXECUTE FUNCTION public.create_order_status_history();


--
-- Name: platform_food_acceptance_settings_by_store_type platform_food_acceptance_settings_by_store_type_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER platform_food_acceptance_settings_by_store_type_touch BEFORE UPDATE ON public.platform_food_acceptance_settings_by_store_type FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: rider_vehicles rider_vehicles_single_active_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER rider_vehicles_single_active_trigger BEFORE INSERT OR UPDATE ON public.rider_vehicles FOR EACH ROW WHEN ((new.is_active = true)) EXECUTE FUNCTION public.ensure_single_active_vehicle();


--
-- Name: rider_wallet rider_wallet_sync_negative_blocks; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER rider_wallet_sync_negative_blocks AFTER INSERT OR UPDATE ON public.rider_wallet FOR EACH ROW EXECUTE FUNCTION public.sync_rider_negative_wallet_blocks_from_wallet();


--
-- Name: riders riders_auto_generate_referral_code_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER riders_auto_generate_referral_code_trigger BEFORE INSERT ON public.riders FOR EACH ROW EXECUTE FUNCTION public.auto_generate_rider_referral_code();


--
-- Name: riders riders_enforce_minimum_4_digits_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER riders_enforce_minimum_4_digits_trigger BEFORE INSERT ON public.riders FOR EACH ROW EXECUTE FUNCTION public.enforce_rider_id_minimum_4_digits();


--
-- Name: orders_core sync_formatted_order_id_food_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER sync_formatted_order_id_food_trigger AFTER INSERT OR UPDATE OF formatted_order_id ON public.orders_core FOR EACH ROW WHEN ((new.formatted_order_id IS NOT NULL)) EXECUTE FUNCTION public.sync_formatted_order_id_to_food();


--
-- Name: merchant_store_registration_progress sync_store_id_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER sync_store_id_trigger AFTER UPDATE ON public.merchant_store_registration_progress FOR EACH ROW EXECUTE FUNCTION public.sync_store_id_from_progress();


--
-- Name: system_users system_users_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER system_users_updated_at_trigger BEFORE UPDATE ON public.system_users FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: ticket_automation_jobs ticket_automation_jobs_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ticket_automation_jobs_updated_at_trigger BEFORE UPDATE ON public.ticket_automation_jobs FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: merchant_onboarding_payments trg_auto_verify_commission_plan_on_payment_capture; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_auto_verify_commission_plan_on_payment_capture AFTER INSERT OR UPDATE OF status, razorpay_status, merchant_store_id, captured_at ON public.merchant_onboarding_payments FOR EACH ROW EXECUTE FUNCTION public.auto_verify_commission_plan_on_payment_capture();


--
-- Name: duty_logs trg_enforce_onboarding_before_online; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_enforce_onboarding_before_online BEFORE INSERT OR UPDATE OF status ON public.duty_logs FOR EACH ROW EXECUTE FUNCTION public.enforce_onboarding_before_online();


--
-- Name: orders_core trg_expire_pickup_token_core; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_expire_pickup_token_core AFTER UPDATE OF status, current_status ON public.orders_core FOR EACH ROW EXECUTE FUNCTION public.trg_expire_pickup_token_on_core_terminal();


--
-- Name: orders_food trg_expire_pickup_token_food; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_expire_pickup_token_food AFTER UPDATE OF order_status ON public.orders_food FOR EACH ROW EXECUTE FUNCTION public.trg_expire_pickup_token_on_food_terminal();


--
-- Name: orders_food trg_food_finalize_wait_on_ready; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_food_finalize_wait_on_ready BEFORE UPDATE ON public.orders_food FOR EACH ROW EXECUTE FUNCTION public.food_finalize_wait_on_ready();


--
-- Name: orders_food trg_food_start_pickup_timer_on_rider_reach; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_food_start_pickup_timer_on_rider_reach BEFORE UPDATE ON public.orders_food FOR EACH ROW EXECUTE FUNCTION public.food_start_pickup_timer_on_rider_reach();


--
-- Name: merchant_stores trg_merchant_stores_force_closed_when_delisted; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_merchant_stores_force_closed_when_delisted BEFORE INSERT OR UPDATE ON public.merchant_stores FOR EACH ROW EXECUTE FUNCTION public.merchant_stores_force_closed_when_delisted();


--
-- Name: merchant_wallet_ledger trg_merchant_wallet_ledger_no_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_merchant_wallet_ledger_no_delete BEFORE DELETE ON public.merchant_wallet_ledger FOR EACH ROW EXECUTE FUNCTION public.merchant_wallet_ledger_deny_mutation();


--
-- Name: merchant_wallet_ledger trg_merchant_wallet_ledger_no_update; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_merchant_wallet_ledger_no_update BEFORE UPDATE ON public.merchant_wallet_ledger FOR EACH ROW EXECUTE FUNCTION public.merchant_wallet_ledger_deny_mutation();


--
-- Name: orders_core trg_order_pickup_token; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_order_pickup_token AFTER INSERT ON public.orders_core FOR EACH ROW EXECUTE FUNCTION public.assign_order_pickup_token();


--
-- Name: orders_core trg_orders_core_delivery_economics; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_orders_core_delivery_economics BEFORE INSERT OR UPDATE OF billing_snapshot, fare_amount ON public.orders_core FOR EACH ROW EXECUTE FUNCTION public.orders_core_sync_delivery_economics();


--
-- Name: orders_core trg_orders_core_purge_offer_records; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_orders_core_purge_offer_records BEFORE DELETE ON public.orders_core FOR EACH ROW EXECUTE FUNCTION public.purge_offer_records_for_deleted_core_order();


--
-- Name: orders_core trg_orders_tax_invoice_number; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_orders_tax_invoice_number BEFORE INSERT OR UPDATE ON public.orders_core FOR EACH ROW EXECUTE FUNCTION public.assign_orders_tax_invoice_number();


--
-- Name: orders_food trg_pickup_token_rider; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_pickup_token_rider AFTER UPDATE OF rider_id ON public.orders_food FOR EACH ROW EXECUTE FUNCTION public.sync_pickup_token_rider();


--
-- Name: rider_vehicles trg_rider_vehicles_max_two; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_rider_vehicles_max_two AFTER INSERT OR UPDATE OF rider_id, deleted_at, vehicle_active_status ON public.rider_vehicles FOR EACH ROW EXECUTE FUNCTION public.rider_vehicles_enforce_max_two();


--
-- Name: order_rider_assignments trg_sync_food_rider_picked_up; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_sync_food_rider_picked_up AFTER INSERT OR UPDATE OF picked_up_at ON public.order_rider_assignments FOR EACH ROW EXECUTE FUNCTION public.sync_food_rider_picked_up_from_assignment();


--
-- Name: order_rider_assignments trg_sync_food_rider_reached_pickup; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_sync_food_rider_reached_pickup AFTER INSERT OR UPDATE OF reached_merchant_at ON public.order_rider_assignments FOR EACH ROW EXECUTE FUNCTION public.sync_food_rider_reached_pickup_from_assignment();


--
-- Name: unified_tickets trg_unified_tickets_automation_enqueue; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_unified_tickets_automation_enqueue AFTER INSERT ON public.unified_tickets FOR EACH ROW EXECUTE FUNCTION public.enqueue_unified_ticket_automation_job();


--
-- Name: unified_ticket_messages unified_ticket_messages_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER unified_ticket_messages_updated_at_trigger BEFORE UPDATE ON public.unified_ticket_messages FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: unified_tickets unified_tickets_activity_log_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER unified_tickets_activity_log_trigger AFTER UPDATE ON public.unified_tickets FOR EACH ROW EXECUTE FUNCTION public.log_ticket_activity();


--
-- Name: unified_tickets unified_tickets_generate_id_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER unified_tickets_generate_id_trigger BEFORE INSERT ON public.unified_tickets FOR EACH ROW WHEN (((new.ticket_id IS NULL) OR (new.ticket_id = ''::text))) EXECUTE FUNCTION public.generate_ticket_id();


--
-- Name: unified_tickets unified_tickets_response_times_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER unified_tickets_response_times_trigger BEFORE UPDATE ON public.unified_tickets FOR EACH ROW EXECUTE FUNCTION public.update_ticket_response_times();


--
-- Name: unified_tickets unified_tickets_updated_at_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER unified_tickets_updated_at_trigger BEFORE UPDATE ON public.unified_tickets FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: merchant_plans update_merchant_plans_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_merchant_plans_updated_at BEFORE UPDATE ON public.merchant_plans FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: merchant_subscriptions update_merchant_subscriptions_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_merchant_subscriptions_updated_at BEFORE UPDATE ON public.merchant_subscriptions FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: orders update_orders_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_orders_updated_at BEFORE UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: rider_vehicles update_rider_vehicles_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_rider_vehicles_updated_at BEFORE UPDATE ON public.rider_vehicles FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: riders update_riders_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_riders_updated_at BEFORE UPDATE ON public.riders FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: subscription_payments update_subscription_payments_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_subscription_payments_updated_at BEFORE UPDATE ON public.subscription_payments FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: tickets update_tickets_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_tickets_updated_at BEFORE UPDATE ON public.tickets FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: unified_tickets validate_ticket_order_type_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER validate_ticket_order_type_trigger BEFORE INSERT OR UPDATE ON public.unified_tickets FOR EACH ROW EXECUTE FUNCTION public.validate_ticket_order_type();


--
-- Name: wallet_ledger wallet_ledger_update_wallet_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER wallet_ledger_update_wallet_trigger AFTER INSERT ON public.wallet_ledger FOR EACH ROW EXECUTE FUNCTION public.trigger_update_wallet_from_ledger();


--
-- Name: area_managers area_managers_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.area_managers
    ADD CONSTRAINT area_managers_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.system_users(id) ON DELETE CASCADE;


--
-- Name: customer_profiles_history customer_profiles_history_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_profiles_history
    ADD CONSTRAINT customer_profiles_history_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE CASCADE;


--
-- Name: customer_ratings_given customer_ratings_given_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_ratings_given
    ADD CONSTRAINT customer_ratings_given_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE CASCADE;


--
-- Name: customers customers_referrer_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_referrer_customer_id_fkey FOREIGN KEY (referrer_customer_id) REFERENCES public.customers(id);


--
-- Name: duty_logs duty_logs_rider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.duty_logs
    ADD CONSTRAINT duty_logs_rider_id_fkey FOREIGN KEY (rider_id) REFERENCES public.riders(id) ON DELETE CASCADE;


--
-- Name: duty_logs duty_logs_vehicle_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.duty_logs
    ADD CONSTRAINT duty_logs_vehicle_id_fkey FOREIGN KEY (vehicle_id) REFERENCES public.rider_vehicles(id) ON DELETE SET NULL;


--
-- Name: merchant_stores fk_merchant_stores_area_manager; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_stores
    ADD CONSTRAINT fk_merchant_stores_area_manager FOREIGN KEY (area_manager_id) REFERENCES public.area_managers(id) ON DELETE SET NULL;


--
-- Name: riders fk_rider_area_manager; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.riders
    ADD CONSTRAINT fk_rider_area_manager FOREIGN KEY (area_manager_id) REFERENCES public.area_managers(id) ON DELETE SET NULL;


--
-- Name: flash_sale_redemptions flash_sale_redemptions_platform_offer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.flash_sale_redemptions
    ADD CONSTRAINT flash_sale_redemptions_platform_offer_id_fkey FOREIGN KEY (platform_offer_id) REFERENCES public.billing_platform_offers(id) ON DELETE CASCADE;


--
-- Name: merchant_bank_verification_payouts merchant_bank_verification_payouts_bank_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_bank_verification_payouts
    ADD CONSTRAINT merchant_bank_verification_payouts_bank_account_id_fkey FOREIGN KEY (bank_account_id) REFERENCES public.merchant_store_bank_accounts(id) ON DELETE SET NULL;


--
-- Name: merchant_bank_verification_payouts merchant_bank_verification_payouts_merchant_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_bank_verification_payouts
    ADD CONSTRAINT merchant_bank_verification_payouts_merchant_parent_id_fkey FOREIGN KEY (merchant_parent_id) REFERENCES public.merchant_parents(id) ON DELETE CASCADE;


--
-- Name: merchant_bank_verification_payouts merchant_bank_verification_payouts_merchant_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_bank_verification_payouts
    ADD CONSTRAINT merchant_bank_verification_payouts_merchant_store_id_fkey FOREIGN KEY (merchant_store_id) REFERENCES public.merchant_stores(id) ON DELETE CASCADE;


--
-- Name: merchant_coupons merchant_coupons_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_coupons
    ADD CONSTRAINT merchant_coupons_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.merchant_parents(id) ON DELETE CASCADE;


--
-- Name: merchant_menu_categories merchant_menu_categories_cuisine_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menu_categories
    ADD CONSTRAINT merchant_menu_categories_cuisine_id_fkey FOREIGN KEY (cuisine_id) REFERENCES public.cuisine_master(id) ON DELETE SET NULL;


--
-- Name: merchant_menu_categories merchant_menu_categories_menu_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menu_categories
    ADD CONSTRAINT merchant_menu_categories_menu_id_fkey FOREIGN KEY (menu_id) REFERENCES public.merchant_menus(id) ON DELETE CASCADE;


--
-- Name: merchant_menu_categories merchant_menu_categories_parent_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menu_categories
    ADD CONSTRAINT merchant_menu_categories_parent_category_id_fkey FOREIGN KEY (parent_category_id) REFERENCES public.merchant_menu_categories(id) ON DELETE SET NULL;


--
-- Name: merchant_menu_categories merchant_menu_categories_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menu_categories
    ADD CONSTRAINT merchant_menu_categories_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.merchant_stores(id) ON DELETE CASCADE;


--
-- Name: merchant_menu_item_images merchant_menu_item_images_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menu_item_images
    ADD CONSTRAINT merchant_menu_item_images_item_id_fkey FOREIGN KEY (item_id) REFERENCES public.merchant_menu_items(id) ON DELETE CASCADE;


--
-- Name: merchant_menu_item_images merchant_menu_item_images_menu_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menu_item_images
    ADD CONSTRAINT merchant_menu_item_images_menu_item_id_fkey FOREIGN KEY (menu_item_id) REFERENCES public.merchant_menu_items(id) ON DELETE CASCADE;


--
-- Name: merchant_menu_items merchant_menu_items_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menu_items
    ADD CONSTRAINT merchant_menu_items_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.merchant_menu_categories(id) ON DELETE SET NULL;


--
-- Name: merchant_menu_items merchant_menu_items_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menu_items
    ADD CONSTRAINT merchant_menu_items_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.merchant_stores(id) ON DELETE CASCADE;


--
-- Name: merchant_menus merchant_menus_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_menus
    ADD CONSTRAINT merchant_menus_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.merchant_stores(id) ON DELETE CASCADE;


--
-- Name: merchant_offer_applicability merchant_offer_applicability_offer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_offer_applicability
    ADD CONSTRAINT merchant_offer_applicability_offer_id_fkey FOREIGN KEY (offer_id) REFERENCES public.merchant_offers(id) ON DELETE CASCADE;


--
-- Name: merchant_offer_usages merchant_offer_usages_offer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_offer_usages
    ADD CONSTRAINT merchant_offer_usages_offer_id_fkey FOREIGN KEY (offer_id) REFERENCES public.merchant_offers(id) ON DELETE CASCADE;


--
-- Name: merchant_offers merchant_offers_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_offers
    ADD CONSTRAINT merchant_offers_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.merchant_stores(id) ON DELETE CASCADE;


--
-- Name: merchant_onboarding_payments merchant_onboarding_payments_merchant_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_onboarding_payments
    ADD CONSTRAINT merchant_onboarding_payments_merchant_parent_id_fkey FOREIGN KEY (merchant_parent_id) REFERENCES public.merchant_parents(id) ON DELETE CASCADE;


--
-- Name: merchant_onboarding_payments merchant_onboarding_payments_merchant_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_onboarding_payments
    ADD CONSTRAINT merchant_onboarding_payments_merchant_store_id_fkey FOREIGN KEY (merchant_store_id) REFERENCES public.merchant_stores(id) ON DELETE SET NULL;


--
-- Name: merchant_payout_requests merchant_payout_requests_approved_by_system_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_payout_requests
    ADD CONSTRAINT merchant_payout_requests_approved_by_system_user_id_fkey FOREIGN KEY (approved_by_system_user_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: merchant_payout_requests merchant_payout_requests_bank_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_payout_requests
    ADD CONSTRAINT merchant_payout_requests_bank_account_id_fkey FOREIGN KEY (bank_account_id) REFERENCES public.merchant_store_bank_accounts(id) ON DELETE SET NULL;


--
-- Name: merchant_payout_requests merchant_payout_requests_debit_ledger_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_payout_requests
    ADD CONSTRAINT merchant_payout_requests_debit_ledger_id_fkey FOREIGN KEY (debit_ledger_id) REFERENCES public.merchant_wallet_ledger(id) ON DELETE SET NULL;


--
-- Name: merchant_payout_requests merchant_payout_requests_hold_ledger_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_payout_requests
    ADD CONSTRAINT merchant_payout_requests_hold_ledger_id_fkey FOREIGN KEY (hold_ledger_id) REFERENCES public.merchant_wallet_ledger(id) ON DELETE SET NULL;


--
-- Name: merchant_payout_requests merchant_payout_requests_payment_payout_rule_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_payout_requests
    ADD CONSTRAINT merchant_payout_requests_payment_payout_rule_id_fkey FOREIGN KEY (payment_payout_rule_id) REFERENCES public.payment_payout_rules(id) ON DELETE SET NULL;


--
-- Name: merchant_payout_requests merchant_payout_requests_rejected_by_system_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_payout_requests
    ADD CONSTRAINT merchant_payout_requests_rejected_by_system_user_id_fkey FOREIGN KEY (rejected_by_system_user_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: merchant_payout_requests merchant_payout_requests_wallet_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_payout_requests
    ADD CONSTRAINT merchant_payout_requests_wallet_id_fkey FOREIGN KEY (wallet_id) REFERENCES public.merchant_wallet(id) ON DELETE CASCADE;


--
-- Name: merchant_sessions merchant_sessions_merchant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_sessions
    ADD CONSTRAINT merchant_sessions_merchant_id_fkey FOREIGN KEY (merchant_id) REFERENCES public.merchant_parents(id) ON DELETE CASCADE;


--
-- Name: merchant_store_bank_accounts merchant_store_bank_accounts_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_bank_accounts
    ADD CONSTRAINT merchant_store_bank_accounts_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.merchant_stores(id) ON DELETE CASCADE;


--
-- Name: merchant_store_commission_rules merchant_store_commission_rules_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_commission_rules
    ADD CONSTRAINT merchant_store_commission_rules_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.merchant_parents(id) ON DELETE CASCADE;


--
-- Name: merchant_store_commission_rules merchant_store_commission_rules_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_commission_rules
    ADD CONSTRAINT merchant_store_commission_rules_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.merchant_stores(id) ON DELETE CASCADE;


--
-- Name: merchant_store_payouts merchant_store_payouts_bank_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_payouts
    ADD CONSTRAINT merchant_store_payouts_bank_account_id_fkey FOREIGN KEY (bank_account_id) REFERENCES public.merchant_store_bank_accounts(id) ON DELETE SET NULL;


--
-- Name: merchant_store_payouts merchant_store_payouts_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_payouts
    ADD CONSTRAINT merchant_store_payouts_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.merchant_parents(id) ON DELETE RESTRICT;


--
-- Name: merchant_store_ratings merchant_store_ratings_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_ratings
    ADD CONSTRAINT merchant_store_ratings_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE SET NULL;


--
-- Name: merchant_store_ratings merchant_store_ratings_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_ratings
    ADD CONSTRAINT merchant_store_ratings_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders_core(id) ON DELETE SET NULL;


--
-- Name: merchant_store_ratings merchant_store_ratings_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_ratings
    ADD CONSTRAINT merchant_store_ratings_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.merchant_stores(id) ON DELETE RESTRICT;


--
-- Name: merchant_store_registration_progress merchant_store_registration_progress_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_registration_progress
    ADD CONSTRAINT merchant_store_registration_progress_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.merchant_parents(id) ON DELETE CASCADE;


--
-- Name: merchant_store_self_delivery_riders merchant_store_self_delivery_riders_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_self_delivery_riders
    ADD CONSTRAINT merchant_store_self_delivery_riders_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.merchant_stores(id) ON DELETE CASCADE;


--
-- Name: merchant_store_status_history merchant_store_status_history_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_store_status_history
    ADD CONSTRAINT merchant_store_status_history_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.merchant_stores(id) ON DELETE CASCADE;


--
-- Name: merchant_stores merchant_stores_area_manager_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_stores
    ADD CONSTRAINT merchant_stores_area_manager_id_fkey FOREIGN KEY (area_manager_id) REFERENCES public.area_managers(id) ON DELETE SET NULL;


--
-- Name: merchant_stores merchant_stores_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_stores
    ADD CONSTRAINT merchant_stores_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.merchant_parents(id) ON DELETE CASCADE;


--
-- Name: merchant_subscriptions merchant_subscriptions_merchant_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_subscriptions
    ADD CONSTRAINT merchant_subscriptions_merchant_id_fk FOREIGN KEY (merchant_id) REFERENCES public.merchant_parents(id) ON DELETE CASCADE;


--
-- Name: merchant_subscriptions merchant_subscriptions_plan_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_subscriptions
    ADD CONSTRAINT merchant_subscriptions_plan_id_fk FOREIGN KEY (plan_id) REFERENCES public.merchant_plans(id) ON DELETE RESTRICT;


--
-- Name: merchant_subscriptions merchant_subscriptions_store_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_subscriptions
    ADD CONSTRAINT merchant_subscriptions_store_id_fk FOREIGN KEY (store_id) REFERENCES public.merchant_stores(id) ON DELETE CASCADE;


--
-- Name: merchant_users merchant_users_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_users
    ADD CONSTRAINT merchant_users_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.merchant_parents(id) ON DELETE CASCADE;


--
-- Name: merchant_wallet merchant_wallet_frozen_by_system_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet
    ADD CONSTRAINT merchant_wallet_frozen_by_system_user_id_fkey FOREIGN KEY (frozen_by_system_user_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: merchant_wallet_ledger merchant_wallet_ledger_wallet_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet_ledger
    ADD CONSTRAINT merchant_wallet_ledger_wallet_id_fkey FOREIGN KEY (wallet_id) REFERENCES public.merchant_wallet(id) ON DELETE CASCADE;


--
-- Name: merchant_wallet merchant_wallet_merchant_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet
    ADD CONSTRAINT merchant_wallet_merchant_parent_id_fkey FOREIGN KEY (merchant_parent_id) REFERENCES public.merchant_parents(id) ON DELETE SET NULL;


--
-- Name: merchant_wallet merchant_wallet_merchant_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet
    ADD CONSTRAINT merchant_wallet_merchant_store_id_fkey FOREIGN KEY (merchant_store_id) REFERENCES public.merchant_stores(id) ON DELETE CASCADE;


--
-- Name: merchant_wallet_transactions merchant_wallet_transactions_ledger_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet_transactions
    ADD CONSTRAINT merchant_wallet_transactions_ledger_id_fkey FOREIGN KEY (ledger_id) REFERENCES public.merchant_wallet_ledger(id) ON DELETE SET NULL;


--
-- Name: merchant_wallet_transactions merchant_wallet_transactions_wallet_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_wallet_transactions
    ADD CONSTRAINT merchant_wallet_transactions_wallet_id_fkey FOREIGN KEY (wallet_id) REFERENCES public.merchant_wallet(id) ON DELETE CASCADE;


--
-- Name: offer_order_applications offer_order_applications_merchant_offer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.offer_order_applications
    ADD CONSTRAINT offer_order_applications_merchant_offer_id_fkey FOREIGN KEY (merchant_offer_id) REFERENCES public.merchant_offers(id) ON DELETE SET NULL;


--
-- Name: offer_order_applications offer_order_applications_platform_offer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.offer_order_applications
    ADD CONSTRAINT offer_order_applications_platform_offer_id_fkey FOREIGN KEY (platform_offer_id) REFERENCES public.billing_platform_offers(id) ON DELETE SET NULL;


--
-- Name: order_cancellation_reasons order_cancellation_reasons_catalog_reason_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_cancellation_reasons
    ADD CONSTRAINT order_cancellation_reasons_catalog_reason_id_fkey FOREIGN KEY (catalog_reason_id) REFERENCES public.order_cancellation_reason_catalog(id) ON DELETE SET NULL;


--
-- Name: order_cancellation_reasons order_cancellation_reasons_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_cancellation_reasons
    ADD CONSTRAINT order_cancellation_reasons_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders_core(id) ON DELETE CASCADE;


--
-- Name: order_food_otps order_food_otps_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_food_otps
    ADD CONSTRAINT order_food_otps_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders_core(id) ON DELETE CASCADE;


--
-- Name: order_item_addons order_item_addons_order_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_item_addons
    ADD CONSTRAINT order_item_addons_order_item_id_fkey FOREIGN KEY (order_item_id) REFERENCES public.order_items(id) ON DELETE CASCADE;


--
-- Name: order_pickup_tokens order_pickup_tokens_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_pickup_tokens
    ADD CONSTRAINT order_pickup_tokens_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders_core(id) ON DELETE CASCADE;


--
-- Name: order_remarks order_remarks_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_remarks
    ADD CONSTRAINT order_remarks_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders_core(id) ON DELETE CASCADE;


--
-- Name: order_rider_assignments order_rider_assignments_order_core_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_rider_assignments
    ADD CONSTRAINT order_rider_assignments_order_core_id_fkey FOREIGN KEY (order_core_id) REFERENCES public.orders_core(id) ON DELETE CASCADE;


--
-- Name: order_rider_assignments order_rider_assignments_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_rider_assignments
    ADD CONSTRAINT order_rider_assignments_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders_core(id) ON DELETE CASCADE;


--
-- Name: order_rider_assignments order_rider_assignments_pickup_acknowledged_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_rider_assignments
    ADD CONSTRAINT order_rider_assignments_pickup_acknowledged_by_fkey FOREIGN KEY (pickup_acknowledged_by) REFERENCES public.riders(id);


--
-- Name: order_rider_assignments order_rider_assignments_rider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_rider_assignments
    ADD CONSTRAINT order_rider_assignments_rider_id_fkey FOREIGN KEY (rider_id) REFERENCES public.riders(id) ON DELETE RESTRICT;


--
-- Name: order_rider_assignments order_rider_assignments_vehicle_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_rider_assignments
    ADD CONSTRAINT order_rider_assignments_vehicle_id_fkey FOREIGN KEY (vehicle_id) REFERENCES public.rider_vehicles(id) ON DELETE SET NULL;


--
-- Name: order_timelines order_timelines_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_timelines
    ADD CONSTRAINT order_timelines_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders_core(id) ON DELETE CASCADE;


--
-- Name: orders orders_cancellation_reason_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_cancellation_reason_id_fkey FOREIGN KEY (cancellation_reason_id) REFERENCES public.order_cancellation_reasons(id);


--
-- Name: orders_core orders_core_cancellation_reason_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core
    ADD CONSTRAINT orders_core_cancellation_reason_id_fkey FOREIGN KEY (cancellation_reason_id) REFERENCES public.order_cancellation_reasons(id) ON DELETE SET NULL;


--
-- Name: orders_core orders_core_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core
    ADD CONSTRAINT orders_core_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE SET NULL;


--
-- Name: orders_core orders_core_eta_breached_timeline_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core
    ADD CONSTRAINT orders_core_eta_breached_timeline_id_fkey FOREIGN KEY (eta_breached_timeline_id) REFERENCES public.order_timelines(id) ON DELETE SET NULL;


--
-- Name: orders_core_item_addons orders_core_item_addons_order_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core_item_addons
    ADD CONSTRAINT orders_core_item_addons_order_item_id_fkey FOREIGN KEY (order_item_id) REFERENCES public.orders_core_items(id) ON DELETE CASCADE;


--
-- Name: orders_core orders_core_merchant_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core
    ADD CONSTRAINT orders_core_merchant_store_id_fkey FOREIGN KEY (merchant_store_id) REFERENCES public.merchant_stores(id) ON DELETE SET NULL;


--
-- Name: orders_core orders_core_rider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_core
    ADD CONSTRAINT orders_core_rider_id_fkey FOREIGN KEY (rider_id) REFERENCES public.riders(id) ON DELETE SET NULL;


--
-- Name: orders_food orders_food_cancellation_reason_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_food
    ADD CONSTRAINT orders_food_cancellation_reason_id_fkey FOREIGN KEY (cancellation_reason_id) REFERENCES public.order_cancellation_reasons(id) ON DELETE SET NULL;


--
-- Name: orders_food orders_food_merchant_self_delivery_rider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_food
    ADD CONSTRAINT orders_food_merchant_self_delivery_rider_id_fkey FOREIGN KEY (merchant_self_delivery_rider_id) REFERENCES public.merchant_store_self_delivery_riders(id) ON DELETE SET NULL;


--
-- Name: orders_food orders_food_merchant_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_food
    ADD CONSTRAINT orders_food_merchant_store_id_fkey FOREIGN KEY (merchant_store_id) REFERENCES public.merchant_stores(id) ON DELETE SET NULL;


--
-- Name: orders_food orders_food_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_food
    ADD CONSTRAINT orders_food_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders_core(id) ON DELETE CASCADE;


--
-- Name: orders_ride orders_ride_assigned_rider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_ride
    ADD CONSTRAINT orders_ride_assigned_rider_id_fkey FOREIGN KEY (assigned_rider_id) REFERENCES public.riders(id) ON DELETE SET NULL;


--
-- Name: orders_ride orders_ride_cash_collected_by_rider_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_ride
    ADD CONSTRAINT orders_ride_cash_collected_by_rider_fkey FOREIGN KEY (cash_collected_by_rider_id) REFERENCES public.riders(id) ON DELETE SET NULL;


--
-- Name: orders_ride orders_ride_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders_ride
    ADD CONSTRAINT orders_ride_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders_core(id) ON DELETE CASCADE;


--
-- Name: orders orders_rider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_rider_id_fkey FOREIGN KEY (rider_id) REFERENCES public.riders(id);


--
-- Name: pending_orders pending_orders_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pending_orders
    ADD CONSTRAINT pending_orders_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE CASCADE;


--
-- Name: platform_offer_usages platform_offer_usages_platform_offer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.platform_offer_usages
    ADD CONSTRAINT platform_offer_usages_platform_offer_id_fkey FOREIGN KEY (platform_offer_id) REFERENCES public.billing_platform_offers(id) ON DELETE CASCADE;


--
-- Name: restaurant_reports restaurant_reports_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.restaurant_reports
    ADD CONSTRAINT restaurant_reports_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE CASCADE;


--
-- Name: rider_negative_wallet_blocks rider_negative_wallet_blocks_rider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_negative_wallet_blocks
    ADD CONSTRAINT rider_negative_wallet_blocks_rider_id_fkey FOREIGN KEY (rider_id) REFERENCES public.riders(id) ON DELETE CASCADE;


--
-- Name: rider_subscriptions rider_subscriptions_plan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_subscriptions
    ADD CONSTRAINT rider_subscriptions_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES public.subscription_plans(id) ON DELETE RESTRICT;


--
-- Name: rider_subscriptions rider_subscriptions_price_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_subscriptions
    ADD CONSTRAINT rider_subscriptions_price_id_fkey FOREIGN KEY (price_id) REFERENCES public.subscription_plan_prices(id) ON DELETE SET NULL;


--
-- Name: rider_subscriptions rider_subscriptions_rider_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_subscriptions
    ADD CONSTRAINT rider_subscriptions_rider_id_fk FOREIGN KEY (rider_id) REFERENCES public.riders(id) ON DELETE CASCADE;


--
-- Name: rider_vehicles rider_vehicles_replaced_by_vehicle_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_vehicles
    ADD CONSTRAINT rider_vehicles_replaced_by_vehicle_id_fkey FOREIGN KEY (replaced_by_vehicle_id) REFERENCES public.rider_vehicles(id) ON DELETE SET NULL;


--
-- Name: rider_vehicles rider_vehicles_rider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_vehicles
    ADD CONSTRAINT rider_vehicles_rider_id_fkey FOREIGN KEY (rider_id) REFERENCES public.riders(id) ON DELETE CASCADE;


--
-- Name: rider_wallet rider_wallet_frozen_by_system_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_wallet
    ADD CONSTRAINT rider_wallet_frozen_by_system_user_id_fkey FOREIGN KEY (frozen_by_system_user_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: rider_wallet rider_wallet_rider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rider_wallet
    ADD CONSTRAINT rider_wallet_rider_id_fkey FOREIGN KEY (rider_id) REFERENCES public.riders(id) ON DELETE CASCADE;


--
-- Name: riders riders_active_vehicle_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.riders
    ADD CONSTRAINT riders_active_vehicle_id_fkey FOREIGN KEY (active_vehicle_id) REFERENCES public.rider_vehicles(id) ON DELETE SET NULL;


--
-- Name: riders riders_area_manager_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.riders
    ADD CONSTRAINT riders_area_manager_id_fkey FOREIGN KEY (area_manager_id) REFERENCES public.area_managers(id) ON DELETE SET NULL;


--
-- Name: riders riders_referred_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.riders
    ADD CONSTRAINT riders_referred_by_fkey FOREIGN KEY (referred_by) REFERENCES public.riders(id);


--
-- Name: store_verification_step_rejections store_verification_step_rejections_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.store_verification_step_rejections
    ADD CONSTRAINT store_verification_step_rejections_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.merchant_stores(id) ON DELETE CASCADE;


--
-- Name: store_verification_steps store_verification_steps_store_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.store_verification_steps
    ADD CONSTRAINT store_verification_steps_store_id_fkey FOREIGN KEY (store_id) REFERENCES public.merchant_stores(id) ON DELETE CASCADE;


--
-- Name: subscription_payments subscription_payments_merchant_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_payments
    ADD CONSTRAINT subscription_payments_merchant_id_fk FOREIGN KEY (merchant_id) REFERENCES public.merchant_parents(id) ON DELETE CASCADE;


--
-- Name: subscription_payments subscription_payments_plan_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_payments
    ADD CONSTRAINT subscription_payments_plan_id_fk FOREIGN KEY (plan_id) REFERENCES public.merchant_plans(id) ON DELETE RESTRICT;


--
-- Name: subscription_payments subscription_payments_store_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_payments
    ADD CONSTRAINT subscription_payments_store_id_fk FOREIGN KEY (store_id) REFERENCES public.merchant_stores(id) ON DELETE CASCADE;


--
-- Name: subscription_payments subscription_payments_subscription_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_payments
    ADD CONSTRAINT subscription_payments_subscription_id_fk FOREIGN KEY (subscription_id) REFERENCES public.merchant_subscriptions(id) ON DELETE RESTRICT;


--
-- Name: subscription_plan_benefits subscription_plan_benefits_plan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_plan_benefits
    ADD CONSTRAINT subscription_plan_benefits_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES public.subscription_plans(id) ON DELETE CASCADE;


--
-- Name: subscription_plan_prices subscription_plan_prices_plan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscription_plan_prices
    ADD CONSTRAINT subscription_plan_prices_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES public.subscription_plans(id) ON DELETE CASCADE;


--
-- Name: system_users system_users_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_users
    ADD CONSTRAINT system_users_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.system_users(id);


--
-- Name: system_users system_users_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_users
    ADD CONSTRAINT system_users_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.system_users(id);


--
-- Name: system_users system_users_reports_to_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_users
    ADD CONSTRAINT system_users_reports_to_id_fkey FOREIGN KEY (reports_to_id) REFERENCES public.system_users(id);


--
-- Name: ticket_automation_jobs ticket_automation_jobs_agent_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_automation_jobs
    ADD CONSTRAINT ticket_automation_jobs_agent_user_id_fkey FOREIGN KEY (agent_user_id) REFERENCES public.system_users(id) ON DELETE CASCADE;


--
-- Name: ticket_automation_jobs ticket_automation_jobs_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_automation_jobs
    ADD CONSTRAINT ticket_automation_jobs_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.unified_tickets(id) ON DELETE CASCADE;


--
-- Name: ticket_groups ticket_groups_parent_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_groups
    ADD CONSTRAINT ticket_groups_parent_group_id_fkey FOREIGN KEY (parent_group_id) REFERENCES public.ticket_groups(id) ON DELETE SET NULL;


--
-- Name: tickets tickets_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id);


--
-- Name: tickets tickets_rider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_rider_id_fkey FOREIGN KEY (rider_id) REFERENCES public.riders(id) ON DELETE CASCADE;


--
-- Name: unified_ticket_activities unified_ticket_activities_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_activities
    ADD CONSTRAINT unified_ticket_activities_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.unified_tickets(id) ON DELETE CASCADE;


--
-- Name: unified_ticket_activity_audit unified_ticket_activity_audit_actor_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_activity_audit
    ADD CONSTRAINT unified_ticket_activity_audit_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: unified_ticket_activity_audit unified_ticket_activity_audit_assigned_to_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_activity_audit
    ADD CONSTRAINT unified_ticket_activity_audit_assigned_to_user_id_fkey FOREIGN KEY (assigned_to_user_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: unified_ticket_activity_audit unified_ticket_activity_audit_new_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_activity_audit
    ADD CONSTRAINT unified_ticket_activity_audit_new_group_id_fkey FOREIGN KEY (new_group_id) REFERENCES public.ticket_groups(id) ON DELETE SET NULL;


--
-- Name: unified_ticket_activity_audit unified_ticket_activity_audit_old_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_activity_audit
    ADD CONSTRAINT unified_ticket_activity_audit_old_group_id_fkey FOREIGN KEY (old_group_id) REFERENCES public.ticket_groups(id) ON DELETE SET NULL;


--
-- Name: unified_ticket_activity_audit unified_ticket_activity_audit_previous_assignee_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_activity_audit
    ADD CONSTRAINT unified_ticket_activity_audit_previous_assignee_user_id_fkey FOREIGN KEY (previous_assignee_user_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: unified_ticket_activity_audit unified_ticket_activity_audit_reopened_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_activity_audit
    ADD CONSTRAINT unified_ticket_activity_audit_reopened_by_user_id_fkey FOREIGN KEY (reopened_by_user_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: unified_ticket_activity_audit unified_ticket_activity_audit_resolved_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_activity_audit
    ADD CONSTRAINT unified_ticket_activity_audit_resolved_by_user_id_fkey FOREIGN KEY (resolved_by_user_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: unified_ticket_activity_audit unified_ticket_activity_audit_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_activity_audit
    ADD CONSTRAINT unified_ticket_activity_audit_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.unified_tickets(id) ON DELETE CASCADE;


--
-- Name: unified_ticket_activity_audit unified_ticket_activity_audit_unassigned_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_activity_audit
    ADD CONSTRAINT unified_ticket_activity_audit_unassigned_by_user_id_fkey FOREIGN KEY (unassigned_by_user_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: unified_ticket_merges unified_ticket_merges_merged_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_merges
    ADD CONSTRAINT unified_ticket_merges_merged_by_user_id_fkey FOREIGN KEY (merged_by_user_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: unified_ticket_merges unified_ticket_merges_merged_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_merges
    ADD CONSTRAINT unified_ticket_merges_merged_ticket_id_fkey FOREIGN KEY (merged_ticket_id) REFERENCES public.unified_tickets(id) ON DELETE CASCADE;


--
-- Name: unified_ticket_merges unified_ticket_merges_primary_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_merges
    ADD CONSTRAINT unified_ticket_merges_primary_ticket_id_fkey FOREIGN KEY (primary_ticket_id) REFERENCES public.unified_tickets(id) ON DELETE CASCADE;


--
-- Name: unified_ticket_messages unified_ticket_messages_internal_note_for_agent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_messages
    ADD CONSTRAINT unified_ticket_messages_internal_note_for_agent_id_fkey FOREIGN KEY (internal_note_for_agent_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: unified_ticket_messages unified_ticket_messages_read_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_messages
    ADD CONSTRAINT unified_ticket_messages_read_by_fkey FOREIGN KEY (read_by) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: unified_ticket_messages unified_ticket_messages_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_ticket_messages
    ADD CONSTRAINT unified_ticket_messages_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.unified_tickets(id) ON DELETE CASCADE;


--
-- Name: unified_tickets unified_tickets_assigned_to_agent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_tickets
    ADD CONSTRAINT unified_tickets_assigned_to_agent_id_fkey FOREIGN KEY (assigned_to_agent_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: unified_tickets unified_tickets_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_tickets
    ADD CONSTRAINT unified_tickets_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE SET NULL;


--
-- Name: unified_tickets unified_tickets_escalated_to_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_tickets
    ADD CONSTRAINT unified_tickets_escalated_to_fkey FOREIGN KEY (escalated_to) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: unified_tickets unified_tickets_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_tickets
    ADD CONSTRAINT unified_tickets_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.ticket_groups(id) ON DELETE SET NULL;


--
-- Name: unified_tickets unified_tickets_last_updated_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_tickets
    ADD CONSTRAINT unified_tickets_last_updated_by_user_id_fkey FOREIGN KEY (last_updated_by_user_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: unified_tickets unified_tickets_merchant_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_tickets
    ADD CONSTRAINT unified_tickets_merchant_parent_id_fkey FOREIGN KEY (merchant_parent_id) REFERENCES public.merchant_parents(id) ON DELETE SET NULL;


--
-- Name: unified_tickets unified_tickets_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_tickets
    ADD CONSTRAINT unified_tickets_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders_core(id) ON DELETE SET NULL;


--
-- Name: unified_tickets unified_tickets_parent_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_tickets
    ADD CONSTRAINT unified_tickets_parent_ticket_id_fkey FOREIGN KEY (parent_ticket_id) REFERENCES public.unified_tickets(id) ON DELETE SET NULL;


--
-- Name: unified_tickets unified_tickets_resolved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_tickets
    ADD CONSTRAINT unified_tickets_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: unified_tickets unified_tickets_rider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unified_tickets
    ADD CONSTRAINT unified_tickets_rider_id_fkey FOREIGN KEY (rider_id) REFERENCES public.riders(id) ON DELETE SET NULL;


--
-- Name: wallet_ledger wallet_ledger_performed_by_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE public.wallet_ledger
    ADD CONSTRAINT wallet_ledger_performed_by_id_fkey FOREIGN KEY (performed_by_id) REFERENCES public.system_users(id) ON DELETE SET NULL;


--
-- Name: wallet_ledger wallet_ledger_rider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE public.wallet_ledger
    ADD CONSTRAINT wallet_ledger_rider_id_fkey FOREIGN KEY (rider_id) REFERENCES public.riders(id) ON DELETE CASCADE;



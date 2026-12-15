-- Rollback for 0656_lock_data_api_to_server_roles.sql.
--
-- Restores the exact pre-0656 state captured from prod on 2026-12-15:
--   * RLS back OFF on the 305 tables 0656 switched on,
--   * EXECUTE back to PUBLIC/anon/authenticated on the 56 SECURITY DEFINER functions,
--   * ALL back to anon/authenticated on the 16 views,
--   * compat policies dropped.
-- WARNING: this re-opens every one of those objects to the public anon key.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['service_points', 'merchant_menu_categories', 'merchant_menu_item_variants',
                          'merchant_menu_item_customizations', 'merchant_menu_item_addons'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS compat_public_read ON public.%I', t);
    END IF;
  END LOOP;
  IF to_regclass('public.merchant_menu_categories') IS NOT NULL THEN
    DROP POLICY IF EXISTS compat_merchant_portal_insert ON public.merchant_menu_categories;
    DROP POLICY IF EXISTS compat_merchant_portal_update ON public.merchant_menu_categories;
  END IF;
END $$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'action_audit_log',
    'activity_logs',
    'admin_action_logs',
    'agent_activity_logs',
    'agent_availability_logs',
    'agent_break_logs',
    'agent_helpdesk_todos',
    'agent_profiles',
    'agent_status_segments',
    'agent_work_sessions',
    'attribute_definitions',
    'billing_delivery_rate_cards',
    'billing_delivery_slabs',
    'billing_discount_usages',
    'billing_discounts',
    'billing_packaging_slabs',
    'billing_platform_offers',
    'billing_pricing_rule_conditions',
    'billing_pricing_rules',
    'billing_ruleset_version',
    'billing_tax_configs',
    'blacklist_history',
    'cities',
    'city_vehicle_rules',
    'commission_audit_log',
    'commission_offers',
    'coredash_wallet_otp_challenges',
    'coupons',
    'cuisine_master',
    'customer_active_location',
    'customer_hidden_stores',
    'customer_order_notification_events',
    'customer_preferences',
    'customer_saved_journeys',
    'customer_service_block_history',
    'customer_service_blocks',
    'customer_services',
    'customer_store_bookmarks',
    'customer_veg_mode_preferences',
    'cxapp_state_grocery_home_layout',
    'dashboard_access',
    'dashboard_access_points',
    'delivery_assignments',
    'delivery_batch',
    'delivery_batch_orders',
    'delivery_demand_levels',
    'delivery_rate_card_distance_slabs',
    'delivery_rate_card_logs',
    'delivery_rate_card_time_slots',
    'delivery_rate_card_zones',
    'delivery_rate_cards',
    'delivery_rate_slabs',
    'delivery_special_days',
    'dispatch_batch_config',
    'dispatch_batch_decision_log',
    'districts',
    'divisions',
    'dynamic_pricing_rules',
    'email_otp_rate_limits',
    'eta_load_samples',
    'event_outbox',
    'expo_push_notification_logs',
    'flash_sale_redemptions',
    'food_order_pickup_verifications',
    'fraud_logs',
    'geo_billing_discount_bindings',
    'geo_pre_pickup_compensation',
    'geo_service_pricing_rules',
    'item_attributes',
    'item_variant_attributes',
    'learning_centre_videos',
    'ledger_accounts',
    'ledger_entries',
    'ledger_journals',
    'ledger_references',
    'location_logs_y2025m01',
    'merchant_action_otps',
    'merchant_bank_verification_payouts',
    'merchant_billing_overrides',
    'merchant_commission_invoices',
    'merchant_commission_offer',
    'merchant_item_modifier_groups',
    'merchant_menu_activity_log',
    'merchant_menu_addon_groups',
    'merchant_menu_addons',
    'merchant_menu_categories',
    'merchant_menu_category_availability',
    'merchant_menu_combo_components',
    'merchant_menu_combos',
    'merchant_menu_customization_groups',
    'merchant_menu_customization_options',
    'merchant_menu_dietary_tags',
    'merchant_menu_inventory',
    'merchant_menu_item_addons',
    'merchant_menu_item_approval_log',
    'merchant_menu_item_availability',
    'merchant_menu_item_change_requests',
    'merchant_menu_item_cuisines',
    'merchant_menu_item_customizations',
    'merchant_menu_item_images',
    'merchant_menu_item_ingredients',
    'merchant_menu_item_ranking',
    'merchant_menu_item_tags',
    'merchant_menu_item_variants',
    'merchant_menu_uploads',
    'merchant_menus',
    'merchant_modifier_groups',
    'merchant_modifier_options',
    'merchant_modifier_subscription_limits',
    'merchant_onboarding_document_types',
    'merchant_onboarding_tasks',
    'merchant_parent_status_history',
    'merchant_portal_activity_logs',
    'merchant_ranking_metrics',
    'merchant_sessions',
    'merchant_settlement_batches',
    'merchant_store_competitor_refresh_meta',
    'merchant_store_cuisines',
    'merchant_store_daily_analytics',
    'merchant_store_document_verification_logs',
    'merchant_store_media_files',
    'merchant_store_ratings',
    'merchant_store_registration_progress',
    'merchant_store_rush_windows',
    'merchant_store_self_delivery_riders',
    'merchant_store_status_change',
    'merchant_store_status_log',
    'merchant_store_type_document_map',
    'merchant_store_type_onboarding_flags',
    'merchant_store_upi_accounts',
    'merchant_subscription',
    'merchant_verification_attempts',
    'merchant_verification_limits',
    'merchant_wallet_credit_requests',
    'merchant_wallet_dues_payments',
    'offer_audit_log',
    'offer_category_mappings',
    'offer_combo_mappings',
    'offer_item_mappings',
    'offer_order_applied',
    'offer_usages',
    'offers',
    'onboarding_rule_policies',
    'onboarding_status_transitions',
    'order_bill_summary_versions',
    'order_cancellation_attributes',
    'order_charge_lines',
    'order_discount_lines',
    'order_donations',
    'order_eta_history',
    'order_eta_snapshots',
    'order_food_otp_audit',
    'order_food_otps',
    'order_item_commission_snapshots',
    'order_kitchen_timeline',
    'order_manual_status_history',
    'order_refund_items',
    'order_rider_assignment_events',
    'order_rider_assignments_current',
    'order_rider_recons',
    'order_rider_tracking',
    'order_tax_lines',
    'order_timelines',
    'order_tracking_tokens',
    'order_version_snapshots',
    'orders_core_backup',
    'orders_core_item_addons',
    'orders_core_items',
    'orders_core_payments',
    'orders_parcel',
    'orders_ride',
    'parcel_customer_pricing',
    'parent_area_manager_activity',
    'parent_area_managers',
    'payment_allocations',
    'payment_intents',
    'payment_transactions',
    'pending_orders',
    'permissions',
    'pickup_instructions',
    'pincode_post_offices',
    'pincodes',
    'platform_commission_defaults',
    'platform_commission_rules',
    'platform_food_acceptance_settings_by_store_type',
    'platform_order_acceptance_settings',
    'popular_locations',
    'post_offices',
    'pricing_rules',
    'raw_pincode_data',
    'referral_fulfillments',
    'referral_offer_city_rules',
    'referral_offers',
    'refund_intents',
    'refund_line_items',
    'refund_transactions',
    'regions',
    'restaurant_reports',
    'rider_activity_daily',
    'rider_activity_sessions',
    'rider_addresses',
    'rider_cancellation_policy',
    'rider_cancellation_policy_slabs',
    'rider_cancellation_service_blocks',
    'rider_dl_expiry_notifications',
    'rider_document_files',
    'rider_electronic_verify_attempts',
    'rider_eligibility_overrides',
    'rider_hot_zone_config',
    'rider_hot_zone_state',
    'rider_incentives',
    'rider_leg_pricing',
    'rider_location_events',
    'rider_location_history',
    'rider_negative_wallet_blocks',
    'rider_penalties',
    'rider_rate_cards',
    'rider_service_activation',
    'rider_service_eligibility_rules',
    'rider_tracking_points',
    'rider_waiting_decisions',
    'rider_wallet',
    'rider_wallet_freeze_history',
    'rider_working_location_history',
    'roles',
    'route_distance_cache',
    'schema_migrations',
    'service_points',
    'service_rules',
    'service_types',
    'states',
    'store_activity_feed',
    'store_delisting_logs',
    'store_onboarding_commission_config',
    'store_ranking_config',
    'store_ranking_config_history',
    'store_sessions',
    'store_staff',
    'store_type_config',
    'store_type_document_requirements',
    'store_verification_step_edits',
    'store_verification_step_rejection_history',
    'store_verification_step_rejections',
    'store_verification_steps',
    'supervisor_mappings',
    'tax_reversal_lines',
    'ticket_activity_audit',
    'ticket_agent_notification_settings',
    'ticket_agent_queue_assignments',
    'ticket_assignment_history',
    'ticket_assignment_queue',
    'ticket_attachments',
    'ticket_auto_assign_distribution',
    'ticket_automation_executions',
    'ticket_automation_jobs',
    'ticket_automation_logs',
    'ticket_automation_rule_actions',
    'ticket_automation_rule_conditions',
    'ticket_automation_rule_versions',
    'ticket_automation_rules',
    'ticket_compose_automation',
    'ticket_conversations',
    'ticket_custom_field_values',
    'ticket_custom_fields',
    'ticket_field_values',
    'ticket_message_reads',
    'ticket_message_typing',
    'ticket_notification_automation',
    'ticket_notifications',
    'ticket_priorities',
    'ticket_queue_auto_assign_settings',
    'ticket_response_templates',
    'ticket_routing_rules',
    'ticket_saved_filters',
    'ticket_sla_policies',
    'ticket_statuses',
    'tpl_inbound_orders',
    'tpl_order_requests',
    'tpl_order_status_updates',
    'tpl_order_sync_log',
    'tpl_provider_capabilities',
    'tpl_providers',
    'unified_ticket_activity_audit',
    'user_app_category',
    'user_data',
    'user_device_sessions',
    'user_sessions',
    'vehicle_service_mapping',
    'verification_audit_logs',
    'verification_documents',
    'verification_events',
    'verification_files',
    'verification_manual_reviews',
    'verification_provider_health',
    'verification_provider_payloads',
    'verification_requests',
    'verification_retry_queue',
    'verification_webhooks',
    'wallet_credit_requests',
    'wallet_ledger_0',
    'wallet_ledger_1',
    'wallet_ledger_2',
    'wallet_ledger_3',
    'withdrawal_invoice_items',
    'withdrawal_invoices'
  ] LOOP
    IF to_regclass('public.' || quote_ident(t)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', t);
    END IF;
  END LOOP;
END $$;

GRANT EXECUTE ON FUNCTION public.cascade_purge_merchant_parent_data(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cascade_purge_merchant_store_data(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_user_permission(bigint,access_module,permission_action,service_type) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.close_and_open_merchant_payout_cycle(bigint,merchant_payout_cycle_close_reason,bigint,bigint,bigint,timestamp with time zone) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compute_merchant_payout_cycle_snapshot(bigint,timestamp with time zone,timestamp with time zone) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.convert_food_order_otp_to_rto(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.customer_wallet_credit(bigint,numeric,wallet_transaction_type,text,text,text,text,text,jsonb,customer_wallet_balance_lot_type,timestamp with time zone) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.customer_wallet_debit(bigint,numeric,wallet_transaction_type,text,text,text,text,jsonb,boolean) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.customer_wallet_expire_due_lots(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.customer_wallet_lock_amount(bigint,numeric) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.customer_wallet_reset_monthly_topup_if_needed(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.customer_wallet_unlock_amount(bigint,numeric) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_open_merchant_payout_cycle(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_rider_location_events_partitions(integer,integer) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_food_order_otp(bigint,text) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_unique_order_otps(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_customer_profile(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_or_create_customer_wallet_settings(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_or_create_customer_wallet(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_or_create_merchant_wallet(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_order_details(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_parent_active_stores(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_provider_config(order_source_type) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_provider_config(provider_type) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_store_menu(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_store_operating_hours_for_day(bigint,day_of_week) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_user_areas(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_user_permissions(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gm_approve_execution(bigint,bigint,text) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gm_execute_order_cancellation(bigint,bigint,text,text,text,bigint,numeric,text,bigint,text) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gm_execute_rule(gm_rule_scenario_type,bigint,bigint,text,text,text,bigint,text,numeric,bigint,text,boolean) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merchant_wallet_complete_withdrawal(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merchant_wallet_credit_to_locked(bigint,numeric,bigint,text,numeric,numeric,numeric,text,jsonb) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merchant_wallet_credit(bigint,numeric,wallet_transaction_category,wallet_balance_type,wallet_reference_type,bigint,text,text,jsonb) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merchant_wallet_debit(bigint,numeric,wallet_transaction_category,wallet_balance_type,wallet_reference_type,bigint,text,text,jsonb) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merchant_wallet_fail_withdrawal(bigint,text) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merchant_wallet_reconcile(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merchant_wallet_release_expired_locks() TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merchant_wallet_release_locked(bigint,numeric,bigint,text,text) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_apply_cancellation(bigint,bigint,payment_order_milestone,payment_cancelled_by,numeric,bigint,text) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_approve_merchant_payout(bigint,bigint,text) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_audit_log(payment_audit_action,text,bigint,bigint,jsonb,jsonb,text) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_complete_merchant_payout(bigint,text,bigint,text) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_freeze_merchant_wallet(bigint,text,bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_process_delivered_settlement(bigint,bigint,bigint,numeric,numeric,numeric,numeric,bigint,text) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_process_refund_reversal(bigint,numeric,text,bigint,text) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_reject_merchant_payout(bigint,bigint,text) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_release_due_locked_balances(integer) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_retry_failed_payout(bigint,bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_run_daily_reconciliation(date) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_unfreeze_merchant_wallet(bigint,bigint,text) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.payment_unfreeze_merchant_wallet(bigint,bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_rider_location_events(integer) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_merchant_store_transactional_data(text,bigint,boolean) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_order_settlement_cancellation_compensation(bigint) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_customer_wallet_settings(bigint,boolean,numeric,numeric) TO PUBLIC, anon, authenticated;

GRANT ALL ON public.active_system_users TO anon, authenticated;
GRANT ALL ON public.blacklist_current_status TO anon, authenticated;
GRANT ALL ON public.duty_current_status TO anon, authenticated;
GRANT ALL ON public.merchant_plan_usage TO anon, authenticated;
GRANT ALL ON public.order_rider_assignment_order_summary TO anon, authenticated;
GRANT ALL ON public.order_rider_tracking_latest TO anon, authenticated;
GRANT ALL ON public.permission_matrix TO anon, authenticated;
GRANT ALL ON public.rider_leaderboard TO anon, authenticated;
GRANT ALL ON public.rider_live_locations TO anon, authenticated;
GRANT ALL ON public.rider_performance_summary TO anon, authenticated;
GRANT ALL ON public.store_live_status TO anon, authenticated;
GRANT ALL ON public.v_gm_rule_execution_report TO anon, authenticated;
GRANT ALL ON public.v_order_core_payments_latest TO anon, authenticated;
GRANT ALL ON public.v_order_domain_food TO anon, authenticated;
GRANT ALL ON public.v_verification_current_status TO anon, authenticated;
GRANT ALL ON public.v_verification_statistics TO anon, authenticated;

-- =========================================================================
-- Migration 020: Enable Replica Identity Full on Notifications Table
-- Payment Desk (v2) - INDFURN & VINMORE
-- Ensure Supabase Realtime delivers filtered UPDATE events on public.notifications
-- so auto-resolved notifications clear live from the Bell & App Badge with zero reload.
-- Idempotent & safe to run repeatedly in Supabase SQL Editor.
-- =========================================================================

ALTER TABLE public.notifications REPLICA IDENTITY FULL;

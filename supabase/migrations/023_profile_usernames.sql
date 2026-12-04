-- =========================================================================
-- Migration 023: Add Unique Login Username to Profiles (Backfilled from Email)
-- Payment Desk (v2) - INDFURN & VINMORE
-- Idempotent & safe to run repeatedly in Supabase SQL Editor.
-- =========================================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS username TEXT;

-- Backfill username for existing users from their auth.users email prefix (lowercased, deduplicated safely)
DO $$
DECLARE
  r RECORD;
  v_base TEXT;
  v_candidate TEXT;
  v_suffix INTEGER;
BEGIN
  FOR r IN
    SELECT p.id, u.email
    FROM public.profiles p
    JOIN auth.users u ON u.id = p.id
    WHERE (p.username IS NULL OR btrim(p.username) = '')
      AND u.email IS NOT NULL
    ORDER BY p.created_at ASC
  LOOP
    -- Lowercase BEFORE stripping, and keep within the app's 3-32 character rule (room left for a suffix)
    v_base := left(regexp_replace(lower(split_part(r.email, '@', 1)), '[^a-z0-9._-]', '', 'g'), 28);
    IF v_base = '' THEN
      v_base := 'user';
    ELSIF length(v_base) < 3 THEN
      v_base := rpad(v_base, 3, '0');
    END IF;

    v_candidate := v_base;
    v_suffix := 1;
    WHILE EXISTS (
      SELECT 1
      FROM public.profiles
      WHERE id <> r.id
        AND lower(btrim(username)) = v_candidate
    ) LOOP
      v_suffix := v_suffix + 1;
      v_candidate := v_base || v_suffix::text;
    END LOOP;

    UPDATE public.profiles
    SET username = v_candidate
    WHERE id = r.id;
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_username_unique
  ON public.profiles (LOWER(btrim(username)))
  WHERE username IS NOT NULL AND btrim(username) <> '';

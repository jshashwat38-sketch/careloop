-- CareLoop Production Schema: Auth, Households, Normalized Data, RLS, RPCs, Private Storage & Realtime
-- Safe to run on an existing project (uses IF NOT EXISTS, CREATE OR REPLACE, DROP POLICY IF EXISTS).
-- Leaves legacy public.careloop_households table and 'careloop-media' bucket untouched.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- =========================================================
-- 1. CORE TABLES
-- =========================================================

CREATE TABLE IF NOT EXISTS public.households (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL DEFAULT 'My Family',
  pairing_code text UNIQUE,
  pairing_code_expires_at timestamptz,
  freq_times jsonb NOT NULL DEFAULT '{"OD":["08:00"],"HS":["21:00"],"NOON":["14:00"],"BD":["08:00","20:00"],"TDS":["08:00","14:00","20:00"],"QID":["08:00","12:00","16:00","20:00"]}'::jsonb,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.parents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  nickname text NOT NULL DEFAULT '',
  name text NOT NULL,
  age integer CHECK (age IS NULL OR (age >= 1 AND age <= 130)),
  conditions text[] NOT NULL DEFAULT '{}',
  language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi')),
  color text NOT NULL DEFAULT '#1F4D45',
  doctor_name text NOT NULL DEFAULT '',
  doctor_phone text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  last_active_at timestamptz DEFAULT now(),
  inactivity_hours integer NOT NULL DEFAULT 12 CHECK (inactivity_hours >= 1 AND inactivity_hours <= 168),
  inactivity_alerted_for_active_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.household_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('family', 'parent')),
  parent_id uuid REFERENCES public.parents(id) ON DELETE SET NULL,
  display_name text NOT NULL DEFAULT '',
  email text,
  joined_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (household_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  name text NOT NULL,
  relation text NOT NULL DEFAULT 'Family',
  phone text NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.medicines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  parent_id uuid NOT NULL REFERENCES public.parents(id) ON DELETE CASCADE,
  name text NOT NULL,
  generic_name text,
  dose text NOT NULL DEFAULT '1 tablet',
  times text[] NOT NULL DEFAULT ARRAY['08:00']::text[],
  food text NOT NULL DEFAULT 'after' CHECK (food IN ('before', 'after', 'with')),
  color text NOT NULL DEFAULT '#F3F2EE',
  shape text NOT NULL DEFAULT 'round' CHECK (shape IN ('round', 'oval', 'capsule')),
  photo_required boolean NOT NULL DEFAULT true,
  stock integer NOT NULL DEFAULT 30 CHECK (stock >= 0),
  source text NOT NULL DEFAULT 'manual',
  end_date text,
  notes text NOT NULL DEFAULT '',
  onemg_url text,
  onemg_product_name text,
  onemg_query text,
  onemg_mode text,
  onemg_checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.dose_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  parent_id uuid NOT NULL REFERENCES public.parents(id) ON DELETE CASCADE,
  medicine_id uuid REFERENCES public.medicines(id) ON DELETE SET NULL,
  medicine_name text,
  dose_date text NOT NULL,
  scheduled_time text NOT NULL,
  status text NOT NULL CHECK (status IN ('taken_video', 'taken_photo', 'taken', 'taken_no_video', 'taken_no_photo', 'snoozed', 'skipped', 'missed')),
  reason text NOT NULL DEFAULT '',
  snooze_count integer NOT NULL DEFAULT 0,
  snoozed_until timestamptz,
  video_path text,
  thumb_path text,
  thumb_hash text,
  reuse_flag boolean NOT NULL DEFAULT false,
  captured_at timestamptz,
  capture_source text,
  duration integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.vitals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  parent_id uuid NOT NULL REFERENCES public.parents(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('bp', 'sugar')),
  systolic integer,
  diastolic integer,
  value integer,
  context text CHECK (context IS NULL OR context IN ('fasting', 'after_food')),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.escalations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES public.parents(id) ON DELETE CASCADE,
  message text NOT NULL,
  type text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.prescriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES public.parents(id) ON DELETE CASCADE,
  image_path text,
  doctor_name text NOT NULL DEFAULT '',
  rx_date text,
  ai_result jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES public.parents(id) ON DELETE SET NULL,
  consent_type text NOT NULL DEFAULT 'dose_video',
  policy_version text NOT NULL,
  language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi')),
  accepted_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ai_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid REFERENCES public.households(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  endpoint text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- =========================================================
-- 2. INDEXES & TRIGGERS
-- =========================================================

CREATE INDEX IF NOT EXISTS idx_household_members_user ON public.household_members (user_id);
CREATE INDEX IF NOT EXISTS idx_household_members_household ON public.household_members (household_id);
CREATE INDEX IF NOT EXISTS idx_parents_household ON public.parents (household_id);
CREATE INDEX IF NOT EXISTS idx_contacts_household ON public.contacts (household_id);
CREATE INDEX IF NOT EXISTS idx_medicines_household_parent ON public.medicines (household_id, parent_id);
CREATE INDEX IF NOT EXISTS idx_dose_logs_household_date ON public.dose_logs (household_id, dose_date DESC);
CREATE INDEX IF NOT EXISTS idx_dose_logs_parent_date ON public.dose_logs (parent_id, dose_date DESC);
CREATE UNIQUE INDEX IF NOT EXISTS dose_logs_unique_slot_idx
  ON public.dose_logs (household_id, parent_id, medicine_id, dose_date, scheduled_time)
  WHERE medicine_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_vitals_household_recorded ON public.vitals (household_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_escalations_household_occurred ON public.escalations (household_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_prescriptions_household_created ON public.prescriptions (household_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_consents_household_user ON public.consents (household_id, user_id);
CREATE UNIQUE INDEX IF NOT EXISTS consents_unique_idx
  ON public.consents (household_id, user_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), consent_type, policy_version);
CREATE INDEX IF NOT EXISTS idx_ai_calls_user_created ON public.ai_calls (user_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_households_updated_at ON public.households;
CREATE TRIGGER trg_households_updated_at
  BEFORE UPDATE ON public.households
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_parents_updated_at ON public.parents;
CREATE TRIGGER trg_parents_updated_at
  BEFORE UPDATE ON public.parents
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_contacts_updated_at ON public.contacts;
CREATE TRIGGER trg_contacts_updated_at
  BEFORE UPDATE ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_medicines_updated_at ON public.medicines;
CREATE TRIGGER trg_medicines_updated_at
  BEFORE UPDATE ON public.medicines
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_dose_logs_updated_at ON public.dose_logs;
CREATE TRIGGER trg_dose_logs_updated_at
  BEFORE UPDATE ON public.dose_logs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Prevent members from escalating their own role or reassigning household_id/user_id via direct UPDATE
CREATE OR REPLACE FUNCTION public.guard_household_member_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('app.bypass_member_guard', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF current_setting('role', true) <> 'service_role' AND auth.uid() IS NOT NULL THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.household_id IS DISTINCT FROM OLD.household_id
       OR NEW.role IS DISTINCT FROM OLD.role THEN
      RAISE EXCEPTION 'Cannot modify member user, household, or role directly';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_household_member_update ON public.household_members;
CREATE TRIGGER trg_guard_household_member_update
  BEFORE UPDATE ON public.household_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_household_member_update();

-- =========================================================
-- 3. SECURITY-DEFINER HELPERS
-- =========================================================

CREATE OR REPLACE FUNCTION public.try_uuid(p_text text)
RETURNS uuid
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN p_text::uuid
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION public.is_member(p_household_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_household_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.household_members hm
      WHERE hm.household_id = p_household_id
        AND hm.user_id = auth.uid()
    );
$$;

CREATE OR REPLACE FUNCTION public.generate_unique_pairing_code()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text;
  v_tries integer := 0;
BEGIN
  LOOP
    v_tries := v_tries + 1;
    v_code := lpad((floor(random() * 900000) + 100000)::int::text, 6, '0');
    IF NOT EXISTS (SELECT 1 FROM public.households h WHERE h.pairing_code = v_code) THEN
      RETURN v_code;
    END IF;
    IF v_tries > 30 THEN
      RAISE EXCEPTION 'Could not generate a unique pairing code';
    END IF;
  END LOOP;
END;
$$;

-- =========================================================
-- 4. ROW LEVEL SECURITY POLICIES
-- =========================================================

ALTER TABLE public.households ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.household_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.medicines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dose_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vitals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.escalations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prescriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_calls ENABLE ROW LEVEL SECURITY;

-- households
DROP POLICY IF EXISTS "households_select_member" ON public.households;
CREATE POLICY "households_select_member"
  ON public.households FOR SELECT
  TO authenticated
  USING (public.is_member(id));

DROP POLICY IF EXISTS "households_update_family" ON public.households;
CREATE POLICY "households_update_family"
  ON public.households FOR UPDATE
  TO authenticated
  USING (
    public.is_member(id)
    AND EXISTS (
      SELECT 1 FROM public.household_members hm
      WHERE hm.household_id = households.id
        AND hm.user_id = auth.uid()
        AND hm.role = 'family'
    )
  )
  WITH CHECK (
    public.is_member(id)
    AND EXISTS (
      SELECT 1 FROM public.household_members hm
      WHERE hm.household_id = households.id
        AND hm.user_id = auth.uid()
        AND hm.role = 'family'
    )
  );

-- household_members (inserts happen via SECURITY DEFINER RPCs only)
DROP POLICY IF EXISTS "household_members_select_member" ON public.household_members;
CREATE POLICY "household_members_select_member"
  ON public.household_members FOR SELECT
  TO authenticated
  USING (public.is_member(household_id));

DROP POLICY IF EXISTS "household_members_update_self" ON public.household_members;
CREATE POLICY "household_members_update_self"
  ON public.household_members FOR UPDATE
  TO authenticated
  USING (public.is_member(household_id) AND user_id = auth.uid())
  WITH CHECK (public.is_member(household_id) AND user_id = auth.uid());

DROP POLICY IF EXISTS "household_members_delete_self" ON public.household_members;
CREATE POLICY "household_members_delete_self"
  ON public.household_members FOR DELETE
  TO authenticated
  USING (public.is_member(household_id) AND user_id = auth.uid());

-- parents
DROP POLICY IF EXISTS "parents_all_member" ON public.parents;
CREATE POLICY "parents_all_member"
  ON public.parents FOR ALL
  TO authenticated
  USING (public.is_member(household_id))
  WITH CHECK (public.is_member(household_id));

-- contacts
DROP POLICY IF EXISTS "contacts_all_member" ON public.contacts;
CREATE POLICY "contacts_all_member"
  ON public.contacts FOR ALL
  TO authenticated
  USING (public.is_member(household_id))
  WITH CHECK (public.is_member(household_id));

-- medicines
DROP POLICY IF EXISTS "medicines_all_member" ON public.medicines;
CREATE POLICY "medicines_all_member"
  ON public.medicines FOR ALL
  TO authenticated
  USING (public.is_member(household_id))
  WITH CHECK (public.is_member(household_id));

-- dose_logs
DROP POLICY IF EXISTS "dose_logs_all_member" ON public.dose_logs;
CREATE POLICY "dose_logs_all_member"
  ON public.dose_logs FOR ALL
  TO authenticated
  USING (public.is_member(household_id))
  WITH CHECK (public.is_member(household_id));

-- vitals
DROP POLICY IF EXISTS "vitals_all_member" ON public.vitals;
CREATE POLICY "vitals_all_member"
  ON public.vitals FOR ALL
  TO authenticated
  USING (public.is_member(household_id))
  WITH CHECK (public.is_member(household_id));

-- escalations
DROP POLICY IF EXISTS "escalations_all_member" ON public.escalations;
CREATE POLICY "escalations_all_member"
  ON public.escalations FOR ALL
  TO authenticated
  USING (public.is_member(household_id))
  WITH CHECK (public.is_member(household_id));

-- prescriptions
DROP POLICY IF EXISTS "prescriptions_all_member" ON public.prescriptions;
CREATE POLICY "prescriptions_all_member"
  ON public.prescriptions FOR ALL
  TO authenticated
  USING (public.is_member(household_id))
  WITH CHECK (public.is_member(household_id));

-- consents
DROP POLICY IF EXISTS "consents_select_member" ON public.consents;
CREATE POLICY "consents_select_member"
  ON public.consents FOR SELECT
  TO authenticated
  USING (public.is_member(household_id));

DROP POLICY IF EXISTS "consents_insert_self" ON public.consents;
CREATE POLICY "consents_insert_self"
  ON public.consents FOR INSERT
  TO authenticated
  WITH CHECK (public.is_member(household_id) AND user_id = auth.uid());

DROP POLICY IF EXISTS "consents_update_self" ON public.consents;
CREATE POLICY "consents_update_self"
  ON public.consents FOR UPDATE
  TO authenticated
  USING (public.is_member(household_id) AND user_id = auth.uid())
  WITH CHECK (public.is_member(household_id) AND user_id = auth.uid());

DROP POLICY IF EXISTS "consents_delete_self" ON public.consents;
CREATE POLICY "consents_delete_self"
  ON public.consents FOR DELETE
  TO authenticated
  USING (public.is_member(household_id) AND user_id = auth.uid());

-- ai_calls
DROP POLICY IF EXISTS "ai_calls_select_self" ON public.ai_calls;
CREATE POLICY "ai_calls_select_self"
  ON public.ai_calls FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() AND (household_id IS NULL OR public.is_member(household_id)));

DROP POLICY IF EXISTS "ai_calls_insert_self" ON public.ai_calls;
CREATE POLICY "ai_calls_insert_self"
  ON public.ai_calls FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid() AND (household_id IS NULL OR public.is_member(household_id)));

-- =========================================================
-- 5. RPCs (PAIRING, HOUSEHOLD CREATION & ACCOUNT DELETION)
-- =========================================================

CREATE OR REPLACE FUNCTION public.create_household(name text, display_name text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  v_uid uuid := auth.uid();
  v_is_anon boolean := coalesce((auth.jwt()->>'is_anonymous')::boolean, false);
  v_email text := nullif(trim(coalesce(auth.jwt()->>'email', '')), '');
  v_name text := coalesce(nullif(trim(name), ''), 'My Family');
  v_display text := coalesce(nullif(trim(display_name), ''), split_part(coalesce(v_email, 'Family'), '@', 1), 'Family');
  v_existing public.households%ROWTYPE;
  v_created public.households%ROWTYPE;
  v_code text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF v_is_anon THEN
    RAISE EXCEPTION 'Sign in with email or Google to create a family household';
  END IF;

  -- If user already has a family household, return it cleanly instead of duplicating
  SELECT h.*
  INTO v_existing
  FROM public.households h
  JOIN public.household_members hm ON hm.household_id = h.id
  WHERE hm.user_id = v_uid
    AND hm.role = 'family'
  ORDER BY hm.joined_at ASC
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'id', v_existing.id,
      'name', v_existing.name,
      'pairing_code', v_existing.pairing_code,
      'pairing_code_expires_at', v_existing.pairing_code_expires_at,
      'freq_times', v_existing.freq_times,
      'already_existed', true
    );
  END IF;

  v_code := public.generate_unique_pairing_code();

  INSERT INTO public.households (name, pairing_code, pairing_code_expires_at, created_by)
  VALUES (v_name, v_code, now() + interval '24 hours', v_uid)
  RETURNING * INTO v_created;

  INSERT INTO public.household_members (household_id, user_id, role, display_name, email)
  VALUES (v_created.id, v_uid, 'family', v_display, v_email);

  RETURN jsonb_build_object(
    'id', v_created.id,
    'name', v_created.name,
    'pairing_code', v_created.pairing_code,
    'pairing_code_expires_at', v_created.pairing_code_expires_at,
    'freq_times', v_created.freq_times,
    'already_existed', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.regenerate_pairing_code(household_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  v_uid uuid := auth.uid();
  v_hid uuid := household_id;
  v_code text;
  v_updated public.households%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF v_hid IS NULL THEN
    RAISE EXCEPTION 'Missing household_id';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.household_members hm
    WHERE hm.household_id = v_hid
      AND hm.user_id = v_uid
      AND hm.role = 'family'
  ) THEN
    RAISE EXCEPTION 'Only family members can regenerate pairing codes';
  END IF;

  v_code := public.generate_unique_pairing_code();

  UPDATE public.households h
  SET pairing_code = v_code,
      pairing_code_expires_at = now() + interval '24 hours',
      updated_at = now()
  WHERE h.id = v_hid
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Household not found';
  END IF;

  RETURN jsonb_build_object(
    'household_id', v_updated.id,
    'pairing_code', v_updated.pairing_code,
    'pairing_code_expires_at', v_updated.pairing_code_expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.join_household_with_code(code text, role text, display_name text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  v_uid uuid := auth.uid();
  v_is_anon boolean := coalesce((auth.jwt()->>'is_anonymous')::boolean, false);
  v_email text := nullif(trim(coalesce(auth.jwt()->>'email', '')), '');
  v_code text := regexp_replace(coalesce(code, ''), '\D', '', 'g');
  v_role text := lower(trim(coalesce(role, '')));
  v_display text := trim(coalesce(display_name, ''));
  v_household public.households%ROWTYPE;
  v_member public.household_members%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF v_role NOT IN ('family', 'parent') THEN
    RAISE EXCEPTION 'Role must be family or parent';
  END IF;
  IF v_role = 'family' AND v_is_anon THEN
    RAISE EXCEPTION 'Family members must sign in before joining a household';
  END IF;
  IF length(v_code) <> 6 THEN
    RAISE EXCEPTION 'Enter the 6-digit pairing code from your family';
  END IF;

  SELECT h.*
  INTO v_household
  FROM public.households h
  WHERE h.pairing_code = v_code
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pairing code not found. Please check with your family.';
  END IF;

  IF v_household.pairing_code_expires_at IS NULL OR v_household.pairing_code_expires_at < now() THEN
    RAISE EXCEPTION 'This pairing code has expired. Ask your family for a new code.';
  END IF;

  IF v_display = '' THEN
    v_display := CASE
      WHEN v_role = 'family' THEN coalesce(nullif(split_part(coalesce(v_email, ''), '@', 1), ''), 'Family')
      ELSE 'Parent'
    END;
  END IF;

  PERFORM set_config('app.bypass_member_guard', 'on', true);

  IF v_role = 'parent' THEN
    DELETE FROM public.household_members hm
    WHERE hm.user_id = v_uid
      AND hm.role = 'parent'
      AND hm.household_id <> v_household.id;
  END IF;

  INSERT INTO public.household_members (household_id, user_id, role, display_name, email)
  VALUES (v_household.id, v_uid, v_role, v_display, CASE WHEN v_role = 'family' THEN v_email ELSE NULL END)
  ON CONFLICT (household_id, user_id)
  DO UPDATE SET
    role = EXCLUDED.role,
    display_name = CASE WHEN EXCLUDED.display_name <> '' THEN EXCLUDED.display_name ELSE public.household_members.display_name END,
    email = coalesce(EXCLUDED.email, public.household_members.email)
  RETURNING * INTO v_member;

  RETURN jsonb_build_object(
    'household_id', v_household.id,
    'household_name', v_household.name,
    'role', v_member.role,
    'parent_id', v_member.parent_id,
    'display_name', v_member.display_name
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_my_account_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_hids uuid[];
  v_hid uuid;
  v_deleted_households uuid[] := ARRAY[]::uuid[];
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT coalesce(array_agg(DISTINCT hm.household_id), ARRAY[]::uuid[])
  INTO v_hids
  FROM public.household_members hm
  WHERE hm.user_id = v_uid;

  DELETE FROM public.consents WHERE user_id = v_uid;
  DELETE FROM public.ai_calls WHERE user_id = v_uid;
  DELETE FROM public.household_members WHERE user_id = v_uid;

  FOREACH v_hid IN ARRAY v_hids LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM public.household_members hm
      WHERE hm.household_id = v_hid
        AND hm.role = 'family'
    ) THEN
      DELETE FROM public.households WHERE id = v_hid;
      v_deleted_households := array_append(v_deleted_households, v_hid);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'deleted_household_ids', to_jsonb(v_deleted_households)
  );
END;
$$;

-- =========================================================
-- 6. PERMISSIONS
-- =========================================================

GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, UPDATE ON public.households TO authenticated;
GRANT SELECT, UPDATE, DELETE ON public.household_members TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.parents TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.contacts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.medicines TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.dose_logs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.vitals TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.escalations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.prescriptions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.consents TO authenticated;
GRANT SELECT, INSERT ON public.ai_calls TO authenticated;

REVOKE ALL ON FUNCTION public.try_uuid(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_member(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.generate_unique_pairing_code() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_household(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.regenerate_pairing_code(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.join_household_with_code(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_my_account_data() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.try_uuid(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_member(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_household(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.regenerate_pairing_code(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.join_household_with_code(text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_my_account_data() TO authenticated;

-- =========================================================
-- 7. PRIVATE STORAGE BUCKETS & FOLDER-LEVEL RLS
-- =========================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES
  ('dose-videos', 'dose-videos', false, 20971520),
  ('prescriptions', 'prescriptions', false, 10485760)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit;

DROP POLICY IF EXISTS "CareLoop private storage select" ON storage.objects;
CREATE POLICY "CareLoop private storage select"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id IN ('dose-videos', 'prescriptions')
    AND public.is_member(public.try_uuid((storage.foldername(name))[1]))
  );

DROP POLICY IF EXISTS "CareLoop private storage insert" ON storage.objects;
CREATE POLICY "CareLoop private storage insert"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id IN ('dose-videos', 'prescriptions')
    AND public.is_member(public.try_uuid((storage.foldername(name))[1]))
  );

DROP POLICY IF EXISTS "CareLoop private storage update" ON storage.objects;
CREATE POLICY "CareLoop private storage update"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id IN ('dose-videos', 'prescriptions')
    AND public.is_member(public.try_uuid((storage.foldername(name))[1]))
  )
  WITH CHECK (
    bucket_id IN ('dose-videos', 'prescriptions')
    AND public.is_member(public.try_uuid((storage.foldername(name))[1]))
  );

DROP POLICY IF EXISTS "CareLoop private storage delete" ON storage.objects;
CREATE POLICY "CareLoop private storage delete"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id IN ('dose-videos', 'prescriptions')
    AND public.is_member(public.try_uuid((storage.foldername(name))[1]))
  );

-- =========================================================
-- 8. REALTIME PUBLICATION
-- =========================================================

ALTER TABLE public.dose_logs REPLICA IDENTITY FULL;
ALTER TABLE public.escalations REPLICA IDENTITY FULL;
ALTER TABLE public.vitals REPLICA IDENTITY FULL;

DO $$
DECLARE
  v_table text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_table IN ARRAY ARRAY['dose_logs', 'escalations', 'vitals'] LOOP
      IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = v_table
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_table);
      END IF;
    END LOOP;
  END IF;
END $$;

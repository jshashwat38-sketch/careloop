-- CareLoop Supabase Schema
CREATE TABLE IF NOT EXISTS public.careloop_households (
  family_code TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.careloop_households ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow public read careloop_households" ON public.careloop_households;
CREATE POLICY "Allow public read careloop_households"
  ON public.careloop_households FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Allow public insert careloop_households" ON public.careloop_households;
CREATE POLICY "Allow public insert careloop_households"
  ON public.careloop_households FOR INSERT
  WITH CHECK (true);

DROP POLICY IF EXISTS "Allow public update careloop_households" ON public.careloop_households;
CREATE POLICY "Allow public update careloop_households"
  ON public.careloop_households FOR UPDATE
  USING (true) WITH CHECK (true);

INSERT INTO storage.buckets (id, name, public)
VALUES ('careloop-media', 'careloop-media', true)
ON CONFLICT (id) DO UPDATE SET public = true;

DROP POLICY IF EXISTS "Public read careloop-media" ON storage.objects;
CREATE POLICY "Public read careloop-media"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'careloop-media');

DROP POLICY IF EXISTS "Public upload careloop-media" ON storage.objects;
CREATE POLICY "Public upload careloop-media"
  ON storage.objects FOR INSERT
  WITH CHECK (bucket_id = 'careloop-media');

DROP POLICY IF EXISTS "Public update careloop-media" ON storage.objects;
CREATE POLICY "Public update careloop-media"
  ON storage.objects FOR UPDATE
  USING (bucket_id = 'careloop-media');

DROP POLICY IF EXISTS "Public delete careloop-media" ON storage.objects;
CREATE POLICY "Public delete careloop-media"
  ON storage.objects FOR DELETE
  USING (bucket_id = 'careloop-media');

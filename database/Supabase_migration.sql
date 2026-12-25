-- SharedMusic tracks bővítése: előadó, album és automatikusan felismert hossz.
-- Futtasd egyszer a Supabase SQL Editorban, mielőtt az új PC-s verziót indítod.
ALTER TABLE public.tracks
    ADD COLUMN IF NOT EXISTS artist text,
    ADD COLUMN IF NOT EXISTS album text,
    ADD COLUMN IF NOT EXISTS duration_seconds integer;

-- A műfaj a továbbiakban opcionális mező; a hozzáadási dátumot a szerver tölti ki.
ALTER TABLE public.tracks
    ALTER COLUMN genre DROP NOT NULL,
    ALTER COLUMN created_at SET DEFAULT now();

UPDATE public.tracks
SET created_at = now()
WHERE created_at IS NULL;

-- Az újonnan regisztrált profilok alapértelmezés szerint nyilvánosak.
ALTER TABLE public.profiles
    ALTER COLUMN is_public SET DEFAULT true;

UPDATE public.profiles
SET is_public = true
WHERE is_public IS NULL;

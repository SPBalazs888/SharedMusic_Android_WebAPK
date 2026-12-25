-- SharedMusic: saját profilbeállítások megbízható mentése mobilról és PC-ről.
-- Futtasd le egyszer a Supabase Dashboard -> SQL Editor felületén.
-- A policy csak a bejelentkezett felhasználó SAJÁT profiles sorának módosítását engedi.
-- A meglévő SELECT szabályokat nem változtatja meg.

GRANT UPDATE ON TABLE public.profiles TO authenticated;

DROP POLICY IF EXISTS "SharedMusic users update own profile" ON public.profiles;
CREATE POLICY "SharedMusic users update own profile"
ON public.profiles
FOR UPDATE
TO authenticated
USING (id = auth.uid())
WITH CHECK (id = auth.uid());

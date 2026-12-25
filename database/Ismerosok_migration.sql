-- SharedMusic kölcsönös ismerősök és zenei könyvtár-hozzáférés
-- Supabase SQL Editorben futtasd le ezt a migrációt.
BEGIN;
CREATE TABLE IF NOT EXISTS public.friend_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_user uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  to_user uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_user <> to_user)
);
CREATE UNIQUE INDEX IF NOT EXISTS friend_requests_pending_pair
  ON public.friend_requests(from_user,to_user) WHERE status='pending';

CREATE TABLE IF NOT EXISTS public.friendships (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  friend_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,friend_id), CHECK(user_id <> friend_id)
);
ALTER TABLE public.friend_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.friendships ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "friend requests visible to participants" ON public.friend_requests;
CREATE POLICY "friend requests visible to participants" ON public.friend_requests FOR SELECT TO authenticated
  USING(from_user=auth.uid() OR to_user=auth.uid());
DROP POLICY IF EXISTS "friend request sender insert" ON public.friend_requests;
CREATE POLICY "friend request sender insert" ON public.friend_requests FOR INSERT TO authenticated
  WITH CHECK(from_user=auth.uid() AND status='pending');
DROP POLICY IF EXISTS "friend request recipient update" ON public.friend_requests;
CREATE POLICY "friend request recipient update" ON public.friend_requests FOR UPDATE TO authenticated
  USING(to_user=auth.uid() AND status='pending') WITH CHECK(to_user=auth.uid() AND status='declined');

DROP POLICY IF EXISTS "friendships read own" ON public.friendships;
CREATE POLICY "friendships read own" ON public.friendships FOR SELECT TO authenticated USING(user_id=auth.uid());
DROP POLICY IF EXISTS "friendships insert own" ON public.friendships;
DROP POLICY IF EXISTS "friendships delete own" ON public.friendships;

CREATE OR REPLACE FUNCTION public.accept_friend_request(request_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r public.friend_requests;
BEGIN
 SELECT * INTO r FROM public.friend_requests WHERE id=request_id AND to_user=auth.uid() AND status='pending' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nincs elfogadható ismerős-kérelem.'; END IF;
  UPDATE public.friend_requests SET status='accepted' WHERE id=r.id;
  INSERT INTO public.friendships(user_id,friend_id) VALUES(r.from_user,r.to_user),(r.to_user,r.from_user)
  ON CONFLICT DO NOTHING;
END; $$;
GRANT EXECUTE ON FUNCTION public.accept_friend_request(uuid) TO authenticated;
-- Only the two transactional functions may change the friendship pair.
REVOKE INSERT, UPDATE, DELETE ON public.friendships FROM PUBLIC, anon, authenticated;
REVOKE UPDATE ON public.friend_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE(status) ON public.friend_requests TO authenticated;
GRANT SELECT ON public.friendships TO authenticated;

-- The reverse row is hidden by friendships RLS. Check it as the table owner,
-- with the caller always bound to auth.uid().
CREATE OR REPLACE FUNCTION public.sharedmusic_can_read_tracks(p_owner uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT auth.uid() IS NOT NULL AND (
    auth.uid() = p_owner OR EXISTS (
      SELECT 1 FROM public.friendships a
      JOIN public.friendships b ON b.user_id=a.friend_id AND b.friend_id=a.user_id
      WHERE a.user_id=auth.uid() AND a.friend_id=p_owner
    )
  );
$$;
REVOKE ALL ON FUNCTION public.sharedmusic_can_read_tracks(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sharedmusic_can_read_tracks(uuid) TO authenticated, anon;

-- Restrictive policies also constrain pre-existing permissive SELECT policies.
DROP POLICY IF EXISTS "SharedMusic track visibility limit" ON public.tracks;
CREATE POLICY "SharedMusic track visibility limit" ON public.tracks AS RESTRICTIVE
  FOR SELECT TO authenticated, anon USING (public.sharedmusic_can_read_tracks(user_id));
DROP POLICY IF EXISTS "SharedMusic tracks read owner or friends" ON public.tracks;
CREATE POLICY "SharedMusic tracks read owner or friends" ON public.tracks FOR SELECT TO authenticated
  USING (public.sharedmusic_can_read_tracks(user_id));

-- Kölcsönös eltávolítás: az egyik fél művelete mindkét irányú kapcsolatot törli.
-- SECURITY DEFINER szükséges, mert a kliens közvetlenül nem törölheti a másik
-- felhasználó tulajdonában levő friendship sort az RLS szabályok miatt.
CREATE OR REPLACE FUNCTION public.remove_friendship(p_friend_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deleted integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Bejelentkezés szükséges az ismerős eltávolításához.';
  END IF;

  IF p_friend_id IS NULL OR p_friend_id = auth.uid() THEN
    RAISE EXCEPTION 'Érvénytelen ismerős.';
  END IF;

  -- A két irányú kapcsolat egyetlen tranzakcióban törlődik.
  DELETE FROM public.friendships
    WHERE (user_id = auth.uid() AND friend_id = p_friend_id)
      OR (user_id = p_friend_id AND friend_id = auth.uid());
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  -- Ne maradjon függő kérelem sem a két fél között, ami az eltávolítás
  -- után félrevezető állapotot mutatna.
  UPDATE public.friend_requests
      SET status = 'declined'
    WHERE status = 'pending'
      AND ((from_user = auth.uid() AND to_user = p_friend_id)
        OR (from_user = p_friend_id AND to_user = auth.uid()));

  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.remove_friendship(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.remove_friendship(uuid) TO authenticated;


-- Supabase REST API séma-gyorsítótár frissítése az RPC módosítása után.
NOTIFY pgrst, 'reload schema';
COMMIT;

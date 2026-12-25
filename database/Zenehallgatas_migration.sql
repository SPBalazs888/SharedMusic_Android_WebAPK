-- SharedMusic: engedélyköteles, szinkronizált zenehallgatás
-- Futtasd le egyszer a Supabase Dashboard -> SQL Editor felületén.

ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS auto_accept_listening boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.listening_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    requester_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'declined', 'closed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (requester_id <> owner_id)
);

-- Egy felhasználóhoz egyszerre egy aktív kérelmet lehessen küldeni.
CREATE UNIQUE INDEX IF NOT EXISTS listening_requests_one_pair_active
    ON public.listening_requests (requester_id, owner_id)
    WHERE status IN ('pending', 'accepted');

-- Egy zenét megosztó felhasználóhoz egyszerre egy elfogadott hallgató csatlakozhat.
CREATE UNIQUE INDEX IF NOT EXISTS listening_requests_one_listener_per_owner
    ON public.listening_requests (owner_id)
    WHERE status = 'accepted';

CREATE TABLE IF NOT EXISTS public.listening_sessions (
    owner_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    track_id text,
    track_url text,
    title text,
    artist text,
    position_ms bigint NOT NULL DEFAULT 0,
    is_playing boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now(),
    heartbeat_at timestamptz NOT NULL DEFAULT now(),
    repeat_current boolean NOT NULL DEFAULT false,
    sort_column text NOT NULL DEFAULT 'title'
);

-- Biztonságosan újrafuttatható kiegészítés korábban létrehozott táblához.
ALTER TABLE public.listening_sessions
    ADD COLUMN IF NOT EXISTS heartbeat_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS repeat_current boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS sort_column text NOT NULL DEFAULT 'title';

ALTER TABLE public.listening_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.listening_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "SharedMusic listening requests read own" ON public.listening_requests;
CREATE POLICY "SharedMusic listening requests read own"
ON public.listening_requests FOR SELECT TO authenticated
USING (requester_id = auth.uid() OR owner_id = auth.uid());

DROP POLICY IF EXISTS "SharedMusic listening requests create" ON public.listening_requests;
CREATE POLICY "SharedMusic listening requests create"
ON public.listening_requests FOR INSERT TO authenticated
WITH CHECK (
    requester_id = auth.uid()
    AND (
        status = 'pending'
        OR (
            status = 'accepted'
            AND EXISTS (
                SELECT 1 FROM public.profiles p
                WHERE p.id = owner_id AND p.auto_accept_listening = true
            )
        )
    )
);

DROP POLICY IF EXISTS "SharedMusic listening requests owner update" ON public.listening_requests;
CREATE POLICY "SharedMusic listening requests owner update"
ON public.listening_requests FOR UPDATE TO authenticated
USING (owner_id = auth.uid())
WITH CHECK (owner_id = auth.uid() AND status IN ('accepted', 'declined', 'closed'));

DROP POLICY IF EXISTS "SharedMusic listening requests requester close" ON public.listening_requests;
CREATE POLICY "SharedMusic listening requests requester close"
ON public.listening_requests FOR UPDATE TO authenticated
USING (requester_id = auth.uid())
WITH CHECK (requester_id = auth.uid() AND status = 'closed');

DROP POLICY IF EXISTS "SharedMusic listening sessions read authorized" ON public.listening_sessions;
CREATE POLICY "SharedMusic listening sessions read authorized"
ON public.listening_sessions FOR SELECT TO authenticated
USING (
    owner_id = auth.uid()
    OR EXISTS (
        SELECT 1 FROM public.listening_requests r
        WHERE r.owner_id = listening_sessions.owner_id
          AND r.requester_id = auth.uid()
          AND r.status = 'accepted'
    )
);

DROP POLICY IF EXISTS "SharedMusic listening sessions owner insert" ON public.listening_sessions;
CREATE POLICY "SharedMusic listening sessions owner insert"
ON public.listening_sessions FOR INSERT TO authenticated
WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS "SharedMusic listening sessions owner update" ON public.listening_sessions;
CREATE POLICY "SharedMusic listening sessions owner update"
ON public.listening_sessions FOR UPDATE TO authenticated
USING (owner_id = auth.uid())
WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS "SharedMusic listening sessions owner delete" ON public.listening_sessions;
CREATE POLICY "SharedMusic listening sessions owner delete"
ON public.listening_sessions FOR DELETE TO authenticated
USING (owner_id = auth.uid());

GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, UPDATE ON public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.listening_requests TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.listening_sessions TO authenticated;


-- Online jelenlét és felhasználói kedvencek.
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;

ALTER TABLE public.listening_sessions
    ADD COLUMN IF NOT EXISTS is_stopped boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.profile_favorites (
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    favorite_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, favorite_user_id),
    CHECK (user_id <> favorite_user_id)
);

ALTER TABLE public.profile_favorites ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "SharedMusic favorites read own" ON public.profile_favorites;
CREATE POLICY "SharedMusic favorites read own"
ON public.profile_favorites FOR SELECT TO authenticated
USING (user_id = auth.uid());
DROP POLICY IF EXISTS "SharedMusic favorites insert own" ON public.profile_favorites;
CREATE POLICY "SharedMusic favorites insert own"
ON public.profile_favorites FOR INSERT TO authenticated
WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "SharedMusic favorites delete own" ON public.profile_favorites;
CREATE POLICY "SharedMusic favorites delete own"
ON public.profile_favorites FOR DELETE TO authenticated
USING (user_id = auth.uid());

GRANT SELECT, INSERT, DELETE ON public.profile_favorites TO authenticated;

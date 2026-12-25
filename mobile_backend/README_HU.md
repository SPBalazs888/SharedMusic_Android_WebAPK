# SharedMusic média-kiszolgáló

A FastAPI-alapú szolgáltatás a mobilos PWA számára biztosítja a yt-dlp audio-only hangfolyam-feloldást és ideiglenes letöltést. A hívások a bejelentkezett felhasználó Supabase access tokenjével történnek; a tracks lekérdezés és az RLS-jogosultság ellenőrzése felhasználói JWT alatt fut.

## Környezeti változók

Másold az `.env.example` fájlt `.env` néven, majd add meg:

- `SUPABASE_URL`: Supabase projekt URL.
- `SUPABASE_KEY`: publishable/anon klienskulcs. **Ne használj service-role kulcsot.**
- `MEDIA_TOKEN_SECRET`: titkos, véletlen, legalább 32 karakteres kulcs a rövid élettartamú streamtokenek aláírásához.
- `ALLOWED_ORIGINS`: a PWA HTTPS-originje(i), vesszővel elválasztva.
- `MAX_DOWNLOAD_MB`: egy letöltés maximális fájlmérete MB-ban.
- `MEDIA_TOKEN_TTL_SECONDS`: a feloldott hangfolyam-hivatkozás tokenjének élettartama másodpercben.

## Docker indítás

A mappában:

```bash
docker build -t sharedmusic-media .
docker run --env-file .env -p 8000:8000 sharedmusic-media
```

Éles használathoz a szolgáltatást HTTPS mögötti, nyilvánosan elérhető hoston futtasd, és az `ALLOWED_ORIGINS` értéke csak a saját PWA domainedet tartalmazza. A PWA Profil oldalán ezt a külső HTTPS URL-t kell beállítani. A `/health` útvonal egyszerű állapotellenőrzésre szolgál.

## API

- `GET /health`
- `GET /api/track/{track_id}/resolve` – YouTube és yt-dlp által támogatott források audio-only feloldása.
- `GET /api/track/{track_id}/direct-resolve` – közvetlen audio URL rövid életű, aláírt stream-hivatkozásra alakítása.
- `GET /api/stream/{token}` – a feloldott média streamelése, HTTP Range támogatással.
- `GET /api/track/{track_id}/download` – ideiglenes audio-only letöltés.

A resolve és download végpont `Authorization: Bearer <Supabase access token>` fejlécet vár. Csak az a zeneszám érhető el, amelyet az adott felhasználó RLS-szabályai alapján kiolvashat a Supabase `tracks` táblából. A szolgáltatás nem tárolja tartósan a zenefájlokat.

## Biztonsági megjegyzések

- A böngészőben használt publishable/anon kulcs nyilvános klienskulcs; a hozzáférést az Auth és az RLS szabályozza.
- Service-role titkot soha ne tegyél sem a PWA-ba, sem ebbe a szolgáltatásba.
- Csak nyilvános HTTP(S) forrás-URL engedélyezett; hitelesítőadatot tartalmazó URL és privát/rezervált IP-cím elutasításra kerül.
- A letöltési méret korlátozott, az egyidejű letöltések száma korlátozott, az ideiglenes fájlok a HTTP válasz után törlődnek.
- Éles üzemnél használj HTTPS-t, pontos CORS-origin engedélylistát, frissített függőségeket és szolgáltatói naplózást.

## Korlátok

A yt-dlp külső források extractorait használja; egyes szolgáltatók időről időre megváltoztathatják a feloldás módját. Emiatt a szerver függőségeinek frissítése szükséges lehet. A forrás szolgáltatási feltételeit és a tartalom letöltésére vonatkozó jogosultságokat tartsd be.


## Közvetlen hangfolyam és mobilos hangerő

A `/api/track/{track_id}/direct-resolve` végpont a bejelentkezett felhasználó RLS-jogosultságával ellenőrzi a zeneszámot, majd rövid élettartamú, aláírt `/api/stream/{token}` hivatkozást ad vissza. A PWA ezt használja a nem-YouTube hangforrásokhoz is, hogy a böngésző CORS-kompatibilis hangot kapjon. A stream végpont a `Range` kéréseket is továbbítja, ezért a tekerés működhet. A mobilos hangerőszabályzás a telefon/böngésző natív, lineáris 0–100%-os médiavolumenét használja; nincs extra digitális hangerőerősítés.

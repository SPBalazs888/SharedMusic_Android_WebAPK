# SharedMusic Android

A SharedMusicban saját zenekönyvtárat állíthatsz össze, böngészheted az ismerőseid zenéit, és együtt hallgathattok egy számot. Közös hallgatáskor a megosztó vezérli a lejátszást, a másik készülék pedig követi a számváltást, a szünetet és a pozíciót.

**Verzió 27.9** · Android 7.0 vagy újabb · 64 bites `arm64-v8a` vagy `x86_64` készülék

## APK készítése Windows alatt

1. Töltsd le és csomagold ki a projektet, vagy klónozd a tárolót.
2. Az Android Studio SDK Managerében telepítsd az **Android SDK Platform 36** és az **Android SDK Build-Tools 35.0.0** csomagot.
3. A projekt gyökérmappájában indítsd el az [APK_Keszitese.bat](APK_Keszitese.bat) fájlt. Az első fordításhoz internetkapcsolat kell. A szkript letölti a Temurin JDK 17-et, a Gradle 8.11.1-et és a projekt függőségeit.
4. Sikeres fordítás után másold a telefonra a **`dist\SharedMusic.apk`** fájlt, majd nyisd meg a telepítéshez.

Ha a szkript nem találja az SDK-t, állítsd az `ANDROID_HOME` környezeti változót az SDK gyökérmappájára. A szkript az `ANDROID_SDK_ROOT`, a `%LOCALAPPDATA%\Android\Sdk` és a `D:\SDK` helyet is ellenőrzi.

### Aláírás és frissítés

Az első fordításkor a szkript alapértelmezés szerint a `%USERPROFILE%\.sharedmusic\signing` mappában hozza létre az aláírókulcsot. A későbbi frissítésekhez ugyanerre a kulcsra lesz szükséged.

**A `release.p12` és a `release.pass` fájlról készíts védett biztonsági mentést. Egyiket se töltsd fel a tárolóba.** Ha már van kiadási kulcsod, az első fordítás előtt állítsd be a [saját kulcs használatát](README_HU.md#apk-készítése-windows-alatt).

Eltérő aláírással a korábbi APK nem frissíthető közvetlenül. Eltávolítás előtt exportáld a megőrizni kívánt helyi hangfájlokat.

## Zenelejátszás

| Forrás | Lejátszás | Offline használat |
| --- | --- | --- |
| Közvetlen hangfájllink | A beépített webes lejátszó kezeli. | A saját könyvtárból menthető, ha a forrás engedi a letöltést. |
| Helyben mentett szám | Az alkalmazás a helyi példányt használja először. | Internet nélkül is lejátszható, ha az alkalmazás már betöltötte a szükséges fájlokat. |
| YouTube-link | Az APK-ba épített yt-dlp keres hangforrást, a Media3 ExoPlayer játssza le. | Internetkapcsolat szükséges. A lejátszás nem ment külön hangfájlt. |

A 27.6-os verzió először külön hangsávot keres. Ha az nem érhető el vagy nem indul el, közös kép- és hangfolyamból is lejátszhatja a hangot. A videósáv ilyenkor ki van kapcsolva, de az adatforgalom nagyobb lehet. A lejátszó HLS-forrásokat is kezel. Az elérhető formátumok YouTube-linkenként változhatnak.

HTTP 403 esetén a 27.9-es verzió a tartalék források után ellenőrzött HLS-forrást keres. Ebben a körben csak a yt-dlp által ellenőrzött kiválasztott forrást adja át a lejátszónak. Ismétlődő kérés vagy a kiválasztott forrás lejátszási hibája esetén továbblép a következő kliensre. A videósáv kikapcsolva marad. Ha nincs elérhető hangforrás, a lejátszás leáll.

## Közös hallgatás és felhő

A fiókokhoz, a felhőben tárolt könyvtárhoz és a közös hallgatáshoz Supabase szükséges. Az Android beépített YouTube-lejátszásához nem kell külön médiaszervert üzemeltetni.

A megosztó készülék a lejátszó visszajelzése után jelzi a követőnek, hogy elindult a zene. Ha az összes lejátszási kísérlet sikertelen, leállított állapotot küld.

A [database](database/) mappa SQL-fájljai meglévő adatbázist módosítanak. **Az APK elkészítéséhez nem kell lefuttatni őket.** A jogosultsági szabályok módosítása előtt ellenőrizd a közös adatbázist használó PC-s kliens kompatibilitását is.

## A projekt felépítése

| Mappa | Tartalom |
| --- | --- |
| [app](app/) | Android WebView, natív lejátszó, értesítések és háttérszolgáltatások |
| [mobile_web](mobile_web/) | Az APK-ba csomagolt felület, lejátszásvezérlés és offline tárhely |
| [mobile_backend](mobile_backend/) | Külön telepíthető, opcionális Python-médiaszerver |
| [database](database/) | Supabase-adatbázisfrissítések és jogosultsági szabályok |

## Ellenőrzési állapot

A legutóbbi helyi futtatáson 42 böngészős ellenőrzés sikerült. A közvetlen és a helyi lejátszást néma teszthanggal, az Android-lejátszó és a Supabase visszajelzéseit szimulációval ellenőriztük.

A tesztkörnyezetből hiányzott az Android SDK 36, ezért a teljes APK-fordítás, a telefonos YouTube-lejátszás és a két készülék közötti élő szinkron még nincs igazolva.

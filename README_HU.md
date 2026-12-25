# SharedMusic Android – a bevált mobilwebes kóddal

## Mi ez a csomag?

Ez a változat nem írja újra Flutterben a már elkészült SharedMusic mobilos működését. Az APK egy Android WebView-alkalmazás, amely a mobilwebes/PWA-forrás (`mobile_web/app.js`, `index.html`, `styles.css`) fájljait futtatja.

## APK készítése Windows alatt

Eszközútvonalak:

- Android SDK 36 keresési sorrendje: `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `%LOCALAPPDATA%\Android\Sdk`, majd `D:\SDK`.
- Android Gradle plugin: 8.10.1
- Gradle: 8.11.1
- JDK 17 és Gradle: `%LOCALAPPDATA%\SharedMusic\BuildTools`
- Gradle gyorsítótár: `%LOCALAPPDATA%\SharedMusic\GradleHome`

**Fontos:** az Android Studio telepített JBR-jét a build nem használja. A build JDK-ja szándékosan Java 17, mert a projekt AGP 8.10.1 + Gradle 8.11.1 verziópárt használ. A Gradle 8.11.1 Java 25-tel nem indítható megbízhatóan; a Java 25-ös futtatókörnyezetet a Gradle 9.1.0 támogatja, de az AGP 8.10.1 minimuma Gradle 8.11.1. A BAT ezért külön Temurin JDK 17-et tölt le az Adoptium hivatalos API-ján keresztül, és a Gradle daemon JVM-jét is erre rögzíti.

Első futtatáskor internetkapcsolat kell a JDK 17 és a Gradle letöltéséhez, valamint a Gradle Android-függőségeinek feloldásához. Az új yt-dlp Android-könyvtár nagy méretű, ezért az első APK-build a korábbiaknál több adatot tölthet le. A letöltött JDK a felhasználó helyi alkalmazásmappájában marad, nem kell külön telepítőt indítani.

1. A ZIP-et csomagold ki a Letöltések mappájába.
2. Nyisd meg a `SharedMusic_Android_WebAPK` projekt gyökérmappáját.
3. Indítsd el az `APK_Keszitese.bat` fájlt.
4. A kész APK: `dist\SharedMusic.apk`.

Szükséges SDK-elemek: Android SDK Platform 36 és Android Build Tools 35.0.0. A BAT ellenőrzi és szükség esetén telepíti a Build Tools 35.0.0 elemet, ha az SDK Command-line Tools jelen van.

A BAT az első release fordításkor a felhasználó saját mappájában, a **.sharedmusic/signing** könyvtárban hoz létre egy állandó aláírókulcsot. A release.p12 és a release.pass együtt titkos adat. Mindkettőről készíts védett biztonsági mentést, másik gépen is ezeket használd. Eltérő aláírással a korábbi debug APK nem frissíthető helyben. Eltávolításkor az offline adatok elveszhetnek.

Meglévő kiadási kulcshoz állítsd be a SHAREDMUSIC_KEYSTORE (teljes útvonal), SHAREDMUSIC_STORE_PASSWORD, SHAREDMUSIC_KEY_ALIAS és szükség esetén a SHAREDMUSIC_KEY_PASSWORD környezeti változókat. A BAT ilyen esetben nem generál új kulcsot.

Az ismerősök kölcsönös jogosultság-ellenőrzéséhez a frissített database/Ismerosok_migration.sql fájlt a Supabase SQL Editorban is alkalmazni kell.

## Projekt felépítése

- `mobile_web/` – a mobilwebes alkalmazás HTML/CSS/JS fájljai és ikonjai.
- `app/` – Android WebView-héj WebViewAssetLoaderrel, képválasztóval, fájlmentési híddal és natív MediaSession háttérlejátszással.
- `mobile_backend/` – korábbi, külön telepíthető FastAPI média-kiszolgáló; a jelenlegi Android APK beépített yt-dlp lejátszásához nem szükséges.
- `database/` – Supabase migrációk.

## WebView, Supabase és beépített YouTube-hangfeloldás

Az Android WebView a becsomagolt webfájlokat a `https://sharedmusic-mobile.pages.dev/` origin alatt szolgálja ki a `WebViewAssetLoader` segítségével. Ha a tényleges PWA másik domainen fut, a `MainActivity.java` fájlban a `WEB_DOMAIN` értékét módosítani kell, és ugyanazt az origint fel kell venni a Supabase Redirect URLs listájába.

A YouTube-linkek online, hang-only lejátszását az APK-ba csomagolt `yt-dlp-android` 2.0.2 könyvtár végzi, beépített Python 3.13 futtatókörnyezettel. Nem kell külön Python, Termux, yt-dlp telepítés vagy média-kiszolgáló URL a profilban. A csomagolt AAR jelentősen növeli az APK méretét (a könyvtár dokumentációja kb. 60–80 MB-ot jelez), és csak `arm64-v8a` / `x86_64` eszközöket támogat; 32 bites ARM telefonon ez a kiadás nem fut. Fontos korlát, hogy a díjmentes könyvtár nem tartalmaz TLS-ujjlenyomat-utánzást, és a kiadott 2.0.2 AAR-ba rögzített yt-dlp verzió régebbi a jelenlegi upstream verziónál. Emiatt a YouTube egyes kéréseket elutasíthat, és a lejátszás nem garantálható minden videónál.

A beépített yt-dlp jelen kiadásban online streamet old fel. A YouTube-hang új offline fájlként történő letöltése külön natív letöltési feladat; a közvetlen audioforrások és a korábban letöltött fájlok offline funkciói megmaradnak. Az automatikus dalszöveg-keresés közvetlenül az LRCLIB nyilvános API-ját használja, ezért ehhez sem kell média-kiszolgáló URL.

Az APK saját WebView tárhelyet használ. A Chrome PWA IndexedDB letöltései és bejelentkezési adatai nem kerülnek át automatikusan az APK-ba; az APK-ban újra be kell jelentkezni és az offline zenéket külön le kell tölteni.

## Újdonságok a 25.0 verzióban

- Beépített yt-dlp / Python 3.13 Androidon, külön szerver-URL nélkül.
- YouTube-hang kizárólag HTML audio hangfolyamon keresztül; nincs beágyazott YouTube videólejátszó.
- Ismerőslista frissítéskor a görgetési pozíció megmarad.
- A felhasználókereső automatikus, a külön Keresés gomb kikerült.
- A jelenléti állapot 10 perces frissességi ablakkal számol, és előtérbe visszatéréskor azonnal frissít. Hosszabb Android Doze/felfüggesztés vagy kényszerített bezárás esetén ettől még átmenetileg Offline jelenhet meg.
- A profilból eltávolítottuk a média-kiszolgáló/yt-dlp URL mezőt.

## Ellenőrzési állapot

A JavaScript, a service worker, a manifest JSON, a backend Python szintaxisa, az Android XML és a Gradle-konfiguráció statikus ellenőrzése külön elvégezhető. A teljes Android Gradle release fordítás és a valódi készülékes teszt sikerét csak a Windows build és a telefonos próba igazolhatja.


## Frissítés – barátlista, YouTube-hang és háttérjelenlét

- Az automatikus frissítés az **Ismerőseim** és a **Kérelmek** fülön működik. A **Felhasználók** lista csak a fül megnyitásakor vagy kereséskor töltődik be; nem épül újra időzítőből.
- A barátok és kérelmek frissítése a tartalomterület görgetési pozícióját megőrzi.
- YouTube esetén a yt-dlp az Android APK-ba csomagolt Python környezetben oldja fel a hangot. A 27.3-as és újabb változat közvetlenül a natív Media3/ExoPlayer lejátszónak adja át a hang-only streamet és a HTTP-fejléceket; a korábbi WebView-proxy lejátszási útvonal már nem az aktuális módszer.
- Amikor az alkalmazás a háttérbe kerül, Android előtérszolgáltatás tartja fenn a Supabase `last_seen_at` életjelet 60 másodpercenként. Ehhez egy alacsony prioritású, folyamatos **SharedMusic háttérjelenlét** értesítés jelenik meg. Az alkalmazás előtérbe visszatérésekor ez a szolgáltatás leáll; a feladatlistából történő eltávolításkor szintén leáll.
- Android 14+-on a háttérjelenléti előtérszolgáltatás a `specialUse` típust használja. Ez a csomag közvetlen APK-ként telepíthető tesztelésre; a Google Play terjesztéshez külön előtérszolgáltatás-nyilatkozat/ellenőrzés szükséges lehet.

A háttérjelenlét internetkapcsolatot és érvényes Supabase-munkamenetet igényel. A YouTube lejátszása továbbra is függ a YouTube elérhetőségétől és a yt-dlp kompatibilitásától.


### 27.0 – háttérjelenlét és Androidos hangproxy
- A folyamatos automatikus közösségi frissítés csak az Ismerőseim és a Kérelmek nézetet frissíti. A Felhasználók lista belépéskor/kereséskor töltődik újra, nem időzítőből.
- A natív háttérjelenléti szolgáltatás a WebView időzítőitől függetlenül frissíti a `profiles.last_seen_at` mezőt. Háttérben egy alacsony prioritású értesítés látható; az egyes hálózati életjelek alatt rövid részleges ébresztőzárat használ; nem tartja folyamatosan ébren a processzort.
- A 27.0–27.2 közötti Androidos YouTube-verziókban szerepelt natív, fejléc- és Range-kéréseket továbbító hangproxy. A 27.3-as változat ezt a lejátszási útvonalat közvetlen Media3/ExoPlayer streamlejátszásra cserélte; a 27.4 a hangformátum-választást és a lejátszási tartalékokat pontosítja.
- A beépített yt-dlp továbbra is internetkapcsolatot igényel YouTube-lejátszáshoz. A YouTube anti-bot védelme miatt nem garantálható minden videó lejátszása; offline YouTube-letöltés nincs ebben a buildben.


### Profilbeállítások frissítése

Az új verzió a privát profil és az automatikus zenehallgatási kérelem-elfogadás mentéséhez saját profilsor-frissítési szabályt használ. A `database/Profile_beallitasok_migration.sql` fájlt egyszer futtasd le a Supabase Dashboard → SQL Editor felületén. A szabály csak a bejelentkezett felhasználó saját `profiles` sorának módosítását engedi, a meglévő olvasási szabályokat nem írja át.


### 27.2 – YouTube-lejátszás javítása
- A 27.2-es változat a közvetlen hangfolyamot és a natív proxy tartalékot használta.
- A Service Worker többé nem indított külön `fetch()`-et a natív média-URL-re.
- A 27.4-es változat lejátszási sorrendje a későbbi 27.4 fejezetben szerepel; ez a korábbi verzió működésének leírása.
- APK verzió: 27.2, versionCode 29.


## 27.3 — YouTube natív Android-lejátszás

A YouTube-linkek feloldását továbbra is az APK-ba csomagolt yt-dlp végzi. A visszakapott közvetlen audio URL-t és a szükséges HTTP-fejléceket a Media3/ExoPlayer natív Android-lejátszó kapja meg, így a YouTube stream dekódolása már nem a WebView HTML audio elemére támaszkodik. A lejátszás/szünet/seek és az időpozíció vissza van kötve a SharedMusic felületéhez.

A projekt ZIP forráscsomag; a Windowsos `APK_Keszitese.bat` készíti el az installálható APK-t. Ebben a környezetben Android SDK/Gradle nem állt rendelkezésre, ezért az APK build és telefonos lejátszás tesztje nem történt meg.


## YouTube lejátszás – hivatalos IFrame API

A mobil webes lejátszó YouTube-linkeknél a YouTube hivatalos IFrame Player API-ját használja; a lejátszás indításához nem kér yt-dlp által feloldott hangstreamet. A beágyazott videólejátszó látható, a SharedMusic saját lejátszóvezérlői a YouTube API-n keresztül vezérlik. A YouTube saját adatforgalmát és videóminőségét az alkalmazás nem tudja garantáltan alacsonyra korlátozni.


## 27.4 — Android YouTube-hangformátum és automatikus tartalék

- A feloldó csak olyan formátumot enged tovább, amelynek van hangkodekje, de nincs videókodekje. A videós vagy vegyes hang+videó formátumok ki vannak zárva.
- Elsőként az Androidon általánosan támogatott AAC/M4A hangot választja, 128 kbit/s-ig, majd 160 kbit/s-ig; ezután MP3/AAC és végül további támogatott audio-only formátumok következnek.
- A fájlkiterjesztéshez tartozó MIME-típust explicit módon átadja a Media3/ExoPlayer lejátszónak.
- Ha egy hangfolyamot a lejátszó nem tud megnyitni, automatikusan megpróbálja a következő, már feloldott hang-only változatot. Legfeljebb hat jelöltet tart meg.
- Az online YouTube-lejátszás továbbra is közvetlen hálózati stream: nem tölt le és nem ment külön hangfájlt.
- A hibajelzés az utolsó lejátszási hiba részletét is megmutatja, nem csak az általános „Source error” szöveget.

**Fontos ellenőrzési korlát:** ebben a környezetben nincs Android SDK és Gradle-függőség-cache, ezért a teljes APK-fordítást és a telefonos YouTube-próbát nem lehetett lefuttatni. A ZIP-ben a forrásmódosítások és a statikus ellenőrzések találhatók; a sikeres APK-fordítás és a valódi készülékes lejátszás nincs igazolva.


## 27.5 – YouTube 403 javítás

A YouTube audio-only feloldása most a Windowsos SharedMusic normál yt-dlp útvonalát követi elsőként: `bestaudio[abr<=128]/bestaudio[abr<=160]/bestaudio`. Az Android a yt-dlp által kiválasztott közvetlen hang-URL-t és a hozzá tartozó HTTP-fejléceket használja elsőként. A videós `best` fallback szándékosan nincs engedélyezve.

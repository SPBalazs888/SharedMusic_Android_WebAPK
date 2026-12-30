# SharedMusic Android

Ez a csomag a Windows-verzió alapján készített Android-forrásprojekt. A telefonra telepíthető APK-t még le kell fordítani. A korábbi Android-kiadásból csak az APK-készítés folyamatát vettem át. A Windows-fájlok változatlanok.

## Másolás és fordítás Windows alatt

1. Csomagold ki a teljes ZIP-et. A SharedMusic-Android mappában indítsd el az **Asztalra.cmd** fájlt. Az azonos nevű, meglévő asztali mappát a másoló érintetlenül hagyja.
2. A fordító a D:\SDK, az ANDROID_HOME, az ANDROID_SDK_ROOT és a %LOCALAPPDATA%\Android\Sdk helyeken keresi az Android SDK Platform 36 csomagot. Ha hiányzik, telepítsd az Android Studio SDK Managerében a Platform 36 és a Build-Tools 35.0.0 csomagot. A Build-Tools telepítését a készítő is megkísérli, ha elérhető az sdkmanager.
3. Indítsd el az **APK_Keszitese.bat** fájlt dupla kattintással. A .cmd változat ugyanezt indítja. A készítő a korábbi D:\SharedMusicBuildTools mappából használja a Temurin JDK 17 és Gradle 8.11.1 eszközöket. D: meghajtó nélkül a %LOCALAPPDATA%\SharedMusic mappát használja. A hiányzó fordítóeszközöket letölti, és ellenőrzi a csomagok SHA-256 értékét. Az első fordításhoz internetkapcsolat kell.
4. A Gradle az Android Gradle Plugin 8.10.1 verziójával futtatja a clean :app:assembleRelease feladatot. A sikeresen ellenőrzött fájl helye **dist\SharedMusic.apk**. A korábbi készítőhöz hasonlóan a release csomagot a helyi tesztkulcs írja alá. Saját készüléken történő kipróbálásra készült. Áruházi közzétételhez saját kiadási kulcs szükséges.

Az APK_Keszitese.bat --check parancs csak a forrásfájlok és az SDK Platform 36 meglétét ellenőrzi. Nem fordít és nem tölt le fájlokat.

## Használat

- A bejelentkezés és a regisztráció az eredeti PC-s Supabase-projektet használja. Az alkalmazásból végzett módosítások a valódi fiókban is megjelennek. A nyilvános klienskulcs a config.js fájlban van. A frissítési token titkosítási kulcsát az Android Keystore tárolja.
- A Könyvtárban a + URL gombbal vehetsz fel számot. Érintsd meg a sort a lejátszáshoz vagy a három pontot a további műveletekhez. A Mezők gombbal kijelölt adatokra kereshetsz. A nyilak a rendezési irányt váltják.
- A vezérlők az ismétlést, az előző számot, a szünetet és folytatást, a következő számot, a leállítást és a hangerőt kezelik. A sávon érintéssel vagy húzással tekerhetsz.
- A Fiókban állítható a profilkép, a nyilvánosság, az automatikus csatlakozás és a letöltési hely. Alapértelmezésben a saját alkalmazásmappába kerülnek a fájlok. Ezt az Android eltávolításkor törli. A már lementett fájlokat a mappaváltás nem mozgatja át.
- Offline módban a készüléken utoljára betöltött könyvtár helyben mentett számai láthatók. Kijelentkezés után az offline példányok a készüléken maradnak. Közösen használt telefonon erre figyelj.
- A Profilokban csillaggal jelölheted a kedvenceket. Egy másik felhasználó könyvtárában a három pont alól másolhatsz a sajátodba. A Barátok nézet kezeli a felkéréseket és a kapcsolatokat.
- Közös hallgatáskor a házigazda saját könyvtárából indít számot. A másik fél a házigazda online profilján az Együtt hallgatom gombot választja. A követő megvárja a házigazda számváltását. Tartsd az alkalmazást előtérben.
- A Dalszöveg nézet helyi gyorsítótárat és LRCLIB-keresést használ. Saját LRC, TXT, SRT, VTT vagy a PC-s lyrics mappa JSON-mentése a megfelelő számnál választható ki. A telefon nem fér hozzá magától a PC helyi fájljaihoz.

## Eltérések és ellenőrzés

A felület helyi HTML, CSS és JavaScript, a natív rész Java. Az Android MediaPlayer a készülék által támogatott HTTPS-médiafájlokat játssza le. A letöltés közvetlen, menthető médiafájlokra vonatkozik. A Windows VLC és yt-dlp helyett YouTube-linkeknél beágyazott videó jelenik meg. A YouTube-letöltés, az önálló háttérszolgáltatás és a lezárt képernyős vezérlés nincs benne. A beágyazást a szolgáltató vagy a videó tulajdonosa korlátozhatja. A PC-s helyi adatbázis, jelszavak és letöltések átvitele nem automatikus.

A tests/check.cjs Node.js, Playwright és Chrome mellett futtatható a node tests/check.cjs paranccsal. A CHROME környezeti változóval adható meg a böngésző, a WIDTH változóval a szélesség. A teszt minden külső hálózati kérést blokkol, és szimulálja az Android-hidat meg a szerverválaszokat.

A projekt még nem esett át Android-fordításon vagy készüléktesztelésen. Valódi telefonon ellenőrizendő a bejelentkezés újraindítás után, a fájlengedélyek, a hang, a YouTube-beágyazás, a letöltött szám repülő üzemmódban és a PC–telefon szinkron mindkét irányban. A közös próbához két külön fiókot használj. Vizsgáld meg a szünetet, tekerést, természetes számvéget, ismétlést és a kapcsolat megszakítását is.


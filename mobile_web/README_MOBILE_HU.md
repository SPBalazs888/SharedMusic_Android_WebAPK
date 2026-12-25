# SharedMusic – Android APK és mobilos webes forrás

Ez a mappa a mobilos SharedMusic felület HTML/CSS/JavaScript forrását tartalmazza. Az Android APK ezt a felületet futtatja WebView-ban, kiegészítve natív Android-funkciókkal.

## Android APK

Az APK-projekt gyökérmappájában található `APK_Keszitese.bat` készíti el a telepíthető csomagot. Az Androidos kiadásba a `yt-dlp-android` könyvtár kerül beágyazásra, beépített Python-környezettel. Így Androidon nem kell külön Python, Termux, yt-dlp vagy felhasználó által megadott média-kiszolgáló URL.

A YouTube-linkek online, hang-only lejátszását a natív Android-híd végzi, a felület pedig a visszakapott hangfolyamot játssza le. A YouTube hozzáférési szabályai időnként változnak, ezért egyes videók feloldása meghiúsulhat. A használt ingyenes Android-könyvtár nem tartalmaz TLS-ujjlenyomat-utánzást, és az AAR-ba csomagolt yt-dlp verziója a könyvtár kiadásakor rögzített. A könyvtár Android 7.0 / API 24 vagy újabb rendszert, valamint ARM64 vagy x86_64 processzor-ABI-t igényel; 32 bites ARM telefon nem támogatott.

A beépített yt-dlp ebben a kiadásban online lejátszásra szolgál. A YouTube-hang offline letöltése külön natív letöltési feladat; a korábban letöltött offline fájlok lejátszása továbbra is működik. Az automatikus dalszöveg-keresés közvetlenül az LRCLIB nyilvános API-ját használja, nem igényel saját média-kiszolgálót.

## Felület és jelenlét

- Az Ismerősök oldal frissítése megőrzi a görgetési pozíciót.
- A nyilvános felhasználókeresés gépelés közben automatikus; külön Keresés gomb nincs.
- A profilból eltávolítottuk a régi média-kiszolgáló/yt-dlp URL mezőt.
- A YouTube-lejátszás hangfolyamot használ, nem rejtett videólejátszót.
- A jelenlét 10 perces türelmi idővel számol, hogy a lezárt képernyőn Android által visszafogott WebView-időzítők ne okozzanak azonnali Offline állapotot. Az alkalmazás előtérbe visszatérésekor azonnal életjelet küld. Ha az Android hosszabb időre teljesen felfüggeszti vagy leállítja az alkalmazást, a jelenlét később Offline-ra válthat.

## PWA és APK közötti különbség

A beágyazott yt-dlp natív Android-funkció, ezért csak az APK-ban érhető el. Ha ezt a `mobile_web` mappát külön statikus webtárhelyre telepíted PWA-ként, a böngésző nem kapja meg az APK natív yt-dlp hídját. A PWA és az APK egyaránt ugyanazt a Supabase-projektet és a felhasználói fiókokat használja, de a két alkalmazáskörnyezet helyi tárhelye különálló.

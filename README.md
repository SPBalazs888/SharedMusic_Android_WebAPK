# SharedMusic Android APK – YouTube audio playback update 27.6

This ZIP contains the Android WebView APK project and the bundled mobile web application.

## YouTube playback

- The APK resolves YouTube audio streams with its embedded yt-dlp runtime.
- Online playback is streamed directly; the app does not download a separate music file or cache the YouTube audio for this playback path.
- Media3 prefers separate audio tracks. If they fail or are missing, it can play the audio of a combined stream with video disabled. This can use more data. HLS playlists are supported.
- AAC/M4A is preferred at up to 128 kbit/s, then up to 160 kbit/s. Other supported audio-only formats are fallback candidates.
- The selected format's MIME type and yt-dlp HTTP headers are passed to the player. If Media3 rejects one candidate, the app automatically tries the next pre-resolved source (up to six candidates).
- No video player is shown in the SharedMusic interface.

## Build

On Windows, extract the ZIP and run `APK_Keszitese.bat` from the `SharedMusic_Android_WebAPK` directory. The script builds the APK into `dist\SharedMusic.apk`.

The project still needs internet access to resolve YouTube audio. Supabase remains required for account and cloud features. A separate Render media server is not required for this APK's built-in yt-dlp path.

## Verification status

The JavaScript syntax, Android XML parsing, source version, and ZIP contents have been checked. A full Gradle APK build and a real Android-device YouTube playback test were not available in the preparation environment; therefore this source ZIP is not represented as a fully build- or device-tested release.


## 27.5 – YouTube 403 javítás

A YouTube audio-only feloldása most a Windowsos SharedMusic normál yt-dlp útvonalát követi elsőként: `bestaudio[abr<=128]/bestaudio[abr<=160]/bestaudio`. Az Android a yt-dlp által kiválasztott közvetlen hang-URL-t és a hozzá tartozó HTTP-fejléceket használja elsőként. A videós `best` fallback szándékosan nincs engedélyezve.

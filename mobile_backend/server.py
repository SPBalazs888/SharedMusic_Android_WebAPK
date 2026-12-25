"""SharedMusic media bridge for the mobile PWA.

Uses the caller's Supabase access token and RLS-visible track row. No service-role key
is required or accepted. Only publicly routable HTTP(S) source URLs are processed.
"""
from __future__ import annotations

import base64
import difflib
import re
import unicodedata
import hashlib
import hmac
import ipaddress
import json
import os
import shutil
import socket
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from threading import BoundedSemaphore
from typing import Iterator

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response, StreamingResponse, FileResponse
from starlette.background import BackgroundTask
import yt_dlp

SUPABASE_URL = os.environ.get("SUPABASE_URL", "").rstrip("/")
SUPABASE_KEY = os.environ.get("SUPABASE_KEY", "")
TOKEN_SECRET = os.environ.get("MEDIA_TOKEN_SECRET", "")
TOKEN_TTL = int(os.environ.get("MEDIA_TOKEN_TTL_SECONDS", "1800"))
MAX_DOWNLOAD_MB = int(os.environ.get("MAX_DOWNLOAD_MB", "200"))
ALLOWED_ORIGINS = [x.strip() for x in os.environ.get("ALLOWED_ORIGINS", "").split(",") if x.strip()]

if not SUPABASE_URL or not SUPABASE_KEY:
    raise RuntimeError("Set SUPABASE_URL and SUPABASE_KEY environment variables before starting the media bridge.")
if len(TOKEN_SECRET) < 32:
    raise RuntimeError("MEDIA_TOKEN_SECRET must be set to a random secret of at least 32 characters.")
if not ALLOWED_ORIGINS or "*" in ALLOWED_ORIGINS:
    raise RuntimeError("Set ALLOWED_ORIGINS to the exact HTTPS origin(s) of the SharedMusic PWA; wildcard CORS is disabled.")
if any(not origin.startswith("https://") for origin in ALLOWED_ORIGINS):
    raise RuntimeError("ALLOWED_ORIGINS entries must use HTTPS.")

app = FastAPI(title="SharedMusic media bridge", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Range"],
    expose_headers=["Content-Length", "Content-Range", "Accept-Ranges", "Content-Disposition"],
)
_download_slots = BoundedSemaphore(2)


def _json_request(url: str, token: str, method: str = "GET"):
    request = urllib.request.Request(url, headers={
        "apikey": SUPABASE_KEY,
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
    }, method=method)
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            raw = response.read()
        return json.loads(raw.decode("utf-8")) if raw else None
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            raise HTTPException(status_code=401, detail="A SharedMusic bejelentkezési munkamenet érvénytelen vagy lejárt.") from exc
        raise HTTPException(status_code=502, detail=f"Supabase hiba: HTTP {exc.code}") from exc
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Nem érhető el a Supabase: {exc}") from exc


def _get_user(access_token: str):
    if not access_token:
        raise HTTPException(status_code=401, detail="Bejelentkezés szükséges.")
    return _json_request(f"{SUPABASE_URL}/auth/v1/user", access_token)


def _get_track(track_id: str, access_token: str):
    user = _get_user(access_token)
    encoded_id = urllib.parse.quote(track_id, safe="")
    rows = _json_request(
        f"{SUPABASE_URL}/rest/v1/tracks?select=id,user_id,url,title,artist,album,duration_seconds&id=eq.{encoded_id}&limit=1",
        access_token,
    ) or []
    if not rows:
        # The query is made with the user's JWT; RLS decides whether the user may
        # read this own/friend track. A row outside that policy is not revealed.
        raise HTTPException(status_code=404, detail="A zeneszám nem található vagy nem érhető el számodra.")
    row = rows[0]
    if not row.get("url"):
        raise HTTPException(status_code=422, detail="A zeneszámhoz nem tartozik forrás-URL.")
    return user, row


def _validate_public_url(url: str) -> str:
    try:
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError("Only public HTTP(S) URLs without embedded credentials are supported.")
        host = parsed.hostname.encode("idna").decode("ascii")
        addresses = {item[4][0] for item in socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)}
        if not addresses:
            raise ValueError("Host name did not resolve.")
        for address in addresses:
            ip = ipaddress.ip_address(address)
            if not ip.is_global:
                raise ValueError("Private or reserved network addresses are not allowed.")
        return url
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"A forrás-URL nem engedélyezett: {exc}") from exc


def _token_encode(payload: dict) -> str:
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    body = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(TOKEN_SECRET.encode(), body.encode(), hashlib.sha256).digest()
    signature = base64.urlsafe_b64encode(sig).decode("ascii").rstrip("=")
    return body + "." + signature


def _token_decode(token: str) -> dict:
    try:
        body, signature = token.split(".", 1)
        expected = hmac.new(TOKEN_SECRET.encode(), body.encode(), hashlib.sha256).digest()
        supplied = base64.urlsafe_b64decode(signature + "=" * (-len(signature) % 4))
        if not hmac.compare_digest(expected, supplied):
            raise ValueError("Invalid signature")
        raw = base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))
        payload = json.loads(raw.decode("utf-8"))
        if int(payload.get("exp", 0)) < int(time.time()):
            raise ValueError("Expired token")
        return payload
    except Exception as exc:
        raise HTTPException(status_code=403, detail="A média-hivatkozás érvénytelen vagy lejárt.") from exc


def _ydl_info(url: str, download: bool = False, outtmpl: str | None = None):
    options = {
        "format": "bestaudio[abr<=128]/bestaudio[abr<=160]/bestaudio",
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "socket_timeout": 25,
        "retries": 2,
        "extractor_retries": 2,
        "file_access_retries": 1,
        "skip_download": not download,
        "max_filesize": MAX_DOWNLOAD_MB * 1024 * 1024,
    }
    if outtmpl:
        options["outtmpl"] = outtmpl
    try:
        with yt_dlp.YoutubeDL(options) as ydl:
            return ydl.extract_info(url, download=download)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"A hangforrást nem sikerült feldolgozni: {exc}") from exc


@app.get("/health")
def health():
    return {"ok": True, "service": "SharedMusic media bridge", "version": "1.0.0"}


@app.get("/api/track/{track_id}/resolve")
def resolve_track(track_id: str, authorization: str = Header(default="")):
    access_token = authorization.removeprefix("Bearer ").strip()
    _, song = _get_track(track_id, access_token)
    source_url = _validate_public_url(song["url"])
    info = _ydl_info(source_url, download=False)
    stream_url = info.get("url") if isinstance(info, dict) else None
    if not stream_url:
        formats = info.get("formats", []) if isinstance(info, dict) else []
        audio_formats = [f for f in formats if f.get("url") and f.get("acodec") not in (None, "none") and f.get("vcodec") == "none"]
        if audio_formats:
            stream_url = sorted(audio_formats, key=lambda x: (x.get("abr") or 0, x.get("tbr") or 0))[0]["url"]
    if not stream_url:
        raise HTTPException(status_code=502, detail="Nem található lejátszható hangfolyam.")
    stream_url = _validate_public_url(stream_url)
    token = _token_encode({
        "url": stream_url,
        "headers": info.get("http_headers") or {},
        "exp": int(time.time()) + TOKEN_TTL,
        "title": song.get("title") or "SharedMusic audio",
    })
    return {"url": f"/api/stream/{token}", "duration": info.get("duration"), "expires_in": TOKEN_TTL}


@app.get("/api/track/{track_id}/direct-resolve")
def resolve_direct_track(track_id: str, authorization: str = Header(default="")):
    """Issue a short-lived, signed same-origin-friendly stream URL for a direct audio source."""
    access_token = authorization.removeprefix("Bearer ").strip()
    _, song = _get_track(track_id, access_token)
    source_url = _validate_public_url(song["url"])
    token = _token_encode({
        "url": source_url,
        "headers": {},
        "exp": int(time.time()) + TOKEN_TTL,
        "title": song.get("title") or "SharedMusic audio",
    })
    return {"url": f"/api/stream/{token}", "expires_in": TOKEN_TTL}


@app.get("/api/stream/{token}")
def stream_media(token: str, request: Request):
    payload = _token_decode(token)
    url = _validate_public_url(payload.get("url", ""))
    headers = {str(k): str(v) for k, v in (payload.get("headers") or {}).items() if str(k).lower() in ("user-agent", "referer", "accept", "accept-language")}
    range_header = request.headers.get("range")
    if range_header:
        headers["Range"] = range_header
    upstream = urllib.request.Request(url, headers=headers)
    try:
        upstream_response = urllib.request.urlopen(upstream, timeout=30)
    except urllib.error.HTTPError as exc:
        if exc.code not in (206, 416):
            raise HTTPException(status_code=502, detail=f"A hangfolyam-forrás HTTP {exc.code} hibát adott.") from exc
        upstream_response = exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Nem érhető el a hangfolyam: {exc}") from exc

    status_code = getattr(upstream_response, "status", getattr(upstream_response, "code", 200))
    response_headers = {}
    for name in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag"):
        value = upstream_response.headers.get(name)
        if value:
            response_headers[name] = value
    response_headers.setdefault("Accept-Ranges", "bytes")

    def chunks() -> Iterator[bytes]:
        try:
            while True:
                data = upstream_response.read(256 * 1024)
                if not data:
                    break
                yield data
        finally:
            upstream_response.close()

    return StreamingResponse(chunks(), status_code=status_code, headers=response_headers, media_type=response_headers.get("Content-Type", "audio/mpeg"))


@app.get("/api/track/{track_id}/lyrics")
def lyrics_track(track_id: str, authorization: str = Header(default="")):
    """Return LRCLIB lyrics for an RLS-visible track; no API key or service-role key."""
    access_token = authorization.removeprefix("Bearer ").strip()
    _, song = _get_track(track_id, access_token)
    title = str(song.get("title") or "").strip()
    artist = str(song.get("artist") or "").strip()
    album = str(song.get("album") or "").strip()
    if not title or not artist:
        return {"found": False, "content": "", "format": ""}

    params = {"track_name": title, "artist_name": artist}
    if album:
        params["album_name"] = album
    try:
        duration = int(float(song.get("duration_seconds") or 0))
    except (TypeError, ValueError):
        duration = 0
    if duration > 0:
        params["duration"] = duration

    def lrclib_request(endpoint: str, query: dict):
        url = "https://lrclib.net/api/" + endpoint + "?" + urllib.parse.urlencode(query)
        req = urllib.request.Request(url, headers={
            "User-Agent": "SharedMusic Mobile/1.0 (lyrics cache)",
            "Accept": "application/json",
        })
        try:
            with urllib.request.urlopen(req, timeout=18) as response:
                raw = response.read(2_000_000)
            return json.loads(raw.decode("utf-8")) if raw else None
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return None
            if exc.code == 429:
                raise HTTPException(status_code=429, detail="Az LRCLIB átmeneti lekérési korlátot jelzett. Próbáld újra később.") from exc
            if exc.code in (401, 403):
                raise HTTPException(status_code=502, detail="Az LRCLIB jelenleg elutasította a dalszöveg-kérést.") from exc
            raise HTTPException(status_code=502, detail=f"Az LRCLIB HTTP {exc.code} hibát adott.") from exc
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Nem sikerült elérni az LRCLIB-et: {exc}") from exc

    result = lrclib_request("get", params)
    if not isinstance(result, dict):
        search_params = {"track_name": title, "artist_name": artist}
        if album:
            search_params["album_name"] = album
        candidates = lrclib_request("search", search_params)
        def norm(value):
            value = unicodedata.normalize("NFKD", str(value or "").casefold())
            value = "".join(ch for ch in value if not unicodedata.combining(ch))
            return re.sub(r"[^a-z0-9]+", "", value)
        ranked = []
        if isinstance(candidates, list):
            wanted_title, wanted_artist = norm(title), norm(artist)
            for candidate in candidates:
                if not isinstance(candidate, dict):
                    continue
                title_score = difflib.SequenceMatcher(None, wanted_title, norm(candidate.get("trackName"))).ratio()
                artist_score = difflib.SequenceMatcher(None, wanted_artist, norm(candidate.get("artistName"))).ratio()
                if title_score >= 0.90 and artist_score >= 0.82:
                    ranked.append((title_score * 0.65 + artist_score * 0.35, candidate))
        if ranked:
            ranked.sort(key=lambda item: item[0], reverse=True)
            if len(ranked) == 1 or ranked[0][0] - ranked[1][0] >= 0.035:
                result = ranked[0][1]

    if not isinstance(result, dict):
        return {"found": False, "content": "", "format": ""}
    synced = result.get("syncedLyrics")
    plain = result.get("plainLyrics")
    if isinstance(synced, str) and synced.strip():
        return {"found": True, "content": synced.strip(), "format": "lrc", "source": "LRCLIB", "link": "https://lrclib.net/"}
    if isinstance(plain, str) and plain.strip():
        return {"found": True, "content": plain.strip(), "format": "txt", "source": "LRCLIB", "link": "https://lrclib.net/"}
    return {"found": False, "content": "", "format": ""}


@app.get("/api/track/{track_id}/download")
def download_track(track_id: str, authorization: str = Header(default="")):
    access_token = authorization.removeprefix("Bearer ").strip()
    _, song = _get_track(track_id, access_token)
    source_url = _validate_public_url(song["url"])
    if not _download_slots.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="A média-kiszolgáló most másik letöltést végez. Próbáld újra később.")
    folder = tempfile.mkdtemp(prefix="sharedmusic-")
    response_handed_off = False
    try:
        template = str(Path(folder) / "sharedmusic.%(ext)s")
        _ydl_info(source_url, download=True, outtmpl=template)
        candidates = [p for p in Path(folder).iterdir() if p.is_file() and p.suffix.lower() not in (".part", ".ytdl")]
        if not candidates:
            raise HTTPException(status_code=502, detail="A letöltés befejeződött, de a hangfájl nem található.")
        file_path = max(candidates, key=lambda p: p.stat().st_size)
        if file_path.stat().st_size > MAX_DOWNLOAD_MB * 1024 * 1024:
            raise HTTPException(status_code=413, detail=f"A fájl meghaladja a {MAX_DOWNLOAD_MB} MB-os korlátot.")
        ext = file_path.suffix.lower() or ".audio"
        safe_title = "".join(c for c in (song.get("title") or "SharedMusic") if c.isalnum() or c in " -_")[:80].strip() or "SharedMusic"
        mime = "audio/mp4" if ext in (".m4a", ".mp4") else "audio/ogg" if ext in (".ogg", ".opus") else "audio/webm" if ext == ".webm" else "audio/mpeg"
        def cleanup_download():
            shutil.rmtree(folder, ignore_errors=True)
            _download_slots.release()
        response_handed_off = True
        return FileResponse(
            str(file_path), media_type=mime, filename=f"{safe_title}{ext}",
            background=BackgroundTask(cleanup_download),
        )
    except Exception:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    finally:
        if not response_handed_off:
            _download_slots.release()

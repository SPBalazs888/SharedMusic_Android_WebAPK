package hu.sharedmusic.app;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.TextUtils;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.media3.common.C;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.common.PlaybackException;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.datasource.BaseDataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.ServiceWorkerClientCompat;
import androidx.webkit.ServiceWorkerControllerCompat;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.chaquo.python.PyObject;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

import org.json.JSONObject;
import org.json.JSONArray;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.InputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.lang.ref.WeakReference;
import java.util.Collections;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.Set;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Android shell for the existing SharedMusic mobile PWA.
 * The business logic, interface and Supabase client remain in mobile_web/app.js.
 */
public final class MainActivity extends Activity {
    // This is the default Cloudflare Pages origin from the supplied mobile web project.
    // The local WebViewAssetLoader serves the bundled files under this SAME origin,
    // preserving the PWA's Supabase redirect and media-backend CORS configuration.
    private static final String WEB_DOMAIN = "sharedmusic-mobile.pages.dev";
    private static final String START_URL = "https://" + WEB_DOMAIN + "/?apk=" + BuildConfig.VERSION_CODE;
    private static final String TRUSTED_ORIGIN = "https://" + WEB_DOMAIN;

    private static final int REQUEST_PICK_IMAGE = 4101;
    private static final int REQUEST_SAVE_DOCUMENT = 4102;
    private static final long MAX_EXPORT_BYTES = 250L * 1024L * 1024L;
    private static volatile WeakReference<MainActivity> currentActivity = new WeakReference<>(null);

    private WebView webView;
    private ExoPlayer nativeAudioPlayer;
    private boolean nativeYoutubeActive = false;
    private int playbackSequence;
    private long resumeMs;
    private boolean streamForbidden;
    private boolean playWhenReady;
    private float playbackVolume;
    private JSONArray activeNativeYoutubeCandidates = new JSONArray();
    private int activeNativeYoutubeCandidateIndex = -1;
    private Map<String, String> activeNativeYoutubeHeaders = new HashMap<>();
    private String nativeMediaTitle = "SharedMusic";
    private String nativeMediaArtist = "";
    private String nativeMediaAlbum = "";
    private String nativeMediaState = "none";
    private long nativeMediaPositionMs = 0L;
    private long nativeMediaDurationMs = 0L;
    private boolean notificationPermissionAsked = false;
    private boolean webPageReady = false;
    private String pendingNativeAction = null;
    private long pendingNativeActionValue = 0L;
    public static final String EXTRA_NATIVE_ACTION = "hu.sharedmusic.app.EXTRA_NATIVE_ACTION";
    public static final String EXTRA_NATIVE_ACTION_VALUE = "hu.sharedmusic.app.EXTRA_NATIVE_ACTION_VALUE";
    private ValueCallback<Uri[]> pendingFileChooser;
    private WebViewAssetLoader assetLoader;

    // All export messages are serialized to preserve chunk order and keep disk I/O
    // away from the WebView UI thread.
    private final ExecutorService exportExecutor = Executors.newSingleThreadExecutor();
    // yt-dlp can take several seconds and must never block the WebView UI thread.
    private final ExecutorService youtubeExecutor = Executors.newSingleThreadExecutor();
    private File pendingExportFile;
    private OutputStream pendingExportStream;
    private String pendingExportName;
    private String presenceUserId = null;
    private String presenceAccessToken = null;
    private String presenceRefreshToken = null;
    private String presenceSupabaseUrl = null;
    private String presenceApiKey = null;

    // yt-dlp returns short-lived Google media URLs plus headers needed by the
    // origin server. Keep them native and expose a same-origin WebView URL so
    // WebView can play the stream without losing User-Agent/Referer or Range.
    private static final ConcurrentHashMap<String, NativeAudioSource> nativeAudioSources = new ConcurrentHashMap<>();
    private static final class NativeAudioSource {
        final String url;
        final Map<String, String> headers;
        final String mimeType;
        final long createdAt;
        NativeAudioSource(String url, Map<String, String> headers, String mimeType) {
            this.url = url; this.headers = headers; this.mimeType = mimeType;
            this.createdAt = System.currentTimeMillis();
        }
    }

    private String pendingExportMime;
    private long pendingExportBytes;

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        currentActivity = new WeakReference<>(this);
        Window window = getWindow();
        window.setStatusBarColor(Color.rgb(16, 17, 26));
        window.setNavigationBarColor(Color.rgb(16, 17, 26));
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(true);
        }

        assetLoader = new WebViewAssetLoader.Builder()
                .setDomain(WEB_DOMAIN)
                .addPathHandler("/", new RootAssetsPathHandler(this))
                .build();

        // Service workers are process-wide in WebView. Register this before creating
        // the WebView, as recommended by AndroidX, so the bundled PWA's sw.js can
        // retrieve local APK assets through the same WebViewAssetLoader origin.
        configureServiceWorkerRouting();

        webView = new WebView(this);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            // Keep the WebView renderer bound to the app process while the native
            // media foreground service is active, reducing background renderer kills.
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_BOUND, false);
        }
        webView.setBackgroundColor(Color.rgb(16, 17, 26));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        setContentView(webView);

        configureWebView();
        installSecureExportBridge();
        readPendingMediaAction(getIntent());

        if (savedInstanceState != null && webView.restoreState(savedInstanceState) != null
                && START_URL.equals(webView.getUrl())) {
            // A restored WebView keeps its page state and IndexedDB/localStorage origin.
        } else {
            webView.loadUrl(START_URL);
        }
    }

    private void configureServiceWorkerRouting() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)
                || !WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)) {
            return;
        }
        ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(new ServiceWorkerClientCompat() {
            @Nullable
            @Override
            public WebResourceResponse shouldInterceptRequest(@NonNull WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!isTrustedHost(uri)) return null;
                if (isNativeAudioUri(uri)) return interceptNativeAudio(request);
                return assetLoader.shouldInterceptRequest(uri);
            }
        });
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(false); // yt-dlp feloldása aszinkron: a felhasználó már megérintette a Lejátszás gombot.
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setLoadsImagesAutomatically(true);
        settings.setTextZoom(100);

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                if (isTrustedHost(Uri.parse(url))) webPageReady = false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (isTrustedHost(Uri.parse(url))) {
                    webPageReady = true;
                    dispatchPendingNativeAction();
                    dispatchSavedNativeSession();
                    view.evaluateJavascript("window.dispatchEvent(new Event('sharedmusic-app-resumed'));", null);
                }
            }

            @Nullable
            @Override
            public WebResourceResponse shouldInterceptRequest(@NonNull WebView view,
                                                               @NonNull WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isTrustedHost(uri)) {
                    if (isNativeAudioUri(uri)) return interceptNativeAudio(request);
                    return assetLoader.shouldInterceptRequest(uri);
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(@NonNull WebView view,
                                                    @NonNull WebResourceRequest request) {
                return routeNavigation(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(@NonNull WebView view, @NonNull String url) {
                return routeNavigation(Uri.parse(url));
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view,
                                             ValueCallback<Uri[]> filePathCallback,
                                             FileChooserParams fileChooserParams) {
                if (pendingFileChooser != null) pendingFileChooser.onReceiveValue(null);
                pendingFileChooser = filePathCallback;
                try {
                    Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    picker.addCategory(Intent.CATEGORY_OPENABLE);
                    String[] accept = fileChooserParams.getAcceptTypes();
                    String mime = "*/*";
                    if (accept != null) {
                        for (String item : accept) {
                            if (item != null && item.startsWith("image/")) { mime = "image/*"; break; }
                        }
                    }
                    picker.setType(mime);
                    picker.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivityForResult(picker, REQUEST_PICK_IMAGE);
                    return true;
                } catch (ActivityNotFoundException ex) {
                    pendingFileChooser = null;
                    filePathCallback.onReceiveValue(null);
                    showToast("Nem talalhato fajlvalaszto ezen az eszkozon.");
                    return false;
                }
            }
        });

        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            // The PWA's offline audio/lyrics export uses the secure native document bridge below.
            // Ordinary external downloads are opened by the system browser.
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                startActivity(intent);
            } catch (Exception ex) {
                showToast("A fajl letoltese ebben a nezetben nem tamogatott.");
            }
        });

        // Keep remote debugging disabled in the user-facing release build.
        WebView.setWebContentsDebuggingEnabled(false);
    }

    private boolean routeNavigation(Uri uri) {
        if (uri == null) return true;
        if (isTrustedHost(uri)) return false;
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if ("about".equals(scheme) || "data".equals(scheme) || "blob".equals(scheme)) return false;
        try {
            if ("http".equals(scheme) || "https".equals(scheme)) {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
                return true;
            }
            if ("mailto".equals(scheme) || "tel".equals(scheme) || "sms".equals(scheme)) {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
                return true;
            }
        } catch (Exception ex) {
            showToast("A hivatkozas nem nyithato meg.");
        }
        return true;
    }

    private boolean isTrustedHost(Uri uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())
                || !WEB_DOMAIN.equalsIgnoreCase(uri.getHost())) return false;
        // Treat only the default HTTPS port as this app's local asset origin.
        return uri.getPort() == -1 || uri.getPort() == 443;
    }

    private void installSecureExportBridge() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            return; // The PWA retains its browser share/download fallback.
        }
        WebViewCompat.addWebMessageListener(
                webView,
                "SharedMusicNative",
                Collections.singleton(TRUSTED_ORIGIN),
                (view, message, sourceOrigin, isMainFrame, replyProxy) -> {
                    if (!isMainFrame || sourceOrigin == null
                            || !TRUSTED_ORIGIN.equals(sourceOrigin.toString())
                            || message.getType() != WebMessageCompat.TYPE_STRING) return;
                    final String payload = message.getData();
                    if (payload != null && payload.contains("\"type\":\"nativeYoutubePlay\"")) {
                        runOnUiThread(() -> handleNativeYoutubePlay(payload));
                    } else if (payload != null && payload.contains("\"type\":\"nativeYoutubeControl\"")) {
                        runOnUiThread(() -> handleNativeYoutubeControl(payload));
                    } else if (payload != null && payload.contains("\"type\":\"media\"")) {
                        runOnUiThread(() -> handleNativeMediaMessage(payload));
                    } else if (payload != null && payload.contains("\"type\":\"youtubeResolve\"")) {
                        youtubeExecutor.execute(() -> handleNativeYoutubeResolveMessage(payload));
                    } else if (payload != null && payload.contains("\"type\":\"presence\"")) {
                        runOnUiThread(() -> handleNativePresenceMessage(payload));
                    } else {
                        exportExecutor.execute(() -> handleExportMessage(payload));
                    }
                }
        );
    }


    private void handleNativeYoutubePlay(String payload) {
        try {
            JSONObject data = new JSONObject(payload);
            streamForbidden = false;
            playbackSequence = data.optInt("sequence", 0);
            resumeMs = Math.max(0L, (long)(data.optDouble("seconds", 0) * 1000));
            playWhenReady = data.optBoolean("playing", true);
            playbackVolume = readVolume(data);
            String url = data.optString("url", "");
            if (!(url.startsWith("https://") || url.startsWith("file://"))) {
                throw new IllegalArgumentException("Érvénytelen YouTube hangfolyam vagy letöltött fájl.");
            }
            Map<String, String> headers = new HashMap<>();
            JSONObject h = data.optJSONObject("headers");
            addAllowedRequestHeaders(headers, h);
            File downloadedAudio = new File(Uri.parse(url).getPath() == null ? "" : Uri.parse(url).getPath());
            if ("file".equalsIgnoreCase(Uri.parse(url).getScheme()) && downloadedAudio.exists()) {
                activeNativeYoutubeCandidates = new JSONArray();
                activeNativeYoutubeCandidateIndex = -1;
                if (nativeAudioPlayer != null) nativeAudioPlayer.release();
                nativeAudioPlayer = new ExoPlayer.Builder(this).build();
                nativePlayerListenersAttached = false;
                attachNativePlayerListenersIfNeeded();
                nativeYoutubeActive = true;
                nativeAudioPlayer.setMediaItem(MediaItem.fromUri(Uri.fromFile(downloadedAudio)));
                prepareNativePlayer(nativeAudioPlayer);
                return;
            }

            JSONArray candidates = data.optJSONArray("candidates");
            if (candidates == null || candidates.length() == 0) {
                // Compatibility path for an older WebView message: still play the
                // URL, but tell Media3 the container when the resolver supplied it.
                JSONObject fallback = new JSONObject();
                fallback.put("url", url);
                fallback.put("mimeType", data.optString("mimeType", ""));
                candidates = new JSONArray().put(fallback);
            }
            activeNativeYoutubeCandidates = candidates;
            activeNativeYoutubeHeaders = headers;
            nativeYoutubeActive = true;
            startNativeYoutubeCandidate(0);
        } catch (Exception ex) {
            nativeYoutubeActive = false;
            sendNativePlayerError(ex.getMessage());
        }
    }

    private static float readVolume(JSONObject data) {
        return (float) Math.max(0, Math.min(100, data.optDouble("volume", 100))) / 100f;
    }

    private void prepareNativePlayer(ExoPlayer player) {
        // A combined stream may be the only source with sound. Never render video.
        player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, true).build());
        player.setVolume(playbackVolume);
        if (resumeMs > 0) player.seekTo(resumeMs);
        player.setPlayWhenReady(playWhenReady);
        player.prepare();
    }

    // Keep the extractor's cookie jar and HTTP handlers on the native side.
    // Only a URL returned by that extractor can opt into this fallback.
    private volatile StreamSession resolvedSession;
    private static final class StreamSession {
        final PyObject downloader;
        final Set<String> urls = new HashSet<>();

        StreamSession(PyObject downloader, ArrayList<JSONObject> sources) {
            this.downloader = downloader;
            for (JSONObject source : sources) urls.add(source.optString("url"));
        }
    }

    /** Media3 calls open/read/close on its loader thread. Never cache media on disk. */
    private static final class YtDlpDataSource extends BaseDataSource {
        private static final long CHUNK = 4L << 20;
        private final PyObject downloader;
        private final Map<String, String> headers;
        private final boolean playlist;
        private DataSpec spec;
        private PyObject response;
        private Uri uri;
        private long position, remaining, partRemaining;
        private boolean opened;

        YtDlpDataSource(PyObject downloader, Map<String, String> headers, boolean playlist) {
            super(true);
            this.downloader = downloader;
            this.headers = headers;
            this.playlist = playlist;
        }

        @Override public long open(DataSpec dataSpec) throws IOException {
            transferInitializing(dataSpec);
            spec = dataSpec;
            position = spec.position;
            remaining = spec.length;
            openPart();
            opened = true;
            transferStarted(spec);
            return remaining;
        }

        private void openPart() throws IOException {
            String host = spec.uri.getHost();
            if (!"https".equals(spec.uri.getScheme()) || host == null
                    || !(host.endsWith(".googlevideo.com") || host.endsWith(".youtube.com"))) {
                throw new IOException("Unexpected YouTube media host");
            }
            try {
                PyObject request = Python.getInstance().getModule("yt_dlp.networking.common")
                        .callAttr("Request", spec.uri.toString());
                PyObject fields = request.get("headers");
                for (Map.Entry<String, String> header : headers.entrySet()) {
                    // Let the cookie jar scope cookies to each HLS segment host.
                    if (playlist && "Cookie".equalsIgnoreCase(header.getKey())) continue;
                    fields.callAttr("__setitem__", header.getKey(), header.getValue());
                }
                fields.callAttr("__setitem__", "Accept-Encoding", "identity");
                // Leave whole HLS manifests/segments intact. For progressive media
                // request bounded ranges, including the first request at offset 0.
                if (!playlist || position != 0 || remaining != C.LENGTH_UNSET) {
                    long count = playlist ? remaining
                            : remaining == C.LENGTH_UNSET ? CHUNK : Math.min(CHUNK, remaining);
                    String end = count == C.LENGTH_UNSET ? "" : Long.toString(position + count - 1);
                    fields.callAttr("__setitem__", "Range", "bytes=" + position + "-" + end);
                }
                response = downloader.callAttr("urlopen", request);
                uri = Uri.parse(response.get("url").toString());
                int status = response.get("status").toInt();
                if (status == 206) {
                    String range = pyString(response.callAttr("get_header", "Content-Range"));
                    java.util.regex.Matcher match = RANGE.matcher(range == null ? "" : range);
                    if (!match.matches() || Long.parseLong(match.group(1)) != position) {
                        throw new IOException("Unexpected YouTube range offset");
                    }
                    partRemaining = Long.parseLong(match.group(2)) - position + 1;
                    long available = Long.parseLong(match.group(3)) - position;
                    if (partRemaining <= 0 || partRemaining > available) {
                        throw new IOException("Invalid YouTube range length");
                    }
                    if (remaining == C.LENGTH_UNSET) remaining = available;
                } else if (status == 200 && position == 0) {
                    String length = pyString(response.callAttr("get_header", "Content-Length"));
                    if (remaining == C.LENGTH_UNSET && length != null) remaining = Long.parseLong(length);
                    partRemaining = remaining;
                } else {
                    throw new IOException("YouTube did not honor the requested offset");
                }
            } catch (RuntimeException error) {
                String message = error.getMessage();
                if (message != null && message.contains("HTTP Error 403")) {
                    throw new HttpDataSource.InvalidResponseCodeException(403, "Forbidden", null,
                            Collections.emptyMap(), spec, new byte[0]);
                }
                throw new IOException("yt-dlp stream open failed", error);
            }
        }

        private static final java.util.regex.Pattern RANGE =
                java.util.regex.Pattern.compile("bytes ([0-9]+)-([0-9]+)/([0-9]+)");

        @Override public int read(byte[] buffer, int offset, int length) throws IOException {
            if (length == 0) return 0;
            if (remaining == 0) return C.RESULT_END_OF_INPUT;
            if (Thread.currentThread().isInterrupted()) throw new java.io.InterruptedIOException();
            if (partRemaining == 0) {
                closeResponse();
                openPart();
            }
            int size = Math.min(length, 65536);
            if (remaining != C.LENGTH_UNSET) size = (int) Math.min(size, remaining);
            if (partRemaining != C.LENGTH_UNSET) size = (int) Math.min(size, partRemaining);
            byte[] data;
            try {
                data = response.callAttr("read", size).toJava(byte[].class);
            } catch (RuntimeException error) {
                throw new IOException("yt-dlp stream read failed", error);
            }
            if (data.length == 0) {
                if (remaining != C.LENGTH_UNSET) throw new java.io.EOFException();
                return C.RESULT_END_OF_INPUT;
            }
            System.arraycopy(data, 0, buffer, offset, data.length);
            position += data.length;
            if (remaining != C.LENGTH_UNSET) remaining -= data.length;
            if (partRemaining != C.LENGTH_UNSET) partRemaining -= data.length;
            bytesTransferred(data.length);
            return data.length;
        }

        @Override public Uri getUri() { return uri; }

        private void closeResponse() {
            if (response == null) return;
            try { response.callAttr("close"); }
            catch (RuntimeException ignored) { }
            finally { response = null; }
        }

        @Override public void close() {
            closeResponse();
            uri = null;
            spec = null;
            if (opened) {
                opened = false;
                transferEnded();
            }
        }
    }

    /** Start one source with video disabled. If Media3 rejects it, the listener tries the next format. */
    private void startNativeYoutubeCandidate(int index) {
        startNativeYoutubeCandidate(index, false);
    }

    private void startNativeYoutubeCandidate(int index, boolean retryWithSession) {
        if (activeNativeYoutubeCandidates == null || index < 0 || index >= activeNativeYoutubeCandidates.length()) {
            nativeYoutubeActive = false;
            sendNativePlayerError("A YouTube-hang egyik Android-kompatibilis hangformátuma sem indult el.", true);
            return;
        }
        try {
            JSONObject candidate = activeNativeYoutubeCandidates.getJSONObject(index);
            String url = candidate.optString("url", "");
            String mimeType = candidate.optString("mimeType", "");
            if (!url.startsWith("https://")) {
                startNativeYoutubeCandidate(index + 1);
                return;
            }

            if (nativeAudioPlayer != null) {
                ExoPlayer previous = nativeAudioPlayer;
                nativeAudioPlayer = null;
                previous.release();
            }
            nativePlayerListenersAttached = false;

            Map<String, String> candidateHeaders = new HashMap<>(activeNativeYoutubeHeaders);
            addAllowedRequestHeaders(candidateHeaders, candidate.optJSONObject("headers"));
            DefaultHttpDataSource.Factory httpFactory = new DefaultHttpDataSource.Factory()
                    .setConnectTimeoutMs(20000)
                    .setReadTimeoutMs(30000)
                    .setAllowCrossProtocolRedirects(true);
            if (!containsHeader(candidateHeaders, "User-Agent")) {
                httpFactory.setUserAgent("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36");
            }
            httpFactory.setDefaultRequestProperties(candidateHeaders);
            StreamSession session = resolvedSession;
            boolean canUseSession = session != null && session.urls.contains(url);
            DefaultMediaSourceFactory mediaSourceFactory = new DefaultMediaSourceFactory(this);
            if (retryWithSession && canUseSession) {
                boolean playlist = MimeTypes.APPLICATION_M3U8.equals(mimeType);
                mediaSourceFactory.setDataSourceFactory(
                        () -> new YtDlpDataSource(session.downloader, candidateHeaders, playlist));
            } else {
                mediaSourceFactory.setDataSourceFactory(httpFactory);
            }
            final ExoPlayer player = new ExoPlayer.Builder(this)
                    .setMediaSourceFactory(mediaSourceFactory)
                    .build();
            nativeAudioPlayer = player;
            activeNativeYoutubeCandidateIndex = index;
            player.addListener(new Player.Listener() {
                @Override public void onIsPlayingChanged(boolean playing) {
                    if (nativeAudioPlayer == player && nativeYoutubeActive) sendNativePlayerEvent("state", playing);
                }
                @Override public void onPlaybackStateChanged(int state) {
                    if (nativeAudioPlayer != player || !nativeYoutubeActive) return;
                    if (state == Player.STATE_READY) sendNativePlayerEvent("ready", player.isPlaying());
                    if (state == Player.STATE_ENDED) sendNativePlayerEvent("ended", false);
                }
                @Override public void onPlayerError(PlaybackException error) {
                    if (nativeAudioPlayer != player || !nativeYoutubeActive) return;
                    boolean forbidden = false;
                    for (Throwable cause = error; cause != null; cause = cause.getCause()) {
                        if (cause instanceof HttpDataSource.InvalidResponseCodeException
                                && ((HttpDataSource.InvalidResponseCodeException) cause).responseCode == 403) {
                            forbidden = true;
                            streamForbidden = true;
                            break;
                        }
                    }
                    long position = player.getCurrentPosition();
                    if (position > 0) resumeMs = position;
                    if (forbidden && !retryWithSession && canUseSession && resolvedSession == session) {
                        sendNativePlayerEvent("fallback", false);
                        startNativeYoutubeCandidate(index, true);
                        return;
                    }
                    int next = activeNativeYoutubeCandidateIndex + 1;
                    android.util.Log.w("SharedMusic", "Media3 rejected playback candidate " + (index + 1), error);
                    if (next < activeNativeYoutubeCandidates.length()) {
                        sendNativePlayerEvent("fallback", false);
                        startNativeYoutubeCandidate(next);
                    } else {
                        nativeYoutubeActive = false;
                        sendNativePlayerError(describeNativePlaybackError(error), true);
                    }
                }
            });
            MediaItem.Builder item = new MediaItem.Builder().setUri(url);
            if (!TextUtils.isEmpty(mimeType)) item.setMimeType(mimeType);
            player.setMediaItem(item.build());
            prepareNativePlayer(player);
        } catch (Exception ex) {
            android.util.Log.w("SharedMusic", "Could not start playback candidate " + (index + 1), ex);
            startNativeYoutubeCandidate(index + 1);
        }
    }

    private static String describeNativePlaybackError(PlaybackException error) {
        StringBuilder message = new StringBuilder("A YouTube-hangfolyamot az Android-lejátszó nem tudta megnyitni");
        if (error != null && !TextUtils.isEmpty(error.getMessage())) message.append(": ").append(error.getMessage());
        Throwable cause = error == null ? null : error.getCause();
        if (cause != null && !TextUtils.isEmpty(cause.getMessage())) {
            message.append(" (részlet: ").append(cause.getClass().getSimpleName()).append(": ").append(cause.getMessage()).append(")");
        }
        message.append(". A rendszer több hangformátumot is megpróbált.");
        return message.toString();
    }

    private boolean nativePlayerListenersAttached = false;
    private void attachNativePlayerListenersIfNeeded() {
        if (nativeAudioPlayer == null || nativePlayerListenersAttached) return;
        nativePlayerListenersAttached = true;
        nativeAudioPlayer.addListener(new Player.Listener() {
            @Override public void onIsPlayingChanged(boolean playing) { sendNativePlayerEvent("state", playing); }
            @Override public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_READY) sendNativePlayerEvent("ready", nativeAudioPlayer.isPlaying());
                if (state == Player.STATE_ENDED) sendNativePlayerEvent("ended", false);
            }
            @Override public void onPlayerError(PlaybackException error) { sendNativePlayerError(error.getMessage()); }
        });
    }

    private void handleNativeYoutubeControl(String payload) {
        try {
            JSONObject data = new JSONObject(payload); String action = data.optString("action", "");
            if (nativeAudioPlayer == null || (!nativeYoutubeActive && !"stop".equals(action))) return;
            if ("play".equals(action)) { playWhenReady = true; nativeAudioPlayer.play(); }
            else if ("pause".equals(action)) { playWhenReady = false; nativeAudioPlayer.pause(); }
            else if ("volume".equals(action)) {
                playbackVolume = readVolume(data);
                nativeAudioPlayer.setVolume(playbackVolume);
            } else if ("stop".equals(action)) {
                nativeYoutubeActive = false;
                ExoPlayer previous = nativeAudioPlayer;
                nativeAudioPlayer = null;
                previous.release();
                activeNativeYoutubeCandidates = new JSONArray();
                activeNativeYoutubeHeaders.clear();
            } else if ("seek".equals(action)) {
                resumeMs = Math.max(0L, (long)(data.optDouble("seconds", 0d) * 1000d));
                nativeAudioPlayer.seekTo(resumeMs);
            }
            else if ("position".equals(action)) sendNativePlayerEvent("position", nativeAudioPlayer.isPlaying());
        } catch (Exception ex) { android.util.Log.w("SharedMusic", "Native player control failed", ex); }
    }

    private void sendNativePlayerEvent(String event, boolean playing) {
        if (webView == null || !webPageReady || nativeAudioPlayer == null) return;
        long pos = nativeAudioPlayer.getCurrentPosition(), dur = nativeAudioPlayer.getDuration();
        String js = "window.dispatchEvent(new CustomEvent('sharedmusic-native-player',{detail:{sequence:" + playbackSequence + ",event:'" + event + "',playing:" + playing + ",position:" + Math.max(0,pos)/1000d + ",duration:" + (dur > 0 ? dur/1000d : 0) + "}}));";
        runOnUiThread(() -> { if (webView != null) webView.evaluateJavascript(js, null); });
    }
    private void sendNativePlayerError(String message) { sendNativePlayerError(message, false); }

    private void sendNativePlayerError(String message, boolean retryable) {
        String js = "window.dispatchEvent(new CustomEvent('sharedmusic-native-player',{detail:{event:'error',sequence:"
                + playbackSequence + ",retryable:" + retryable + ",forbidden:" + streamForbidden + ",position:" + resumeMs / 1000d
                + ",message:" + JSONObject.quote(message == null ? "Lejátszási hiba" : message) + "}}));";
        runOnUiThread(() -> { if (webView != null && webPageReady) webView.evaluateJavascript(js, null); });
    }

    /** Resolve several Android-compatible sources with audio; playback can fall back if one fails. */
    private void handleNativeYoutubeResolveMessage(String payload) {
        String requestId = "";
        try {
            JSONObject request = new JSONObject(payload);
            requestId = request.optString("requestId", "");
            String sourceUrl = request.optString("url", "");
            if (TextUtils.isEmpty(requestId)) throw new IllegalArgumentException("Hiányzó lejátszási kérésazonosító.");

            Uri source = Uri.parse(sourceUrl);
            String host = source.getHost() == null ? "" : source.getHost().toLowerCase(Locale.ROOT);
            boolean youtubeHost = "youtu.be".equals(host) || "youtube.com".equals(host)
                    || host.endsWith(".youtube.com") || "youtube-nocookie.com".equals(host)
                    || host.endsWith(".youtube-nocookie.com");
            if (!"https".equalsIgnoreCase(source.getScheme()) || !youtubeHost) {
                throw new IllegalArgumentException("Csak érvényes HTTPS YouTube-link oldható fel.");
            }

            if (!Python.isStarted()) Python.start(new AndroidPlatform(getApplicationContext()));
            Python python = Python.getInstance();
            PyObject ytDlpModule = python.getModule("yt_dlp");
            PyObject options = python.getBuiltins().callAttr("dict");
            // Resolve URLs only. No media file is downloaded or cached.
            options.asMap().put(PyObject.fromJava("noplaylist"), PyObject.fromJava(true));
            options.asMap().put(PyObject.fromJava("quiet"), PyObject.fromJava(true));
            options.asMap().put(PyObject.fromJava("no_warnings"), PyObject.fromJava(true));
            options.asMap().put(PyObject.fromJava("skip_download"), PyObject.fromJava(true));
            // Only probe the selected formats on the final 403 refresh. An
            // extractor can return valid metadata for an inaccessible URL.
            boolean verifySelected = request.optBoolean("verifySelected", false);
            if (verifySelected) {
                options.asMap().put(PyObject.fromJava("check_formats"), PyObject.fromJava("selected"));
            }
            options.asMap().put(PyObject.fromJava("extract_flat"), PyObject.fromJava(false));
            // Prefer a separate track. Let yt-dlp return metadata even when
            // this client only exposes combined formats with sound.
            String preferred = "bestaudio[abr<=128]/bestaudio[abr<=160]/bestaudio/best[height<=360]/best";
            // After a rejected progressive URL, prefer a verified playlist when available.
            String selector = verifySelected
                    ? "bestaudio[protocol^=m3u8]/best[protocol^=m3u8][height<=360]/" + preferred
                    : preferred;
            options.asMap().put(PyObject.fromJava("format"), PyObject.fromJava(selector));
            options.asMap().put(PyObject.fromJava("cachedir"), PyObject.fromJava(false));
            options.asMap().put(PyObject.fromJava("geo_bypass"), PyObject.fromJava(true));
            options.asMap().put(PyObject.fromJava("socket_timeout"), PyObject.fromJava(20));
            options.asMap().put(PyObject.fromJava("retries"), PyObject.fromJava(2));
            options.asMap().put(PyObject.fromJava("extractor_retries"), PyObject.fromJava(2));

            // Try clients independently. Keep the first client that actually exposes
            // supported formats with audio, not merely one that returns video metadata.
            PyObject info = null;
            ArrayList<JSONObject> selectedCandidates = new ArrayList<>();
            // The Windows SharedMusic app uses yt-dlp's standard client path.
            // Keep that exact path first; alternate clients are only fallbacks.
            String[] clientAttempts = new String[] {"", "web", "android", "ios"};
            Throwable resolveFailure = null;
            int nextClient = 0;
            for (int i = Math.max(0, request.optInt("clientStart", 0)); i < clientAttempts.length; i++) {
                String client = clientAttempts[i];
                try {
                    PyObject attemptOptions = python.getBuiltins().callAttr("dict");
                    attemptOptions.callAttr("update", options);
                    if (!TextUtils.isEmpty(client)) {
                        PyObject extractorArgs = python.getBuiltins().callAttr("dict");
                        PyObject youtubeArgs = python.getBuiltins().callAttr("dict");
                        PyObject playerClients = python.getBuiltins().callAttr("list");
                        // Android's embedded Python has no standalone JavaScript runtime.
                        // Include JS-less extraction in the existing web fallback batch.
                        if ("web".equals(client)) {
                            playerClients.callAttr("append", "visionos");
                            playerClients.callAttr("append", "android_vr");
                        }
                        playerClients.callAttr("append", PyObject.fromJava(client));
                        youtubeArgs.asMap().put(PyObject.fromJava("player_client"), playerClients);
                        extractorArgs.asMap().put(PyObject.fromJava("youtube"), youtubeArgs);
                        attemptOptions.asMap().put(PyObject.fromJava("extractor_args"), extractorArgs);
                    }
                    PyObject downloader = ytDlpModule.callAttr("YoutubeDL", attemptOptions);
                    PyObject attemptInfo = downloader.callAttr("extract_info", sourceUrl, false);
                    if (attemptInfo != null && !"None".equals(attemptInfo.toString())) {
                        ArrayList<JSONObject> attemptCandidates = buildNativeAudioCandidates(attemptInfo, verifySelected);
                        if (!attemptCandidates.isEmpty()) {
                            info = attemptInfo;
                            selectedCandidates = attemptCandidates;
                            resolvedSession = new StreamSession(downloader, attemptCandidates);
                            nextClient = i + 1 < clientAttempts.length ? i + 1 : 0;
                            break;
                        }
                        resolveFailure = new IllegalStateException("A(z) " + (TextUtils.isEmpty(client) ? "alapértelmezett" : client)
                                + " YouTube-kliens nem adott vissza támogatott hangsávot.");
                    }
                } catch (Throwable attemptError) {
                    resolveFailure = attemptError;
                }
            }
            if (info == null || selectedCandidates.isEmpty()) {
                if (resolveFailure != null) throw resolveFailure;
                throw new IllegalStateException("A yt-dlp egyik YouTube-klienssel sem adott vissza Androidon lejátszható hangsávot.");
            }

            JSONObject streamHeaders = headersFromPython(info.callAttr("get", PyObject.fromJava("http_headers")));
            JSONArray candidatesJson = new JSONArray();
            for (JSONObject candidate : selectedCandidates) candidatesJson.put(candidate);
            JSONObject first = candidatesJson.getJSONObject(0);
            sendNativeYoutubeResolveResult(requestId, first.optString("url", ""), null,
                    streamHeaders, null, candidatesJson, nextClient);
        } catch (Throwable ex) {
            String message = ex.getMessage();
            if (TextUtils.isEmpty(message)) message = ex.getClass().getSimpleName();
            if (message.contains("Requested format is not available")) message = "A YouTube nem adott lejátszható hangsávot ehhez a számhoz.";
            if (message.length() > 700) message = message.substring(0, 700);
            android.util.Log.w("SharedMusic", "Embedded yt-dlp could not resolve a playable Android stream", ex);
            sendNativeYoutubeResolveResult(requestId, null, null, null, message, null, 0);
        }
    }

    private ArrayList<JSONObject> buildNativeAudioCandidates(PyObject info, boolean verifiedOnly) {
        ArrayList<JSONObject> candidates = new ArrayList<>();
        Set<String> seenUrls = new HashSet<>();

        ArrayList<JSONObject> combined = new ArrayList<>();
        addPlaybackFormat(info, candidates, combined, seenUrls);
        // check_formats=selected only tests the top-level selection. The full
        // formats list can contain rejected URLs and displace the verified one.
        if (verifiedOnly) {
            candidates.addAll(combined);
            return candidates;
        }
        int preferred = candidates.size();
        PyObject formats = info.callAttr("get", "formats");
        if (formats != null) {
            for (PyObject format : formats.asList()) {
                addPlaybackFormat(format, candidates, combined, seenUrls);
            }
        }
        Collections.sort(candidates.subList(preferred, candidates.size()),
                Comparator.comparingInt(MainActivity::nativeAudioFormatRank));
        Collections.sort(combined, Comparator.comparingDouble(item -> item.optDouble("bandwidth", Double.MAX_VALUE)));
        // Keep the preferred audio first, but retain an HLS playlist even
        // when there are more direct URLs than the bridge's six slots.
        JSONObject playlist = firstPlaylist(candidates);
        if (playlist == null) playlist = firstPlaylist(combined);
        int reserve = Math.min(2, combined.size());
        if (candidates.size() > 6 - reserve) candidates.subList(6 - reserve, candidates.size()).clear();
        candidates.addAll(combined.subList(0, Math.min(6 - candidates.size(), combined.size())));
        if (playlist != null && !candidates.contains(playlist)) {
            candidates.set(candidates.size() - 1, playlist);
        }
        return candidates;
    }

    private static JSONObject firstPlaylist(ArrayList<JSONObject> sources) {
        for (JSONObject source : sources) {
            if (MimeTypes.APPLICATION_M3U8.equals(source.optString("mimeType"))) return source;
        }
        return null;
    }

    private static double formatNumber(PyObject format, String key) {
        try {
            PyObject value = format.callAttr("get", key);
            return value == null ? 0d : value.toDouble();
        } catch (Exception ignored) { return 0d; }
    }

    private static void addPlaybackFormat(PyObject format, ArrayList<JSONObject> audio,
                                          ArrayList<JSONObject> combined, Set<String> seen) {
        try {
            String url = pyString(format.callAttr("get", "url"));
            String acodec = pyString(format.callAttr("get", "acodec"));
            String vcodec = pyString(format.callAttr("get", "vcodec"));
            String ext = pyString(format.callAttr("get", "ext"));
            if (url == null || !url.startsWith("https://") || seen.contains(url)
                    || TextUtils.isEmpty(acodec) || "none".equalsIgnoreCase(acodec)
                    || TextUtils.isEmpty(vcodec) || TextUtils.isEmpty(ext)) return;
            PyObject drm = format.callAttr("get", "has_drm");
            if (drm != null && !"False".equals(drm.toString()) && !"None".equals(drm.toString())) return;
            boolean separate = "none".equalsIgnoreCase(vcodec);
            ext = ext.toLowerCase(Locale.ROOT);
            String protocol = pyString(format.callAttr("get", "protocol"));
            boolean hls = "m3u8".equals(protocol) || "m3u8_native".equals(protocol)
                    || "m3u8".equals(ext);
            if (!hls && !TextUtils.isEmpty(protocol) && !"https".equals(protocol)
                    && !"http".equals(protocol)) return;
            if (!hls && !("mp4".equals(ext) || "webm".equals(ext)
                    || (separate && ("m4a".equals(ext) || "mp3".equals(ext) || "aac".equals(ext)
                    || "opus".equals(ext) || "ogg".equals(ext))))) return;
            String mime = hls ? MimeTypes.APPLICATION_M3U8 : separate ? mimeForAudioExtension(ext)
                    : "webm".equals(ext) ? "video/webm" : "video/mp4";
            double abr = formatNumber(format, "abr");
            double tbr = formatNumber(format, "tbr");
            JSONObject item = new JSONObject();
            item.put("url", url);
            item.put("ext", ext);
            item.put("mimeType", mime);
            item.put("bitrate", abr > 0 ? abr : tbr);
            if (tbr > 0) item.put("bandwidth", tbr);
            item.put("headers", headersFromPython(format.callAttr("get", "http_headers")));
            item.put("formatId", pyString(format.callAttr("get", "format_id")));
            seen.add(url);
            (separate ? audio : combined).add(item);
        } catch (Exception e) {
            android.util.Log.w("SharedMusic", "Skipping invalid playback format", e);
        }
    }

    private static int nativeAudioFormatRank(JSONObject candidate) {
        String ext = candidate.optString("ext", "").toLowerCase(Locale.ROOT);
        int containerRank;
        if ("m4a".equals(ext) || "mp4".equals(ext)) containerRank = 0;
        else if ("mp3".equals(ext)) containerRank = 1;
        else if ("aac".equals(ext)) containerRank = 2;
        else if ("webm".equals(ext) || "opus".equals(ext)) containerRank = 3;
        else containerRank = 4;
        double bitrate = candidate.optDouble("bitrate", 0d);
        int bitrateClass = bitrate > 0d && bitrate <= 128d ? 0
                : bitrate > 128d && bitrate <= 160d ? 1 : 2;
        int bitrateTieBreak = bitrate > 0d ? Math.max(0, 999 - (int)Math.min(999d, bitrate)) : 999;
        return bitrateClass * 10000 + containerRank * 1000 + bitrateTieBreak;
    }

    private static JSONObject headersFromPython(PyObject httpHeaders) {
        JSONObject headers = new JSONObject();
        if (httpHeaders == null || "None".equals(httpHeaders.toString())) return headers;
        String[][] names = new String[][] {
                {"User-Agent", "user-agent"}, {"Referer", "referer"},
                {"Origin", "origin"}, {"Accept", "accept"},
                {"Accept-Language", "accept-language"}, {"Cookie", "cookie"}
        };
        for (String[] pair : names) {
            String value = pyString(httpHeaders.callAttr("get", PyObject.fromJava(pair[0])));
            if (TextUtils.isEmpty(value)) value = pyString(httpHeaders.callAttr("get", PyObject.fromJava(pair[1])));
            if (!TextUtils.isEmpty(value) && !value.contains("\r") && !value.contains("\n")) {
                try { headers.put(pair[0], value); } catch (Exception ignored) { }
            }
        }
        return headers;
    }

    private static String pyString(@Nullable PyObject value) {
        if (value == null) return null;
        try {
            String result = value.toJava(String.class);
            if (result == null || "None".equals(result)) return null;
            return result;
        } catch (Exception ignored) { return null; }
    }

    private static void addAllowedRequestHeaders(Map<String, String> target, @Nullable JSONObject source) {
        if (source == null) return;
        java.util.Iterator<String> keys = source.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            String value = source.optString(key, "");
            String lower = key.toLowerCase(Locale.ROOT);
            if (!("user-agent".equals(lower) || "referer".equals(lower) || "origin".equals(lower)
                    || "accept".equals(lower) || "accept-language".equals(lower) || "cookie".equals(lower))) continue;
            if (value.contains("\r") || value.contains("\n")) continue;
            String existing = null;
            for (String current : target.keySet()) {
                if (current.equalsIgnoreCase(key)) { existing = current; break; }
            }
            if (existing != null) target.remove(existing);
            target.put(key, value);
        }
    }

    private static boolean containsHeader(Map<String, String> headers, String name) {
        for (String key : headers.keySet()) if (name.equalsIgnoreCase(key)) return true;
        return false;
    }

    private static String mimeForAudioExtension(String ext) {
        if ("m4a".equalsIgnoreCase(ext) || "mp4".equalsIgnoreCase(ext)) return "audio/mp4";
        if ("webm".equalsIgnoreCase(ext)) return "audio/webm";
        if ("mp3".equalsIgnoreCase(ext)) return "audio/mpeg";
        if ("opus".equalsIgnoreCase(ext) || "ogg".equalsIgnoreCase(ext)) return "audio/ogg";
        if ("aac".equalsIgnoreCase(ext)) return "audio/aac";
        return "audio/mp4";
    }

    private boolean isNativeAudioUri(Uri uri) {
        return uri != null && isTrustedHost(uri) && uri.getPath() != null
                && uri.getPath().startsWith("/__native_media__/");
    }

    @Nullable
    private WebResourceResponse interceptNativeAudio(@NonNull WebResourceRequest request) {
        Uri uri = request.getUrl();
        String path = uri.getPath() == null ? "" : uri.getPath();
        String token = path.substring(path.lastIndexOf('/') + 1);
        NativeAudioSource source = nativeAudioSources.get(token);
        if (source == null) return errorAudioResponse(404, "Not Found", "A hangfolyam lejárt. Indítsd újra a zenét.");
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(source.url).openConnection();
            connection.setInstanceFollowRedirects(true);
            connection.setConnectTimeout(20000);
            connection.setReadTimeout(60000);
            connection.setUseCaches(false);
            connection.setRequestMethod("GET");
            connection.setRequestProperty("Accept-Encoding", "identity");
            // Only forward yt-dlp's relevant media headers. Host/Connection/Length are
            // managed by HttpURLConnection; forwarding them can corrupt Range requests.
            for (Map.Entry<String, String> entry : source.headers.entrySet()) {
                String key = entry.getKey();
                String lower = key.toLowerCase(Locale.ROOT);
                if ("user-agent".equals(lower) || "accept".equals(lower)
                        || "accept-language".equals(lower) || "referer".equals(lower)
                        || "origin".equals(lower) || "sec-fetch-mode".equals(lower)
                        || "cookie".equals(lower)) {
                    connection.setRequestProperty(key, entry.getValue());
                }
            }
            String range = headerValue(request.getRequestHeaders(), "Range");
            if (!TextUtils.isEmpty(range)) connection.setRequestProperty("Range", range);
            String ifRange = headerValue(request.getRequestHeaders(), "If-Range");
            if (!TextUtils.isEmpty(ifRange)) connection.setRequestProperty("If-Range", ifRange);

            int code = connection.getResponseCode();
            String reason = connection.getResponseMessage();
            String upstreamType = connection.getContentType();
            if (code != HttpURLConnection.HTTP_OK && code != HttpURLConnection.HTTP_PARTIAL) {
                android.util.Log.w("SharedMusic", "YouTube audio upstream returned HTTP " + code
                        + "; type=" + upstreamType + "; range=" + range);
            }
            InputStream stream = code >= 400 ? connection.getErrorStream() : connection.getInputStream();
            if (stream == null) stream = new ByteArrayInputStream(new byte[0]);
            final HttpURLConnection streamConnection = connection;
            stream = new FilterInputStream(stream) {
                @Override public void close() throws java.io.IOException {
                    try { super.close(); } finally { streamConnection.disconnect(); }
                }
            };
            Map<String, String> responseHeaders = new HashMap<>();
            copyResponseHeader(connection, responseHeaders, "Content-Length");
            copyResponseHeader(connection, responseHeaders, "Content-Range");
            copyResponseHeader(connection, responseHeaders, "Accept-Ranges");
            copyResponseHeader(connection, responseHeaders, "Last-Modified");
            copyResponseHeader(connection, responseHeaders, "Cache-Control");
            responseHeaders.put("Accept-Ranges", "bytes");
            responseHeaders.put("Access-Control-Allow-Origin", TRUSTED_ORIGIN);
            responseHeaders.put("Cache-Control", "no-store");
            // The chosen yt-dlp format determines the actual audio container. Do not
            // trust CDN labels such as video/mp4 or application/octet-stream here.
            String contentType = TextUtils.isEmpty(source.mimeType) ? "audio/mp4" : source.mimeType;
            responseHeaders.put("Content-Type", contentType);
            if (code < 200 || code > 599) code = 502;
            if (TextUtils.isEmpty(reason)) reason = code == 206 ? "Partial Content" : (code == 200 ? "OK" : "Media Error");
            return new WebResourceResponse(contentType, null, code, reason, responseHeaders, stream);
        } catch (Exception ex) {
            android.util.Log.w("SharedMusic", "Native media proxy request failed", ex);
            return errorAudioResponse(502, "Bad Gateway", ex.getMessage() == null ? "A hangfolyam nem érhető el." : ex.getMessage());
        }
    }

    private static String headerValue(Map<String, String> headers, String name) {
        if (headers == null) return null;
        for (Map.Entry<String, String> entry : headers.entrySet()) if (name.equalsIgnoreCase(entry.getKey())) return entry.getValue();
        return null;
    }

    private static void copyResponseHeader(HttpURLConnection connection, Map<String, String> output, String name) {
        String value = connection.getHeaderField(name);
        if (!TextUtils.isEmpty(value)) output.put(name, value);
    }

    private static WebResourceResponse errorAudioResponse(int code, String reason, String message) {
        byte[] body = (message == null ? "" : message).getBytes(java.nio.charset.StandardCharsets.UTF_8);
        Map<String, String> headers = new HashMap<>();
        headers.put("Content-Type", "text/plain; charset=utf-8");
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse("text/plain", "UTF-8", code, reason, headers, new ByteArrayInputStream(body));
    }

    private void dispatchSavedNativeSession() {
        String access = getSharedPreferences("sharedmusic_presence", MODE_PRIVATE).getString("accessToken", null);
        String refresh = getSharedPreferences("sharedmusic_presence", MODE_PRIVATE).getString("refreshToken", null);
        if (TextUtils.isEmpty(access) || TextUtils.isEmpty(refresh) || webView == null) return;
        String script = "window.dispatchEvent(new CustomEvent('sharedmusic-native-session-refreshed',{detail:{accessToken:" + JSONObject.quote(access)
                + ",refreshToken:" + JSONObject.quote(refresh) + "}}));";
        webView.evaluateJavascript(script, null);
    }

    private void handleNativePresenceMessage(String payload) {
        try {
            JSONObject data = new JSONObject(payload);
            String action = data.optString("action", "session");
            if ("hosting".equals(action)) {
                PresenceService.hostUserId = data.optString("userId", "");
                return;
            }
            if ("stop".equals(action)) {
                PresenceService.hostUserId = "";
                requestPresenceStop();
                presenceUserId = null; presenceAccessToken = null; presenceRefreshToken = null;
                presenceSupabaseUrl = null; presenceApiKey = null;
                return;
            }
            presenceUserId = data.optString("userId", null);
            presenceAccessToken = data.optString("accessToken", null);
            presenceRefreshToken = data.optString("refreshToken", null);
            presenceSupabaseUrl = data.optString("supabaseUrl", null);
            presenceApiKey = data.optString("apiKey", null);
        } catch (Exception ex) {
            android.util.Log.w("SharedMusic", "Could not read native presence credentials", ex);
        }
    }

    public static void applyNativeRefreshedSession(String accessToken, String refreshToken) {
        MainActivity activity = currentActivity == null ? null : currentActivity.get();
        if (activity == null || activity.webView == null || !activity.webPageReady) return;
        try {
            String access = JSONObject.quote(accessToken);
            String refresh = JSONObject.quote(refreshToken);
            activity.runOnUiThread(() -> {
                if (activity.webView != null) activity.webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('sharedmusic-native-session-refreshed',{detail:{accessToken:" + access + ",refreshToken:" + refresh + "}}));", null);
            });
        } catch (Exception ex) {
            android.util.Log.w("SharedMusic", "Could not update WebView Supabase session", ex);
        }
    }

    private void sendNativeYoutubeResolveResult(String requestId, @Nullable String streamUrl,
                                                @Nullable String proxyUrl, @Nullable JSONObject headers,
                                                @Nullable String error, @Nullable JSONArray candidates, int nextClient) {
        if (TextUtils.isEmpty(requestId)) return;
        try {
            JSONObject detail = new JSONObject();
            detail.put("requestId", requestId);
            if (streamUrl != null) detail.put("url", streamUrl);
            if (proxyUrl != null) detail.put("proxyUrl", proxyUrl);
            if (headers != null) detail.put("headers", headers);
            if (error != null) detail.put("error", error);
            if (candidates != null) detail.put("candidates", candidates);
            detail.put("nextClient", nextClient);
            final String json = detail.toString();
            runOnUiThread(() -> {
                if (webView == null || !webPageReady) return;
                webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('sharedmusic-native-youtube-resolved',{detail:" + json + "}));",
                        null);
            });
        } catch (Exception ex) {
            android.util.Log.w("SharedMusic", "Could not return native yt-dlp result to WebView", ex);
        }
    }

    private void handleNativeMediaMessage(String payload) {
        try {
            JSONObject data = new JSONObject(payload);
            if (!"media".equals(data.optString("type"))) return;
            String event = data.optString("event", "");
            if ("nativeYoutubePlay".equals(event)) { handleNativeYoutubePlay(payload); return; }
            if ("nativeYoutubeControl".equals(event)) { handleNativeYoutubeControl(payload); return; }
            if ("metadata".equals(event)) {
                nativeMediaTitle = data.optString("title", "SharedMusic");
                nativeMediaArtist = data.optString("artist", "");
                nativeMediaAlbum = data.optString("album", "");
                nativeMediaDurationMs = Math.max(0L, (long) (data.optDouble("durationSeconds", 0d) * 1000d));
                if (MediaPlaybackService.isRunning()) startMediaServiceUpdate();
                return;
            }
            if ("state".equals(event)) {
                nativeMediaState = data.optString("playbackState", "none");
                nativeMediaPositionMs = Math.max(0L, (long) (data.optDouble("positionSeconds", 0d) * 1000d));
                nativeMediaDurationMs = Math.max(0L, (long) (data.optDouble("durationSeconds", 0d) * 1000d));
                if ("none".equals(nativeMediaState)) {
                    if (MediaPlaybackService.isRunning()) stopService(new Intent(this, MediaPlaybackService.class).setAction(MediaPlaybackService.ACTION_STOP));
                } else if ("playing".equals(nativeMediaState)) {
                    requestNotificationPermissionIfNeeded();
                    startMediaServiceUpdate();
                } else if (MediaPlaybackService.isRunning()) {
                    startMediaServiceUpdate();
                }
                return;
            }
            if ("position".equals(event)) {
                nativeMediaPositionMs = Math.max(0L, (long) (data.optDouble("positionSeconds", 0d) * 1000d));
                nativeMediaDurationMs = Math.max(0L, (long) (data.optDouble("durationSeconds", 0d) * 1000d));
                if (MediaPlaybackService.isRunning()) {
                    Intent update = new Intent(this, MediaPlaybackService.class)
                            .setAction(MediaPlaybackService.ACTION_POSITION)
                            .putExtra(MediaPlaybackService.EXTRA_POSITION, nativeMediaPositionMs)
                            .putExtra(MediaPlaybackService.EXTRA_DURATION, nativeMediaDurationMs);
                    startService(update);
                }
            }
        } catch (Exception ex) {
            android.util.Log.w("SharedMusic", "Native media message rejected", ex);
        }
    }

    private void startMediaServiceUpdate() {
        Intent update = new Intent(this, MediaPlaybackService.class)
                .setAction(MediaPlaybackService.ACTION_UPDATE)
                .putExtra(MediaPlaybackService.EXTRA_TITLE, nativeMediaTitle)
                .putExtra(MediaPlaybackService.EXTRA_ARTIST, nativeMediaArtist)
                .putExtra(MediaPlaybackService.EXTRA_ALBUM, nativeMediaAlbum)
                .putExtra(MediaPlaybackService.EXTRA_STATE, nativeMediaState)
                .putExtra(MediaPlaybackService.EXTRA_POSITION, nativeMediaPositionMs)
                .putExtra(MediaPlaybackService.EXTRA_DURATION, nativeMediaDurationMs);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !MediaPlaybackService.isRunning()
                && "playing".equals(nativeMediaState)) {
            startForegroundService(update);
        } else {
            startService(update);
        }
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < 33 || notificationPermissionAsked
                || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED) return;
        notificationPermissionAsked = true;
        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 4103);
    }

    public static boolean dispatchNativeMediaAction(String action, long value) {
        MainActivity activity = currentActivity == null ? null : currentActivity.get();
        if (activity == null) return false;
        activity.runOnUiThread(() -> activity.queueNativeMediaAction(action, value));
        return true;
    }

    private void readPendingMediaAction(@Nullable Intent intent) {
        if (intent == null) return;
        String action = intent.getStringExtra(EXTRA_NATIVE_ACTION);
        if (!TextUtils.isEmpty(action)) {
            pendingNativeAction = action;
            pendingNativeActionValue = Math.max(0L, intent.getLongExtra(EXTRA_NATIVE_ACTION_VALUE, 0L));
            intent.removeExtra(EXTRA_NATIVE_ACTION);
            intent.removeExtra(EXTRA_NATIVE_ACTION_VALUE);
        }
    }

    private void queueNativeMediaAction(String action, long value) {
        pendingNativeAction = action == null ? "pause" : action;
        pendingNativeActionValue = Math.max(0L, value);
        dispatchPendingNativeAction();
    }

    private void dispatchPendingNativeAction() {
        if (!webPageReady || webView == null || TextUtils.isEmpty(pendingNativeAction)) return;
        String action = pendingNativeAction;
        long value = pendingNativeActionValue;
        pendingNativeAction = null;
        pendingNativeActionValue = 0L;
        String js = "window.dispatchEvent(new CustomEvent('sharedmusic-native-media-action',{detail:{action:"
                + JSONObject.quote(action)
                + ",positionMs:" + value + "}}));";
        webView.evaluateJavascript(js, null);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        readPendingMediaAction(intent);
        dispatchPendingNativeAction();
    }

    private void handleExportMessage(String payload) {
        try {
            JSONObject data = new JSONObject(payload);
            String type = data.optString("type", "");
            if ("begin".equals(type)) {
                closePendingExport(true);
                String name = sanitizeFilename(data.optString("filename", "SharedMusic.bin"));
                String mime = data.optString("mimeType", "application/octet-stream");
                File dir = new File(getCacheDir(), "sharedmusic_exports");
                if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("Nem hozhato letre az export mappaja.");
                pendingExportFile = File.createTempFile("sm_export_", ".tmp", dir);
                pendingExportStream = new BufferedOutputStream(new FileOutputStream(pendingExportFile));
                pendingExportName = name;
                if (mime.contains("/")) {
                    pendingExportMime = mime.split(";", 2)[0].trim();
                } else {
                    pendingExportMime = "application/octet-stream";
                }
                pendingExportBytes = 0;
                return;
            }
            if ("chunk".equals(type)) {
                if (pendingExportStream == null) throw new IllegalStateException("Az export nincs elokeszitve.");
                byte[] bytes = Base64.decode(data.optString("data", ""), Base64.DEFAULT);
                pendingExportBytes += bytes.length;
                if (pendingExportBytes > MAX_EXPORT_BYTES) throw new IllegalStateException("Az export merete meghaladja a 250 MB-os korlatot.");
                pendingExportStream.write(bytes);
                return;
            }
            if ("cancel".equals(type)) {
                closePendingExport(true);
                return;
            }
            if ("finish".equals(type)) {
                if (pendingExportStream == null || pendingExportFile == null) return;
                pendingExportStream.flush();
                pendingExportStream.close();
                pendingExportStream = null;
                File file = pendingExportFile;
                String name = pendingExportName;
                String mime = pendingExportMime;
                runOnUiThread(() -> requestSaveDocument(file, name, mime));
            }
        } catch (Exception ex) {
            closePendingExport(true);
            runOnUiThread(() -> showToast("A fajlt nem sikerult elokesziteni: " + ex.getMessage()));
        }
    }

    private void requestSaveDocument(File file, String filename, String mimeType) {
        if (file == null || !file.exists()) {
            showToast("Az exportalt fajl nem talalhato.");
            return;
        }
        pendingExportFile = file;
        pendingExportName = filename;
        pendingExportMime = mimeType;
        Intent create = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        create.addCategory(Intent.CATEGORY_OPENABLE);
        create.setType(mimeType == null || mimeType.isEmpty() ? "application/octet-stream" : mimeType);
        create.putExtra(Intent.EXTRA_TITLE, filename);
        try {
            startActivityForResult(create, REQUEST_SAVE_DOCUMENT);
        } catch (Exception ex) {
            showToast("Nem nyithato meg a fajlmento ablak.");
            exportExecutor.execute(() -> closePendingExport(true));
        }
    }

    private void closePendingExport(boolean deleteFile) {
        try { if (pendingExportStream != null) pendingExportStream.close(); } catch (Exception ignored) {}
        pendingExportStream = null;
        if (deleteFile && pendingExportFile != null) {
            try { pendingExportFile.delete(); } catch (Exception ignored) {}
            pendingExportFile = null;
            pendingExportName = null;
            pendingExportMime = null;
            pendingExportBytes = 0;
        }
    }

    private String sanitizeFilename(String value) {
        String name = value == null ? "SharedMusic.bin" : new File(value).getName();
        name = name.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
        if (name.isEmpty()) name = "SharedMusic.bin";
        if (name.length() > 150) name = name.substring(0, 150);
        return name;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, @Nullable Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_PICK_IMAGE) {
            if (pendingFileChooser != null) {
                Uri[] result = resultCode == RESULT_OK && data != null && data.getData() != null
                        ? new Uri[]{data.getData()} : null;
                pendingFileChooser.onReceiveValue(result);
                pendingFileChooser = null;
            }
            return;
        }
        if (requestCode == REQUEST_SAVE_DOCUMENT) {
            final File source = pendingExportFile;
            if (resultCode != RESULT_OK || data == null || data.getData() == null || source == null) {
                exportExecutor.execute(() -> closePendingExport(true));
                showToast("A fajlmentes megszakadt.");
                return;
            }
            final Uri destination = data.getData();
            exportExecutor.execute(() -> {
                try (InputStream input = new BufferedInputStream(new FileInputStream(source));
                     OutputStream output = getContentResolver().openOutputStream(destination, "w")) {
                    if (output == null) throw new IllegalStateException("A kivalasztott hely nem irhato.");
                    byte[] buffer = new byte[64 * 1024];
                    int count;
                    while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
                    output.flush();
                    runOnUiThread(() -> showToast("A SharedMusic fajl sikeresen elmentve."));
                } catch (Exception ex) {
                    runOnUiThread(() -> showToast("A fajl mentese nem sikerult: " + ex.getMessage()));
                } finally {
                    closePendingExport(true);
                }
            });
        }
    }

    private void showToast(String message) {
        runOnUiThread(() -> Toast.makeText(MainActivity.this, message, Toast.LENGTH_LONG).show());
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript(
                "(()=>{const d=[...document.querySelectorAll('dialog[open]')].pop();if(d){d.close();return true;}return false;})()",
                result -> {
                    if ("true".equals(result)) return;
                    if (webView != null && webView.canGoBack()) webView.goBack();
                    else moveTaskToBack(true);
                }
        );
    }

    @Override
    protected void onSaveInstanceState(@NonNull Bundle outState) {
        if (webView != null) webView.saveState(outState);
        super.onSaveInstanceState(outState);
    }

    private void requestPresenceStop() {
        Intent intent = new Intent(this, PresenceService.class)
                .setAction(PresenceService.ACTION_STOP)
                .putExtra(PresenceService.EXTRA_USER_ID, presenceUserId)
                .putExtra(PresenceService.EXTRA_ACCESS_TOKEN, presenceAccessToken)
                .putExtra(PresenceService.EXTRA_REFRESH_TOKEN, presenceRefreshToken)
                .putExtra(PresenceService.EXTRA_SUPABASE_URL, presenceSupabaseUrl)
                .putExtra(PresenceService.EXTRA_API_KEY, presenceApiKey);
        try {
            // Activity is still foreground during logout/finish, so the stop intent
            // can also run when the background service is not currently started.
            startService(intent);
        } catch (Exception ex) {
            android.util.Log.w("SharedMusic", "Could not send graceful presence stop", ex);
            stopService(new Intent(this, PresenceService.class));
        }
        presenceServiceRequested = false;
    }

    private boolean presenceServiceRequested = false;

    private void startPresenceServiceIfReady() {
        if (presenceServiceRequested || isFinishing()
                || TextUtils.isEmpty(presenceUserId)
                || TextUtils.isEmpty(presenceAccessToken)
                || TextUtils.isEmpty(presenceRefreshToken)
                || TextUtils.isEmpty(presenceSupabaseUrl)
                || TextUtils.isEmpty(presenceApiKey)) return;
        Intent intent = new Intent(this, PresenceService.class)
                .setAction(PresenceService.ACTION_START)
                .putExtra(PresenceService.EXTRA_USER_ID, presenceUserId)
                .putExtra(PresenceService.EXTRA_ACCESS_TOKEN, presenceAccessToken)
                .putExtra(PresenceService.EXTRA_REFRESH_TOKEN, presenceRefreshToken)
                .putExtra(PresenceService.EXTRA_SUPABASE_URL, presenceSupabaseUrl)
                .putExtra(PresenceService.EXTRA_API_KEY, presenceApiKey);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(intent);
            else startService(intent);
            presenceServiceRequested = true;
        } catch (Exception ex) {
            android.util.Log.w("SharedMusic", "Could not start background presence service", ex);
            presenceServiceRequested = false;
        }
    }

    @Override
    protected void onUserLeaveHint() {
        // This callback runs before the app loses foreground status when the user
        // presses Home or switches apps, giving Android the best chance to accept FGS start.
        startPresenceServiceIfReady();
        super.onUserLeaveHint();
    }

    @Override
    protected void onPause() {
        // Fallback for screen-lock and system interruptions that do not call onUserLeaveHint.
        startPresenceServiceIfReady();
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        stopService(new Intent(this, PresenceService.class));
        presenceServiceRequested = false;
        currentActivity = new WeakReference<>(this);
        if (webView != null) {
            webView.onResume();
            if (webPageReady) {
                dispatchSavedNativeSession();
                webView.evaluateJavascript("window.dispatchEvent(new Event('sharedmusic-app-resumed'));", null);
            }
        }
    }

    @Override
    protected void onDestroy() {
        if (nativeAudioPlayer != null) { nativeAudioPlayer.release(); nativeAudioPlayer = null; nativeYoutubeActive = false; }
        if (currentActivity != null && currentActivity.get() == this) currentActivity = new WeakReference<>(null);
        // If the user explicitly finishes the app, don't leave a ghost media notification
        // whose WebView audio engine has already been destroyed. Moving the app to the
        // background does not finish this Activity and therefore keeps playback alive.
        if (isFinishing()) {
            requestPresenceStop();
            if (MediaPlaybackService.isRunning()) stopService(new Intent(this, MediaPlaybackService.class));
        }
        if (pendingFileChooser != null) {
            pendingFileChooser.onReceiveValue(null);
            pendingFileChooser = null;
        }
        exportExecutor.shutdown();
        youtubeExecutor.shutdownNow();
        resolvedSession = null;
        if (webView != null) {
            webView.stopLoading();
            webView.setWebChromeClient(null);
            webView.setWebViewClient(null);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    /** Maps the root path to the bundled PWA's index.html and sibling assets. */
    private static final class RootAssetsPathHandler implements WebViewAssetLoader.PathHandler {
        private final WebViewAssetLoader.AssetsPathHandler delegate;
        RootAssetsPathHandler(Activity activity) {
            delegate = new WebViewAssetLoader.AssetsPathHandler(activity);
        }
        @Nullable
        @Override
        public WebResourceResponse handle(@NonNull String path) {
            String normalized = path == null || path.isEmpty() ? "index.html" : path;
            if (normalized.startsWith("/") || normalized.contains("..") || normalized.contains("\\")) return null;
            return delegate.handle(normalized);
        }
    }
}

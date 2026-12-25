package hu.sharedmusic.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.text.TextUtils;

import androidx.annotation.Nullable;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Keeps last_seen_at alive while the signed-in SharedMusic app is backgrounded. */
public final class PresenceService extends Service {
    public static final String ACTION_START = "hu.sharedmusic.app.presence.START";
    public static final String ACTION_STOP = "hu.sharedmusic.app.presence.STOP";
    public static final String EXTRA_USER_ID = "userId";
    public static final String EXTRA_ACCESS_TOKEN = "accessToken";
    public static final String EXTRA_REFRESH_TOKEN = "refreshToken";
    public static final String EXTRA_SUPABASE_URL = "supabaseUrl";
    public static final String EXTRA_API_KEY = "apiKey";

    private static final String CHANNEL_ID = "sharedmusic_presence";
    private static final int NOTIFICATION_ID = 2302;
    private static final long HEARTBEAT_INTERVAL_MS = 5_000L;
    // Only the active host in this app process may keep its listening session alive.
    static volatile String hostUserId = "";
    private final java.util.concurrent.atomic.AtomicBoolean heartbeatBusy =
            new java.util.concurrent.atomic.AtomicBoolean();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService networkExecutor = Executors.newSingleThreadExecutor();
    private String userId, accessToken, refreshToken, supabaseUrl, apiKey;
    private volatile boolean stopped = false;
    private volatile boolean stopping = false;

    private final Runnable heartbeatLoop = new Runnable() {
        @Override public void run() {
            if (stopped) return;
            if (heartbeatBusy.compareAndSet(false, true)) {
                networkExecutor.execute(() -> {
                    try { sendHeartbeatWithRefresh(); }
                    finally { heartbeatBusy.set(false); }
                });
            }
            handler.postDelayed(this, HEARTBEAT_INTERVAL_MS);
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            userId = intent.getStringExtra(EXTRA_USER_ID);
            accessToken = intent.getStringExtra(EXTRA_ACCESS_TOKEN);
            refreshToken = intent.getStringExtra(EXTRA_REFRESH_TOKEN);
            supabaseUrl = intent.getStringExtra(EXTRA_SUPABASE_URL);
            apiKey = intent.getStringExtra(EXTRA_API_KEY);
            if (TextUtils.isEmpty(userId) || TextUtils.isEmpty(accessToken) || TextUtils.isEmpty(refreshToken)
                    || TextUtils.isEmpty(supabaseUrl) || TextUtils.isEmpty(apiKey)) {
                android.content.SharedPreferences saved = getSharedPreferences("sharedmusic_presence", MODE_PRIVATE);
                if (TextUtils.isEmpty(userId)) userId = saved.getString("userId", null);
                if (TextUtils.isEmpty(accessToken)) accessToken = saved.getString("accessToken", null);
                if (TextUtils.isEmpty(refreshToken)) refreshToken = saved.getString("refreshToken", null);
                if (TextUtils.isEmpty(supabaseUrl)) supabaseUrl = saved.getString("supabaseUrl", null);
                if (TextUtils.isEmpty(apiKey)) apiKey = saved.getString("apiKey", null);
            }
            stopPresence(true);
            return START_NOT_STICKY;
        }
        if (intent == null) {
            // START_STICKY may recreate this service after Android reclaims the process.
            android.content.SharedPreferences saved = getSharedPreferences("sharedmusic_presence", MODE_PRIVATE);
            userId = saved.getString("userId", null);
            accessToken = saved.getString("accessToken", null);
            refreshToken = saved.getString("refreshToken", null);
            supabaseUrl = saved.getString("supabaseUrl", null);
            apiKey = saved.getString("apiKey", null);
        } else {
            userId = intent.getStringExtra(EXTRA_USER_ID);
            accessToken = intent.getStringExtra(EXTRA_ACCESS_TOKEN);
            refreshToken = intent.getStringExtra(EXTRA_REFRESH_TOKEN);
            supabaseUrl = intent.getStringExtra(EXTRA_SUPABASE_URL);
            apiKey = intent.getStringExtra(EXTRA_API_KEY);
        }
        if (TextUtils.isEmpty(userId) || TextUtils.isEmpty(accessToken)
                || TextUtils.isEmpty(refreshToken) || TextUtils.isEmpty(supabaseUrl)
                || TextUtils.isEmpty(apiKey)) {
            stopPresence(true);
            return START_NOT_STICKY;
        }
        stopped = false;
        getSharedPreferences("sharedmusic_presence", MODE_PRIVATE).edit()
                .putString("userId", userId)
                .putString("accessToken", accessToken)
                .putString("refreshToken", refreshToken)
                .putString("supabaseUrl", supabaseUrl)
                .putString("apiKey", apiKey)
                .apply();
        promoteToForeground();
        handler.removeCallbacks(heartbeatLoop);
        heartbeatLoop.run();
        return START_STICKY;
    }

    private void sendHeartbeatWithRefresh() {
        PowerManager.WakeLock heartbeatWakeLock = null;
        try {
            // Wake the CPU only for the network exchange, rather than holding a
            // permanent wakelock throughout the whole time the app is backgrounded.
            PowerManager power = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (power != null) {
                heartbeatWakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SharedMusic:PresenceHeartbeat");
                heartbeatWakeLock.setReferenceCounted(false);
                heartbeatWakeLock.acquire(60_000L);
            }
            int status = patchLastSeen(currentTimestamp());
            if (status == 401) {
                refreshSession();
                status = patchLastSeen(currentTimestamp());
            } else if (status < 200 || status >= 300) {
                android.util.Log.w("SharedMusic", "Background presence heartbeat returned HTTP " + status);
            }
            if (!stopped && status >= 200 && status < 300 && userId.equals(hostUserId)) {
                int code = patchTimestamp("listening_sessions?owner_id=eq.", "heartbeat_at", currentTimestamp(), false);
                if (code >= 400) android.util.Log.w("SharedMusic", "Session heartbeat HTTP " + code);
            }
        } catch (Exception ex) {
            android.util.Log.w("SharedMusic", "Background presence heartbeat failed", ex);
        } finally {
            try { if (heartbeatWakeLock != null && heartbeatWakeLock.isHeld()) heartbeatWakeLock.release(); }
            catch (Exception ex) { android.util.Log.w("SharedMusic", "Could not release heartbeat wake lock", ex); }
        }
    }

    private static String currentTimestamp() {
        SimpleDateFormat dateFormat = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        dateFormat.setTimeZone(TimeZone.getTimeZone("UTC"));
        return dateFormat.format(new Date());
    }

    private int patchLastSeen(@Nullable String timestamp) throws Exception {
        return patchTimestamp("profiles?id=eq.", "last_seen_at", timestamp, true);
    }

    private int patchTimestamp(String path, String column, String timestamp, boolean verify) throws Exception {
        String queryId = URLEncoder.encode(userId, "UTF-8");
        HttpURLConnection connection = (HttpURLConnection) new URL(trimSlash(supabaseUrl) + "/rest/v1/" + path + queryId).openConnection();
        try {
            connection.setRequestMethod("PATCH");
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(15000);
            connection.setDoOutput(true);
            connection.setRequestProperty("apikey", apiKey);
            connection.setRequestProperty("Authorization", "Bearer " + accessToken);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Prefer", verify ? "return=representation" : "return=minimal");
            JSONObject payload = new JSONObject();
            payload.put(column, timestamp == null ? JSONObject.NULL : timestamp);
            byte[] body = payload.toString().getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream output = connection.getOutputStream()) { output.write(body); }
            int code = connection.getResponseCode();
            String response = readResponse(code >= 400 ? connection.getErrorStream() : connection.getInputStream());
            if (verify && code >= 200 && code < 300 && (TextUtils.isEmpty(response) || !response.trim().startsWith("[" ) || "[]".equals(response.trim()))) {
                throw new IllegalStateException("A Supabase profiles sor nem frissült; ellenőrizd a profilfrissítési RLS-szabályt.");
            }
            return code;
        } finally { connection.disconnect(); }
    }

    private void markOfflineWithRefresh() {
        try {
            int status = patchLastSeen(null);
            if (status == 401) {
                refreshSession();
                patchLastSeen(null);
            } else if (status < 200 || status >= 300) {
                android.util.Log.w("SharedMusic", "Could not mark user offline (HTTP " + status + ").");
            }
        } catch (Exception ex) {
            android.util.Log.w("SharedMusic", "Could not clear online presence during app exit", ex);
        }
    }

    private void refreshSession() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(trimSlash(supabaseUrl) + "/auth/v1/token?grant_type=refresh_token").openConnection();
        try {
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(15000);
            connection.setDoOutput(true);
            connection.setRequestProperty("apikey", apiKey);
            connection.setRequestProperty("Content-Type", "application/json");
            byte[] body = new JSONObject().put("refresh_token", refreshToken).toString().getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream output = connection.getOutputStream()) { output.write(body); }
            int code = connection.getResponseCode();
            String response = readResponse(code >= 400 ? connection.getErrorStream() : connection.getInputStream());
            if (code < 200 || code >= 300) throw new IllegalStateException("Supabase token refresh failed (HTTP " + code + ").");
            JSONObject session = new JSONObject(response);
            String nextAccess = session.optString("access_token", "");
            String nextRefresh = session.optString("refresh_token", "");
            if (TextUtils.isEmpty(nextAccess) || TextUtils.isEmpty(nextRefresh)) throw new IllegalStateException("Supabase did not return refreshed tokens.");
            accessToken = nextAccess;
            refreshToken = nextRefresh;
            getSharedPreferences("sharedmusic_presence", MODE_PRIVATE).edit()
                    .putString("userId", userId)
                    .putString("accessToken", accessToken)
                    .putString("refreshToken", refreshToken)
                    .putString("supabaseUrl", supabaseUrl)
                    .putString("apiKey", apiKey)
                    .apply();
            MainActivity.applyNativeRefreshedSession(accessToken, refreshToken);
        } finally { connection.disconnect(); }
    }

    private static String readResponse(@Nullable InputStream stream) throws Exception {
        if (stream == null) return "";
        StringBuilder text = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) text.append(line);
        }
        return text.toString();
    }

    private static String trimSlash(String value) {
        while (value.endsWith("/")) value = value.substring(0, value.length() - 1);
        return value;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "SharedMusic háttérjelenlét", NotificationManager.IMPORTANCE_MIN);
            channel.setDescription("Az online állapot fenntartása, amíg a SharedMusic a háttérben fut.");
            channel.setShowBadge(false);
            channel.setSound(null, null);
            channel.enableVibration(false);
            ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE)).createNotificationChannel(channel);
        }
    }

    private void promoteToForeground() {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pending = PendingIntent.getActivity(this, NOTIFICATION_ID, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? new Notification.Builder(this, CHANNEL_ID) : new Notification.Builder(this);
        builder.setSmallIcon(R.drawable.ic_stat_music_note)
                .setContentTitle("SharedMusic")
                .setContentText("Online állapot fenntartása a háttérben")
                .setContentIntent(pending)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_SERVICE);
        Notification notification = builder.build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(NOTIFICATION_ID, notification);
    }

    private void stopPresence(boolean clearSavedSession) {
        if (stopping) return;
        stopped = true;
        handler.removeCallbacks(heartbeatLoop);
        if (clearSavedSession && !stopping && !TextUtils.isEmpty(userId) && !TextUtils.isEmpty(accessToken)
                && !TextUtils.isEmpty(refreshToken) && !TextUtils.isEmpty(supabaseUrl) && !TextUtils.isEmpty(apiKey)) {
            stopping = true;
            // Serialize the offline marker after any heartbeat already in flight.
            networkExecutor.execute(() -> {
                try { markOfflineWithRefresh(); }
                finally {
                    getSharedPreferences("sharedmusic_presence", MODE_PRIVATE).edit().clear().apply();
                    handler.post(() -> {
                        stopForeground(true);
                        stopSelf();
                    });
                }
            });
            return;
        }
        if (clearSavedSession) {
            stopping = true;
            getSharedPreferences("sharedmusic_presence", MODE_PRIVATE).edit().clear().apply();
        }
        stopForeground(true);
        stopSelf();
    }

    @Override public void onTaskRemoved(Intent rootIntent) {
        // Swiping SharedMusic away from Recents is an explicit app close, not backgrounding.
        stopPresence(true);
        super.onTaskRemoved(rootIntent);
    }

    @Nullable @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onDestroy() {
        stopped = true;
        handler.removeCallbacksAndMessages(null);
        networkExecutor.shutdownNow();
        super.onDestroy();
    }
}

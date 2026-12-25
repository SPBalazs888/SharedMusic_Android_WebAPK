package hu.sharedmusic.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.pm.ServiceInfo;
import android.content.Intent;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.text.TextUtils;

import androidx.annotation.Nullable;

/**
 * Native Android lock-screen / notification media session for the existing
 * SharedMusic HTML audio player running inside WebView.
 * The service does not decode or play audio itself; controls are bridged to app.js.
 */
public final class MediaPlaybackService extends Service {
    public static final String ACTION_UPDATE = "hu.sharedmusic.app.media.UPDATE";
    public static final String ACTION_POSITION = "hu.sharedmusic.app.media.POSITION";
    public static final String ACTION_STOP = "hu.sharedmusic.app.media.STOP";
    public static final String ACTION_KEY = "hu.sharedmusic.app.media.KEY";
    public static final String ACTION_PLAY_REQUEST = "hu.sharedmusic.app.media.PLAY_REQUEST";

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_ARTIST = "artist";
    public static final String EXTRA_ALBUM = "album";
    public static final String EXTRA_STATE = "playbackState";
    public static final String EXTRA_POSITION = "positionMs";
    public static final String EXTRA_DURATION = "durationMs";
    public static final String EXTRA_KEY_NAME = "keyName";

    private static final String CHANNEL_ID = "sharedmusic_playback";
    private static final int NOTIFICATION_ID = 2301;
    private static volatile boolean running;

    private MediaSession mediaSession;
    private NotificationManager notificationManager;
    private PowerManager.WakeLock wakeLock;
    private String title = "SharedMusic";
    private String artist = "";
    private String album = "";
    private String playbackState = "none";
    private long positionMs = 0L;
    private long durationMs = 0L;

    public static boolean isRunning() {
        return running;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        notificationManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        createNotificationChannel();

        mediaSession = new MediaSession(this, "SharedMusicMediaSession");
        mediaSession.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS
                | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() {
                playbackState = "playing";
                updatePlaybackState();
                promoteToForeground();
                acquireWakeLock();
                dispatch("play", 0L);
            }
            @Override public void onPause() {
                playbackState = "paused";
                updatePlaybackState();
                releaseWakeLock();
                // Keep the media service foreground while paused. This preserves the
                // native media session and avoids background-service restrictions on
                // Android 8+; stopForeground(true) is reserved for an explicit stop.
                notificationManager.notify(NOTIFICATION_ID, buildNotification());
                dispatch("pause", 0L);
            }
            @Override public void onStop() {
                playbackState = "none";
                updatePlaybackState();
                releaseWakeLock();
                stopForeground(true);
                dispatch("stop", 0L);
                stopSelf();
            }
            @Override public void onSkipToNext() { dispatch("nexttrack", 0L); }
            @Override public void onSkipToPrevious() { dispatch("previoustrack", 0L); }
            @Override public void onSeekTo(long pos) { dispatch("seekto", pos); }
            @Override public void onFastForward() { dispatch("seekforward", 0L); }
            @Override public void onRewind() { dispatch("seekbackward", 0L); }
        });

        PowerManager powerManager = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (powerManager != null) {
            wakeLock = powerManager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,
                    "SharedMusic:PlaybackWakeLock");
            wakeLock.setReferenceCounted(false);
        }
        updateMetadata();
        updatePlaybackState();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_NOT_STICKY;
        String action = intent.getAction();
        if (ACTION_STOP.equals(action)) {
            stopPlaybackService();
            return START_NOT_STICKY;
        }
        if (ACTION_PLAY_REQUEST.equals(action)) {
            playbackState = "playing";
            updatePlaybackState();
            promoteToForeground();
            acquireWakeLock();
            dispatch("play", 0L);
            return START_STICKY;
        }
        if (ACTION_KEY.equals(action)) {
            String key = intent.getStringExtra(EXTRA_KEY_NAME);
            dispatch(key == null ? "pause" : key, 0L);
            return START_STICKY;
        }
        if (ACTION_POSITION.equals(action)) {
            positionMs = Math.max(0L, intent.getLongExtra(EXTRA_POSITION, positionMs));
            durationMs = Math.max(0L, intent.getLongExtra(EXTRA_DURATION, durationMs));
            updatePlaybackState();
            return START_STICKY;
        }
        if (ACTION_UPDATE.equals(action)) {
            title = safe(intent.getStringExtra(EXTRA_TITLE), "SharedMusic");
            artist = safe(intent.getStringExtra(EXTRA_ARTIST), "");
            album = safe(intent.getStringExtra(EXTRA_ALBUM), "");
            playbackState = safe(intent.getStringExtra(EXTRA_STATE), playbackState);
            positionMs = Math.max(0L, intent.getLongExtra(EXTRA_POSITION, positionMs));
            durationMs = Math.max(0L, intent.getLongExtra(EXTRA_DURATION, durationMs));
            updateMetadata();
            updatePlaybackState();
            if ("playing".equals(playbackState)) {
                promoteToForeground();
                acquireWakeLock();
            } else if ("paused".equals(playbackState)) {
                releaseWakeLock();
                // Keep the media service foreground while paused so the media session
                // and notification survive app backgrounding on Android 8+.
                notificationManager.notify(NOTIFICATION_ID, buildNotification());
            } else {
                stopPlaybackService();
            }
        }
        return START_STICKY;
    }

    private String safe(String value, String fallback) {
        return TextUtils.isEmpty(value) ? fallback : value;
    }

    private void updateMetadata() {
        if (mediaSession == null) return;
        MediaMetadata metadata = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, album)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs)
                .build();
        mediaSession.setMetadata(metadata);
    }

    private void updatePlaybackState() {
        if (mediaSession == null) return;
        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_STOP
                | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                | PlaybackState.ACTION_SEEK_TO | PlaybackState.ACTION_FAST_FORWARD
                | PlaybackState.ACTION_REWIND;
        int state = "playing".equals(playbackState)
                ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;
        float speed = "playing".equals(playbackState) ? 1.0f : 0.0f;
        mediaSession.setPlaybackState(new PlaybackState.Builder()
                .setActions(actions)
                .setState(state, positionMs, speed)
                .build());
    }

    private void dispatch(String action, long value) {
        if (!MainActivity.dispatchNativeMediaAction(action, value)) {
            Intent launch = new Intent(this, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP)
                    .putExtra(MainActivity.EXTRA_NATIVE_ACTION, action)
                    .putExtra(MainActivity.EXTRA_NATIVE_ACTION_VALUE, value);
            startActivity(launch);
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(CHANNEL_ID,
                    "SharedMusic lejátszás", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("Zenelejátszás és zárolt képernyős vezérlés");
            channel.setShowBadge(false);
            channel.setSound(null, null);
            channel.enableVibration(false);
            notificationManager.createNotificationChannel(channel);
        }
    }

    private void promoteToForeground() {
        if (mediaSession != null && !mediaSession.isActive()) mediaSession.setActive(true);
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private Notification buildNotification() {
        Intent openApp = new Intent(this, MainActivity.class);
        openApp.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(this, 2301, openApp,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        boolean playing = "playing".equals(playbackState);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        builder.setSmallIcon(R.drawable.ic_stat_music_note)
                .setContentTitle(title)
                .setContentText(artist.isEmpty() ? "SharedMusic" : artist)
                .setSubText("SharedMusic")
                .setContentIntent(contentIntent)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .setOnlyAlertOnce(true)
                .setOngoing(playing)
                .setShowWhen(false)
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_previous,
                        "Előző", keyPendingIntent("previoustrack", 1)).build())
                .addAction(new Notification.Action.Builder(playing
                                ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                        playing ? "Szünet" : "Lejátszás",
                        keyPendingIntent(playing ? "pause" : "play", 2)).build())
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_next,
                        "Következő", keyPendingIntent("nexttrack", 3)).build())
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_menu_close_clear_cancel,
                        "Leállítás", keyPendingIntent("stop", 4)).build());

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP && mediaSession != null) {
            builder.setStyle(new Notification.MediaStyle()
                    .setMediaSession(mediaSession.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2));
        }
        return builder.build();
    }

    private PendingIntent keyPendingIntent(String key, int requestCode) {
        Intent intent = new Intent(this, MediaActionReceiver.class);
        intent.putExtra(EXTRA_KEY_NAME, key);
        return PendingIntent.getBroadcast(this, requestCode, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire();
        } catch (Exception ignored) { }
    }

    private void releaseWakeLock() {
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); }
        catch (Exception ignored) { }
    }

    private void stopPlaybackService() {
        playbackState = "none";
        releaseWakeLock();
        if (mediaSession != null) {
            mediaSession.setPlaybackState(new PlaybackState.Builder()
                    .setState(PlaybackState.STATE_STOPPED, positionMs, 0f).build());
            mediaSession.setActive(false);
        }
        stopForeground(true);
        stopSelf();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // Do not stop a currently playing media session merely because the UI task
        // is swiped away; Android's foreground media service remains responsible.
        super.onTaskRemoved(rootIntent);
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public void onDestroy() {
        releaseWakeLock();
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
            mediaSession = null;
        }
        if (notificationManager != null) notificationManager.cancel(NOTIFICATION_ID);
        running = false;
        super.onDestroy();
    }
}

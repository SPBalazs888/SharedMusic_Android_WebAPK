package hu.sharedmusic.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Dispatches notification transport buttons without starting a background service. */
public final class MediaActionReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getStringExtra(MediaPlaybackService.EXTRA_KEY_NAME);
        if (action == null || action.isEmpty()) return;
        long value = intent.getLongExtra(MediaPlaybackService.EXTRA_POSITION, 0L);
        if ("play".equals(action)) {
            Intent play = new Intent(context, MediaPlaybackService.class)
                    .setAction(MediaPlaybackService.ACTION_PLAY_REQUEST);
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
                context.startForegroundService(play);
            } else {
                context.startService(play);
            }
            return;
        }
        if (!MainActivity.dispatchNativeMediaAction(action, value)) {
            Intent launch = new Intent(context, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP)
                    .putExtra(MainActivity.EXTRA_NATIVE_ACTION, action)
                    .putExtra(MainActivity.EXTRA_NATIVE_ACTION_VALUE, value);
            context.startActivity(launch);
        }
    }
}

package com.yasminalsham.displayscreen;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

import java.util.ArrayDeque;

import org.json.JSONObject;

/**
 * تشتغل مع تشغيل التلفزيون وتضل شغالة: تسمع قناة الشاشة، وتتحقق من توقيع كل رسالة، وتعرض أو تخفي.
 * الرسالة: {"action":"show"|"hide","id","url","ts"} موقّعة بـ DISPLAY_SECRET (انظر Signer).
 */
public class ScreenService extends Service implements RealtimeClient.Listener {
    private static final String TAG = "ScreenService";
    private static final String CHANNEL = "display";
    /** ساعة التلفزيون ممكن تكون مقدّمة أو مأخّرة شوي؛ أقدم من هيك = رسالة معادة. */
    private static final long MAX_AGE_MS = 15 * 60_000L;

    static volatile String state = "ما اشتغلت بعد";
    static volatile long lastShownAt = 0L;

    private RealtimeClient client;
    private final ArrayDeque<String> seen = new ArrayDeque<>();

    static void start(Context context) {
        ContextCompat.startForegroundService(context, new Intent(context, ScreenService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "شاشة العرض", NotificationManager.IMPORTANCE_MIN));
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification notification = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_display)
                .setContentTitle("شاشة العرض شغالة")
                .setContentText("بتستنى صور التصاميم من الموقع")
                .setContentIntent(open)
                .setOngoing(true)
                .build();
        ServiceCompat.startForeground(this, 1, notification,
                Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE : 0);
        if (!Signer.configured()) {
            state = "السر ناقص بهالنسخة من التطبيق — لازم تنبنى من جديد";
            return;
        }
        client = new RealtimeClient(this);
        client.start();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        if (client != null) client.stop();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onState(String value) {
        state = value;
    }

    @Override
    public void onScreen(String data, String signature) {
        if (!Signer.verify(data, signature)) {
            Log.w(TAG, "rejected unsigned message");
            return;
        }
        try {
            JSONObject message = new JSONObject(data);
            String id = message.optString("id");
            long age = Math.abs(System.currentTimeMillis() - message.optLong("ts"));
            if (id.isEmpty() || seen.contains(id) || age > MAX_AGE_MS) return;
            seen.addLast(id);
            while (seen.size() > 50) seen.removeFirst();
            String action = message.optString("action");
            if ("hide".equals(action)) {
                Display.get(this).hide();
            } else if ("show".equals(action)) {
                String url = message.optString("url");
                String allowed = BuildConfig.SUPABASE_URL.replaceAll("/+$", "") + "/storage/v1/object/public/";
                if (!url.startsWith(allowed)) return;
                lastShownAt = System.currentTimeMillis();
                Display.get(this).show(url);
            }
        } catch (Exception error) {
            Log.w(TAG, "bad screen message", error);
        }
    }
}

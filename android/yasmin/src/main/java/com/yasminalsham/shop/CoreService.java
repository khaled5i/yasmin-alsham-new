package com.yasminalsham.shop;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;

import com.yasminalsham.selfupdate.AutoInstaller;
import com.yasminalsham.selfupdate.SelfUpdate;

/**
 * قلب التطبيق الموحّد: خدمة أمامية صغيرة (إشعار ثابت بأقل أهمية) بتشتغل دايمًا.
 *   كل دقيقة: اتصال بـ«أجهزة المحل» (DeviceLink.sync) + التأكد إن المهام الشغالة شغالة فعلًا.
 *   كل 3 ساعات (أو فورًا بأمر من الموقع): فحص تحديث، وتثبيته لحاله إذا الجهاز فاضي.
 * أي خطأ بأي دورة بينكتب بالسجل وما بيوقّف الدورات.
 */
public final class CoreService extends Service {
    static final String ACTION_START = "com.yasminalsham.shop.CORE_START";
    static final String ACTION_SYNC_NOW = "com.yasminalsham.shop.CORE_SYNC_NOW";
    static final String ACTION_CHECK_UPDATE = "com.yasminalsham.shop.CORE_CHECK_UPDATE";

    private static final long TICK_MS = 60_000L;
    private static final long UPDATE_EVERY_MS = 3 * 3_600_000L;
    private static volatile boolean running;
    private static volatile boolean updateRequested;

    private HandlerThread thread;
    private Handler handler;
    private long lastUpdateCheck;
    private String lastText = "";

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            try {
                cycle();
            } catch (Throwable error) {
                Log.note(CoreService.this, "دورة التطبيق: " + error.getClass().getSimpleName() + " " + error.getMessage());
            } finally {
                if (handler != null) handler.postDelayed(this, TICK_MS);
            }
        }
    };

    public static boolean isRunning() {
        return running;
    }

    public static void start(Context context) {
        Services.startForeground(context, CoreService.class, ACTION_START);
    }

    /** الموقع طلب فحص تحديث (أو زر «شيّك على تحديث»). */
    static void requestUpdateCheck(Context context) {
        updateRequested = true;
        if (running) {
            Services.startForeground(context, CoreService.class, ACTION_CHECK_UPDATE);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        Notify.channels(this);
        promote("عم يتصل…");
        running = true;
        thread = new HandlerThread("shop-core");
        thread.start();
        handler = new Handler(thread.getLooper());
        handler.post(tick);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_START : intent.getAction();
        if (handler != null && (ACTION_SYNC_NOW.equals(action) || ACTION_CHECK_UPDATE.equals(action))) {
            if (ACTION_CHECK_UPDATE.equals(action)) updateRequested = true;
            handler.removeCallbacks(tick);
            handler.post(tick);
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        if (handler != null) handler.removeCallbacksAndMessages(null);
        if (thread != null) thread.quitSafely();
        handler = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void cycle() {
        boolean linked = DeviceLink.isLinked(this);
        boolean synced = linked && DeviceLink.sync(this);
        Tasks.ensureAll(this);

        long now = System.currentTimeMillis();
        if (updateRequested || now - lastUpdateCheck > UPDATE_EVERY_MS) {
            updateRequested = false;
            lastUpdateCheck = now;
            SelfUpdate.checkNow(this, Updates.config());
        }
        AutoInstaller.maybeInstall(this);

        int on = 0;
        for (Tasks.Task task : Tasks.Task.values()) if (Tasks.isOn(this, task)) on++;
        String text;
        if (!DeviceLink.isLinked(this)) {
            text = "الجهاز مش مربوط بالموقع · " + on + " مهام شغالة";
        } else if (synced) {
            text = "«" + DeviceLink.deviceName(this) + "» متصل · " + on + " مهام شغالة";
        } else {
            text = "«" + DeviceLink.deviceName(this) + "» · ما في اتصال بالموقع هلأ";
        }
        if (!text.equals(lastText)) {
            lastText = text;
            promote(text);
        }
    }

    private void promote(String text) {
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(Notify.CORE_ID, Notify.core(this, text), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } else {
                startForeground(Notify.CORE_ID, Notify.core(this, text));
            }
        } catch (RuntimeException error) {
            Log.note(this, "تعذر إظهار إشعار التطبيق: " + error.getClass().getSimpleName());
        }
    }
}

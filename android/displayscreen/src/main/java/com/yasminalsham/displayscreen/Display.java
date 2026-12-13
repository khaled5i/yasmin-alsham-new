package com.yasminalsham.displayscreen;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * يعرض الصورة ويخفيها. الأساس طبقة فوق كل شي (فوق الكاميرات على HDMI) بإذن «الظهور فوق التطبيقات»؛
 * البديل ShowActivity بشاشة كاملة، وبعد الإغلاق يرجع التلفزيون للي كان عليه.
 * تختفي لحالها بعد المدة المختارة، أو بزر الرجوع/الموافق بالريموت، أو بـ «إخفاء عن الشاشة» من الموقع.
 */
final class Display {
    private static final String TAG = "Display";
    @SuppressLint("StaticFieldLeak")
    private static Display instance;

    private final Context context;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService loader = Executors.newSingleThreadExecutor();

    private ScreenViews overlay;
    private Activity activity;
    private ScreenViews activityViews;
    private Bitmap bitmap;
    private String statusText;
    private int token = 0;

    static synchronized Display get(Context context) {
        if (instance == null) instance = new Display(context.getApplicationContext());
        return instance;
    }

    private Display(Context context) {
        this.context = context;
    }

    /** صورة من الموقع. */
    void show(String url) {
        int current = open("جاري تحميل التصميم…", Prefs.seconds(context));
        loader.execute(() -> {
            try {
                Bitmap loaded = ImageLoader.load(url, 1920, 1080);
                handler.post(() -> deliver(current, loaded, null));
            } catch (Exception error) {
                Log.w(TAG, "load failed", error);
                handler.post(() -> deliver(current, null, "ما قدرنا نحمّل الصورة"));
            }
        });
    }

    /** تجربة من شاشة التطبيق: نفس الواجهة بلا صورة، لثواني. */
    void showTest() {
        open("هون رح تطلع صورة الفستان ✨", 15);
    }

    void hide() {
        token++;
        handler.removeCallbacks(autoHide);
        bitmap = null;
        if (overlay != null) {
            try {
                ((WindowManager) context.getSystemService(Context.WINDOW_SERVICE)).removeView(overlay.root);
            } catch (Exception error) {
                Log.w(TAG, "remove overlay", error);
            }
            overlay = null;
        }
        if (activity != null) {
            Activity closing = activity;
            activity = null;
            activityViews = null;
            closing.finish();
        }
    }

    /** ShowActivity جاهزة: تاخد الصورة إذا وصلت قبلها. */
    void attach(Activity owner, ScreenViews views) {
        activity = owner;
        activityViews = views;
        render(views);
    }

    void detach(Activity owner) {
        if (activity == owner) {
            activity = null;
            activityViews = null;
        }
    }

    boolean canOverlay() {
        return Settings.canDrawOverlays(context);
    }

    private int open(String status, int seconds) {
        int current = ++token;
        bitmap = null;
        statusText = status;
        handler.removeCallbacks(autoHide);
        handler.postDelayed(autoHide, seconds * 1000L);
        boolean useOverlay = Prefs.MODE_OVERLAY.equals(Prefs.mode(context)) && canOverlay();
        if (useOverlay) {
            if (activity != null) { activity.finish(); activity = null; activityViews = null; }
            if (overlay == null) addOverlay();
            if (overlay != null) render(overlay);
        } else if (activityViews != null) {
            render(activityViews);
        } else {
            if (overlay != null) hideOverlayOnly();
            Intent intent = new Intent(context, ShowActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
            try {
                context.startActivity(intent);
            } catch (Exception error) {
                Log.w(TAG, "start activity", error);
            }
        }
        return current;
    }

    private void deliver(int current, Bitmap loaded, String error) {
        if (current != token) return;
        bitmap = loaded;
        statusText = error;
        if (overlay != null) render(overlay);
        if (activityViews != null) render(activityViews);
    }

    private void render(ScreenViews views) {
        views.image.setImageBitmap(bitmap);
        views.status.setText(statusText == null ? "" : statusText);
        views.status.setVisibility(bitmap == null && statusText != null ? View.VISIBLE : View.GONE);
    }

    private void addOverlay() {
        ScreenViews views = ScreenViews.build(context);
        views.root.setOnKeyListener((view, keyCode, event) -> {
            if (!closesScreen(keyCode)) return false;
            if (event.getAction() == KeyEvent.ACTION_UP) hide();
            return true;
        });
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                        | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                        | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
                PixelFormat.OPAQUE);
        try {
            ((WindowManager) context.getSystemService(Context.WINDOW_SERVICE)).addView(views.root, params);
            overlay = views;
            views.root.requestFocus();
        } catch (Exception error) {
            Log.w(TAG, "add overlay", error);
        }
    }

    private void hideOverlayOnly() {
        try {
            ((WindowManager) context.getSystemService(Context.WINDOW_SERVICE)).removeView(overlay.root);
        } catch (Exception ignored) {
            // انشالت أصلًا.
        }
        overlay = null;
    }

    static boolean closesScreen(int keyCode) {
        return keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_DPAD_CENTER
                || keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_ESCAPE;
    }

    private final Runnable autoHide = this::hide;
}

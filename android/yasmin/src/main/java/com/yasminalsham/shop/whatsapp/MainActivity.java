package com.yasminalsham.shop.whatsapp;

import com.yasminalsham.shop.BuildConfig;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import com.yasminalsham.selfupdate.SelfUpdate;

import java.io.File;

import org.json.JSONObject;

/**
 * شاشة واحدة: الأذونات الأربعة (✓/✗ وزر لكل واحد) + حالة الإرسال + «أرسل الآن» و«ارفع النسخة الآن».
 */
public final class MainActivity extends Activity {
    private static final int CONTACTS_REQUEST = 7;
    private static final int NOTIFICATIONS_REQUEST = 8;
    private LinearLayout list;
    private final Handler handler = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.parseColor("#FAF7F5"));
        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        int pad = dp(18);
        list.setPadding(pad, pad, pad, pad);
        scroll.addView(list);
        setContentView(scroll);
        Scheduler.ensure(this);
        // إشعار «تحديث جديد» (أندرويد 13+ بدو إذن)
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATIONS_REQUEST);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        render();
        SelfUpdate.maybeCheck(this, Updates.config(), 15 * 60_000L);
    }

    private void render() {
        list.removeAllViews();
        title("جسر واتساب — ياسمين الشام");
        note("بيوصل رسائل واتساب للأعمال على هالجوال للموقع، مشان المساعد يشوفها، لحين موافقة Meta. قراءة بس: التطبيق ما بيبعت ولا بيرد على أي رسالة.");

        if (!Api.configured()) warn("⚠️ هالنسخة من التطبيق بلا سر الجسر، فما رح تبعت شي. لازم تنبنى من جديد على كمبيوتر المحل.");

        boolean notifications = notificationAccess();
        boolean files = WaFiles.canRead();
        boolean contacts = checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED;
        boolean battery = ((PowerManager) getSystemService(POWER_SERVICE)).isIgnoringBatteryOptimizations(getPackageName());

        section("الأذونات");
        permission(notifications, "١. قراءة الإشعارات", "أساسي: منه بتوصل الرسائل لحظيًا.", v -> {
            startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
        });
        permission(files, "٢. الوصول لكل الملفات", "للفويسات والنسخة الاحتياطية الليلية من مجلد واتساب.", v -> {
            if (Build.VERSION.SDK_INT >= 30) {
                try {
                    startActivity(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:" + getPackageName())));
                } catch (Exception error) {
                    startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
                }
            }
        });
        permission(contacts, "٣. جهات الاتصال", "مشان نعرف رقم الزبونة لما الإشعار يجيب اسمها المحفوظ بس.", v ->
                requestPermissions(new String[] {Manifest.permission.READ_CONTACTS}, CONTACTS_REQUEST));
        permission(battery, "٤. يشتغل دايمًا", "إيقاف توفير البطارية لهالتطبيق، حتى ما يوقفه الجوال.", v -> {
            try {
                startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
            } catch (Exception error) {
                startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            }
        });

        section("الحالة");
        File root = WaFiles.root();
        line("مجلد واتساب: " + (!files ? "بدو إذن الملفات" : root == null ? "ما لقيته" : root.getName()));
        line("رسائل التُقطت: " + Store.number(this, "captured") + " · وصلت للموقع: " + Store.number(this, "sent")
                + " · بالانتظار: " + Store.queued(this));
        line("آخر رسالة التُقطت: " + Store.time(Store.number(this, "lastCapturedAt")));
        line("آخر إرسال ناجح: " + Store.time(Store.number(this, "syncAt")));
        line("فويسات انرفعت: " + Store.number(this, "voicesSent"));
        String uploaded = Store.backupUploaded(this);
        String progress = Store.backupInProgress(this);
        line("آخر نسخة احتياطية انرفعت: " + (uploaded.isEmpty() ? "—" : uploaded.substring(0, Math.min(10, uploaded.length())))
                + (progress.isEmpty() ? "" : " · عم ترفع نسخة " + progress.substring(0, 10) + " (جزء " + Store.backupPartsDone(this) + ")"));
        for (String what : new String[] {"sync", "voice", "backup"}) {
            String error = Store.text(this, what + "Error");
            if (!error.isEmpty()) warn((what.equals("sync") ? "الرسائل" : what.equals("voice") ? "الفويسات" : "النسخة") + ": " + error);
        }

        section("");
        button("أرسل الآن", v -> {
            Scheduler.syncNow(this);
            toast("عم يرسل…");
            handler.postDelayed(this::render, 4000);
        });
        button("جرّب الاتصال بالموقع", v -> new Thread(() -> {
            String result;
            try {
                JSONObject reply = Api.post(new JSONObject().put("step", "ping").put("stats", Store.stats(this)));
                result = "الاتصال تمام ✓ " + reply.optString("serverTime");
            } catch (Exception error) {
                result = "ما زبط: " + error.getMessage();
            }
            String message = result;
            handler.post(() -> toast(message));
        }).start());
        button("ارفع النسخة الاحتياطية الآن (حتى على بيانات الجوال)", v -> {
            Scheduler.backupNow(this, true);
            toast("بلّش الرفع. النسخة حوالي 150 ميغا.");
        });
        note("النسخة الاحتياطية بتنرفع لحالها كل ليلة على الواي فاي، وبتضل مشفّرة. مفتاحها على كمبيوتر المحل بس.");
        section("التحديثات");
        String ready = SelfUpdate.readyVersion(this, BuildConfig.VERSION_CODE);
        if (ready != null) button("ثبّت التحديث " + ready, v -> SelfUpdate.openInstaller(this));
        button("شيّك على تحديث", v -> {
            toast("عم شيّك…");
            new Thread(() -> {
                String status = SelfUpdate.checkNow(this, Updates.config());
                handler.post(() -> { toast(status); render(); });
            }).start();
        });
        String status = SelfUpdate.lastStatus(this);
        if (!status.isEmpty()) note("آخر فحص: " + status);
        note("الإصدار " + BuildConfig.VERSION_NAME + ". التحديثات بتنزل لحالها، وبيطلعلك إشعار «اضغط للتثبيت».");
    }

    private boolean notificationAccess() {
        String enabled = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        ComponentName me = new ComponentName(this, WaListener.class);
        boolean on = enabled != null && enabled.contains(me.flattenToString());
        if (on) {
            try { NotificationListenerService.requestRebind(me); } catch (Exception ignored) { /* */ }
        }
        return on;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        render();
    }

    // ---------------------------------------------------------------- views

    private void title(String text) {
        TextView view = text(text, 22, "#1C1917");
        view.setTypeface(Typeface.DEFAULT_BOLD);
        list.addView(view);
    }

    private void section(String text) {
        TextView view = text(text, 17, "#7F1D1D");
        view.setTypeface(Typeface.DEFAULT_BOLD);
        view.setPadding(0, dp(18), 0, dp(6));
        list.addView(view);
    }

    private void note(String text) {
        TextView view = text(text, 14, "#57534E");
        view.setPadding(0, dp(6), 0, dp(6));
        list.addView(view);
    }

    private void warn(String text) {
        TextView view = text(text, 14, "#B91C1C");
        view.setPadding(0, dp(4), 0, dp(4));
        list.addView(view);
    }

    private void line(String text) {
        TextView view = text(text, 15, "#1C1917");
        view.setPadding(0, dp(3), 0, dp(3));
        list.addView(view);
    }

    private void permission(boolean granted, String name, String why, View.OnClickListener grant) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.VERTICAL);
        row.setPadding(0, dp(6), 0, dp(6));
        TextView head = text((granted ? "✅ " : "❌ ") + name, 16, granted ? "#166534" : "#1C1917");
        head.setTypeface(Typeface.DEFAULT_BOLD);
        row.addView(head);
        row.addView(text(why, 13, "#57534E"));
        if (!granted) {
            Button button = new Button(this);
            button.setText("فعّل");
            button.setOnClickListener(grant);
            row.addView(button, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        }
        list.addView(row);
    }

    private void button(String text, View.OnClickListener click) {
        Button button = new Button(this);
        button.setText(text);
        button.setAllCaps(false);
        button.setOnClickListener(click);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(6);
        list.addView(button, params);
    }

    private TextView text(String value, int sp, String color) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(sp);
        view.setTextColor(Color.parseColor(color));
        view.setGravity(Gravity.START);
        view.setTextDirection(View.TEXT_DIRECTION_RTL);
        return view;
    }

    private void toast(String text) {
        Toast.makeText(this, text, Toast.LENGTH_LONG).show();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}

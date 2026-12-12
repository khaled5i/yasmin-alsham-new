package com.yasminalsham.selfupdate;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * التحديث الذاتي المشترك لتطبيقات المحل (الفقاعة، جسر واتساب). الكود نفسه مضاف لكل تطبيق
 * عبر sourceSets بـ build.gradle، ومعه بالـ manifest: إذن REQUEST_INSTALL_PACKAGES و InstallActivity.
 *
 * 1. maybeCheck: كل كم ساعة يسأل الموقع (/api/app-updates/) عن آخر نسخة، بتوقيع HMAC بسر APP_UPDATE_SECRET.
 * 2. إذا في أحدث: بينزّلها قطع ≤ 4 ميغا بملفات التطبيق الخاصة، وبيتأكد من الحجم والبصمة (sha256).
 * 3. بيطلع إشعار «تحديث جديد — اضغط للتثبيت» ⇒ InstallActivity ⇒ شاشة أندرويد «تثبيت».
 * أندرويد ما بيسمح بتثبيت بلا ضغطة؛ وأول مرة بيسأل «السماح بالتثبيت من هذا التطبيق».
 * النسخة لازم تكون موقّعة بنفس المفتاح (مفتاح debug الثابت على كمبيوتر المحل) وإلا بيرفضها الجوال.
 */
public final class SelfUpdate {
    private SelfUpdate() {}

    public static final String CHANNEL = "self_update";
    static final int NOTIFICATION_ID = 0x5E1F;
    private static final String PREFS = "self_update";
    private static final long PERIOD_MS = 6 * 3_600_000L;
    private static final Object LOCK = new Object();

    /** إعدادات التطبيق: تُحفظ مع كل فحص، فـ InstallActivity بتعرف وين الملف بلا BuildConfig. */
    public static final class Config {
        final String app, appName, siteUrl, secret;
        final int versionCode;
        public Config(String app, String appName, int versionCode, String siteUrl, String secret) {
            this.app = app; this.appName = appName; this.versionCode = versionCode;
            this.siteUrl = siteUrl.replaceAll("/+$", ""); this.secret = secret == null ? "" : secret;
        }
    }

    static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** فحص بالخلفية إذا مرّ أكثر من minIntervalMs على آخر فحص (0 = الفترة الافتراضية 6 ساعات). */
    public static void maybeCheck(Context context, Config config, long minIntervalMs) {
        Context app = context.getApplicationContext();
        long interval = minIntervalMs > 0 ? minIntervalMs : PERIOD_MS;
        if (System.currentTimeMillis() - prefs(app).getLong("checkedAt", 0) < interval) return;
        new Thread(() -> checkNow(app, config), "self-update").start();
    }

    /** فحص الآن (بلا خيط جديد: من Worker أو خيط خلفي). يرجع نص الحالة للعرض. */
    public static String checkNow(Context context, Config config) {
        synchronized (LOCK) {
            Context app = context.getApplicationContext();
            SharedPreferences prefs = prefs(app);
            prefs.edit().putLong("checkedAt", System.currentTimeMillis()).apply();
            if (config.secret.length() < 32) return remember(app, "هالنسخة بلا سر التحديثات");
            try {
                JSONObject latest = new JSONObject(new String(get(config, "", config.app + ".manifest"), StandardCharsets.UTF_8));
                int code = latest.optInt("versionCode", 0);
                if (code <= config.versionCode) {
                    clearReady(app);
                    return remember(app, "عندك آخر نسخة (" + config.versionCode + ")");
                }
                String name = latest.optString("versionName", String.valueOf(code));
                long size = latest.optLong("size", 0);
                String sha = latest.optString("sha256", "").toLowerCase(Locale.ROOT);
                int parts = latest.optInt("parts", 0);
                if (size <= 0 || parts <= 0 || parts > 50 || !sha.matches("[0-9a-f]{64}")) return remember(app, "معلومات النسخة ناقصة");

                File apk = new File(dir(app), config.app + "-" + code + ".apk");
                if (!(apk.length() == size && sha.equals(sha256(apk)))) {
                    File temp = new File(dir(app), "download.tmp");
                    try (OutputStream out = new FileOutputStream(temp)) {
                        for (int part = 0; part < parts; part++) {
                            out.write(get(config, "&version=" + code + "&part=" + part, config.app + "." + code + "." + part));
                        }
                    }
                    if (temp.length() != size || !sha.equals(sha256(temp))) {
                        temp.delete();
                        return remember(app, "الملف نزل ناقص، رح نعيد المحاولة");
                    }
                    for (File old : dir(app).listFiles()) if (!old.equals(temp)) old.delete();
                    if (!temp.renameTo(apk)) return remember(app, "تعذر حفظ الملف");
                }
                prefs.edit().putInt("readyCode", code).putString("readyName", name).putString("readyPath", apk.getAbsolutePath())
                        .putString("readySha", sha).putString("appName", config.appName).apply();
                notifyReady(app, config.appName, name);
                return remember(app, "نسخة " + name + " جاهزة للتثبيت");
            } catch (Exception error) {
                return remember(app, "تعذر الفحص: " + error.getMessage());
            }
        }
    }

    /** اسم النسخة الجاهزة للتثبيت، أو null. */
    public static String readyVersion(Context context, int currentVersionCode) {
        SharedPreferences prefs = prefs(context);
        int code = prefs.getInt("readyCode", 0);
        if (code <= currentVersionCode) return null;
        File apk = new File(prefs.getString("readyPath", ""));
        return apk.isFile() ? prefs.getString("readyName", String.valueOf(code)) : null;
    }

    public static String lastStatus(Context context) {
        return prefs(context).getString("status", "");
    }

    /** يفتح شاشة التثبيت (للزر داخل التطبيق). */
    public static void openInstaller(Context context) {
        context.startActivity(new Intent(context, InstallActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    static File readyFile(Context context) {
        String path = prefs(context).getString("readyPath", "");
        return path.isEmpty() ? null : new File(path);
    }

    static void clearReady(Context context) {
        prefs(context).edit().remove("readyCode").remove("readyName").remove("readyPath").remove("readySha").apply();
        File[] files = dir(context).listFiles();
        if (files != null) for (File file : files) file.delete();
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.cancel(NOTIFICATION_ID);
    }

    private static String remember(Context context, String status) {
        String stamp = new java.text.SimpleDateFormat("MM-dd HH:mm", Locale.ROOT).format(new java.util.Date());
        prefs(context).edit().putString("status", stamp + " — " + status).apply();
        return status;
    }

    private static File dir(Context context) {
        File dir = new File(context.getFilesDir(), "self-update");
        if (!dir.isDirectory()) dir.mkdirs();
        return dir;
    }

    private static void notifyReady(Context context, String appName, String versionName) {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "تحديثات التطبيق", NotificationManager.IMPORTANCE_DEFAULT));
        }
        Intent open = new Intent(context, InstallActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent tap = PendingIntent.getActivity(context, NOTIFICATION_ID, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(context, CHANNEL) : new Notification.Builder(context);
        builder.setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("تحديث جديد: " + appName + " " + versionName)
                .setContentText("اضغط للتثبيت")
                .setContentIntent(tap)
                .setOnlyAlertOnce(true)
                .setAutoCancel(true);
        try {
            manager.notify(NOTIFICATION_ID, builder.build());
        } catch (SecurityException ignored) {
            // بلا إذن الإشعارات: الزر داخل التطبيق بيبين التحديث.
        }
    }

    private static byte[] get(Config config, String query, String signed) throws Exception {
        String ts = String.valueOf(System.currentTimeMillis() / 1000);
        URL url = new URL(config.siteUrl + "/api/app-updates/?app=" + config.app + query);
        Exception last = null;
        for (int attempt = 0; attempt < 3; attempt++) {
            HttpURLConnection connection = (HttpURLConnection) url.openConnection();
            try {
                connection.setConnectTimeout(20_000);
                connection.setReadTimeout(60_000);
                connection.setRequestProperty("x-app-timestamp", ts);
                connection.setRequestProperty("x-app-signature", hmac(config.secret, ts + "." + signed));
                int status = connection.getResponseCode();
                InputStream input = status < 400 ? connection.getInputStream() : connection.getErrorStream();
                byte[] body = readAll(input);
                if (status >= 400) throw new IllegalStateException("الموقع رد " + status + ": " + new String(body, StandardCharsets.UTF_8));
                return body;
            } catch (java.io.IOException error) {
                last = error;
                Thread.sleep(2_000L * (attempt + 1));
            } finally {
                connection.disconnect();
            }
        }
        throw last;
    }

    private static byte[] readAll(InputStream input) throws java.io.IOException {
        if (input == null) return new byte[0];
        try (InputStream in = input; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
            return out.toByteArray();
        }
    }

    private static String hmac(String secret, String message) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        return hex(mac.doFinal(message.getBytes(StandardCharsets.UTF_8)));
    }

    static String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = in.read(buffer)) > 0) digest.update(buffer, 0, read);
        }
        return hex(digest.digest());
    }

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) out.append(String.format(Locale.ROOT, "%02x", value));
        return out.toString();
    }
}

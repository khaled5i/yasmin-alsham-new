package com.yasminalsham.shop.bubble;

import com.yasminalsham.shop.BuildConfig;

import android.content.Context;
import android.os.Build;

import java.io.File;
import java.io.FileOutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * سجل الانهيار: أندرويد ما بيعطي سبب «تم إغلاق فقاعة المساعد»، فالتطبيق بيحفظه بنفسه
 * (ملف بملفات التطبيق) قبل ما يسكّر، وبيعرضه بأول التطبيق مع زر «ابعت الخطأ».
 * BubbleApp بيركّبه أول ما يشتغل أي جزء من التطبيق (الخدمة، المستقبلات، الشاشات).
 */
public final class CrashLog {
    private static final String FILE = "last-crash.txt";

    private CrashLog() {}

    public static void install(Context context) {
        Context app = context.getApplicationContext();
        Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, error) -> {
            try { save(app, thread, error); } catch (Throwable ignored) { /* ما لازم نخرّب الانهيار نفسه */ }
            if (previous != null) previous.uncaughtException(thread, error);
        });
    }

    /** خطأ انمسك وما سكّر التطبيق، بس لازم نعرف فيه (مثلًا أندرويد رفض تشغيل الخدمة). */
    public static void note(Context context, Throwable error) {
        try { save(context.getApplicationContext(), Thread.currentThread(), error); } catch (Throwable ignored) { /* */ }
    }

    private static void save(Context context, Thread thread, Throwable error) throws Exception {
        StringWriter trace = new StringWriter();
        error.printStackTrace(new PrintWriter(trace));
        String stamp = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.ROOT).format(new Date());
        String text = "ياسمين الشام " + BuildConfig.VERSION_NAME + " (" + BuildConfig.VERSION_CODE + ")"
                + " · أندرويد " + Build.VERSION.RELEASE + " (SDK " + Build.VERSION.SDK_INT + ") · " + Build.MANUFACTURER + " " + Build.MODEL
                + "\n" + stamp + " · خيط: " + thread.getName() + "\n\n" + trace;
        if (text.length() > 12_000) text = text.substring(0, 12_000);
        try (FileOutputStream out = new FileOutputStream(new File(context.getFilesDir(), FILE))) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        }
    }

    /** نص آخر انهيار، أو "" */
    static String last(Context context) {
        File file = new File(context.getFilesDir(), FILE);
        if (!file.isFile()) return "";
        try (java.io.FileInputStream in = new java.io.FileInputStream(file)) {
            byte[] bytes = new byte[(int) Math.min(file.length(), 64 * 1024)];
            int read = 0;
            while (read < bytes.length) {
                int n = in.read(bytes, read, bytes.length - read);
                if (n < 0) break;
                read += n;
            }
            return new String(bytes, 0, read, StandardCharsets.UTF_8);
        } catch (Exception error) { return ""; }
    }

    static void clear(Context context) {
        //noinspection ResultOfMethodCallIgnored
        new File(context.getFilesDir(), FILE).delete();
    }
}

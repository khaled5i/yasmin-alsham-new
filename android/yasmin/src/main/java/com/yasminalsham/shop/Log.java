package com.yasminalsham.shop;

import android.content.Context;
import android.content.SharedPreferences;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/** سجل قصير (آخر 30 سطر) يبين بالتطبيق وبصفحة «أجهزة المحل»: شو صار ومتى. */
public final class Log {
    private static final String PREFS = "shop_log";
    private static final int MAX = 30;

    private Log() {}

    public static synchronized void note(Context context, String text) {
        if (text == null || text.isEmpty()) return;
        SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String stamp = new SimpleDateFormat("MM-dd HH:mm", Locale.ROOT).format(new Date());
        String line = stamp + " " + (text.length() > 200 ? text.substring(0, 200) : text);
        List<String> lines = lines(context);
        if (!lines.isEmpty() && lines.get(0).endsWith(" " + line.substring(stamp.length() + 1))) {
            // نفس الرسالة متكررة: لا نملأ السجل.
            return;
        }
        lines.add(0, line);
        while (lines.size() > MAX) lines.remove(lines.size() - 1);
        prefs.edit().putString("lines", String.join("\n", lines)).apply();
    }

    public static synchronized List<String> lines(Context context) {
        String raw = context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("lines", "");
        List<String> out = new ArrayList<>();
        if (raw == null || raw.isEmpty()) return out;
        for (String line : raw.split("\n")) if (!line.isEmpty()) out.add(line);
        return out;
    }
}

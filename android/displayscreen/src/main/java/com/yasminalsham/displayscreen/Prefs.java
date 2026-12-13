package com.yasminalsham.displayscreen;

import android.content.Context;
import android.content.SharedPreferences;

/** إعدادات التلفزيون: طريقة العرض ومدته. */
final class Prefs {
    static final String MODE_OVERLAY = "overlay";
    static final String MODE_ACTIVITY = "activity";
    static final int[] DURATIONS = {60, 120, 180, 300, 600};

    private Prefs() {}

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("display", Context.MODE_PRIVATE);
    }

    /** overlay = طبقة فوق الكاميرات (الأساس)؛ activity = تطبيق بشاشة كاملة إذا الطبقة ما بتطلع فوق HDMI. */
    static String mode(Context context) {
        return prefs(context).getString("mode", MODE_OVERLAY);
    }

    static void setMode(Context context, String mode) {
        prefs(context).edit().putString("mode", mode).apply();
    }

    static int seconds(Context context) {
        return prefs(context).getInt("seconds", 180);
    }

    static void setSeconds(Context context, int seconds) {
        prefs(context).edit().putInt("seconds", seconds).apply();
    }
}

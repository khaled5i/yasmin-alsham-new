package com.yasminalsham.shop;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

/** إشعارات التطبيق الموحّد نفسه (المهام إلها إشعاراتها القديمة). */
public final class Notify {
    public static final String CHANNEL_CORE = "shop_core";
    public static final String CHANNEL_ATTENTION = "shop_attention";
    public static final int CORE_ID = 0x5A01;
    private static final int ATTENTION_BASE = 0x5A10;

    private Notify() {}

    public static void channels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel core = new NotificationChannel(CHANNEL_CORE, "اتصال الجهاز بالموقع", NotificationManager.IMPORTANCE_MIN);
        core.setShowBadge(false);
        core.setDescription("إشعار ثابت صغير: التطبيق شغال ومتصل بصفحة «أجهزة المحل»");
        manager.createNotificationChannel(core);
        NotificationChannel attention = new NotificationChannel(CHANNEL_ATTENTION, "مهمة بحاجة لك", NotificationManager.IMPORTANCE_DEFAULT);
        attention.setDescription("مهمة انشغلت من الموقع وبدها خطوة على الجهاز");
        manager.createNotificationChannel(attention);
    }

    static Notification.Builder builder(Context context, String channel) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(context, channel)
                : new Notification.Builder(context);
    }

    static PendingIntent openHub(Context context, int requestCode) {
        Intent open = new Intent(context, HubActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(context, requestCode, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    public static Notification core(Context context, String text) {
        channels(context);
        return builder(context, CHANNEL_CORE)
                .setSmallIcon(R.drawable.ic_shop_small)
                .setContentTitle("ياسمين الشام")
                .setContentText(text)
                .setContentIntent(openHub(context, CORE_ID))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_SERVICE)
                .build();
    }

    /** مهمة انشغلت (غالبًا من الموقع) بس ما قدرت تبلّش: «افتح التطبيق». */
    public static void taskNeedsAttention(Context context, Tasks.Task task) {
        channels(context);
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        Notification notification = builder(context, CHANNEL_ATTENTION)
                .setSmallIcon(R.drawable.ic_shop_small)
                .setContentTitle(task.title + " بحاجة لك")
                .setContentText("افتح «ياسمين الشام» على هالجهاز وكمّل إعداد المهمة")
                .setContentIntent(openHub(context, ATTENTION_BASE + task.ordinal()))
                .setAutoCancel(true)
                .build();
        try {
            manager.notify(ATTENTION_BASE + task.ordinal(), notification);
        } catch (SecurityException ignored) {
        }
    }

    public static void clearAttention(Context context, Tasks.Task task) {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.cancel(ATTENTION_BASE + task.ordinal());
    }
}

package com.yasminalsham.shop.whatsapp;

import android.content.ComponentName;
import android.content.Context;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;

import androidx.work.WorkManager;

import com.yasminalsham.shop.Services;
import com.yasminalsham.shop.TaskState;

/** مهمة «جسر واتساب»: نفس منطق تطبيق الجسر القديم. وهي طافية، خدمة الإشعارات نفسها معطّلة بالكامل. */
public final class TaskControl {
    private static final String[] WORK = {"wa-sync-periodic", "wa-backup-periodic", "wa-sync-now", "wa-sync-later", "wa-backup-now"};

    private TaskControl() {}

    public static boolean start(Context context) {
        Services.setComponent(context, WaListener.class, true);
        Scheduler.ensure(context);
        Scheduler.syncNow(context);
        rebind(context);
        return true;
    }

    public static void stop(Context context) {
        Services.setComponent(context, WaListener.class, false);
        WorkManager work = WorkManager.getInstance(context);
        for (String name : WORK) work.cancelUniqueWork(name);
    }

    public static void ensure(Context context) {
        Services.setComponent(context, WaListener.class, true);
        Scheduler.ensure(context);
    }

    /** بعد الإقلاع/التحديث: مثل BootReceiver القديم. */
    public static void boot(Context context) {
        Services.setComponent(context, WaListener.class, true);
        Scheduler.ensure(context);
        Scheduler.syncNow(context);
    }

    static boolean notificationAccess(Context context) {
        String enabled = Settings.Secure.getString(context.getContentResolver(), "enabled_notification_listeners");
        return enabled != null && enabled.contains(new ComponentName(context, WaListener.class).flattenToString());
    }

    private static void rebind(Context context) {
        if (!notificationAccess(context)) return;
        try {
            NotificationListenerService.requestRebind(new ComponentName(context, WaListener.class));
        } catch (Exception ignored) {
        }
    }

    public static TaskState state(Context context) {
        boolean access = notificationAccess(context);
        if (!access) return new TaskState(false, false, false, "بحاجة لإذن «الوصول للإشعارات» من شاشة المهمة");
        String error = Store.text(context, "syncError");
        long syncAt = Store.number(context, "syncAt");
        String line = "التُقطت " + Store.number(context, "captured") + " · وصلت " + Store.number(context, "sent")
                + " · بالانتظار " + Store.queued(context)
                + (syncAt > 0 ? " · آخر إرسال " + Store.time(syncAt) : "");
        if (!WaFiles.canRead()) line += " · بلا إذن الملفات (الفويسات والنسخة)";
        if (!error.isEmpty()) return new TaskState(true, true, false, line + " · خطأ: " + error);
        return new TaskState(true, true, true, line);
    }
}

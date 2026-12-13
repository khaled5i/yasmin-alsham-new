package com.yasminalsham.shop.attendance;

import android.content.Context;

import com.yasminalsham.shop.Services;
import com.yasminalsham.shop.TaskState;
import com.yasminalsham.shop.attendance.config.AttendancePreferences;
import com.yasminalsham.shop.attendance.sync.AttendanceSyncService;
import com.yasminalsham.shop.attendance.sync.SyncScheduler;

/** مهمة «إرسال الحضور» (جهازي البصمة Dahua ⇒ الموقع): نفس منطق تطبيق مزامنة الحضور القديم. */
public final class TaskControl {
    private TaskControl() {}

    public static boolean start(Context context) {
        AttendancePreferences preferences = new AttendancePreferences(context);
        // بلا إعدادات (عناوين الجهازين وكلمات السر ورمز الموقع) ما في شي يشتغل: الشاشة بتطلبها.
        if (!preferences.hasCompleteConfiguration()) return false;
        preferences.setEnabled(true);
        SyncScheduler.schedule(context);
        SyncScheduler.enqueueImmediate(context);
        return Services.startForeground(context, AttendanceSyncService.class, AttendanceSyncService.ACTION_START);
    }

    public static void stop(Context context) {
        new AttendancePreferences(context).setEnabled(false);
        SyncScheduler.cancel(context);
        Services.stop(context, AttendanceSyncService.class);
    }

    public static void ensure(Context context) {
        AttendancePreferences preferences = new AttendancePreferences(context);
        if (!preferences.isEnabled() || !preferences.hasCompleteConfiguration()) return;
        SyncScheduler.schedule(context);
        if (!AttendanceSyncService.isRunning()) {
            Services.startForeground(context, AttendanceSyncService.class, AttendanceSyncService.ACTION_START);
        }
    }

    /** بعد الإقلاع: مثل BootReceiver القديم (مزامنة فورية كمان). */
    public static void boot(Context context) {
        AttendancePreferences preferences = new AttendancePreferences(context);
        if (!preferences.isEnabled() || !preferences.hasCompleteConfiguration()) return;
        SyncScheduler.schedule(context);
        SyncScheduler.enqueueImmediate(context);
        Services.startForeground(context, AttendanceSyncService.class, AttendanceSyncService.ACTION_START);
    }

    public static TaskState state(Context context) {
        AttendancePreferences preferences = new AttendancePreferences(context);
        if (!preferences.hasCompleteConfiguration()) {
            return new TaskState(false, false, false, "بحاجة لإعداد: عناوين جهازي البصمة وكلمات السر ورمز الموقع");
        }
        if (!preferences.isEnabled()) return new TaskState(true, false, false, "المزامنة متوقفة");
        boolean running = AttendanceSyncService.isRunning();
        String message = AttendanceSyncService.getLastMessage();
        boolean ok = running && message != null && !message.contains("تعذر") && !message.contains("فشل") && !message.contains("خطأ");
        return new TaskState(true, running, ok, message == null ? "" : message);
    }
}

package com.yasminalsham.shop.bubble;

import android.content.Context;
import android.provider.Settings;

import com.yasminalsham.shop.Services;
import com.yasminalsham.shop.TaskState;

/**
 * مهمة «فقاعة المساعد» (جوال المدير): نفس منطق تطبيق الفقاعة القديم.
 * وهي طافية: مستقبل المكالمات ومستقبل التذكيرات معطّلين بالكامل، والخدمة واقفة.
 * «تشغيل الفقاعة» نفسه (الخطوة ٥ بشاشة المهمة) بيضل قرار صاحب الجوال، فإطفاء المهمة ما بيمسحه.
 */
public final class TaskControl {
    private TaskControl() {}

    public static boolean start(Context context) {
        components(context, true);
        Reminders.rescheduleFromCache(context);
        if (new Prefs(context).serviceEnabled()) BubbleService.start(context, BubbleService.ACTION_START);
        return true;
    }

    public static void stop(Context context) {
        components(context, false);
        Services.stop(context, BubbleService.class);
    }

    public static void ensure(Context context) {
        components(context, true);
        if (new Prefs(context).serviceEnabled() && !Services.isRunning(context, BubbleService.class)) {
            BubbleService.start(context, BubbleService.ACTION_START);
        }
    }

    /** بعد الإقلاع/التحديث: مثل BootReceiver القديم (المنبّهات بتنمسح مع إعادة التشغيل). */
    public static void boot(Context context) {
        components(context, true);
        Reminders.rescheduleFromCache(context);
        if (!new Prefs(context).serviceEnabled() || android.os.Build.VERSION.SDK_INT < 26) return;
        try {
            context.startForegroundService(new android.content.Intent(context, BubbleService.class).setAction(BubbleService.ACTION_START));
        } catch (Exception ignored) {
            // بيبدأ عند فتح التطبيق
        }
    }

    private static void components(Context context, boolean enabled) {
        Services.setComponent(context, CallReceiver.class, enabled);
        Services.setComponent(context, ReminderReceiver.class, enabled);
    }

    public static TaskState state(Context context) {
        boolean linked = Auth.isLinked(context);
        if (!linked) return new TaskState(false, false, false, "بحاجة لتسجيل الدخول بحساب المدير من شاشة المهمة");
        boolean enabled = new Prefs(context).serviceEnabled();
        boolean running = Services.isRunning(context, BubbleService.class);
        boolean overlay = Settings.canDrawOverlays(context);
        if (!enabled) return new TaskState(true, running, false, "الفقاعة طافية (الخطوة ٥ بشاشة المهمة)");
        if (!overlay) return new TaskState(true, running, false, "بحاجة لإذن «الظهور فوق التطبيقات»");
        String crash = CrashLog.last(context);
        if (!crash.isEmpty()) return new TaskState(true, running, running, "شغالة · في سجل انهيار سابق بشاشة المهمة");
        return new TaskState(true, running, running, running ? "الفقاعة شغالة" : "الفقاعة لازم تشتغل بس واقفة");
    }
}

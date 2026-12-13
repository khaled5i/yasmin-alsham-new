package com.yasminalsham.shop.alterations;

import android.content.Context;

import com.yasminalsham.shop.Services;
import com.yasminalsham.shop.TaskState;
import com.yasminalsham.shop.alterations.config.StationPreferences;
import com.yasminalsham.shop.alterations.model.StationStatus;

/** مهمة «طباعة التعديلات والمشغل النسائي» داخل التطبيق الموحّد: نفس منطق تطبيق محطة طباعة التعديلات القديم (BootReceiver / MainActivity). */
public final class TaskControl {
    private TaskControl() {}

    /** تشغيل المهمة (من الشاشة الرئيسية أو من الموقع). */
    public static boolean start(Context context) {
        new StationPreferences(context).setEnabled(true);
        return Services.startForeground(context, AlterationBridgeService.class, AlterationBridgeService.ACTION_START);
    }

    /** إطفاء المهمة: توقف الخدمة والمحطة تسلّم دورها للاحتياطية. */
    public static void stop(Context context) {
        new StationPreferences(context).setEnabled(false);
        Services.stop(context, AlterationBridgeService.class);
    }

    /** بعد إقلاع الجهاز/تحديث التطبيق، ودوريًا: إذا لازم تكون شغالة ومش شغالة، شغّلها. */
    public static void ensure(Context context) {
        if (!new StationPreferences(context).isEnabled()) return;
        if (AlterationBridgeService.isRunning()) return;
        Services.startForeground(context, AlterationBridgeService.class, AlterationBridgeService.ACTION_START);
    }

    /** رمز إقران من الموقع («ربط محطة طباعة»). */
    public static void pair(Context context, String code, String printerIp) throws Exception {
        StationPreferences preferences = new StationPreferences(context);
        preferences.savePairingCode(code);
        if (printerIp != null && !printerIp.trim().isEmpty()) {
            try {
                preferences.savePrinterIp(printerIp.trim());
            } catch (IllegalArgumentException ignored) {
                // عنوان مش خاص بالشبكة المحلية: يضل اللي على الجهاز.
            }
        }
        Services.startForeground(context, AlterationBridgeService.class, AlterationBridgeService.ACTION_CONFIG_CHANGED);
    }

    public static TaskState state(Context context) {
        StationPreferences preferences = new StationPreferences(context);
        boolean paired = preferences.getCredentials() != null;
        boolean running = AlterationBridgeService.isRunning();
        StationStatus status = AlterationBridgeService.getLastStatus();
        if (!paired) return new TaskState(false, running, false, "بحاجة لربط المحطة (رمز الإقران)");
        if (!running) return new TaskState(true, false, false, "المحطة متوقفة");
        return describe(status, preferences.getPrinterIp());
    }

    static TaskState describe(StationStatus status, String printerIp) {
        String pending = status.pendingCount > 0 ? " · بالطابور " + status.pendingCount : "";
        String unknown = status.unknownCount > 0 ? " · غير مؤكدة " + status.unknownCount : "";
        switch (status.role) {
            case ACTIVE:
                return status.printerReachable
                        ? new TaskState(true, true, true, "المحطة الرئيسية · الطابعة " + printerIp + " متصلة" + pending + unknown)
                        : new TaskState(true, true, false, "المحطة الرئيسية · الطابعة " + printerIp + " مش متاحة" + pending + unknown);
            case STANDBY:
                return new TaskState(true, true, true, "احتياطية: بتستلم إذا وقفت الرئيسية");
            case UNPAIRED:
                return new TaskState(false, true, false, "بحاجة لربط المحطة (رمز الإقران)");
            case OFFLINE:
                return new TaskState(true, true, false, status.lastError.isEmpty() ? "ما في اتصال بالسحابة" : status.lastError);
            case STOPPED:
            default:
                return new TaskState(true, true, false, "عم تشتغل…");
        }
    }
}

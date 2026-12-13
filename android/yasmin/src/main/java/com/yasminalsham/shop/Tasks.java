package com.yasminalsham.shop;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONObject;

/**
 * مهام التطبيق الموحّد. كل مهمة = تطبيق قديم بنفس كوده، وهون بس «مسموح تشتغل على هالجهاز أو لا».
 *
 * المرجع لما الجهاز مربوط بالموقع = صفحة «أجهزة المحل» (DeviceLink بيطبّق اللي جاي منها كل دقيقة).
 * المهمة الطافية ما بيشتغل منها ولا سطر: لا خدمة، ولا مستقبل، ولا مهمة WorkManager.
 */
public final class Tasks {
    private static final String PREFS = "shop_tasks";

    public enum Task {
        TAILORING_PRINT("tailoring_print", "طباعة التفصيل", "فواتير الاستقبال ودرج الكاش على طابعة التفصيل", 24),
        ALTERATION_PRINT("alteration_print", "طباعة التعديلات والمشغل النسائي", "أوراق التعديلات (عربي + هندي) وفواتير المشغل النسائي", 24),
        ATTENDANCE("attendance", "إرسال الحضور", "يقرأ جهازي البصمة بالورشة ويرسل الحضور للموقع", 24),
        WHATSAPP("whatsapp", "جسر واتساب", "رسائل وفويسات واتساب المحل ⇒ الموقع (جوال المحل)", 26),
        BUBBLE("bubble", "فقاعة المساعد", "المساعد الذكي فوق التطبيقات وبطاقة الزبونة عند الرنين (جوال المدير)", 26);

        public final String key;
        public final String title;
        public final String description;
        public final int minSdk;

        Task(String key, String title, String description, int minSdk) {
            this.key = key;
            this.title = title;
            this.description = description;
            this.minSdk = minSdk;
        }

        public boolean supported() {
            return Build.VERSION.SDK_INT >= minSdk;
        }

        public static Task byKey(String key) {
            for (Task task : values()) if (task.key.equals(key)) return task;
            return null;
        }
    }

    private Tasks() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static boolean isOn(Context context, Task task) {
        return task.supported() && prefs(context).getBoolean(task.key, false);
    }

    /**
     * يشغّل أو يطفي مهمة (من الشاشة أو من الموقع). يرجع false إذا المهمة انشغلت بس ما قدرت تبلّش
     * (بدها إعداد على الجهاز، أو أندرويد رفض تشغيل الخدمة من الخلفية).
     */
    public static synchronized boolean set(Context context, Task task, boolean on, String source) {
        Context app = context.getApplicationContext();
        if (on && !task.supported()) {
            Log.note(app, task.title + ": أندرويد هالجهاز أقدم من اللازم");
            return false;
        }
        boolean was = prefs(app).getBoolean(task.key, false);
        if (was == on) return true;
        prefs(app).edit().putBoolean(task.key, on).commit();
        Log.note(app, (on ? "تشغيل " : "إطفاء ") + task.title + " (" + source + ")");
        boolean started = true;
        try {
            if (on) {
                started = start(app, task);
            } else {
                stop(app, task);
            }
        } catch (Throwable error) {
            Log.note(app, task.title + ": " + error.getClass().getSimpleName() + " " + error.getMessage());
            started = false;
        }
        if (on && !started) Notify.taskNeedsAttention(app, task);
        return started;
    }

    private static boolean start(Context context, Task task) {
        switch (task) {
            case TAILORING_PRINT: return com.yasminalsham.shop.tailoring.TaskControl.start(context);
            case ALTERATION_PRINT: return com.yasminalsham.shop.alterations.TaskControl.start(context);
            case ATTENDANCE: return com.yasminalsham.shop.attendance.TaskControl.start(context);
            case WHATSAPP: return com.yasminalsham.shop.whatsapp.TaskControl.start(context);
            case BUBBLE: return com.yasminalsham.shop.bubble.TaskControl.start(context);
            default: return false;
        }
    }

    private static void stop(Context context, Task task) {
        switch (task) {
            case TAILORING_PRINT: com.yasminalsham.shop.tailoring.TaskControl.stop(context); break;
            case ALTERATION_PRINT: com.yasminalsham.shop.alterations.TaskControl.stop(context); break;
            case ATTENDANCE: com.yasminalsham.shop.attendance.TaskControl.stop(context); break;
            case WHATSAPP: com.yasminalsham.shop.whatsapp.TaskControl.stop(context); break;
            case BUBBLE: com.yasminalsham.shop.bubble.TaskControl.stop(context); break;
            default: break;
        }
    }

    /** دوريًا (كل دقيقة من CoreService): المهام الشغالة لازم تكون شغالة فعلًا، والطافية مطفية. */
    public static void ensureAll(Context context) {
        Context app = context.getApplicationContext();
        for (Task task : Task.values()) {
            try {
                if (isOn(app, task)) {
                    ensure(app, task);
                } else if (prefs(app).getBoolean("stopped." + task.key, false) == false) {
                    // أول مرة (أو بعد تحديث): نتأكد إن المكوّنات المعطّلة معطّلة فعلًا.
                    stop(app, task);
                    prefs(app).edit().putBoolean("stopped." + task.key, true).apply();
                }
            } catch (Throwable error) {
                Log.note(app, task.title + ": " + error.getClass().getSimpleName() + " " + error.getMessage());
            }
        }
    }

    private static void ensure(Context context, Task task) {
        prefs(context).edit().putBoolean("stopped." + task.key, false).apply();
        switch (task) {
            case TAILORING_PRINT: com.yasminalsham.shop.tailoring.TaskControl.ensure(context); break;
            case ALTERATION_PRINT: com.yasminalsham.shop.alterations.TaskControl.ensure(context); break;
            case ATTENDANCE: com.yasminalsham.shop.attendance.TaskControl.ensure(context); break;
            case WHATSAPP: com.yasminalsham.shop.whatsapp.TaskControl.ensure(context); break;
            case BUBBLE: com.yasminalsham.shop.bubble.TaskControl.ensure(context); break;
            default: break;
        }
    }

    /** بعد إقلاع الجهاز أو تحديث التطبيق. */
    public static void bootAll(Context context) {
        Context app = context.getApplicationContext();
        for (Task task : Task.values()) {
            if (!isOn(app, task)) continue;
            try {
                switch (task) {
                    case TAILORING_PRINT: com.yasminalsham.shop.tailoring.TaskControl.ensure(app); break;
                    case ALTERATION_PRINT: com.yasminalsham.shop.alterations.TaskControl.ensure(app); break;
                    case ATTENDANCE: com.yasminalsham.shop.attendance.TaskControl.boot(app); break;
                    case WHATSAPP: com.yasminalsham.shop.whatsapp.TaskControl.boot(app); break;
                    case BUBBLE: com.yasminalsham.shop.bubble.TaskControl.boot(app); break;
                    default: break;
                }
            } catch (Throwable error) {
                Log.note(app, task.title + ": " + error.getClass().getSimpleName() + " " + error.getMessage());
            }
        }
    }

    public static TaskState state(Context context, Task task) {
        if (!task.supported()) return new TaskState(false, false, false, "مش مدعومة على أندرويد هالجهاز");
        try {
            switch (task) {
                case TAILORING_PRINT: return com.yasminalsham.shop.tailoring.TaskControl.state(context);
                case ALTERATION_PRINT: return com.yasminalsham.shop.alterations.TaskControl.state(context);
                case ATTENDANCE: return com.yasminalsham.shop.attendance.TaskControl.state(context);
                case WHATSAPP: return com.yasminalsham.shop.whatsapp.TaskControl.state(context);
                case BUBBLE: return com.yasminalsham.shop.bubble.TaskControl.state(context);
                default: return new TaskState(false, false, false, "");
            }
        } catch (Throwable error) {
            return new TaskState(false, false, false, "تعذرت قراءة الحالة: " + error.getClass().getSimpleName());
        }
    }

    /** شاشة إعدادات المهمة (شاشة التطبيق القديم نفسها). */
    public static Intent screen(Context context, Task task) {
        Class<?> activity;
        switch (task) {
            case TAILORING_PRINT: activity = com.yasminalsham.shop.tailoring.MainActivity.class; break;
            case ALTERATION_PRINT: activity = com.yasminalsham.shop.alterations.MainActivity.class; break;
            case ATTENDANCE: activity = com.yasminalsham.shop.attendance.MainActivity.class; break;
            case WHATSAPP: activity = com.yasminalsham.shop.whatsapp.MainActivity.class; break;
            case BUBBLE: activity = com.yasminalsham.shop.bubble.MainActivity.class; break;
            default: return null;
        }
        return new Intent(context, activity);
    }

    /** رمز إقران محطة طباعة جاي من الموقع. */
    /** printerIp: آخر عنوان طابعة بلّغت عنه المحطة (فاضي = يضل اللي على الجهاز). */
    public static void pairStation(Context context, Task task, String code, String printerIp) throws Exception {
        if (task == Task.TAILORING_PRINT) {
            com.yasminalsham.shop.tailoring.TaskControl.pair(context, code, printerIp);
        } else if (task == Task.ALTERATION_PRINT) {
            com.yasminalsham.shop.alterations.TaskControl.pair(context, code, printerIp);
        } else {
            throw new IllegalArgumentException("not a print task");
        }
    }

    public static JSONObject report(Context context) {
        JSONObject out = new JSONObject();
        for (Task task : Task.values()) {
            try {
                boolean on = isOn(context, task);
                TaskState state = on ? state(context, task) : new TaskState(false, false, false, task.supported() ? "" : "مش مدعومة على أندرويد هالجهاز");
                out.put(task.key, state.toJson(on));
            } catch (Exception ignored) {
            }
        }
        return out;
    }
}

package com.yasminalsham.shop;

import android.app.ActivityManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

/** أدوات صغيرة مشتركة بين المهام: تشغيل خدمة، فحص إذا شغالة، تفعيل/تعطيل مكوّن. */
public final class Services {
    private Services() {}

    /** يشغّل خدمة أمامية. يرجع false إذا أندرويد رفض (تشغيل من الخلفية بلا استثناء). */
    public static boolean startForeground(Context context, Class<?> service, String action) {
        Intent intent = new Intent(context, service).setAction(action);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
            return true;
        } catch (RuntimeException error) {
            Log.note(context, "تعذر تشغيل " + service.getSimpleName() + ": " + error.getClass().getSimpleName());
            return false;
        }
    }

    public static void stop(Context context, Class<?> service) {
        try {
            context.stopService(new Intent(context, service));
        } catch (RuntimeException ignored) {
        }
    }

    @SuppressWarnings("deprecation")
    public static boolean isRunning(Context context, Class<?> service) {
        ActivityManager manager = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
        if (manager == null) return false;
        try {
            for (ActivityManager.RunningServiceInfo info : manager.getRunningServices(200)) {
                if (service.getName().equals(info.service.getClassName())
                        && context.getPackageName().equals(info.service.getPackageName())) {
                    return true;
                }
            }
        } catch (RuntimeException ignored) {
        }
        return false;
    }

    /** يفعّل أو يعطّل مكوّن بالـ manifest (مستقبل، خدمة إشعارات…). المعطّل ما بيشتغل أبدًا. */
    public static void setComponent(Context context, Class<?> component, boolean enabled) {
        PackageManager pm = context.getPackageManager();
        ComponentName name = new ComponentName(context, component);
        int wanted = enabled
                ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                : PackageManager.COMPONENT_ENABLED_STATE_DISABLED;
        try {
            if (pm.getComponentEnabledSetting(name) == wanted) return;
            pm.setComponentEnabledSetting(name, wanted, PackageManager.DONT_KILL_APP);
        } catch (RuntimeException error) {
            Log.note(context, "تعذر ضبط " + component.getSimpleName() + ": " + error.getMessage());
        }
    }
}

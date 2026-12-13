package com.yasminalsham.shop;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import com.yasminalsham.selfupdate.AutoInstaller;

/** بعد إقلاع الجهاز أو تحديث التطبيق: المهام الشغالة بترجع (متل التطبيقات القديمة) والقلب بيرجع يتصل. */
public final class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
                && !"android.intent.action.QUICKBOOT_POWERON".equals(action)) {
            return;
        }
        Context app = context.getApplicationContext();
        if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            AutoInstaller.afterUpdate(app);
            Log.note(app, "انحدّث التطبيق للنسخة " + BuildConfig.VERSION_NAME);
        }
        Tasks.bootAll(app);
        CoreService.start(app);
        CoreWorker.schedule(app);
    }
}

package com.yasminalsham.assistantbubble;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** بعد إعادة تشغيل الجوال أو تحديث التطبيق: الفقاعة ترجع لحالها. */
public final class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) return;
        // المنبّهات تنمسح مع إعادة التشغيل: نرجّع التذكيرات من آخر قائمة محفوظة (حتى بلا نت وحتى لو الفقاعة طافية).
        Reminders.rescheduleFromCache(context);
        if (!new Prefs(context).serviceEnabled()) return;
        try {
            context.startForegroundService(new Intent(context, BubbleService.class).setAction(BubbleService.ACTION_START));
        } catch (Exception ignored) { /* يبدأ عند فتح التطبيق */ }
    }
}

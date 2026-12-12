package com.yasminalsham.whatsappbridge;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** بعد إعادة تشغيل الجوال أو تحديث التطبيق: رجّع الدورات. (خدمة الإشعارات يرجّعها أندرويد لحاله.) */
public final class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        Scheduler.ensure(context);
        Scheduler.syncNow(context);
    }
}

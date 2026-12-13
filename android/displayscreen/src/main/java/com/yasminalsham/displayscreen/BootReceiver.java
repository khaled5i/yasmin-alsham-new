package com.yasminalsham.displayscreen;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/** تشغيل التلفزيون أو تحديث التطبيق ⇒ الخدمة ترجع تسمع لحالها. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            ScreenService.start(context);
        } catch (Exception error) {
            Log.w("DisplayBoot", "start failed", error);
        }
    }
}

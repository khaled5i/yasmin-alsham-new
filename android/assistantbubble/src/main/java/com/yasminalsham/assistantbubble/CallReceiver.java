package com.yasminalsham.assistantbubble;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.telephony.TelephonyManager;

/**
 * حالة الهاتف: رنين برقم ⇒ بطاقة الزبونة · بدء مكالمة صادرة برقم ⇒ بطاقة · انتهاء ⇒ فحص تسجيل المكالمة
 * · رنين ثم خمول بلا رد ⇒ مكالمة فائتة.
 * الرقم يصل فقط مع إذني READ_PHONE_STATE و READ_CALL_LOG، والحدث يصل أحيانًا مرتين (مع الرقم وبدونه).
 */
public final class CallReceiver extends BroadcastReceiver {
    @SuppressWarnings("deprecation")
    @Override public void onReceive(Context context, Intent intent) {
        if (!TelephonyManager.ACTION_PHONE_STATE_CHANGED.equals(intent.getAction())) return;
        Prefs prefs = new Prefs(context);
        if (!prefs.serviceEnabled()) return;
        String state = intent.getStringExtra(TelephonyManager.EXTRA_STATE);
        String number = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER);
        String previous = prefs.phoneState();

        if (TelephonyManager.EXTRA_STATE_RINGING.equals(state)) {
            if (!"RINGING".equals(previous)) prefs.setRingingNumber("");
            prefs.setPhoneState("RINGING");
            if (number != null && !number.isEmpty()) {
                prefs.setRingingNumber(number);
                send(context, BubbleService.ACTION_CALL, number, "in");
            }
        } else if (TelephonyManager.EXTRA_STATE_OFFHOOK.equals(state)) {
            prefs.setPhoneState(previous.equals("RINGING") || previous.equals("ANSWERED") ? "ANSWERED" : "OUTGOING");
            if (!previous.equals("RINGING") && !previous.equals("ANSWERED") && number != null && !number.isEmpty()) {
                send(context, BubbleService.ACTION_CALL, number, "out");
            }
        } else if (TelephonyManager.EXTRA_STATE_IDLE.equals(state)) {
            if (!"IDLE".equals(previous)) send(context, BubbleService.ACTION_CALL_ENDED, null, null);
            // رنّت وما انفتح الخط: فائتة (أو مرفوضة)
            if ("RINGING".equals(previous) && !prefs.ringingNumber().isEmpty()) {
                send(context, BubbleService.ACTION_MISSED, prefs.ringingNumber(), "in");
            }
            prefs.setRingingNumber("");
            prefs.setPhoneState("IDLE");
        }
    }

    private static void send(Context context, String action, String number, String direction) {
        Intent intent = new Intent(context, BubbleService.class).setAction(action)
                .putExtra(BubbleService.EXTRA_PHONE, number).putExtra(BubbleService.EXTRA_DIRECTION, direction);
        try {
            context.startService(intent);
        } catch (Exception background) {
            try { context.startForegroundService(intent); } catch (Exception ignored) { /* الخدمة موقوفة */ }
        }
    }
}

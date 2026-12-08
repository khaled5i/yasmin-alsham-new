package com.yasminalsham.assistantbubble;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import org.json.JSONObject;

/** منبّه التذكير رنّ، أو ضغط المدير «تم» / «أجّل» من الإشعار. العمل الشبكي في خيط خلفي (goAsync). */
public final class ReminderReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        String json = intent.getStringExtra(Reminders.EXTRA_JSON);
        if (action == null || json == null) return;
        JSONObject reminder;
        try { reminder = new JSONObject(json); } catch (Exception error) { return; }
        Context app = context.getApplicationContext();
        int minutes = intent.getIntExtra(Reminders.EXTRA_MINUTES, 10);
        PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                if (Reminders.ACTION_FIRE.equals(action)) Reminders.fire(app, reminder);
                else if (Reminders.ACTION_DONE.equals(action)) Reminders.decide(app, reminder, "done", 0);
                else if (Reminders.ACTION_SNOOZE.equals(action)) Reminders.decide(app, reminder, "snooze", minutes);
            } finally {
                pending.finish();
            }
        }).start();
    }
}

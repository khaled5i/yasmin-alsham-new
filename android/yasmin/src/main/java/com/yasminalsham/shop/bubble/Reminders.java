package com.yasminalsham.shop.bubble;

import com.yasminalsham.shop.R;
import com.yasminalsham.shop.BuildConfig;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;

import androidx.core.app.NotificationCompat;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * تذكيرات المساعد وتنبيهاته على الجوال (جدول assistant_reminders، الهجرة 20261207101300).
 *
 * التذكير («ذكّرني بعد ساعة دق لأم فيصل»): المساعد يحفظه في القاعدة ⇒ sync() يقرؤه كل 5 دقائق ومع كل رد
 * ⇒ منبّه محلي (AlarmManager.setAlarmClock) ⇒ في موعده ReminderReceiver ⇒ fire(): شاشة كاملة (ReminderActivity)
 * ترن دقيقة بصوت المنبّه وتهتز، وإشعار فيه «تم» و«أجّل» و«اتصل». يبلَّغ الخادم: fired / done / snooze.
 * المنبّه محلي فيرن حتى بلا نت؛ آخر قائمة محفوظة لإعادة الضبط بعد إعادة تشغيل الجوال.
 *
 * التنبيهات (واتساب بلا رد من 3 ساعات، طلب بلا خياط وموعده قريب): يحسبها الخادم (pg_cron)؛ هنا إشعار واحد لكل نوع
 * يجمعها، يرن فقط إن ظهر فيه شيء جديد، ويختفي لحاله لما ينحل السبب.
 *
 * الوصول بدالتين في القاعدة (assistant_reminders_sync و assistant_reminder_mark) بجلسة المدير، بلا المرور بالموقع.
 */
final class Reminders {
    private Reminders() {}

    static final String CHANNEL_REMINDERS = "assistant_reminders_v1";
    static final String CHANNEL_ALERTS = "assistant_alerts_v1";
    static final String ACTION_FIRE = "com.yasminalsham.shop.bubble.REMINDER_FIRE";
    static final String ACTION_DONE = "com.yasminalsham.shop.bubble.REMINDER_DONE";
    static final String ACTION_SNOOZE = "com.yasminalsham.shop.bubble.REMINDER_SNOOZE";
    static final String EXTRA_JSON = "reminder";
    static final String EXTRA_MINUTES = "minutes";
    /** تذكير التجربة من شاشة الإعداد: لا يُبلَّغ الخادم عنه. */
    static final String TEST_ID = "test";

    private static final String KEY_CACHE = "reminders_cache";
    private static final String KEY_SCHEDULED = "reminders_scheduled";
    private static final String KEY_FIRED = "reminders_fired";
    private static final String KEY_ALERTS_SEEN = "alerts_seen";
    private static final long RING_MS = 60_000;
    // أنواع الجودة (مراقب الجودة، المرحلة 4) تُضاف في الآخر حتى لا تتغيّر أرقام إشعارات النوعين الأولين.
    private static final String[] ALERT_TYPES = {"whatsapp_waiting", "no_tailor",
            "quality_test_waiting", "quality_not_ready", "quality_behavior"};
    private static final int ALERT_NOTIFICATION_BASE = 4100;

    private static final ExecutorService worker = Executors.newSingleThreadExecutor();
    private static final Handler main = new Handler(Looper.getMainLooper());

    // ------------------------------------------------------------------ الخادم

    private static JSONObject rpc(Context context, String function, JSONObject body) throws Exception {
        Map<String, String> headers = new HashMap<>();
        headers.put("apikey", BuildConfig.SUPABASE_ANON_KEY);
        headers.put("Authorization", "Bearer " + Auth.accessToken(context));
        return Http.json("POST", BuildConfig.SUPABASE_URL + "/rest/v1/rpc/" + function, headers, body == null ? new JSONObject() : body);
    }

    /** fired | done | snooze | cancel. يرمي عند فشل الشبكة. */
    static JSONObject mark(Context context, String id, String action, int minutes) throws Exception {
        return rpc(context, "assistant_reminder_mark", new JSONObject().put("p_id", id).put("p_action", action).put("p_minutes", minutes));
    }

    /** يقرأ القائمة من الخادم ويضبط المنبّهات ويعرض التنبيهات. يُستدعى من خيط خلفي. */
    static void sync(Context context) throws Exception {
        if (!Auth.isLinked(context)) return;
        JSONObject result = rpc(context, "assistant_reminders_sync", null);
        JSONArray reminders = result.optJSONArray("reminders");
        if (reminders == null) reminders = new JSONArray();
        new Prefs(context).setJson(KEY_CACHE, reminders.toString());
        schedule(context, reminders);
        showAlerts(context, result.optJSONArray("alerts"));
    }

    static void syncLater(Context context) {
        Context app = context.getApplicationContext();
        worker.execute(() -> { try { sync(app); } catch (Exception ignored) { /* الدورة التالية */ } });
    }

    /** بعد إعادة تشغيل الجوال: المنبّهات تنمسح، نعيدها من آخر قائمة محفوظة (بلا نت). */
    static void rescheduleFromCache(Context context) {
        try { schedule(context, new JSONArray(new Prefs(context).json(KEY_CACHE))); } catch (Exception ignored) { /* */ }
    }

    // ------------------------------------------------------------------ المنبّهات

    private static long millis(String iso) {
        try { return OffsetDateTime.parse(iso).toInstant().toEpochMilli(); } catch (Exception error) { return -1; }
    }

    private static String occurrence(JSONObject reminder) {
        return reminder.optString("id") + "|" + reminder.optString("dueAt");
    }

    private static int requestCode(String id) { return ("rem" + id).hashCode(); }

    static int notificationId(String id) { return 5000 + Math.abs(id.hashCode() % 100_000); }

    private static PendingIntent fireIntent(Context context, JSONObject reminder, int flags) {
        Intent intent = new Intent(context, ReminderReceiver.class).setAction(ACTION_FIRE).putExtra(EXTRA_JSON, reminder.toString());
        return PendingIntent.getBroadcast(context, requestCode(reminder.optString("id")), intent, flags | PendingIntent.FLAG_IMMUTABLE);
    }

    private static synchronized void schedule(Context context, JSONArray reminders) {
        Prefs prefs = new Prefs(context);
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        Set<String> fired = stringSet(prefs.json(KEY_FIRED));
        Set<String> keep = new HashSet<>();
        long now = System.currentTimeMillis();
        for (int i = 0; i < reminders.length(); i++) {
            JSONObject reminder = reminders.optJSONObject(i);
            if (reminder == null) continue;
            String id = reminder.optString("id");
            long due = millis(reminder.optString("dueAt"));
            if (id.isEmpty() || due < 0 || fired.contains(occurrence(reminder))) continue;
            if (due <= now + 2_000) {
                // فات موعده والجوال طافي أو بلا نت: يرن هلق.
                worker.execute(() -> fire(context, reminder));
                continue;
            }
            keep.add(id);
            setAlarm(context, alarms, reminder, due);
        }
        for (String id : stringSet(prefs.json(KEY_SCHEDULED))) {
            if (keep.contains(id)) continue;
            PendingIntent stale = PendingIntent.getBroadcast(context, requestCode(id),
                    new Intent(context, ReminderReceiver.class).setAction(ACTION_FIRE), PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
            if (stale != null) { alarms.cancel(stale); stale.cancel(); }
        }
        prefs.setJson(KEY_SCHEDULED, new JSONArray(keep).toString());
    }

    static void setAlarm(Context context, AlarmManager alarms, JSONObject reminder, long due) {
        PendingIntent fire = fireIntent(context, reminder, PendingIntent.FLAG_UPDATE_CURRENT);
        boolean exact = Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms();
        if (exact) {
            PendingIntent show = PendingIntent.getActivity(context, 7, new Intent(context, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
            alarms.setAlarmClock(new AlarmManager.AlarmClockInfo(due, show), fire);
        } else {
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, due, fire);
        }
    }

    /** تذكير التجربة من الإعدادات: يرن بعد ثوانٍ، بلا خادم. */
    static void scheduleTest(Context context, int seconds) {
        try {
            JSONObject test = new JSONObject().put("id", TEST_ID).put("title", "دق لأم فيصل (تجربة)")
                    .put("body", "هيك رح يطلع التذكير لما تقول للمساعد «ذكّرني…».").put("customerName", "أم فيصل")
                    .put("dueAt", OffsetDateTime.now().plusSeconds(seconds).toString());
            setAlarm(context, (AlarmManager) context.getSystemService(Context.ALARM_SERVICE), test, System.currentTimeMillis() + seconds * 1000L);
        } catch (Exception ignored) { /* */ }
    }

    // ------------------------------------------------------------------ الرنّة

    /** موعد التذكير: إشعار بأزرار + شاشة كاملة ترن. يُستدعى من خيط خلفي (المستقبل أو المزامنة). */
    static void fire(Context context, JSONObject reminder) {
        Prefs prefs = new Prefs(context);
        String id = reminder.optString("id");
        synchronized (Reminders.class) {
            Set<String> fired = stringSet(prefs.json(KEY_FIRED));
            if (!fired.add(occurrence(reminder))) return;
            prefs.setJson(KEY_FIRED, trimmed(fired, 80).toString());
        }
        createChannels(context);
        String title = reminder.optString("title", "تذكير");
        String detail = detail(reminder);
        if (!TEST_ID.equals(id)) {
            Inbox.add(context, "reminder:" + occurrence(reminder), Inbox.KIND_REMINDER, "⏰ " + title,
                    detail.isEmpty() ? "تذكير من المساعد" : detail, null, clean(reminder.optString("orderId")), clean(reminder.optString("phone")), true);
        }
        Intent screen = new Intent(context, ReminderActivity.class).putExtra(EXTRA_JSON, reminder.toString())
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NO_USER_ACTION);
        PendingIntent full = PendingIntent.getActivity(context, requestCode(id) + 1, screen, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_REMINDERS)
                .setSmallIcon(R.drawable.ic_sparkle)
                .setContentTitle("⏰ " + title)
                .setContentText(detail.isEmpty() ? "تذكير من المساعد" : detail)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(detail.isEmpty() ? "تذكير من المساعد" : detail))
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setFullScreenIntent(full, true)
                .setContentIntent(full)
                .setAutoCancel(false)
                .setOngoing(true)
                .setDeleteIntent(receiverIntent(context, ACTION_DONE, reminder, 0, 3))
                .addAction(0, "تم ✓", receiverIntent(context, ACTION_DONE, reminder, 0, 4))
                .addAction(0, "أجّل 10 د", receiverIntent(context, ACTION_SNOOZE, reminder, 10, 5));
        String phone = reminder.optString("phone", "");
        if (!phone.isEmpty() && !"null".equals(phone)) {
            builder.addAction(0, "اتصل", PendingIntent.getActivity(context, requestCode(id) + 6, dialIntent(phone), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        }
        try {
            ((NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE)).notify(notificationId(id), builder.build());
        } catch (SecurityException ignored) { /* الإشعارات غير مسموحة */ }
        startRinging(context);
        // الفقاعة عندها إذن الظهور فوق التطبيقات ⇒ تقدر تفتح الشاشة حتى والجوال مفتوح (الإشعار وحده يطلع صغير).
        main.post(() -> { try { context.startActivity(screen); } catch (Exception ignored) { /* يبقى الإشعار */ } });
        if (TEST_ID.equals(id)) return;
        try {
            mark(context, id, "fired", 0);
            sync(context); // المتكرر: موعده التالي
        } catch (Exception ignored) { /* المزامنة التالية؛ الرنّة لا تتكرر (KEY_FIRED) */ }
    }

    static String detail(JSONObject reminder) {
        List<String> parts = new ArrayList<>();
        String body = clean(reminder.optString("body"));
        if (!body.isEmpty()) parts.add(body);
        String customer = clean(reminder.optString("customerName"));
        String order = clean(reminder.optString("orderNumber"));
        String who = (customer.isEmpty() ? "" : customer) + (order.isEmpty() ? "" : (customer.isEmpty() ? "" : " · ") + "الطلب " + order);
        if (!who.isEmpty()) parts.add(who);
        return android.text.TextUtils.join("\n", parts);
    }

    static String clean(String value) { return value == null || "null".equals(value) ? "" : value.trim(); }

    static Intent dialIntent(String phone) {
        return new Intent(Intent.ACTION_DIAL, Uri.parse("tel:+" + phone.replaceAll("\\D", ""))).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }

    static Intent whatsappIntent(String phone) {
        return new Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/" + waNumber(phone))).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }

    /** 05XXXXXXXX ⇒ 9665XXXXXXXX (أرقام الطلبات محلية، وأرقام واتساب دولية). */
    static String waNumber(String phone) {
        String digits = phone == null ? "" : phone.replaceAll("\\D", "");
        if (digits.startsWith("00")) digits = digits.substring(2);
        if (digits.length() == 10 && digits.startsWith("05")) digits = "966" + digits.substring(1);
        else if (digits.length() == 9 && digits.startsWith("5")) digits = "966" + digits;
        return digits;
    }

    private static PendingIntent receiverIntent(Context context, String action, JSONObject reminder, int minutes, int salt) {
        Intent intent = new Intent(context, ReminderReceiver.class).setAction(action)
                .putExtra(EXTRA_JSON, reminder.toString()).putExtra(EXTRA_MINUTES, minutes);
        return PendingIntent.getBroadcast(context, requestCode(reminder.optString("id")) + salt, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static Ringtone ringtone;
    private static final Runnable stopLater = Reminders::stopRinging;

    static void startRinging(Context context) {
        main.post(() -> {
            stopRinging();
            try {
                Uri sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
                if (sound == null) sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                ringtone = RingtoneManager.getRingtone(context.getApplicationContext(), sound);
                if (ringtone != null) {
                    ringtone.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
                    if (Build.VERSION.SDK_INT >= 28) ringtone.setLooping(true);
                    ringtone.play();
                }
            } catch (Exception ignored) { /* بلا صوت: يبقى الاهتزاز والشاشة */ }
            Vibrator vibrator = (Vibrator) context.getApplicationContext().getSystemService(Context.VIBRATOR_SERVICE);
            if (vibrator != null) {
                try { vibrator.vibrate(VibrationEffect.createWaveform(new long[] {0, 700, 500, 700, 500}, 1)); } catch (Exception ignored) { /* */ }
            }
            main.postDelayed(stopLater, RING_MS);
        });
        appContext = context.getApplicationContext();
    }

    private static Context appContext;

    static void stopRinging() {
        main.removeCallbacks(stopLater);
        if (ringtone != null) {
            try { ringtone.stop(); } catch (Exception ignored) { /* */ }
            ringtone = null;
        }
        if (appContext != null) {
            Vibrator vibrator = (Vibrator) appContext.getSystemService(Context.VIBRATOR_SERVICE);
            if (vibrator != null) vibrator.cancel();
        }
    }

    /** «تم» أو «أجّل» أو زر من الشاشة: إسكات، إزالة الإشعار، وتبليغ الخادم. يُستدعى من خيط خلفي. */
    static void decide(Context context, JSONObject reminder, String action, int minutes) {
        main.post(Reminders::stopRinging);
        String id = reminder.optString("id");
        ((NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE)).cancel(notificationId(id));
        if (TEST_ID.equals(id)) {
            if ("snooze".equals(action)) scheduleTest(context, minutes * 60);
            return;
        }
        try {
            mark(context, id, action, minutes);
            sync(context);
        } catch (Exception offline) {
            if ("snooze".equals(action)) {
                // بلا نت: نأجّل محليًا على الأقل.
                try {
                    JSONObject again = new JSONObject(reminder.toString()).put("dueAt", OffsetDateTime.now().plusMinutes(minutes).toString());
                    setAlarm(context, (AlarmManager) context.getSystemService(Context.ALARM_SERVICE), again, System.currentTimeMillis() + minutes * 60_000L);
                } catch (Exception ignored) { /* */ }
            }
        }
    }

    // ------------------------------------------------------------------ التنبيهات

    private static void showAlerts(Context context, JSONArray alerts) {
        Prefs prefs = new Prefs(context);
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (!prefs.alerts() || alerts == null) {
            for (int i = 0; i < ALERT_TYPES.length; i++) manager.cancel(ALERT_NOTIFICATION_BASE + i);
            return;
        }
        createChannels(context);
        Map<String, List<JSONObject>> byType = new HashMap<>();
        for (int i = 0; i < alerts.length(); i++) {
            JSONObject alert = alerts.optJSONObject(i);
            if (alert == null) continue;
            byType.computeIfAbsent(alert.optString("type"), key -> new ArrayList<>()).add(alert);
        }
        Set<String> seen = stringSet(prefs.json(KEY_ALERTS_SEEN));
        for (int index = 0; index < ALERT_TYPES.length; index++) {
            String type = ALERT_TYPES[index];
            int notificationId = ALERT_NOTIFICATION_BASE + index;
            List<JSONObject> list = byType.get(type);
            if (list == null || list.isEmpty()) { manager.cancel(notificationId); continue; }
            boolean fresh = false;
            for (JSONObject alert : list) if (seen.add(alert.optString("id"))) fresh = true;
            postAlert(context, manager, notificationId, type, list, fresh);
        }
        prefs.setJson(KEY_ALERTS_SEEN, trimmed(seen, 400).toString());
    }

    private static void postAlert(Context context, NotificationManager manager, int id, String type, List<JSONObject> list, boolean fresh) {
        boolean whatsapp = "whatsapp_waiting".equals(type);
        JSONObject first = list.get(0);
        boolean quality = type.startsWith("quality_");
        String title = list.size() == 1 ? first.optString("title")
                : whatsapp ? list.size() + " زبونات ناطرين رد على واتساب"
                : "quality_test_waiting".equals(type) ? "اختبارات جودة ما انعملت: " + list.size()
                : "quality_not_ready".equals(type) ? "بروفات ثانية ما تعلّمت جاهزة: " + list.size()
                : "quality_behavior".equals(type) ? "ملاحظات على الاختبارات اليوم: " + list.size()
                : list.size() + " طلبات موعدها قريب وما إلها خياط";
        StringBuilder body = new StringBuilder();
        for (JSONObject alert : list) {
            if (body.length() > 0) body.append('\n');
            if (list.size() > 1) body.append("• ").append(whatsapp ? clean(alert.optString("customerName", alert.optString("title"))) : alert.optString("title")).append(" — ");
            body.append(clean(alert.optString("body")));
            if (whatsapp) body.append(" (").append(hoursAgo(alert.optString("since"))).append(")");
        }
        PendingIntent open;
        String phone = clean(first.optString("phone"));
        String orderId = clean(first.optString("orderId"));
        String heading = (whatsapp ? "💬 " : quality ? "🔍 " : "🧵 ") + title;
        String key = "alert:" + type;
        boolean single = list.size() == 1;
        Inbox.add(context, key, Inbox.KIND_ALERT, heading, body.toString(), null, single ? orderId : null, single ? phone : null, fresh);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ALERTS)
                .setSmallIcon(R.drawable.ic_sparkle)
                .setContentTitle(heading)
                .setContentText(body.toString())
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body.toString()))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setOnlyAlertOnce(!fresh)
                .setSilent(!fresh)
                .setAutoCancel(true);
        // الضغط على الإشعار نفسه: النافذة الصغيرة وفيها نص التنبيه كامل وأزراره (كانت تنفتح فاضية).
        open = PendingIntent.getActivity(context, id + 10, Inbox.openIntent(context, key, Inbox.KIND_ALERT, heading, body.toString(),
                null, single ? orderId : null, single ? phone : null), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        if (single && whatsapp && !phone.isEmpty()) {
            builder.addAction(0, "رد بواتساب", PendingIntent.getActivity(context, id + 11, whatsappIntent(phone), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        } else if (single && !orderId.isEmpty()) {
            builder.addAction(0, "افتح الطلب", PendingIntent.getActivity(context, id + 11, new Intent(context, PanelActivity.class).putExtra(PanelActivity.EXTRA_ORDER, orderId)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        }
        builder.setContentIntent(open);
        try { manager.notify(id, builder.build()); } catch (SecurityException ignored) { /* */ }
    }

    private static String hoursAgo(String iso) {
        long since = millis(iso);
        if (since < 0) return "من شوي";
        long hours = Math.max(1, (System.currentTimeMillis() - since) / 3_600_000);
        if (hours >= 24) {
            long days = hours / 24;
            return "من " + (days == 1 ? "يوم" : days == 2 ? "يومين" : days + " أيام");
        }
        return "من " + (hours == 1 ? "ساعة" : hours == 2 ? "ساعتين" : hours <= 10 ? hours + " ساعات" : hours + " ساعة");
    }

    // ------------------------------------------------------------------ مساعدات

    static void createChannels(Context context) {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager.getNotificationChannel(CHANNEL_REMINDERS) == null) {
            // الصوت والاهتزاز من الرنّة نفسها (دقيقة كاملة)، فالقناة صامتة حتى ما يتضاعف الصوت.
            NotificationChannel reminders = new NotificationChannel(CHANNEL_REMINDERS, "التذكيرات", NotificationManager.IMPORTANCE_HIGH);
            reminders.setSound(null, null);
            reminders.enableVibration(false);
            reminders.setBypassDnd(true);
            reminders.setLockscreenVisibility(android.app.Notification.VISIBILITY_PUBLIC);
            manager.createNotificationChannel(reminders);
        }
        if (manager.getNotificationChannel(CHANNEL_ALERTS) == null) {
            NotificationChannel alerts = new NotificationChannel(CHANNEL_ALERTS, "تنبيهات المساعد", NotificationManager.IMPORTANCE_HIGH);
            alerts.enableVibration(true);
            manager.createNotificationChannel(alerts);
        }
    }

    private static Set<String> stringSet(String json) {
        Set<String> set = new LinkedHashSet<>();
        try {
            JSONArray array = new JSONArray(json);
            for (int i = 0; i < array.length(); i++) set.add(array.optString(i));
        } catch (Exception ignored) { /* */ }
        return set;
    }

    private static JSONArray trimmed(Set<String> set, int max) {
        List<String> list = new ArrayList<>(set);
        return new JSONArray(list.subList(Math.max(0, list.size() - max), list.size()));
    }
}

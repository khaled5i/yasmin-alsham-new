package com.yasminalsham.whatsappbridge;

import android.content.Context;
import android.content.SharedPreferences;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * حالة التطبيق المحلية (SharedPreferences):
 * طابور الرسائل غير المرسلة، مفاتيح الرسائل المرسلة سابقًا (حتى لا تتكرر لما يعيد واتساب نشر الإشعار)،
 * أسماء الفويسات المرفوعة، تقدّم رفع النسخة الاحتياطية، وأرقام للعرض بالشاشة.
 */
final class Store {
    private static final String NAME = "wa_bridge";
    private static final int QUEUE_MAX = 3000;
    private static final int SEEN_MAX = 5000;
    private static final int VOICES_MAX = 4000;
    /** الفويسات من بعد آخر نسخة استوردناها (2026-12-07 بتوقيت الرياض)، مش كل الأرشيف. */
    static final long VOICE_START_MS = 1796590800000L; // 2026-12-06T21:00:00Z

    private Store() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(NAME, Context.MODE_PRIVATE);
    }

    // ------------------------------------------------------------ messages

    /** يضيف رسائل جديدة فقط (حسب key) للطابور. يرجع كم وحدة جديدة. */
    static synchronized int enqueue(Context context, List<JSONObject> messages) {
        SharedPreferences prefs = prefs(context);
        LinkedHashSet<String> seen = set(prefs, "seen");
        JSONArray queue = array(prefs, "queue");
        int added = 0;
        for (JSONObject message : messages) {
            String key = message.optString("key");
            if (key.isEmpty() || seen.contains(key)) continue;
            seen.add(key);
            queue.put(message);
            added++;
        }
        if (added == 0) return 0;
        while (queue.length() > QUEUE_MAX) queue.remove(0);
        trim(seen, SEEN_MAX);
        prefs.edit().putString("seen", new JSONArray(seen).toString()).putString("queue", queue.toString())
                .putLong("lastCapturedAt", System.currentTimeMillis())
                .putLong("captured", prefs.getLong("captured", 0) + added).apply();
        return added;
    }

    static synchronized List<JSONObject> peek(Context context, int max) {
        JSONArray queue = array(prefs(context), "queue");
        List<JSONObject> out = new ArrayList<>();
        for (int i = 0; i < queue.length() && out.size() < max; i++) {
            JSONObject item = queue.optJSONObject(i);
            if (item != null) out.add(item);
        }
        return out;
    }

    /** يحذف أول count رسالة بعد ما وصلت للموقع. */
    static synchronized void drop(Context context, int count) {
        SharedPreferences prefs = prefs(context);
        JSONArray queue = array(prefs, "queue");
        JSONArray keep = new JSONArray();
        for (int i = count; i < queue.length(); i++) keep.put(queue.opt(i));
        prefs.edit().putString("queue", keep.toString()).putLong("sent", prefs.getLong("sent", 0) + count).apply();
    }

    static int queued(Context context) {
        return array(prefs(context), "queue").length();
    }

    // ------------------------------------------------------------ voices

    static synchronized boolean voiceDone(Context context, String name) {
        return set(prefs(context), "voices").contains(name);
    }

    static synchronized void markVoice(Context context, String name) {
        SharedPreferences prefs = prefs(context);
        LinkedHashSet<String> voices = set(prefs, "voices");
        voices.add(name);
        trim(voices, VOICES_MAX);
        prefs.edit().putString("voices", new JSONArray(voices).toString())
                .putLong("voicesSent", prefs.getLong("voicesSent", 0) + 1).apply();
    }

    // ------------------------------------------------------------ backup

    static String backupInProgress(Context context) { return prefs(context).getString("backupId", ""); }
    static int backupPartsDone(Context context) { return prefs(context).getInt("backupParts", 0); }
    static String backupUploaded(Context context) { return prefs(context).getString("backupUploaded", ""); }

    static void backupProgress(Context context, String backupId, int partsDone) {
        prefs(context).edit().putString("backupId", backupId).putInt("backupParts", partsDone).apply();
    }

    static void backupFinished(Context context, String backupId) {
        prefs(context).edit().putString("backupUploaded", backupId).putString("backupId", "").putInt("backupParts", 0)
                .putLong("backupAt", System.currentTimeMillis()).apply();
    }

    /** الملفات التزايدية المرفوعة («<n>-<ثواني>») للنسخة الكاملة backupId؛ نسخة كاملة جديدة تبدأ القائمة من الصفر. */
    static synchronized boolean incrementUploaded(Context context, String backupId, String key) {
        SharedPreferences prefs = prefs(context);
        return backupId.equals(prefs.getString("incBase", "")) && array(prefs, "incDone").toString().contains("\"" + key + "\"");
    }

    static synchronized void incrementFinished(Context context, String backupId, String key) {
        SharedPreferences prefs = prefs(context);
        JSONArray done = backupId.equals(prefs.getString("incBase", "")) ? array(prefs, "incDone") : new JSONArray();
        done.put(key);
        prefs.edit().putString("incBase", backupId).putString("incDone", done.toString())
                .putLong("incAt", System.currentTimeMillis()).apply();
    }

    static int incrementsUploaded(Context context) {
        SharedPreferences prefs = prefs(context);
        return array(prefs, "incDone").length();
    }

    // ------------------------------------------------------------ status

    static void ok(Context context, String what) {
        prefs(context).edit().putLong(what + "At", System.currentTimeMillis()).remove(what + "Error").apply();
    }

    static void error(Context context, String what, Exception error) {
        String message = error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
        prefs(context).edit().putString(what + "Error", time(System.currentTimeMillis()) + " — " + message).apply();
    }

    static long number(Context context, String key) { return prefs(context).getLong(key, 0); }
    static String text(Context context, String key) { return prefs(context).getString(key, ""); }

    static JSONObject stats(Context context) {
        SharedPreferences prefs = prefs(context);
        JSONObject stats = new JSONObject();
        try {
            stats.put("captured", prefs.getLong("captured", 0)).put("sent", prefs.getLong("sent", 0))
                    .put("queued", queued(context)).put("voicesSent", prefs.getLong("voicesSent", 0))
                    .put("lastCapturedAt", time(prefs.getLong("lastCapturedAt", 0)))
                    .put("backupUploaded", prefs.getString("backupUploaded", ""))
                    .put("version", BuildConfig.VERSION_NAME);
            String syncError = prefs.getString("syncError", "");
            if (!syncError.isEmpty()) stats.put("syncError", syncError.length() > 190 ? syncError.substring(0, 190) : syncError);
            String voiceError = prefs.getString("voiceError", "");
            if (!voiceError.isEmpty()) stats.put("voiceError", voiceError.length() > 190 ? voiceError.substring(0, 190) : voiceError);
            java.io.File root = WaFiles.root();
            stats.put("filesAccess", WaFiles.canRead()).put("waFolder", root == null ? "" : root.getPath())
                    .put("voiceFilesSeen", WaFiles.canRead() ? WaFiles.voiceNotes(VOICE_START_MS).size() : -1)
                    .put("backupFile", WaFiles.canRead() && WaFiles.backup() != null ? Store.time(WaFiles.backup().lastModified()) : "");
            if (WaFiles.canRead()) {
                List<java.io.File> increments = WaFiles.increments();
                stats.put("incrementFiles", increments.size()).put("incrementsUploaded", incrementsUploaded(context));
                if (!increments.isEmpty()) stats.put("lastIncrementFile", Store.time(increments.get(increments.size() - 1).lastModified()));
            }
            String backupError = prefs.getString("backupError", "");
            if (!backupError.isEmpty()) stats.put("backupError", backupError.length() > 190 ? backupError.substring(0, 190) : backupError);
        } catch (Exception ignored) { /* */ }
        return stats;
    }

    static String time(long ms) {
        if (ms <= 0) return "—";
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.ROOT);
        format.setTimeZone(TimeZone.getTimeZone("Asia/Riyadh"));
        return format.format(new Date(ms));
    }

    static String iso(long ms) {
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        return format.format(new Date(ms));
    }

    // ------------------------------------------------------------ helpers

    private static JSONArray array(SharedPreferences prefs, String key) {
        try { return new JSONArray(prefs.getString(key, "[]")); } catch (Exception error) { return new JSONArray(); }
    }

    private static LinkedHashSet<String> set(SharedPreferences prefs, String key) {
        LinkedHashSet<String> out = new LinkedHashSet<>();
        JSONArray array = array(prefs, key);
        for (int i = 0; i < array.length(); i++) out.add(array.optString(i));
        return out;
    }

    private static void trim(LinkedHashSet<String> set, int max) {
        while (set.size() > max) {
            String first = set.iterator().next();
            set.remove(first);
        }
    }
}

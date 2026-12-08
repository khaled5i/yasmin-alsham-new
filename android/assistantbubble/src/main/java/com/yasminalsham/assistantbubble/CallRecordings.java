package com.yasminalsham.assistantbubble;

import android.Manifest;
import android.content.ContentUris;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.CallLog;
import android.provider.ContactsContract;
import android.provider.MediaStore;

import java.io.InputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * تسجيلات مسجّل مكالمات سامسونج ⇒ المساعد.
 *
 * scan(): تسجيلات جديدة في Recordings/Call ⇒ مهام في الطابور (حالة decide) مع رقمها واتجاهها من سجل المكالمات.
 * process(): decide ⇒ زبونة بالنظام: upload تلقائيًا · رقم محفوظ بجهاتي: يُترك · غير ذلك: إشعار «أرسلها؟» (ask).
 *            upload ⇒ رابط رفع موقّع ⇒ PUT ⇒ complete ⇒ محادثة جديدة تُتابَع (poll) حتى يرد المساعد.
 * كل شيء في الطابور يُعاد عند فشل الشبكة؛ لا شيء يُرسل قبل تفعيل «إرسال المكالمات» ولا التسجيلات الأقدم منه.
 */
final class CallRecordings {
    static final String JOBS = "call_jobs";
    static final String POLLS = "call_polls";
    private static final int MIN_SECONDS = 8;
    private static final long MATCH_WINDOW_MS = 5 * 60_000;
    private static final long JOB_MAX_AGE_MS = 3L * 24 * 60 * 60_000;
    private static final long POLL_MAX_AGE_MS = 2L * 24 * 60 * 60_000;

    interface Notifier {
        void askToSend(JSONObject job);
        void listening(JSONObject job);
        /** actions: اقتراحات المساعد في الرد (id, kind, summary, status, link) لأزرار التنفيذ من الإشعار. */
        void replied(String conversationId, String title, String text, JSONArray actions);
        void failed(String conversationId, String title, String text);
        void cancelAsk(JSONObject job);
    }

    private CallRecordings() {}

    static boolean has(Context context, String permission) {
        return context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    static String audioPermission() {
        return Build.VERSION.SDK_INT >= 33 ? Manifest.permission.READ_MEDIA_AUDIO : Manifest.permission.READ_EXTERNAL_STORAGE;
    }

    // ------------------------------------------------------------------ scan

    static synchronized void scan(Context context) throws Exception {
        Prefs prefs = new Prefs(context);
        long nowSec = System.currentTimeMillis() / 1000;
        if (!prefs.sendCalls() || prefs.lastRecordingSeen() == 0) { prefs.setLastRecordingSeen(nowSec); return; }
        if (!has(context, audioPermission())) return;

        long since = prefs.lastRecordingSeen();
        String[] projection = Build.VERSION.SDK_INT >= 29
                ? new String[] {MediaStore.Audio.Media._ID, MediaStore.Audio.Media.DISPLAY_NAME, MediaStore.Audio.Media.SIZE,
                        MediaStore.Audio.Media.DATE_ADDED, MediaStore.Audio.Media.MIME_TYPE, MediaStore.Audio.Media.RELATIVE_PATH}
                : new String[] {MediaStore.Audio.Media._ID, MediaStore.Audio.Media.DISPLAY_NAME, MediaStore.Audio.Media.SIZE,
                        MediaStore.Audio.Media.DATE_ADDED, MediaStore.Audio.Media.MIME_TYPE, MediaStore.Audio.Media.DATA};
        String where = Build.VERSION.SDK_INT >= 29
                ? MediaStore.Audio.Media.DATE_ADDED + " > ? AND (" + MediaStore.Audio.Media.RELATIVE_PATH + " LIKE ? OR "
                        + MediaStore.Audio.Media.RELATIVE_PATH + " LIKE ?)"
                : MediaStore.Audio.Media.DATE_ADDED + " > ? AND (" + MediaStore.Audio.Media.DATA + " LIKE ? OR "
                        + MediaStore.Audio.Media.DATA + " LIKE ?)";
        String[] args = Build.VERSION.SDK_INT >= 29
                ? new String[] {String.valueOf(since), "Recordings/Call%", "Call/%"}
                : new String[] {String.valueOf(since), "%/Recordings/Call/%", "%/Call/%"};

        JSONArray jobs = new JSONArray(prefs.json(JOBS));
        long newest = since;
        try (Cursor cursor = context.getContentResolver().query(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, projection, where, args,
                MediaStore.Audio.Media.DATE_ADDED + " ASC")) {
            if (cursor == null) return;
            while (cursor.moveToNext()) {
                long id = cursor.getLong(0);
                String name = cursor.getString(1);
                long size = cursor.getLong(2);
                long added = cursor.getLong(3);
                String mime = cursor.getString(4);
                newest = Math.max(newest, added);
                if (size <= 0) continue;
                JSONObject call = matchCall(context, added * 1000L, name);
                if (call == null) continue;
                if (call.optInt("durationSec") < MIN_SECONDS) continue;
                String ext = extension(name);
                JSONObject job = new JSONObject()
                        .put("mediaId", id).put("name", name).put("size", size)
                        .put("mime", mime == null || mime.isEmpty() ? "audio/mp4" : mime).put("ext", ext)
                        .put("phone", call.optString("phone")).put("direction", call.optString("direction"))
                        .put("startedAt", call.optString("startedAt")).put("durationSec", call.optInt("durationSec"))
                        .put("state", "decide").put("createdAt", System.currentTimeMillis()).put("attempts", 0);
                jobs.put(job);
            }
        }
        prefs.setJson(JOBS, jobs.toString());
        prefs.setLastRecordingSeen(newest);
    }

    private static String extension(String name) {
        int dot = name == null ? -1 : name.lastIndexOf('.');
        return dot < 0 ? "m4a" : name.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    /** المكالمة التي انتهت عند حفظ التسجيل (سجل المكالمات)؛ وإلا الرقم من اسم الملف. */
    private static JSONObject matchCall(Context context, long savedAtMs, String fileName) throws Exception {
        if (has(context, Manifest.permission.READ_CALL_LOG)) {
            String[] projection = {CallLog.Calls.NUMBER, CallLog.Calls.TYPE, CallLog.Calls.DATE, CallLog.Calls.DURATION};
            try (Cursor cursor = context.getContentResolver().query(CallLog.Calls.CONTENT_URI, projection,
                    CallLog.Calls.DATE + " > ?", new String[] {String.valueOf(savedAtMs - 4 * 60 * 60_000L)},
                    CallLog.Calls.DATE + " DESC")) {
                JSONObject best = null;
                long bestGap = Long.MAX_VALUE;
                while (cursor != null && cursor.moveToNext()) {
                    long date = cursor.getLong(2);
                    long duration = cursor.getLong(3);
                    if (duration <= 0) continue;
                    long gap = Math.abs(date + duration * 1000L - savedAtMs);
                    if (gap < bestGap && gap <= MATCH_WINDOW_MS) {
                        bestGap = gap;
                        int type = cursor.getInt(1);
                        best = new JSONObject()
                                .put("phone", cursor.getString(0) == null ? "" : cursor.getString(0))
                                .put("direction", type == CallLog.Calls.OUTGOING_TYPE ? "out" : "in")
                                .put("startedAt", iso(date))
                                .put("durationSec", duration);
                    }
                }
                if (best != null) return best;
            }
        }
        Matcher digits = Pattern.compile("(\\+?\\d[\\d ]{6,16}\\d)").matcher(fileName == null ? "" : fileName);
        if (!digits.find()) return null;
        // بلا سجل المكالمات لا نعرف المدة الحقيقية: نقدّرها بدقيقة (يكفي لتجاوز حد الطول).
        return new JSONObject().put("phone", digits.group(1).replace(" ", "")).put("direction", "in")
                .put("startedAt", iso(savedAtMs - 60_000)).put("durationSec", 60);
    }

    static String iso(long ms) {
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.ROOT);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        return format.format(new Date(ms));
    }

    static boolean inContacts(Context context, String phone) {
        if (phone == null || phone.isEmpty() || !has(context, Manifest.permission.READ_CONTACTS)) return false;
        Uri uri = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(phone));
        try (Cursor cursor = context.getContentResolver().query(uri, new String[] {ContactsContract.PhoneLookup._ID}, null, null, null)) {
            return cursor != null && cursor.moveToFirst();
        } catch (Exception error) {
            return false;
        }
    }

    /** اسم الرقم بجهات اتصال الجوال، أو "" */
    static String contactName(Context context, String phone) {
        if (phone == null || phone.isEmpty() || !has(context, Manifest.permission.READ_CONTACTS)) return "";
        Uri uri = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(phone));
        try (Cursor cursor = context.getContentResolver().query(uri, new String[] {ContactsContract.PhoneLookup.DISPLAY_NAME}, null, null, null)) {
            return cursor != null && cursor.moveToFirst() && cursor.getString(0) != null ? cursor.getString(0) : "";
        } catch (Exception error) {
            return "";
        }
    }

    // ------------------------------------------------------------------ process

    static synchronized void process(Context context, Notifier notifier) throws Exception {
        Prefs prefs = new Prefs(context);
        JSONArray jobs = new JSONArray(prefs.json(JOBS));
        JSONArray keep = new JSONArray();
        long now = System.currentTimeMillis();
        for (int i = 0; i < jobs.length(); i++) {
            JSONObject job = jobs.getJSONObject(i);
            String state = job.optString("state");
            if (now - job.optLong("createdAt", now) > JOB_MAX_AGE_MS || job.optInt("attempts") > 40) {
                if ("ask".equals(state)) notifier.cancelAsk(job);
                continue;
            }
            try {
                if ("decide".equals(state)) {
                    if (prefs.isMuted(job.optString("phone"))) continue; // «لا تقترح بطاقة لهذا الرقم»: الفقاعة تتجاهله كليًا
                    JSONObject caller = Api.caller(context, job.optString("phone"));
                    String name = caller.optString("name", "");
                    if (!name.isEmpty() && !"null".equals(name)) job.put("customerName", name);
                    if (Api.isCustomer(caller)) {
                        job.put("state", "upload");
                        state = "upload";
                    } else if (!inContacts(context, job.optString("phone")) && prefs.askUnknown()) {
                        job.put("state", "ask");
                        notifier.askToSend(job);
                        keep.put(job);
                        continue;
                    } else {
                        continue; // رقم محفوظ بجهاتي أو السؤال مطفأ: لا شيء يُرسل.
                    }
                }
                if ("upload".equals(state)) {
                    String conversationId = upload(context, job);
                    JSONArray polls = new JSONArray(prefs.json(POLLS));
                    polls.put(new JSONObject().put("conversationId", conversationId).put("title", title(job)).put("since", now));
                    prefs.setJson(POLLS, polls.toString());
                    notifier.listening(job);
                    continue;
                }
                keep.put(job); // ask: ينتظر قرار المدير من الإشعار
            } catch (Exception error) {
                job.put("attempts", job.optInt("attempts") + 1).put("lastError", String.valueOf(error.getMessage()));
                keep.put(job);
                if (error instanceof Auth.NotLinkedException) {
                    // بلا ربط لا فائدة من البقية الآن: تبقى كما هي للدورة التالية.
                    for (int rest = i + 1; rest < jobs.length(); rest++) keep.put(jobs.getJSONObject(rest));
                    break;
                }
            }
        }
        prefs.setJson(JOBS, keep.toString());
    }

    /** قرار المدير من إشعار «أرسلها للمساعد؟». */
    static synchronized void decide(Context context, long mediaId, boolean send) throws Exception {
        Prefs prefs = new Prefs(context);
        JSONArray jobs = new JSONArray(prefs.json(JOBS));
        JSONArray keep = new JSONArray();
        for (int i = 0; i < jobs.length(); i++) {
            JSONObject job = jobs.getJSONObject(i);
            if (job.optLong("mediaId") == mediaId && "ask".equals(job.optString("state"))) {
                if (!send) continue;
                job.put("state", "upload").put("attempts", 0);
            }
            keep.put(job);
        }
        prefs.setJson(JOBS, keep.toString());
    }

    static String title(JSONObject job) {
        String name = job.optString("customerName", "");
        return "مكالمة " + (name.isEmpty() ? displayPhone(job.optString("phone")) : name);
    }

    static String displayPhone(String phone) {
        String digits = phone == null ? "" : phone.replaceAll("\\D", "");
        Matcher saudi = Pattern.compile("(?:^|966|0)(5\\d{8})$").matcher(digits);
        return saudi.find() ? "0" + saudi.group(1) : (phone == null ? "" : phone);
    }

    private static String upload(Context context, JSONObject job) throws Exception {
        JSONObject meta = new JSONObject()
                .put("phone", job.optString("phone")).put("direction", job.optString("direction"))
                .put("startedAt", job.optString("startedAt")).put("durationSec", job.optInt("durationSec"));
        String path = job.optString("path", "");
        if (path.isEmpty() || !job.optBoolean("uploaded")) {
            JSONObject target = Api.post(context, "/api/assistant/calls/", new JSONObject(meta.toString())
                    .put("step", "upload").put("size", job.optLong("size")).put("ext", job.optString("ext")));
            path = target.getString("path");
            Uri uri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, job.optLong("mediaId"));
            try (InputStream input = context.getContentResolver().openInputStream(uri)) {
                if (input == null) throw new IllegalStateException("recording missing");
                Http.putStream(target.getString("uploadUrl"), input, job.optLong("size"), job.optString("mime", "audio/mp4"));
            }
            job.put("path", path).put("uploaded", true);
        }
        JSONObject done = Api.post(context, "/api/assistant/calls/", new JSONObject(meta.toString()).put("step", "complete").put("path", path));
        return done.getString("conversationId");
    }

    // ------------------------------------------------------------------ poll

    /** هل بقي ما ننتظره؟ (لتسريع المتابعة) */
    /** محادثة جديدة (أمر صوتي من الفقاعة) ننتظر ردها ونرسله إشعارًا. */
    static synchronized void follow(Context context, String conversationId, String title) throws Exception {
        Prefs prefs = new Prefs(context);
        JSONArray polls = new JSONArray(prefs.json(POLLS));
        polls.put(new JSONObject().put("conversationId", conversationId).put("title", title).put("since", System.currentTimeMillis()));
        prefs.setJson(POLLS, polls.toString());
    }

    static boolean polling(Context context) {
        try { return new JSONArray(new Prefs(context).json(POLLS)).length() > 0; } catch (Exception error) { return false; }
    }

    static synchronized void poll(Context context, Notifier notifier) throws Exception {
        Prefs prefs = new Prefs(context);
        JSONArray polls = new JSONArray(prefs.json(POLLS));
        JSONArray keep = new JSONArray();
        long now = System.currentTimeMillis();
        for (int i = 0; i < polls.length(); i++) {
            JSONObject poll = polls.getJSONObject(i);
            String conversationId = poll.optString("conversationId");
            if (now - poll.optLong("since", now) > POLL_MAX_AGE_MS) continue;
            try {
                JSONArray messages = Api.get(context, "/api/assistant/chat/?conversation=" + Uri.encode(conversationId)).optJSONArray("messages");
                String reply = null;
                JSONArray actions = null;
                String failure = null;
                for (int m = 0; messages != null && m < messages.length(); m++) {
                    JSONObject message = messages.getJSONObject(m);
                    if ("assistant".equals(message.optString("role"))) { reply = message.optString("content"); actions = message.optJSONArray("actions"); }
                    else if ("failed".equals(message.optString("status"))) failure = message.optString("error", "تعذر الرد.");
                }
                if (reply != null) { notifier.replied(conversationId, poll.optString("title"), reply, actions == null ? new JSONArray() : actions); continue; }
                if (failure != null) { notifier.failed(conversationId, poll.optString("title"), failure); continue; }
            } catch (Exception error) {
                // شبكة: نعيد المحاولة في الدورة التالية
            }
            keep.put(poll);
        }
        prefs.setJson(POLLS, keep.toString());
    }
}

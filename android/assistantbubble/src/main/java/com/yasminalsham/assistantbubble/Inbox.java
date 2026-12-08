package com.yasminalsham.assistantbubble;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * سجل الإشعارات داخل التطبيق (تبويب «الإشعارات» في الشاشة الرئيسية): كل إشعار يطلع من الفقاعة يُحفظ هنا
 * بعنوانه ونصه ووجهته (محادثة، طلب، رقم)، حتى لو انمسح من شريط الإشعارات. آخر MAX فقط، على الجوال وحده.
 *
 * key: نفس الإشعار المتكرر (تنبيه واتساب يتجدد كل 5 دقائق) يُحدَّث مكانه بدل ما يتكرر بالقائمة.
 * فتح أي عنصر أو الضغط على الإشعار نفسه ⇒ النافذة الصغيرة ومعها نص الإشعار (MiniPanelActivity.EXTRA_NOTICE_*).
 */
final class Inbox {
    private Inbox() {}

    private static final String FILE = "assistant_inbox";
    private static final String KEY = "items";
    private static final int MAX = 80;

    static final String KIND_REPLY = "reply";
    static final String KIND_FAILED = "failed";
    static final String KIND_BRIEF = "brief";
    static final String KIND_DIGEST = "digest";
    static final String KIND_MISSED = "missed";
    static final String KIND_ALERT = "alert";
    static final String KIND_REMINDER = "reminder";
    static final String KIND_CALL = "call";

    private static SharedPreferences store(Context context) {
        return context.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    /** fresh=false: تحديث نص عنصر موجود بنفس key بلا ما يصير «جديد» ولا يطلع لفوق. */
    static synchronized void add(Context context, String key, String kind, String title, String body,
                                 String conversationId, String orderId, String phone, boolean fresh) {
        try {
            JSONArray items = list(context);
            JSONArray keep = new JSONArray();
            JSONObject existing = null;
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item == null) continue;
                if (key.equals(item.optString("key"))) { existing = item; continue; }
                keep.put(item);
            }
            JSONObject item = existing != null && !fresh ? existing : new JSONObject().put("at", System.currentTimeMillis()).put("read", false);
            item.put("key", key).put("kind", kind).put("title", clean(title)).put("body", clean(body))
                    .put("conversationId", clean(conversationId)).put("orderId", clean(orderId)).put("phone", clean(phone));
            JSONArray result = new JSONArray();
            if (existing != null && !fresh) {
                // نفس المكان بالقائمة
                for (int i = 0; i < items.length(); i++) {
                    JSONObject row = items.optJSONObject(i);
                    if (row != null) result.put(key.equals(row.optString("key")) ? item : row);
                }
            } else {
                result.put(item);
                for (int i = 0; i < keep.length() && result.length() < MAX; i++) result.put(keep.get(i));
            }
            store(context).edit().putString(KEY, result.toString()).apply();
        } catch (Exception ignored) { /* السجل إضافي: لا يوقف الإشعار */ }
    }

    static synchronized JSONArray list(Context context) {
        try { return new JSONArray(store(context).getString(KEY, "[]")); } catch (Exception error) { return new JSONArray(); }
    }

    static synchronized int unread(Context context) {
        JSONArray items = list(context);
        int count = 0;
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && !item.optBoolean("read")) count++;
        }
        return count;
    }

    static synchronized void markRead(Context context, String key) {
        try {
            JSONArray items = list(context);
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item != null && (key == null || key.equals(item.optString("key")))) item.put("read", true);
            }
            store(context).edit().putString(KEY, items.toString()).apply();
        } catch (Exception ignored) { /* */ }
    }

    static synchronized void clear(Context context) {
        store(context).edit().remove(KEY).apply();
    }

    /** الضغط على الإشعار أو على عنصر بالسجل: النافذة الصغيرة ومعها الإشعار نفسه (ومحادثته إن وُجدت). */
    static Intent openIntent(Context context, String key, String kind, String title, String body,
                             String conversationId, String orderId, String phone) {
        return new Intent(context, MiniPanelActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(MiniPanelActivity.EXTRA_CONVERSATION, empty(conversationId) ? null : conversationId)
                .putExtra(MiniPanelActivity.EXTRA_NOTICE_KEY, key)
                .putExtra(MiniPanelActivity.EXTRA_NOTICE_KIND, kind)
                .putExtra(MiniPanelActivity.EXTRA_NOTICE_TITLE, clean(title))
                .putExtra(MiniPanelActivity.EXTRA_NOTICE_BODY, clean(body))
                .putExtra(MiniPanelActivity.EXTRA_NOTICE_ORDER, empty(orderId) ? null : orderId)
                .putExtra(MiniPanelActivity.EXTRA_NOTICE_PHONE, empty(phone) ? null : phone);
    }

    static Intent openIntent(Context context, JSONObject item) {
        return openIntent(context, item.optString("key"), item.optString("kind"), item.optString("title"), item.optString("body"),
                item.optString("conversationId"), item.optString("orderId"), item.optString("phone"));
    }

    static boolean empty(String value) { return value == null || value.isEmpty() || "null".equals(value); }

    static String clean(String value) { return empty(value) ? "" : value; }
}

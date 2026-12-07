package com.yasminalsham.assistantbubble;

import android.content.Context;
import android.net.Uri;

import java.io.File;
import java.util.HashMap;
import java.util.Map;

import org.json.JSONArray;
import org.json.JSONObject;

/** مسارات المساعد في الموقع بجلسة التطبيق. */
final class Api {
    private Api() {}

    private static Map<String, String> auth(Context context) throws Exception {
        Map<String, String> headers = new HashMap<>();
        headers.put("Authorization", "Bearer " + Auth.accessToken(context));
        return headers;
    }

    static JSONObject get(Context context, String path) throws Exception {
        return Http.json("GET", Prefs.site() + path, auth(context), null);
    }

    static JSONObject post(Context context, String path, JSONObject body) throws Exception {
        return Http.json("POST", Prefs.site() + path, auth(context), body);
    }

    /** الزبونة صاحبة الرقم: { phone, name, orders[], alterations[] }. */
    static JSONObject caller(Context context, String phone) throws Exception {
        return get(context, "/api/assistant/caller/?phone=" + Uri.encode(phone)).getJSONObject("caller");
    }

    /** شارة الفقاعة: { proposals, proofsToday, digest: { conversationId, createdAt, preview } | null } */
    static JSONObject badge(Context context) throws Exception {
        return get(context, "/api/assistant/badge/");
    }

    /** «المهم هلق» (نفس بداية المساعد الفارغة): [{ text, tone, ask }] */
    static JSONArray briefing(Context context) throws Exception {
        JSONArray items = get(context, "/api/assistant/briefing/").optJSONArray("items");
        return items == null ? new JSONArray() : items;
    }

    /** تنفيذ اقتراح المساعد (نفس زر «تنفيذ» في المحادثة): { id, status, result } */
    static JSONObject execute(Context context, String actionId) throws Exception {
        return decide(context, actionId, "execute");
    }

    /** decision: execute | reject */
    static JSONObject decide(Context context, String actionId, String decision) throws Exception {
        return post(context, "/api/assistant/actions/" + Uri.encode(actionId) + "/", new JSONObject().put("decision", decision))
                .getJSONObject("action");
    }

    /** سؤال للمساعد (بلا conversationId: محادثة جديدة) ⇒ { conversationId, messages, assistantOnline }. 409 = ما زال يرد. */
    static JSONObject ask(Context context, String text, String conversationId) throws Exception {
        JSONObject body = new JSONObject().put("text", text);
        if (conversationId != null && !conversationId.isEmpty()) body.put("conversationId", conversationId);
        return post(context, "/api/assistant/chat/", body);
    }

    /** محادثة (بلا conversationId: آخر محادثة) ⇒ { conversationId, messages, assistantOnline } */
    static JSONObject chat(Context context, String conversationId) throws Exception {
        return get(context, "/api/assistant/chat/" + (conversationId == null || conversationId.isEmpty() ? "" : "?conversation=" + Uri.encode(conversationId)));
    }

    /** «إيقاف» الرد الجاري. */
    static JSONObject stop(Context context, String conversationId) throws Exception {
        return Http.json("DELETE", Prefs.site() + "/api/assistant/chat/?conversation=" + Uri.encode(conversationId), auth(context), null);
    }

    /** رسالة مفهومة للمدير من أي خطأ شبكة/خادم. */
    static String friendly(Exception error) {
        if (error instanceof Auth.NotLinkedException) return "الجوال مو مربوط بحسابك. افتح المحادثة الكاملة وسجّل دخولك مرة.";
        if (error instanceof Http.HttpError) {
            int status = ((Http.HttpError) error).status;
            if (status == 409) return "المساعد لسا عم يرد على سؤال قبله. استنى شوي.";
            if (status == 401) return "الجوال مو مربوط بحسابك. افتح المحادثة الكاملة وسجّل دخولك مرة.";
            String message = error.getMessage();
            return message == null || message.isEmpty() ? "صار خطأ. جرّب كمان شوي." : message;
        }
        return "ما في نت هلق. جرّب كمان شوي.";
    }

    /** تسجيل صوت ⇒ نص (Soniox عبر الموقع). */
    static String transcribe(Context context, File audio) throws Exception {
        Map<String, String> fields = new HashMap<>();
        fields.put("purpose", "assistant");
        JSONObject result = Http.multipart(Prefs.site() + "/api/soniox-async-transcribe/", auth(context), fields,
                "audio", audio, "recording.m4a", "audio/mp4");
        return result.optString("text", "").replaceAll("(?i)<end>", " ").replaceAll("\\s+", " ").trim();
    }

    static boolean isCustomer(JSONObject caller) {
        return caller != null && (caller.optJSONArray("orders") != null && caller.optJSONArray("orders").length() > 0
                || caller.optJSONArray("alterations") != null && caller.optJSONArray("alterations").length() > 0);
    }
}

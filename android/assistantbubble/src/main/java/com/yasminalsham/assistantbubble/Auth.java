package com.yasminalsham.assistantbubble;

import android.content.Context;

import java.util.HashMap;
import java.util.Map;

import org.json.JSONObject;

/**
 * جلسة التطبيق المستقلة على Supabase (منفصلة عن جلسة صفحة المساعد داخل الـ WebView، فلا يتعارض تجديدهما).
 * الربط: صفحة المساعد تطلب /api/assistant/device-link/ ⇒ رمز لمرة واحدة ⇒ link() يبدّله بجلسة هنا.
 * رمز التجديد مشفّر بمفتاح Android Keystore؛ رمز الدخول يُجدَّد قبل انتهائه بدقيقة.
 */
final class Auth {
    static final class NotLinkedException extends Exception {
        NotLinkedException() { super("الجوال غير مربوط بحسابك بعد. افتح المساعد مرة من التطبيق."); }
    }

    private static String accessToken = "";
    private static long expiresAtMs = 0;

    private Auth() {}

    private static Map<String, String> headers() {
        Map<String, String> headers = new HashMap<>();
        headers.put("apikey", BuildConfig.SUPABASE_ANON_KEY);
        return headers;
    }

    static synchronized boolean isLinked(Context context) {
        try { return !new SecretStore(context).load("refresh_token").isEmpty(); } catch (Exception error) { return false; }
    }

    static synchronized void link(Context context, String email, String tokenHash) throws Exception {
        JSONObject session = null;
        Exception last = null;
        for (String type : new String[] {"email", "magiclink"}) {
            try {
                JSONObject body = new JSONObject().put("type", type).put("token_hash", tokenHash);
                session = Http.json("POST", BuildConfig.SUPABASE_URL + "/auth/v1/verify", headers(), body);
                break;
            } catch (Exception error) {
                last = error;
            }
        }
        if (session == null) throw last != null ? last : new IllegalStateException("verify failed");
        save(context, session);
        new SecretStore(context).save("email", email == null ? "" : email);
    }

    static synchronized void unlink(Context context) {
        accessToken = "";
        expiresAtMs = 0;
        new SecretStore(context).clearAll();
    }

    static synchronized String accessToken(Context context) throws Exception {
        if (!accessToken.isEmpty() && System.currentTimeMillis() < expiresAtMs - 60_000) return accessToken;
        SecretStore store = new SecretStore(context);
        String refresh = store.load("refresh_token");
        if (refresh.isEmpty()) throw new NotLinkedException();
        try {
            JSONObject session = Http.json("POST", BuildConfig.SUPABASE_URL + "/auth/v1/token?grant_type=refresh_token",
                    headers(), new JSONObject().put("refresh_token", refresh));
            save(context, session);
            return accessToken;
        } catch (Http.HttpError error) {
            // رمز تجديد ملغى (تسجيل خروج من كل الأجهزة أو حساب موقوف): يلزم ربط جديد.
            if (error.status == 400 || error.status == 401) {
                unlink(context);
                throw new NotLinkedException();
            }
            throw error;
        }
    }

    private static void save(Context context, JSONObject session) throws Exception {
        String access = session.optString("access_token", "");
        String refresh = session.optString("refresh_token", "");
        if (access.isEmpty() || refresh.isEmpty()) throw new IllegalStateException("no session");
        new SecretStore(context).save("refresh_token", refresh);
        accessToken = access;
        expiresAtMs = System.currentTimeMillis() + session.optLong("expires_in", 3600) * 1000L;
    }
}

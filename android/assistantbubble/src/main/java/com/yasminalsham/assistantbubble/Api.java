package com.yasminalsham.assistantbubble;

import android.content.Context;
import android.net.Uri;

import java.util.HashMap;
import java.util.Map;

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

    static boolean isCustomer(JSONObject caller) {
        return caller != null && (caller.optJSONArray("orders") != null && caller.optJSONArray("orders").length() > 0
                || caller.optJSONArray("alterations") != null && caller.optJSONArray("alterations").length() > 0);
    }
}

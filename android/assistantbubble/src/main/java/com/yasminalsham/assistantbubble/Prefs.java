package com.yasminalsham.assistantbubble;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

/** إعدادات التطبيق (غير سرية). الجلسة نفسها في SecretStore. */
final class Prefs {
    static final String PANEL_PATH = "/dashboard/assistant/";

    private final SharedPreferences prefs;

    Prefs(Context context) {
        prefs = context.getApplicationContext().getSharedPreferences("assistant_bubble", Context.MODE_PRIVATE);
    }

    /** الخدمة (الفقاعة + بطاقة المتصل + التسجيلات) مفعّلة من شاشة الإعداد. */
    boolean serviceEnabled() { return prefs.getBoolean("service_enabled", false); }
    void setServiceEnabled(boolean value) { prefs.edit().putBoolean("service_enabled", value).apply(); }

    boolean bubbleVisible() { return prefs.getBoolean("bubble_visible", true); }
    void setBubbleVisible(boolean value) { prefs.edit().putBoolean("bubble_visible", value).apply(); }

    /** بطاقة «مين عم يتصل؟» عند الرنين. */
    boolean callerCard() { return prefs.getBoolean("caller_card", true); }
    void setCallerCard(boolean value) { prefs.edit().putBoolean("caller_card", value).apply(); }

    /** إرسال تسجيلات مكالمات الزبونات للمساعد تلقائيًا. */
    boolean sendCalls() { return prefs.getBoolean("send_calls", true); }
    void setSendCalls(boolean value) { prefs.edit().putBoolean("send_calls", value).apply(); }

    /** أرقام مو بالنظام ومو محفوظة بجهاتي: إشعار «أرسلها للمساعد؟». */
    boolean askUnknown() { return prefs.getBoolean("ask_unknown", true); }
    void setAskUnknown(boolean value) { prefs.edit().putBoolean("ask_unknown", value).apply(); }

    int bubbleX(int fallback) { return prefs.getInt("bubble_x", fallback); }
    int bubbleY(int fallback) { return prefs.getInt("bubble_y", fallback); }
    void setBubblePosition(int x, int y) { prefs.edit().putInt("bubble_x", x).putInt("bubble_y", y).apply(); }

    /** آخر DATE_ADDED (ثوانٍ) لتسجيل مكالمة تم التعامل معه. يبدأ من لحظة تفعيل التسجيلات (لا نرسل القديم). */
    long lastRecordingSeen() { return prefs.getLong("last_recording_seen", 0); }
    void setLastRecordingSeen(long seconds) { prefs.edit().putLong("last_recording_seen", seconds).apply(); }

    String json(String key) { return prefs.getString(key, "[]"); }
    void setJson(String key, String value) { prefs.edit().putString(key, value).apply(); }

    String phoneState() { return prefs.getString("phone_state", "IDLE"); }
    void setPhoneState(String value) { prefs.edit().putString("phone_state", value).apply(); }

    static String site() { return BuildConfig.SITE_URL; }

    /** صفحات الموقع فقط (مع www وبدونها، https فقط): هي وحدها ترى YasminBubble وتأخذ المايك. */
    static boolean isSiteUrl(String url) {
        if (url == null) return false;
        Uri uri = Uri.parse(url);
        String host = uri.getHost();
        if (!"https".equals(uri.getScheme()) || host == null) return false;
        String siteHost = Uri.parse(site()).getHost();
        if (siteHost == null) return false;
        String bare = siteHost.startsWith("www.") ? siteHost.substring(4) : siteHost;
        return host.equals(bare) || host.equals("www." + bare);
    }

    static String panelUrl(String orderId, String conversationId) {
        Uri.Builder builder = Uri.parse(site() + PANEL_PATH).buildUpon();
        if (orderId != null && !orderId.isEmpty()) builder.appendQueryParameter("order", orderId);
        if (conversationId != null && !conversationId.isEmpty()) builder.appendQueryParameter("conversation", conversationId);
        return builder.build().toString();
    }
}

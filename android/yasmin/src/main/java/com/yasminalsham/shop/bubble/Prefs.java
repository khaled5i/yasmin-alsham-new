package com.yasminalsham.shop.bubble;

import com.yasminalsham.shop.BuildConfig;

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

    /** حجم الفقاعة بالـ dp (36–84) وشفافيتها وهي ساكنة (20–100٪). */
    static final int SIZE_MIN = 36, SIZE_MAX = 84, OPACITY_MIN = 20;
    int bubbleSizeDp() { return Math.max(SIZE_MIN, Math.min(SIZE_MAX, prefs.getInt("bubble_size", 54))); }
    void setBubbleSizeDp(int value) { prefs.edit().putInt("bubble_size", value).apply(); }
    int bubbleOpacity() { return Math.max(OPACITY_MIN, Math.min(100, prefs.getInt("bubble_opacity", 55))); }
    void setBubbleOpacity(int value) { prefs.edit().putInt("bubble_opacity", value).apply(); }

    /** مكالمة فائتة من زبونة: إشعار فيه حالة طلبها و«اتصل/واتساب/افتح طلبها». */
    boolean missedCalls() { return prefs.getBoolean("missed_calls", true); }
    void setMissedCalls(boolean value) { prefs.edit().putBoolean("missed_calls", value).apply(); }

    /** أول فتح للقفل بعد 6 الصبح: إشعار «المهم اليوم». */
    boolean morningBrief() { return prefs.getBoolean("morning_brief", true); }
    void setMorningBrief(boolean value) { prefs.edit().putBoolean("morning_brief", value).apply(); }
    String lastBriefDate() { return prefs.getString("last_brief_date", ""); }
    void setLastBriefDate(String value) { prefs.edit().putString("last_brief_date", value).apply(); }

    /** تنبيهات لحالها: واتساب بلا رد من 3 ساعات، وطلب موعده قريب بلا خياط. */
    boolean alerts() { return prefs.getBoolean("alerts", true); }
    void setAlerts(boolean value) { prefs.edit().putBoolean("alerts", value).apply(); }

    /** آخر «تحليل مكالمات الأسبوع» نبّهنا عليه (createdAt). */
    String lastDigestSeen() { return prefs.getString("last_digest_seen", ""); }
    void setLastDigestSeen(String value) { prefs.edit().putString("last_digest_seen", value).apply(); }

    /** الرقم اللي رنّ آخر مرة (لمعرفة المكالمة الفائتة عند الرجوع للخمول). */
    String ringingNumber() { return prefs.getString("ringing_number", ""); }
    void setRingingNumber(String value) { prefs.edit().putString("ringing_number", value).apply(); }

    int bubbleX(int fallback) { return prefs.getInt("bubble_x", fallback); }
    int bubbleY(int fallback) { return prefs.getInt("bubble_y", fallback); }
    void setBubblePosition(int x, int y) { prefs.edit().putInt("bubble_x", x).putInt("bubble_y", y).apply(); }

    /** آخر DATE_ADDED (ثوانٍ) لتسجيل مكالمة تم التعامل معه. يبدأ من لحظة تفعيل التسجيلات (لا نرسل القديم). */
    long lastRecordingSeen() { return prefs.getLong("last_recording_seen", 0); }
    void setLastRecordingSeen(long seconds) { prefs.edit().putLong("last_recording_seen", seconds).apply(); }

    // ------------------------------------------------------------------ أرقام «لا تقترح بطاقة»

    /** مفتاح الرقم: آخر 9 أرقام لجوال سعودي (05… / 9665… / +9665…)، وإلا الأرقام كلها. نفس phoneKey بالموقع. */
    static String phoneKey(String phone) {
        String digits = phone == null ? "" : phone.replaceAll("\\D", "");
        java.util.regex.Matcher saudi = java.util.regex.Pattern.compile("(?:^|966|0)(5\\d{8})$").matcher(digits);
        return saudi.find() ? saudi.group(1) : digits;
    }

    /** [{ key, label, at }]: أرقام ضغطت عليها «لا تقترح بطاقة لهذا الرقم» (لا بطاقة، لا إشعار فائتة، لا تسجيلات). */
    org.json.JSONArray mutedNumbers() {
        try { return new org.json.JSONArray(prefs.getString("muted_numbers", "[]")); } catch (Exception error) { return new org.json.JSONArray(); }
    }

    boolean isMuted(String phone) {
        String key = phoneKey(phone);
        if (key.isEmpty()) return false;
        org.json.JSONArray muted = mutedNumbers();
        for (int i = 0; i < muted.length(); i++) {
            org.json.JSONObject item = muted.optJSONObject(i);
            if (item != null && key.equals(item.optString("key"))) return true;
        }
        return false;
    }

    synchronized void mute(String phone, String label) {
        String key = phoneKey(phone);
        if (key.isEmpty() || isMuted(phone)) return;
        try {
            org.json.JSONArray muted = mutedNumbers();
            muted.put(new org.json.JSONObject().put("key", key).put("label", label == null ? "" : label)
                    .put("phone", phone).put("at", System.currentTimeMillis()));
            prefs.edit().putString("muted_numbers", muted.toString()).apply();
        } catch (Exception ignored) { /* */ }
    }

    synchronized void unmute(String key) {
        org.json.JSONArray muted = mutedNumbers();
        org.json.JSONArray keep = new org.json.JSONArray();
        for (int i = 0; i < muted.length(); i++) {
            org.json.JSONObject item = muted.optJSONObject(i);
            if (item != null && !key.equals(item.optString("key"))) keep.put(item);
        }
        prefs.edit().putString("muted_numbers", keep.toString()).apply();
    }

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

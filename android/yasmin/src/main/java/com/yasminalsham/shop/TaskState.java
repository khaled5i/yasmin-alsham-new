package com.yasminalsham.shop;

import org.json.JSONException;
import org.json.JSONObject;

/** حالة مهمة للعرض بالتطبيق وللإرسال لصفحة «أجهزة المحل». */
public final class TaskState {
    /** المهمة مضبوطة (مربوطة/مسجّلة دخول/فيها الإعدادات). */
    public final boolean configured;
    /** شغالة فعلًا هلأ. */
    public final boolean running;
    /** كل شي تمام (لون أخضر). */
    public final boolean ok;
    /** سطر قصير بالعربي. */
    public final String line;

    public TaskState(boolean configured, boolean running, boolean ok, String line) {
        this.configured = configured;
        this.running = running;
        this.ok = ok;
        this.line = line == null ? "" : line;
    }

    public JSONObject toJson(boolean on) {
        JSONObject json = new JSONObject();
        try {
            json.put("on", on);
            json.put("configured", configured);
            json.put("running", running);
            json.put("ok", ok);
            json.put("line", line.length() > 300 ? line.substring(0, 300) : line);
        } catch (JSONException ignored) {
        }
        return json;
    }
}

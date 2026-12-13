package com.yasminalsham.shop;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * ربط الجهاز بصفحة «أجهزة المحل» بالموقع (هجرة 20261213133213_shop_devices):
 *   pair(code) مرة وحدة ⇒ سر للجهاز محفوظ مشفّر (Android Keystore).
 *   sync() كل دقيقة ⇒ الحالة للموقع، والمهام + الأوامر للجهاز. الأمر بينحذف من الموقع بس بعد ما ننفّذه (acked).
 */
@SuppressLint("ApplySharedPref")
public final class DeviceLink {
    private static final String PREFS = "shop_device";
    private static final Object LOCK = new Object();

    private DeviceLink() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static SecretStore secrets(Context context) {
        return new SecretStore(context.getApplicationContext(), PREFS);
    }

    public static boolean isLinked(Context context) {
        return !prefs(context).getString("device_id", "").isEmpty();
    }

    public static String deviceName(Context context) {
        return prefs(context).getString("name", "");
    }

    public static long lastSyncAt(Context context) {
        return prefs(context).getLong("sync_at", 0);
    }

    public static String lastError(Context context) {
        return prefs(context).getString("sync_error", "");
    }

    /** رمز الربط من «أجهزة المحل ← إضافة جهاز». يرمي استثناء برسالة عربية جاهزة للعرض. */
    public static void pair(Context context, String code) throws Exception {
        synchronized (LOCK) {
            Context app = context.getApplicationContext();
            JSONObject info = deviceInfo(app);
            JSONObject body = new JSONObject().put("p_code", code == null ? "" : code).put("p_info", info);
            JSONObject reply = asObject(rpc("shop_device_pair", body));
            String error = reply.optString("error", "");
            if ("rate_limited".equals(error)) throw new IllegalStateException("محاولات كتير غلط. استنى 10 دقايق وجرّب.");
            if (!error.isEmpty()) throw new IllegalStateException("الرمز غلط أو انتهى (صلاحيته 30 دقيقة). اعمل رمز جديد من الموقع.");
            String id = reply.getString("device_id");
            String secret = reply.getString("secret");
            secrets(app).save(secret);
            if (!prefs(app).edit()
                    .putString("device_id", id)
                    .putString("name", reply.optString("name", ""))
                    .remove("acked")
                    .remove("sync_error")
                    .commit()) {
                secrets(app).clear();
                throw new IllegalStateException("تعذر حفظ الربط على الجهاز");
            }
            Log.note(app, "انربط الجهاز باسم «" + reply.optString("name", "") + "»");
            // المهام اللي كانت شغالة قبل الربط بتضل شغالة: نبلّغ الموقع فيها، وبعدين الموقع هو المرجع.
            for (Tasks.Task task : Tasks.Task.values()) {
                if (Tasks.isOn(app, task)) {
                    try {
                        setTaskRemote(app, task, true);
                    } catch (Exception ignored) {
                    }
                }
            }
        }
        sync(context);
    }

    public static void unlink(Context context) {
        synchronized (LOCK) {
            prefs(context).edit().clear().commit();
            secrets(context).clear();
            Log.note(context, "انفك ربط الجهاز");
        }
    }

    /** تشغيل/إطفاء مهمة من شاشة الجهاز نفسه: يبلّغ الموقع (المرجع) أولًا. */
    public static void setTaskRemote(Context context, Tasks.Task task, boolean on) throws Exception {
        String id = prefs(context).getString("device_id", "");
        if (id.isEmpty()) return;
        String secret = secrets(context).load();
        JSONObject body = new JSONObject()
                .put("p_device_id", id).put("p_secret", secret)
                .put("p_task", task.key).put("p_enabled", on);
        rpc("shop_device_set_task_self", body);
    }

    /** دورة وحدة. يرجع true إذا الموقع رد. */
    public static boolean sync(Context context) {
        synchronized (LOCK) {
            Context app = context.getApplicationContext();
            SharedPreferences prefs = prefs(app);
            String id = prefs.getString("device_id", "");
            if (id.isEmpty()) return false;
            try {
                String secret = secrets(app).load();
                if (secret.isEmpty()) throw new IllegalStateException("سر الجهاز ضاع، اربط الجهاز من جديد");
                JSONObject report = Report.build(app);
                report.put("acked", new JSONArray(prefs.getString("acked", "[]")));
                JSONObject body = new JSONObject().put("p_device_id", id).put("p_secret", secret).put("p_report", report);
                JSONObject reply = asObject(rpc("shop_device_sync", body));
                prefs.edit()
                        .putLong("sync_at", System.currentTimeMillis())
                        .putString("name", reply.optString("name", prefs.getString("name", "")))
                        .putString("acked", "[]")
                        .remove("sync_error")
                        .commit();
                applyTasks(app, reply.optJSONObject("tasks"));
                runCommands(app, reply.optJSONArray("commands"));
                return true;
            } catch (RpcException error) {
                if (error.message.contains("shop_device_unauthorized")) {
                    // الجهاز انحذف من الموقع أو انعمله رمز جديد: نفك الربط بس (المهام بتضل متل ما هي).
                    prefs.edit().clear().commit();
                    secrets(app).clear();
                    prefs.edit().putString("sync_error", "الموقع فك ربط هالجهاز. اربطه من جديد من «أجهزة المحل».").commit();
                    Log.note(app, "الموقع رفض سر الجهاز: انفك الربط");
                } else {
                    remember(app, "الموقع رد " + error.status + ": " + error.message);
                }
                return false;
            } catch (Exception error) {
                remember(app, "ما في اتصال: " + (error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage()));
                return false;
            }
        }
    }

    private static void remember(Context context, String message) {
        prefs(context).edit().putString("sync_error", message).commit();
    }

    private static void applyTasks(Context context, JSONObject tasks) {
        if (tasks == null) return;
        for (Tasks.Task task : Tasks.Task.values()) {
            boolean wanted = tasks.optBoolean(task.key, false);
            if (Tasks.isOn(context, task) != wanted && (task.supported() || !wanted)) {
                Tasks.set(context, task, wanted, "من الموقع");
            }
        }
    }

    private static void runCommands(Context context, JSONArray commands) {
        if (commands == null || commands.length() == 0) return;
        JSONArray acked = new JSONArray();
        for (int i = 0; i < commands.length(); i++) {
            JSONObject command = commands.optJSONObject(i);
            if (command == null) continue;
            String commandId = command.optString("id", "");
            String type = command.optString("type", "");
            try {
                if ("pair_station".equals(type)) {
                    Tasks.Task task = Tasks.Task.byKey(command.optString("task", ""));
                    if (task == null) throw new IllegalArgumentException("مهمة غير معروفة");
                    // الأمر بييجي ومعه تشغيل المهمة: شغّلها أولًا (بلا ما نستنى الدورة الجاية).
                    if (!Tasks.isOn(context, task)) Tasks.set(context, task, true, "ربط محطة من الموقع");
                    Tasks.pairStation(context, task, command.optString("code", ""), command.optString("printer_ip", ""));
                    Notify.clearAttention(context, task);
                    Log.note(context, task.title + ": انربطت بمحطة «" + command.optString("station_name", "") + "»");
                } else if ("check_update".equals(type)) {
                    CoreService.requestUpdateCheck(context);
                    Log.note(context, "الموقع طلب فحص تحديث");
                } else {
                    Log.note(context, "أمر غير معروف من الموقع: " + type);
                }
            } catch (Exception error) {
                Log.note(context, "تعذر تنفيذ أمر «" + type + "»: " + error.getMessage());
            }
            // حتى الأمر الفاشل بيتأكّد: إعادته كل دقيقة ما بتفيد، والمدير بيشوف السجل.
            if (!commandId.isEmpty()) acked.put(commandId);
        }
        prefs(context).edit().putString("acked", acked.toString()).commit();
    }

    static JSONObject deviceInfo(Context context) throws JSONException {
        return new JSONObject()
                .put("model", (Build.MANUFACTURER + " " + Build.MODEL).trim())
                .put("android", Build.VERSION.RELEASE + " (SDK " + Build.VERSION.SDK_INT + ")")
                .put("versionCode", String.valueOf(BuildConfig.VERSION_CODE))
                .put("versionName", BuildConfig.VERSION_NAME);
    }

    // ------------------------------------------------------------------ HTTP

    static final class RpcException extends IOException {
        final int status;
        final String message;

        RpcException(int status, String message) {
            super("HTTP " + status + ": " + message);
            this.status = status;
            this.message = message == null ? "" : message;
        }
    }

    private static JSONObject asObject(Object value) throws JSONException {
        if (value instanceof JSONObject) return (JSONObject) value;
        throw new JSONException("رد غير متوقع من الموقع");
    }

    private static Object rpc(String function, JSONObject body) throws Exception {
        String base = BuildConfig.SUPABASE_URL.replaceAll("/+$", "");
        if (base.isEmpty() || BuildConfig.SUPABASE_ANON_KEY.isEmpty()) throw new IllegalStateException("هالنسخة مبنية بلا عنوان الموقع");
        HttpURLConnection connection = (HttpURLConnection) new URL(base + "/rest/v1/rpc/" + function).openConnection();
        try {
            connection.setConnectTimeout(15_000);
            connection.setReadTimeout(20_000);
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setRequestProperty("apikey", BuildConfig.SUPABASE_ANON_KEY);
            connection.setRequestProperty("Authorization", "Bearer " + BuildConfig.SUPABASE_ANON_KEY);
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            connection.setRequestProperty("Accept", "application/json");
            byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(payload);
            }
            int status = connection.getResponseCode();
            InputStream input = status < 400 ? connection.getInputStream() : connection.getErrorStream();
            String text = read(input);
            if (status >= 400) {
                String message = text;
                try {
                    JSONObject error = new JSONObject(text);
                    message = error.optString("message", text);
                } catch (JSONException ignored) {
                }
                throw new RpcException(status, message.length() > 200 ? message.substring(0, 200) : message);
            }
            String trimmed = text.trim();
            if (trimmed.startsWith("{")) return new JSONObject(trimmed);
            if (trimmed.startsWith("[")) return new JSONArray(trimmed);
            return trimmed;
        } finally {
            connection.disconnect();
        }
    }

    private static String read(InputStream input) throws IOException {
        if (input == null) return "";
        try (InputStream in = input; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[16 * 1024];
            int read;
            while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

}

package com.yasminalsham.shop.whatsapp;

import com.yasminalsham.shop.BuildConfig;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import org.json.JSONObject;

/**
 * /api/whatsapp/device/ موقّع: x-wa-device-signature = HMAC-SHA256(DEVICE_SECRET, "<ثواني>.<الجسم>").
 * الملفات (فويس، أجزاء النسخة) تُرفع عبر الموقع بقطع ≤ 4 ميغا (upload).
 */
final class Api {
    static final class HttpError extends IOException {
        final int status;
        HttpError(int status, String message) { super(message); this.status = status; }
    }

    private Api() {}

    static boolean configured() {
        return BuildConfig.WHATSAPP_DEVICE_SECRET != null && BuildConfig.WHATSAPP_DEVICE_SECRET.length() >= 32;
    }

    /** انقطاع شبكة (Connection reset، timeout): نعيد لحد 3 مرات. أخطاء الموقع (4xx/5xx) ما تنعاد هون. */
    static JSONObject post(JSONObject body) throws Exception {
        IOException last = null;
        for (int attempt = 1; attempt <= 3; attempt++) {
            try { return postOnce(body); }
            catch (HttpError error) { throw error; }
            catch (IOException error) { last = error; Thread.sleep(attempt * 1500L); }
        }
        throw new IOException("الموقع (" + body.optString("step") + "): " + last.getMessage(), last);
    }

    private static JSONObject postOnce(JSONObject body) throws Exception {
        if (!configured()) throw new IllegalStateException("سر الجسر ناقص بهالنسخة من التطبيق");
        byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
        long timestamp = System.currentTimeMillis() / 1000L;
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(BuildConfig.WHATSAPP_DEVICE_SECRET.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        mac.update((timestamp + ".").getBytes(StandardCharsets.UTF_8));
        String signature = hex(mac.doFinal(bytes));

        HttpURLConnection connection = (HttpURLConnection) new URL(BuildConfig.SITE_URL + "/api/whatsapp/device/").openConnection();
        try {
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(20_000);
            connection.setReadTimeout(45_000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("x-wa-device-timestamp", String.valueOf(timestamp));
            connection.setRequestProperty("x-wa-device-signature", signature);
            connection.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream out = connection.getOutputStream()) { out.write(bytes); }
            return read(connection);
        } finally {
            connection.disconnect();
        }
    }

    /**
     * ملف أو قطعة منه (≤ 4 ميغا، حدّ Vercel 4.5) ⇒ /api/whatsapp/device/upload/، والموقع يحطها بالتخزين.
     * (الرفع المباشر من الجوال لـ Supabase كان ينقطع بـ «Connection reset».)
     * التوقيع: HMAC(السر, "<ثواني>.<kind>.<name>.<sha256 للبايتات>").
     * kind: voice (name = PTT-….opus) أو backup-part (name = <backupId>/<رقم الجزء>).
     */
    static void upload(String kind, String name, byte[] data) throws Exception {
        IOException last = null;
        for (int attempt = 1; attempt <= 3; attempt++) {
            try { uploadOnce(kind, name, data); return; }
            catch (HttpError error) { throw new IOException("رفع " + name + ": " + error.getMessage(), error); }
            catch (IOException error) { last = error; Thread.sleep(attempt * 2000L); }
        }
        throw new IOException("رفع " + name + ": " + last.getMessage(), last);
    }

    private static void uploadOnce(String kind, String name, byte[] data) throws Exception {
        if (!configured()) throw new IllegalStateException("سر الجسر ناقص بهالنسخة من التطبيق");
        long timestamp = System.currentTimeMillis() / 1000L;
        String digest = hex(java.security.MessageDigest.getInstance("SHA-256").digest(data));
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(BuildConfig.WHATSAPP_DEVICE_SECRET.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        String signature = hex(mac.doFinal((timestamp + "." + kind + "." + name + "." + digest).getBytes(StandardCharsets.UTF_8)));

        HttpURLConnection connection = (HttpURLConnection) new URL(BuildConfig.SITE_URL + "/api/whatsapp/device/upload/").openConnection();
        try {
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(20_000);
            connection.setReadTimeout(120_000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/octet-stream");
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("x-wa-device-timestamp", String.valueOf(timestamp));
            connection.setRequestProperty("x-wa-device-signature", signature);
            connection.setRequestProperty("x-wa-kind", kind);
            connection.setRequestProperty("x-wa-name", name);
            connection.setRequestProperty("x-wa-sha256", digest);
            connection.setFixedLengthStreamingMode(data.length);
            try (OutputStream out = connection.getOutputStream()) { out.write(data); }
            read(connection);
        } finally {
            connection.disconnect();
        }
    }

    private static JSONObject read(HttpURLConnection connection) throws Exception {
        int status = connection.getResponseCode();
        InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
        String text = "";
        if (stream != null) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = stream.read(buffer)) != -1 && bytes.size() < 1024 * 1024) bytes.write(buffer, 0, read);
            stream.close();
            text = bytes.toString("UTF-8");
        }
        JSONObject json;
        try { json = text.isEmpty() ? new JSONObject() : new JSONObject(text); } catch (Exception notJson) { json = new JSONObject(); }
        if (status >= 400) throw new HttpError(status, json.optString("error", json.optString("message", "HTTP " + status)) + " (" + status + ")");
        return json;
    }

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder();
        for (byte b : bytes) out.append(String.format(Locale.ROOT, "%02x", b));
        return out.toString();
    }
}

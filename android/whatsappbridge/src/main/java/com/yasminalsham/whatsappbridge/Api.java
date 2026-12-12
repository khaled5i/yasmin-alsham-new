package com.yasminalsham.whatsappbridge;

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
 * الملفات (فويس، أجزاء النسخة) تُرفع مباشرة لرابط رفع موقّع من التخزين، فلا تمر عبر Vercel.
 */
final class Api {
    static final class HttpError extends IOException {
        final int status;
        HttpError(int status, String message) { super(message); this.status = status; }
    }

    private Api() {}

    static boolean configured() {
        return BuildConfig.DEVICE_SECRET != null && BuildConfig.DEVICE_SECRET.length() >= 32;
    }

    static JSONObject post(JSONObject body) throws Exception {
        if (!configured()) throw new IllegalStateException("سر الجسر ناقص بهالنسخة من التطبيق");
        byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
        long timestamp = System.currentTimeMillis() / 1000L;
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(BuildConfig.DEVICE_SECRET.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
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

    /** يرفع length بايت من input كما هي (PUT) لرابط رفع موقّع. */
    static void put(String url, InputStream input, long length, String contentType) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        try {
            connection.setRequestMethod("PUT");
            connection.setConnectTimeout(20_000);
            connection.setReadTimeout(180_000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", contentType);
            connection.setRequestProperty("x-upsert", "true");
            connection.setFixedLengthStreamingMode(length);
            try (OutputStream out = connection.getOutputStream()) {
                byte[] buffer = new byte[64 * 1024];
                long left = length;
                while (left > 0) {
                    int read = input.read(buffer, 0, (int) Math.min(buffer.length, left));
                    if (read < 0) throw new IOException("الملف انقص أثناء الرفع");
                    out.write(buffer, 0, read);
                    left -= read;
                }
            }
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

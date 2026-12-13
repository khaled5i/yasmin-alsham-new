package com.yasminalsham.displayscreen;

import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

import org.json.JSONObject;

/**
 * اتصال دائم بـ Supabase Realtime (بروتوكول Phoenix): ينضم لقناة الشاشة ويستقبل رسائل broadcast «screen».
 * نبضة كل 25 ثانية؛ إذا ما وصل شي 70 ثانية أو انقطع الاتصال يعيد الاتصال (2، 4، 8 … حتى 30 ثانية).
 */
final class RealtimeClient {
    interface Listener {
        void onScreen(String data, String signature);
        void onState(String state);
    }

    private static final String TAG = "DisplayRealtime";
    private static final long HEARTBEAT_MS = 25_000L;
    private static final long SILENCE_MS = 70_000L;

    private final Listener listener;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final OkHttpClient http = new OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .build();
    private final String topic = "realtime:" + Signer.topic();

    private WebSocket socket;
    private int ref = 0;
    private long lastMessageAt = 0L;
    private long backoffMs = 2_000L;
    private boolean running = false;

    RealtimeClient(Listener listener) {
        this.listener = listener;
    }

    void start() {
        if (running) return;
        running = true;
        connect();
        handler.postDelayed(heartbeat, HEARTBEAT_MS);
    }

    void stop() {
        running = false;
        handler.removeCallbacksAndMessages(null);
        if (socket != null) socket.close(1000, "stop");
        socket = null;
    }

    private void connect() {
        if (!running) return;
        String base = BuildConfig.SUPABASE_URL.replaceFirst("^http", "ws").replaceAll("/+$", "");
        String url = base + "/realtime/v1/websocket?apikey=" + BuildConfig.SUPABASE_ANON_KEY + "&vsn=1.0.0";
        listener.onState("عم يتصل…");
        lastMessageAt = System.currentTimeMillis();
        socket = http.newWebSocket(new Request.Builder().url(url).build(), new WebSocketListener() {
            @Override public void onOpen(WebSocket webSocket, Response response) {
                handler.post(() -> join(webSocket));
            }

            @Override public void onMessage(WebSocket webSocket, String text) {
                handler.post(() -> handle(webSocket, text));
            }

            @Override public void onClosed(WebSocket webSocket, int code, String reason) {
                handler.post(() -> lost(webSocket, "انقطع (" + code + ")"));
            }

            @Override public void onFailure(WebSocket webSocket, Throwable error, Response response) {
                Log.w(TAG, "socket failure", error);
                handler.post(() -> lost(webSocket, "ما في اتصال بالإنترنت أو بالموقع"));
            }
        });
    }

    private void join(WebSocket webSocket) {
        if (webSocket != socket) return;
        try {
            JSONObject config = new JSONObject()
                    .put("broadcast", new JSONObject().put("ack", false).put("self", false))
                    .put("presence", new JSONObject().put("key", ""))
                    .put("private", false);
            JSONObject payload = new JSONObject().put("config", config);
            if (BuildConfig.SUPABASE_ANON_KEY.startsWith("eyJ")) payload.put("access_token", BuildConfig.SUPABASE_ANON_KEY);
            String joinRef = String.valueOf(++ref);
            webSocket.send(new JSONObject()
                    .put("topic", topic).put("event", "phx_join").put("payload", payload)
                    .put("ref", joinRef).put("join_ref", joinRef).toString());
        } catch (Exception error) {
            Log.w(TAG, "join failed", error);
        }
    }

    private void handle(WebSocket webSocket, String text) {
        if (webSocket != socket) return;
        lastMessageAt = System.currentTimeMillis();
        try {
            JSONObject message = new JSONObject(text);
            String event = message.optString("event");
            JSONObject payload = message.optJSONObject("payload");
            if ("phx_reply".equals(event) && topic.equals(message.optString("topic")) && payload != null) {
                if ("ok".equals(payload.optString("status"))) {
                    backoffMs = 2_000L;
                    listener.onState("متصلة وجاهزة");
                } else {
                    listener.onState("الموقع رفض الاتصال: " + payload.optJSONObject("response"));
                }
            } else if ("broadcast".equals(event) && payload != null && "screen".equals(payload.optString("event"))) {
                JSONObject inner = payload.optJSONObject("payload");
                if (inner != null) listener.onScreen(inner.optString("data", null), inner.optString("sig", null));
            } else if ("phx_error".equals(event) || "phx_close".equals(event)) {
                lost(webSocket, "انقطعت القناة");
            }
        } catch (Exception error) {
            Log.w(TAG, "bad message", error);
        }
    }

    private void lost(WebSocket webSocket, String state) {
        if (webSocket != socket || !running) return;
        socket = null;
        webSocket.cancel();
        listener.onState(state + " — رح يرجع يحاول");
        long delay = backoffMs;
        backoffMs = Math.min(backoffMs * 2, 30_000L);
        handler.postDelayed(this::connect, delay);
    }

    private final Runnable heartbeat = new Runnable() {
        @Override public void run() {
            if (!running) return;
            WebSocket current = socket;
            if (current != null) {
                if (System.currentTimeMillis() - lastMessageAt > SILENCE_MS) {
                    lost(current, "ما في رد من الموقع");
                } else {
                    try {
                        current.send(new JSONObject().put("topic", "phoenix").put("event", "heartbeat")
                                .put("payload", new JSONObject()).put("ref", String.valueOf(++ref)).toString());
                    } catch (Exception ignored) {
                        // JSON ثابت؛ ما بيفشل.
                    }
                }
            }
            handler.postDelayed(this, HEARTBEAT_MS);
        }
    };
}

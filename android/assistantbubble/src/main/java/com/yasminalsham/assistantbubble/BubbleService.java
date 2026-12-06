package com.yasminalsham.assistantbubble;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * خدمة دائمة (إشعار ثابت): الفقاعة العائمة نصف الشفافة فوق كل التطبيقات، بطاقة «مين عم يتصل؟» عند الرنين،
 * وتسجيلات المكالمات (CallRecordings) مع متابعة رد المساعد وإشعار به.
 */
public final class BubbleService extends Service implements CallRecordings.Notifier {
    static final String ACTION_START = "start";
    static final String ACTION_TOGGLE_BUBBLE = "toggle_bubble";
    static final String ACTION_CALL = "call";
    static final String ACTION_CALL_ENDED = "call_ended";
    static final String ACTION_SEND_CALL = "send_call";
    static final String ACTION_SKIP_CALL = "skip_call";
    static final String ACTION_TEST_CALLER = "test_caller";
    static final String EXTRA_PHONE = "phone";
    static final String EXTRA_DIRECTION = "direction";
    static final String EXTRA_MEDIA_ID = "media_id";

    private static final String CHANNEL_SERVICE = "bubble_service";
    private static final String CHANNEL_CALLS = "assistant_calls";
    private static final int SERVICE_NOTIFICATION_ID = 1;
    private static final float IDLE_ALPHA = 0.55f;
    private static final long TICK_MS = 10 * 60_000;
    private static final long FAST_TICK_MS = 20_000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private WindowManager windows;
    private Prefs prefs;
    private View bubble;
    private WindowManager.LayoutParams bubbleParams;
    private View card;
    private String cardPhone = "";
    private boolean inCall;

    static void start(Context context, String action) {
        Intent intent = new Intent(context, BubbleService.class).setAction(action);
        try {
            context.startService(intent);
        } catch (Exception background) {
            try { context.startForegroundService(intent); } catch (Exception ignored) { /* يُعاد عند فتح التطبيق */ }
        }
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        prefs = new Prefs(this);
        windows = (WindowManager) getSystemService(WINDOW_SERVICE);
        createChannels();
        ServiceCompat.startForeground(this, SERVICE_NOTIFICATION_ID, serviceNotification(),
                Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE : 0);
        main.post(tick);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (!prefs.serviceEnabled()) { stopSelf(); return START_NOT_STICKY; }
        String action = intent == null ? ACTION_START : String.valueOf(intent.getAction());
        switch (action) {
            case ACTION_TOGGLE_BUBBLE:
                prefs.setBubbleVisible(!prefs.bubbleVisible());
                refreshServiceNotification();
                break;
            case ACTION_CALL:
                inCall = true;
                lookupCaller(intent.getStringExtra(EXTRA_PHONE), intent.getStringExtra(EXTRA_DIRECTION), false);
                break;
            case ACTION_TEST_CALLER:
                lookupCaller(intent.getStringExtra(EXTRA_PHONE), "in", true);
                break;
            case ACTION_CALL_ENDED:
                inCall = false;
                // البطاقة تبقى قليلًا بعد المكالمة ليضغط «افتح طلبها»؛ التسجيل يُحفظ بعد ثوانٍ من الإنهاء.
                main.postDelayed(() -> { if (!inCall) hideCard(); }, 20_000);
                for (long delay : new long[] {6_000, 20_000, 60_000}) main.postDelayed(this::runRecordings, delay);
                break;
            case ACTION_SEND_CALL:
            case ACTION_SKIP_CALL:
                long mediaId = intent.getLongExtra(EXTRA_MEDIA_ID, -1);
                boolean send = ACTION_SEND_CALL.equals(action);
                ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).cancel(askId(mediaId));
                worker.execute(() -> {
                    try { CallRecordings.decide(this, mediaId, send); } catch (Exception ignored) { /* */ }
                    if (send) main.post(this::runRecordings);
                });
                break;
            default:
                break;
        }
        syncBubble();
        return START_STICKY;
    }

    @Override public void onDestroy() {
        main.removeCallbacksAndMessages(null);
        removeBubble();
        hideCard();
        worker.shutdownNow();
        super.onDestroy();
    }

    // ------------------------------------------------------------------ دورة دورية

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            runRecordings();
            main.postDelayed(this, CallRecordings.polling(BubbleService.this) ? FAST_TICK_MS : TICK_MS);
        }
    };

    private void runRecordings() {
        worker.execute(() -> {
            try { CallRecordings.scan(this); } catch (Exception ignored) { /* */ }
            try { CallRecordings.process(this, this); } catch (Exception ignored) { /* */ }
            try { CallRecordings.poll(this, this); } catch (Exception ignored) { /* */ }
            if (CallRecordings.polling(this)) {
                main.removeCallbacks(tick);
                main.postDelayed(tick, FAST_TICK_MS);
            }
        });
    }

    // ------------------------------------------------------------------ الفقاعة

    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private static int overlayType() { return WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY; }

    private void syncBubble() {
        boolean want = prefs.bubbleVisible() && Settings.canDrawOverlays(this);
        if (want && bubble == null) addBubble();
        else if (!want && bubble != null) removeBubble();
    }

    private void addBubble() {
        int size = dp(54);
        FrameLayout view = new FrameLayout(this);
        view.setBackgroundResource(R.drawable.bubble_bg);
        view.setElevation(dp(6));
        ImageView icon = new ImageView(this);
        icon.setImageResource(R.drawable.ic_sparkle);
        int pad = dp(13);
        icon.setPadding(pad, pad, pad, pad);
        view.addView(icon, new FrameLayout.LayoutParams(size, size));
        view.setAlpha(IDLE_ALPHA);
        view.setContentDescription("مساعد ياسمين الشام");

        DisplayMetrics metrics = getResources().getDisplayMetrics();
        bubbleParams = new WindowManager.LayoutParams(size, size, overlayType(),
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        bubbleParams.gravity = Gravity.TOP | Gravity.START;
        bubbleParams.x = prefs.bubbleX(metrics.widthPixels - size - dp(4));
        bubbleParams.y = prefs.bubbleY(metrics.heightPixels / 2);

        int slop = ViewConfiguration.get(this).getScaledTouchSlop();
        view.setOnTouchListener(new View.OnTouchListener() {
            float downX, downY; int startX, startY; boolean moved;
            @Override public boolean onTouch(View v, MotionEvent event) {
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        downX = event.getRawX(); downY = event.getRawY();
                        startX = bubbleParams.x; startY = bubbleParams.y; moved = false;
                        v.animate().alpha(1f).scaleX(1.08f).scaleY(1.08f).setDuration(120).start();
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        float dx = event.getRawX() - downX, dy = event.getRawY() - downY;
                        if (!moved && Math.hypot(dx, dy) > slop) moved = true;
                        if (moved) {
                            bubbleParams.x = startX + Math.round(dx);
                            bubbleParams.y = startY + Math.round(dy);
                            windows.updateViewLayout(v, bubbleParams);
                        }
                        return true;
                    case MotionEvent.ACTION_UP:
                    case MotionEvent.ACTION_CANCEL:
                        v.animate().alpha(IDLE_ALPHA).scaleX(1f).scaleY(1f).setDuration(200).start();
                        if (!moved && event.getActionMasked() == MotionEvent.ACTION_UP) { openPanel(null, null); return true; }
                        // تلتصق بأقرب طرف، وتبقى داخل الشاشة
                        DisplayMetrics m = getResources().getDisplayMetrics();
                        int width = v.getWidth();
                        bubbleParams.x = bubbleParams.x + width / 2 < m.widthPixels / 2 ? dp(4) : m.widthPixels - width - dp(4);
                        bubbleParams.y = Math.max(dp(24), Math.min(bubbleParams.y, m.heightPixels - width - dp(48)));
                        windows.updateViewLayout(v, bubbleParams);
                        prefs.setBubblePosition(bubbleParams.x, bubbleParams.y);
                        return true;
                    default:
                        return false;
                }
            }
        });
        try {
            windows.addView(view, bubbleParams);
            bubble = view;
        } catch (Exception error) {
            bubble = null;
        }
    }

    private void removeBubble() {
        if (bubble == null) return;
        try { windows.removeView(bubble); } catch (Exception ignored) { /* */ }
        bubble = null;
    }

    private void openPanel(String orderId, String conversationId) {
        Intent intent = new Intent(this, PanelActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(PanelActivity.EXTRA_ORDER, orderId)
                .putExtra(PanelActivity.EXTRA_CONVERSATION, conversationId);
        startActivity(intent);
    }

    // ------------------------------------------------------------------ بطاقة المتصل

    private void lookupCaller(String phone, String direction, boolean test) {
        if (phone == null || phone.trim().isEmpty()) return;
        if ((!prefs.callerCard() && !test) || !Settings.canDrawOverlays(this)) return;
        if (!test && phone.equals(cardPhone) && card != null) return; // الحدث يصل مرتين أحيانًا
        cardPhone = phone;
        worker.execute(() -> {
            try {
                JSONObject caller = Api.caller(this, phone);
                if (!Api.isCustomer(caller)) {
                    if (test) main.post(() -> showCard(null, phone, direction));
                    return;
                }
                main.post(() -> showCard(caller, phone, direction));
            } catch (Exception error) {
                if (test) main.post(() -> showError(String.valueOf(error.getMessage())));
            }
        });
    }

    private TextView text(String value, float sp, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(sp);
        view.setTextColor(color);
        view.setTextDirection(View.TEXT_DIRECTION_RTL);
        view.setGravity(Gravity.START);
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        return view;
    }

    private TextView button(String label, int background, int color, View.OnClickListener onClick) {
        TextView view = text(label, 14, color, true);
        view.setGravity(Gravity.CENTER);
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(background);
        shape.setCornerRadius(dp(12));
        view.setBackground(shape);
        view.setPadding(dp(14), dp(10), dp(14), dp(10));
        view.setOnClickListener(onClick);
        return view;
    }

    private static String shortDate(String iso) {
        if (iso == null || iso.length() < 10 || "null".equals(iso)) return "";
        String[] months = {"يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"};
        try {
            int month = Integer.parseInt(iso.substring(5, 7));
            int day = Integer.parseInt(iso.substring(8, 10));
            return day + " " + months[month - 1];
        } catch (Exception error) {
            return iso;
        }
    }

    private void showCard(JSONObject caller, String phone, String direction) {
        hideCard();
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        box.setPadding(dp(16), dp(14), dp(16), dp(14));
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(Color.WHITE);
        shape.setCornerRadius(dp(20));
        shape.setStroke(dp(1), Color.parseColor("#CFE0D4"));
        box.setBackground(shape);
        box.setElevation(dp(10));

        int dark = Color.parseColor("#183D32");
        int muted = Color.parseColor("#527367");
        String header = "out".equals(direction) ? "عم تتصل بـ" : "عم تتصل فيك";
        box.addView(text("✨ " + header, 12, muted, false));

        String firstOrderId = null;
        if (caller == null) {
            box.addView(text(CallRecordings.displayPhone(phone), 18, dark, true));
            box.addView(text("رقم مو مسجّل بالطلبات ولا بالتعديلات.", 13, muted, false));
        } else {
            String name = caller.optString("name", "");
            box.addView(text(name.isEmpty() || "null".equals(name) ? caller.optString("phone") : name, 19, dark, true));
            JSONArray orders = caller.optJSONArray("orders");
            for (int i = 0; orders != null && i < orders.length() && i < 3; i++) {
                JSONObject order = orders.optJSONObject(i);
                if (order == null) continue;
                if (firstOrderId == null && !"delivered".equals(order.optString("status"))) firstOrderId = order.optString("id");
                StringBuilder line = new StringBuilder("طلب ").append(order.optString("number")).append(" · ").append(order.optString("statusLabel"));
                String proof = shortDate(order.optString("proofDate", ""));
                String due = shortDate(order.optString("dueDate", ""));
                if (!"delivered".equals(order.optString("status"))) {
                    if (!proof.isEmpty()) line.append(" · البروفا ").append(proof);
                    else if (!due.isEmpty()) line.append(" · التسليم ").append(due);
                    double remaining = order.optDouble("remaining", 0);
                    if (remaining >= 1) line.append(" · الباقي ").append(Math.round(remaining)).append(" ر.س");
                }
                TextView row = text(line.toString(), 14, dark, false);
                row.setPadding(0, dp(6), 0, 0);
                box.addView(row);
            }
            if (firstOrderId == null && orders != null && orders.length() > 0) firstOrderId = orders.optJSONObject(0).optString("id");
            JSONArray alterations = caller.optJSONArray("alterations");
            for (int i = 0; alterations != null && i < alterations.length() && i < 2; i++) {
                JSONObject alteration = alterations.optJSONObject(i);
                if (alteration == null) continue;
                String due = shortDate(alteration.optString("dueDate", ""));
                TextView row = text("تعديل " + alteration.optString("number") + (due.isEmpty() ? "" : " · موعده " + due), 14, dark, false);
                row.setPadding(0, dp(6), 0, 0);
                box.addView(row);
            }
        }

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        actions.setPadding(0, dp(12), 0, 0);
        LinearLayout.LayoutParams grow = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        if (firstOrderId != null) {
            String orderId = firstOrderId;
            actions.addView(button("افتح طلبها", dark, Color.parseColor("#F1DCB2"), v -> { hideCard(); openPanel(orderId, null); }), grow);
            View gap = new View(this);
            actions.addView(gap, new LinearLayout.LayoutParams(dp(8), 1));
        }
        actions.addView(button("إخفاء", Color.parseColor("#EEF2EC"), dark, v -> hideCard()),
                new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        box.addView(actions);

        DisplayMetrics metrics = getResources().getDisplayMetrics();
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                Math.min(metrics.widthPixels - dp(24), dp(420)), WindowManager.LayoutParams.WRAP_CONTENT, overlayType(),
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
        params.y = Math.round(metrics.heightPixels * 0.28f);
        try {
            windows.addView(box, params);
            card = box;
            box.setAlpha(0f);
            box.animate().alpha(1f).setDuration(180).start();
        } catch (Exception error) {
            card = null;
        }
        // لا تبقى للأبد إن لم تصل نهاية المكالمة
        main.postDelayed(() -> { if (card == box) hideCard(); }, 15 * 60_000);
    }

    private void showError(String message) {
        hideCard();
        TextView view = text("فقاعة المساعد: " + message, 14, Color.WHITE, false);
        view.setPadding(dp(14), dp(10), dp(14), dp(10));
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(Color.parseColor("#B3261E"));
        shape.setCornerRadius(dp(14));
        view.setBackground(shape);
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT, overlayType(), WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
        params.y = dp(80);
        try { windows.addView(view, params); card = view; } catch (Exception ignored) { /* */ }
        main.postDelayed(() -> { if (card == view) hideCard(); }, 6_000);
    }

    private void hideCard() {
        if (card == null) return;
        try { windows.removeView(card); } catch (Exception ignored) { /* */ }
        card = null;
        cardPhone = "";
    }

    // ------------------------------------------------------------------ إشعارات

    private void createChannels() {
        NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        NotificationChannel service = new NotificationChannel(CHANNEL_SERVICE, "الفقاعة شغّالة", NotificationManager.IMPORTANCE_MIN);
        service.setShowBadge(false);
        manager.createNotificationChannel(service);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL_CALLS, "المساعد والمكالمات", NotificationManager.IMPORTANCE_DEFAULT));
    }

    private PendingIntent serviceAction(String action, long mediaId) {
        Intent intent = new Intent(this, BubbleService.class).setAction(action).putExtra(EXTRA_MEDIA_ID, mediaId);
        return PendingIntent.getService(this, (action + mediaId).hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private PendingIntent panelIntent(String conversationId) {
        Intent intent = new Intent(this, PanelActivity.class).putExtra(PanelActivity.EXTRA_CONVERSATION, conversationId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(this, String.valueOf(conversationId).hashCode(), intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification serviceNotification() {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return new NotificationCompat.Builder(this, CHANNEL_SERVICE)
                .setSmallIcon(R.drawable.ic_sparkle)
                .setContentTitle("فقاعة المساعد شغّالة")
                .setContentText(prefs.bubbleVisible() ? "الفقاعة ظاهرة على الشاشة" : "الفقاعة مخفية · بطاقة المتصل والمكالمات شغّالة")
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_MIN)
                .setContentIntent(PendingIntent.getActivity(this, 1, open, PendingIntent.FLAG_IMMUTABLE))
                .addAction(0, prefs.bubbleVisible() ? "إخفاء الفقاعة" : "إظهار الفقاعة", serviceAction(ACTION_TOGGLE_BUBBLE, 0))
                .build();
    }

    private void refreshServiceNotification() {
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(SERVICE_NOTIFICATION_ID, serviceNotification());
    }

    private static int askId(long mediaId) { return 1000 + (int) (mediaId % 100_000); }

    private void post(int id, NotificationCompat.Builder builder) {
        try {
            ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(id, builder.build());
        } catch (SecurityException ignored) { /* الإشعارات غير مسموحة */ }
    }

    @Override public void askToSend(JSONObject job) {
        long mediaId = job.optLong("mediaId");
        String who = CallRecordings.displayPhone(job.optString("phone"));
        int minutes = Math.max(1, Math.round(job.optInt("durationSec") / 60f));
        post(askId(mediaId), new NotificationCompat.Builder(this, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_sparkle)
                .setContentTitle("مكالمة مع " + who + " (" + minutes + " د)")
                .setContentText("الرقم مو مسجّل بالنظام. أرسلها للمساعد ليفهم شو بدها؟")
                .setAutoCancel(true)
                .addAction(0, "أرسلها للمساعد", serviceAction(ACTION_SEND_CALL, mediaId))
                .addAction(0, "لا", serviceAction(ACTION_SKIP_CALL, mediaId)));
    }

    @Override public void cancelAsk(JSONObject job) {
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).cancel(askId(job.optLong("mediaId")));
    }

    @Override public void listening(JSONObject job) {
        post(askId(job.optLong("mediaId")), new NotificationCompat.Builder(this, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_sparkle)
                .setContentTitle(CallRecordings.title(job))
                .setContentText("وصلت للمساعد؛ عم يسمعها ويلخّصها…")
                .setSilent(true)
                .setTimeoutAfter(10 * 60_000));
    }

    @Override public void replied(String conversationId, String title, String text) {
        String body = TextUtils.isEmpty(text) ? "جاهز الملخص." : text;
        post(conversationId.hashCode(), new NotificationCompat.Builder(this, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_sparkle)
                .setContentTitle(title + " · ملخص المساعد")
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body.length() > 600 ? body.substring(0, 600) + "…" : body))
                .setAutoCancel(true)
                .setContentIntent(panelIntent(conversationId)));
    }

    @Override public void failed(String conversationId, String title, String text) {
        post(conversationId.hashCode(), new NotificationCompat.Builder(this, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_sparkle)
                .setContentTitle(title)
                .setContentText(text)
                .setAutoCancel(true)
                .setContentIntent(panelIntent(conversationId)));
    }
}

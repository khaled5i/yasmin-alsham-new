package com.yasminalsham.shop.bubble;

import com.yasminalsham.shop.R;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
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

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * خدمة دائمة (إشعار ثابت): الفقاعة العائمة نصف الشفافة فوق كل التطبيقات، بطاقة «مين عم يتصل؟» عند الرنين،
 * وتسجيلات المكالمات (CallRecordings) مع متابعة رد المساعد وإشعار به (وأزرار تنفيذ اقتراحاته من الإشعار).
 * ضغطة مطوّلة على الفقاعة = أمر صوتي (VoiceActivity). شارة ذهبية = اقتراحات تنتظر قرارك، خضراء = بروفات اليوم.
 * مكالمة فائتة من زبونة ⇒ إشعار بحالة طلبها و«اتصل / واتساب / افتح طلبها». أول فتح للقفل الصبح ⇒ «المهم اليوم».
 */
public final class BubbleService extends Service implements CallRecordings.Notifier {
    static final String ACTION_START = "start";
    static final String ACTION_TOGGLE_BUBBLE = "toggle_bubble";
    /** تغيّر الحجم أو الشفافية من الإعدادات: تُبنى الفقاعة من جديد. */
    static final String ACTION_REFRESH_BUBBLE = "refresh_bubble";
    static final String ACTION_CALL = "call";
    static final String ACTION_CALL_ENDED = "call_ended";
    static final String ACTION_SEND_CALL = "send_call";
    static final String ACTION_SKIP_CALL = "skip_call";
    static final String ACTION_TEST_CALLER = "test_caller";
    static final String ACTION_MISSED = "missed";
    /** سؤال جديد ينتظر ردًا (أمر صوتي): تسريع المتابعة. */
    static final String ACTION_POLL = "poll";
    /** النافذة الصغيرة نفّذت/رفضت اقتراحًا أو وصل رد: تحديث الشارة الآن. */
    static final String ACTION_REFRESH_BADGE = "refresh_badge";
    static final String EXTRA_PHONE = "phone";
    static final String EXTRA_DIRECTION = "direction";
    static final String EXTRA_MEDIA_ID = "media_id";

    private static final String CHANNEL_SERVICE = "bubble_service";
    private static final String CHANNEL_CALLS = "assistant_calls";
    private static final int SERVICE_NOTIFICATION_ID = 1;
    private static final long TICK_MS = 10 * 60_000;
    private static final long FAST_TICK_MS = 20_000;
    private static final long BADGE_MS = 5 * 60_000;
    private static final int BRIEF_HOUR = 6;
    private static final int BRIEF_NOTIFICATION_ID = 2;
    private static final int DIGEST_NOTIFICATION_ID = 3;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private WindowManager windows;
    private Prefs prefs;
    private View bubble;
    private View trash;
    private WindowManager.LayoutParams bubbleParams;
    private View card;
    private String cardPhone = "";
    private boolean inCall;
    private TextView badgeProposals;
    private TextView badgeProofs;
    private int proposals;
    private int proofsToday;
    private BroadcastReceiver unlockReceiver;
    private boolean startFailed;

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
        Reminders.createChannels(this);
        try {
            ServiceCompat.startForeground(this, SERVICE_NOTIFICATION_ID, serviceNotification(),
                    Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE : 0);
        } catch (Exception refused) {
            // أندرويد رفض تشغيلها بالخلفية (مثلًا بعد التحديث): منسجّل السبب ومنوقف بهدوء؛ بترجع لما ينفتح التطبيق.
            CrashLog.note(this, refused);
            startFailed = true;
            stopSelf();
            return;
        }
        main.post(tick);
        main.postDelayed(badgeTick, 3_000);
        // USER_PRESENT لا يُستقبل من الـ manifest منذ أندرويد 8: يُسجَّل هنا ما دامت الخدمة شغّالة.
        unlockReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                maybeMorningBrief();
                main.removeCallbacks(badgeTick);
                main.postDelayed(badgeTick, 1_500);
            }
        };
        registerReceiver(unlockReceiver, new IntentFilter(Intent.ACTION_USER_PRESENT));
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (startFailed || !prefs.serviceEnabled()) { stopSelf(); return START_NOT_STICKY; }
        String action = intent == null ? ACTION_START : String.valueOf(intent.getAction());
        switch (action) {
            case ACTION_REFRESH_BUBBLE:
                removeBubble();
                break;
            case ACTION_TOGGLE_BUBBLE:
                prefs.setBubbleVisible(!prefs.bubbleVisible());
                refreshServiceNotification();
                break;
            case ACTION_CALL:
                inCall = true;
                lookupCaller(intent.getStringExtra(EXTRA_PHONE), intent.getStringExtra(EXTRA_DIRECTION), false);
                break;
            case ACTION_MISSED:
                missedCall(intent.getStringExtra(EXTRA_PHONE));
                break;
            case ACTION_POLL:
                runRecordings();
                break;
            case ACTION_REFRESH_BADGE:
                main.post(badgeTick);
                break;
            case ACTION_TEST_CALLER:
                lookupCaller(intent.getStringExtra(EXTRA_PHONE), "in", true);
                break;
            case ACTION_CALL_ENDED:
                inCall = false;
                if (!cardPhone.isEmpty()) { String ended = cardPhone; main.postDelayed(() -> refreshCallerCache(ended), 30_000); }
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
        if (unlockReceiver != null) try { unregisterReceiver(unlockReceiver); } catch (Exception ignored) { /* */ }
        removeBubble();
        hideCard();
        worker.shutdownNow();
        callerWorker.shutdownNow();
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

    // ------------------------------------------------------------------ الشارة والملخصات

    private final Runnable badgeTick = new Runnable() {
        @Override public void run() {
            main.removeCallbacks(this);
            main.postDelayed(this, BADGE_MS);
            try {
                if (Auth.isLinked(BubbleService.this)) worker.execute(BubbleService.this::refreshBadge);
                com.yasminalsham.selfupdate.SelfUpdate.maybeCheck(BubbleService.this, Updates.config(), 0);
            } catch (Throwable ignored) { /* الدورة الجاية بتعيد */ }
        }
    };

    private void refreshBadge() {
        // جاهزية الرنين: رمز الدخول مجدَّد مسبقًا، ودالة «مين المتصل» بالموقع دافية (طلب رخيص يرجع 400 بلا بحث).
        try { Auth.warm(this); } catch (Exception ignored) { /* */ }
        callerWorker.execute(() -> { try { Api.caller(this, "0"); } catch (Exception ignored) { /* متوقع: 400 */ } });
        try {
            JSONObject badge = Api.badge(this);
            int newProposals = badge.optInt("proposals"), newProofs = badge.optInt("proofsToday");
            main.post(() -> { proposals = newProposals; proofsToday = newProofs; drawBadges(); });
            JSONObject digest = badge.optJSONObject("digest");
            if (digest != null) {
                String createdAt = digest.optString("createdAt", "");
                if (!createdAt.isEmpty() && createdAt.compareTo(prefs.lastDigestSeen()) > 0) {
                    boolean fresh = prefs.lastDigestSeen().isEmpty() ? isRecent(createdAt) : true;
                    prefs.setLastDigestSeen(createdAt);
                    if (fresh) digestReady(digest);
                }
            }
        } catch (Exception ignored) { /* شبكة أو بلا ربط: الدورة التالية */ }
        // التذكيرات والتنبيهات (مستقلة عن الشارة: لا تتعطل إن تعطّل مسار الموقع).
        try { Reminders.sync(this); } catch (Exception ignored) { /* الدورة التالية */ }
    }

    /** خلال 3 أيام (أول تشغيل: لا ننبّه على تحليل قديم). */
    private static boolean isRecent(String iso) {
        try {
            SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            Date date = format.parse(iso.substring(0, 10));
            return date != null && System.currentTimeMillis() - date.getTime() < 3L * 24 * 60 * 60_000;
        } catch (Exception error) {
            return false;
        }
    }

    private TextView badgeView(int color) {
        TextView view = text("", 10, Color.WHITE, true);
        view.setGravity(Gravity.CENTER);
        GradientDrawable circle = new GradientDrawable();
        circle.setShape(GradientDrawable.OVAL);
        circle.setColor(color);
        circle.setStroke(dp(1.5f), Color.WHITE);
        view.setBackground(circle);
        view.setIncludeFontPadding(false);
        view.setVisibility(View.GONE);
        return view;
    }

    private void drawBadges() {
        if (badgeProposals != null) {
            badgeProposals.setText(proposals > 9 ? "9+" : String.valueOf(proposals));
            badgeProposals.setVisibility(proposals > 0 ? View.VISIBLE : View.GONE);
        }
        if (badgeProofs != null) {
            badgeProofs.setText(proofsToday > 9 ? "9+" : String.valueOf(proofsToday));
            badgeProofs.setVisibility(proofsToday > 0 ? View.VISIBLE : View.GONE);
        }
        if (bubble != null && !bubble.isPressed()) bubble.setAlpha(idleAlpha());
    }

    private void maybeMorningBrief() {
        if (!prefs.morningBrief() || !Auth.isLinked(this)) return;
        String today = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
        int hour = Integer.parseInt(new SimpleDateFormat("H", Locale.US).format(new Date()));
        if (hour < BRIEF_HOUR || today.equals(prefs.lastBriefDate())) return;
        prefs.setLastBriefDate(today);
        worker.execute(() -> {
            try {
                JSONArray items = Api.briefing(this);
                if (items.length() == 0) return;
                StringBuilder body = new StringBuilder();
                for (int i = 0; i < items.length() && i < 6; i++) {
                    JSONObject item = items.optJSONObject(i);
                    if (item == null) continue;
                    if (body.length() > 0) body.append('\n');
                    body.append("• ").append(item.optString("text"));
                }
                String first = items.optJSONObject(0) == null ? "" : items.optJSONObject(0).optString("text");
                String title = "صباح الخير ☀️ المهم اليوم";
                String key = "brief:" + today;
                Inbox.add(this, key, Inbox.KIND_BRIEF, title, body.toString(), null, null, null, true);
                post(BRIEF_NOTIFICATION_ID, new NotificationCompat.Builder(this, CHANNEL_CALLS)
                        .setSmallIcon(R.drawable.ic_sparkle)
                        .setContentTitle(title)
                        .setContentText(first)
                        .setStyle(new NotificationCompat.BigTextStyle().bigText(body.toString()))
                        .setAutoCancel(true)
                        .setContentIntent(noticeIntent(key, Inbox.KIND_BRIEF, title, body.toString(), null, null, null)));
            } catch (Exception error) {
                prefs.setLastBriefDate(""); // نعيد المحاولة مع فتح القفل التالي
            }
        });
    }

    private void digestReady(JSONObject digest) {
        String conversationId = digest.optString("conversationId");
        String preview = digest.optString("preview", "");
        String title = "📊 تحليل مكالمات الأسبوع جاهز";
        String body = preview.isEmpty() || "null".equals(preview) ? "شو سألوا الزبونات هالأسبوع وشو منحسّن" : preview;
        String key = "digest:" + conversationId;
        Inbox.add(this, key, Inbox.KIND_REPLY, title, body, conversationId, null, null, true);
        post(DIGEST_NOTIFICATION_ID, new NotificationCompat.Builder(this, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_sparkle)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setContentIntent(noticeIntent(key, Inbox.KIND_REPLY, title, body, conversationId, null, null)));
    }

    // ------------------------------------------------------------------ مكالمة فائتة

    private void missedCall(String phone) {
        if (phone == null || phone.trim().isEmpty() || !prefs.missedCalls() || prefs.isMuted(phone)) return;
        worker.execute(() -> {
            try {
                JSONObject caller = Api.caller(this, phone);
                if (!Api.isCustomer(caller)) return;
                main.post(() -> postMissed(caller, phone));
            } catch (Exception ignored) { /* بلا نت: سجل المكالمات يكفي */ }
        });
    }

    private void postMissed(JSONObject caller, String phone) {
        String name = caller.optString("name", "");
        if (name.isEmpty() || "null".equals(name)) name = CallRecordings.displayPhone(phone);
        String orderId = null;
        String status = "";
        JSONArray orders = caller.optJSONArray("orders");
        for (int i = 0; orders != null && i < orders.length(); i++) {
            JSONObject order = orders.optJSONObject(i);
            if (order == null) continue;
            String state = order.optString("status");
            if ("delivered".equals(state) || "cancelled".equals(state)) continue;
            orderId = order.optString("id");
            status = orderLine(order);
            break;
        }
        if (orderId == null && orders != null && orders.length() > 0) {
            orderId = orders.optJSONObject(0).optString("id");
            status = orderLine(orders.optJSONObject(0));
        }
        if (status.isEmpty()) {
            JSONArray alterations = caller.optJSONArray("alterations");
            JSONObject alteration = alterations == null ? null : alterations.optJSONObject(0);
            if (alteration != null) status = "تعديل " + alteration.optString("number");
        }
        int id = ("missed" + CallRecordings.displayPhone(phone)).hashCode();
        String dial = CallRecordings.displayPhone(phone);
        String missedTitle = "اتصلت " + name + " وما رديت";
        String missedBody = (status.isEmpty() ? "زبونة بالنظام" : status) + (lastCallLine(caller).isEmpty() ? "" : "\n" + lastCallLine(caller));
        Inbox.add(this, "missed:" + dial + ":" + System.currentTimeMillis() / 60_000, Inbox.KIND_MISSED, missedTitle, missedBody, null, orderId, dial, true);
        PendingIntent call = PendingIntent.getActivity(this, id + 1, new Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + dial))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_sparkle)
                .setContentTitle(missedTitle)
                .setContentText(status.isEmpty() ? "زبونة بالنظام" : status)
                .setStyle(new NotificationCompat.BigTextStyle().bigText((status.isEmpty() ? "" : status + "\n") + lastCallLine(caller)))
                .setAutoCancel(true)
                .addAction(0, "اتصل", call);
        String whatsapp = caller.optString("whatsappPhone", "");
        String message = caller.optString("missedMessage", "");
        if (!whatsapp.isEmpty() && !"null".equals(whatsapp)) {
            Uri link = Uri.parse("https://wa.me/" + whatsapp + (message.isEmpty() || "null".equals(message) ? "" : "?text=" + Uri.encode(message)));
            builder.addAction(0, "واتساب", PendingIntent.getActivity(this, id + 2, new Intent(Intent.ACTION_VIEW, link)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        }
        if (orderId != null) {
            PendingIntent open = panelIntent(orderId, null);
            builder.addAction(0, "افتح طلبها", open).setContentIntent(open);
        } else {
            builder.setContentIntent(call);
        }
        post(id, builder);
    }

    private static String orderLine(JSONObject order) {
        if (order == null) return "";
        StringBuilder line = new StringBuilder("طلب ").append(order.optString("number")).append(" · ").append(order.optString("statusLabel"));
        String proof = shortDate(order.optString("proofDate", ""));
        if (!proof.isEmpty() && !"delivered".equals(order.optString("status"))) line.append(" · البروفا ").append(proof);
        return line.toString();
    }

    /** «آخر مكالمة (اليوم): …» من ذاكرة المكالمات، أو "". */
    private static String lastCallLine(JSONObject caller) {
        JSONArray calls = caller.optJSONArray("lastCalls");
        JSONObject last = calls == null ? null : calls.optJSONObject(0);
        if (last == null) return "";
        String summary = last.optString("summary", "");
        if (summary.isEmpty() || "null".equals(summary)) return "";
        return "آخر مكالمة (" + relativeDay(last.optString("at", "")) + "): " + summary;
    }

    private static String relativeDay(String iso) {
        try {
            SimpleDateFormat utc = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US);
            utc.setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
            Date when = utc.parse(iso.length() >= 19 ? iso.substring(0, 19) : iso);
            if (when == null) return "";
            SimpleDateFormat day = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            String target = day.format(when);
            String today = day.format(new Date());
            String yesterday = day.format(new Date(System.currentTimeMillis() - 24 * 60 * 60_000L));
            if (target.equals(today)) return "اليوم";
            if (target.equals(yesterday)) return "مبارح";
            return shortDate(target);
        } catch (Exception error) {
            return "";
        }
    }

    // ------------------------------------------------------------------ الفقاعة

    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private static int overlayType() { return WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY; }

    private void syncBubble() {
        boolean want = prefs.bubbleVisible() && Settings.canDrawOverlays(this);
        if (want && bubble == null) addBubble();
        else if (!want && bubble != null) removeBubble();
    }

    /** وفيها شارة: أوضح، حتى ما تضيع الشارة بالشفافية. */
    private float idleAlpha() {
        float alpha = prefs.bubbleOpacity() / 100f;
        return proposals > 0 || proofsToday > 0 ? Math.max(alpha, 0.85f) : alpha;
    }

    private void addBubble() {
        int size = dp(prefs.bubbleSizeDp());
        FrameLayout view = new FrameLayout(this);
        view.setBackgroundResource(R.drawable.bubble_bg);
        view.setElevation(dp(6));
        ImageView icon = new ImageView(this);
        icon.setImageResource(R.drawable.ic_sparkle);
        int pad = Math.round(size * 0.24f);
        icon.setPadding(pad, pad, pad, pad);
        view.addView(icon, new FrameLayout.LayoutParams(size, size));
        int badge = Math.max(dp(15), Math.round(size * 0.34f));
        badgeProposals = badgeView(Color.parseColor("#C8902E"));
        view.addView(badgeProposals, new FrameLayout.LayoutParams(badge, badge, Gravity.TOP | Gravity.END));
        badgeProofs = badgeView(Color.parseColor("#2F7A55"));
        view.addView(badgeProofs, new FrameLayout.LayoutParams(badge, badge, Gravity.BOTTOM | Gravity.END));
        drawBadges();
        view.setAlpha(idleAlpha());
        view.setContentDescription("مساعد ياسمين الشام");

        DisplayMetrics metrics = getResources().getDisplayMetrics();
        bubbleParams = new WindowManager.LayoutParams(size, size, overlayType(),
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        bubbleParams.gravity = Gravity.TOP | Gravity.START;
        bubbleParams.x = prefs.bubbleX(metrics.widthPixels - size - dp(4));
        bubbleParams.y = prefs.bubbleY(metrics.heightPixels / 2);
        // بعد تكبير الحجم تبقى كاملة داخل الشاشة وعلى نفس الطرف
        if (bubbleParams.x + size / 2 > metrics.widthPixels / 2) bubbleParams.x = metrics.widthPixels - size - dp(4);
        bubbleParams.y = Math.max(dp(24), Math.min(bubbleParams.y, metrics.heightPixels - size - dp(48)));

        int slop = ViewConfiguration.get(this).getScaledTouchSlop();
        long longPress = ViewConfiguration.getLongPressTimeout();
        view.setOnTouchListener(new View.OnTouchListener() {
            float downX, downY; int startX, startY; boolean moved; boolean held; long heldAt;
            final Runnable startVoice = () -> {
                held = true;
                heldAt = System.currentTimeMillis();
                view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                view.animate().scaleX(1.2f).scaleY(1.2f).setDuration(120).start();
                hideCard();
                startActivity(new Intent(BubbleService.this, VoiceActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            };
            @Override public boolean onTouch(View v, MotionEvent event) {
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        downX = event.getRawX(); downY = event.getRawY();
                        startX = bubbleParams.x; startY = bubbleParams.y; moved = false; held = false;
                        v.animate().alpha(1f).scaleX(1.08f).scaleY(1.08f).setDuration(120).start();
                        main.postDelayed(startVoice, longPress);
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        if (held) return true;
                        float dx = event.getRawX() - downX, dy = event.getRawY() - downY;
                        if (!moved && Math.hypot(dx, dy) > slop) { moved = true; main.removeCallbacks(startVoice); showTrash(); }
                        if (moved) {
                            bubbleParams.x = startX + Math.round(dx);
                            bubbleParams.y = startY + Math.round(dy);
                            windows.updateViewLayout(v, bubbleParams);
                            highlightTrash(overTrash(v));
                        }
                        return true;
                    case MotionEvent.ACTION_UP:
                    case MotionEvent.ACTION_CANCEL:
                        main.removeCallbacks(startVoice);
                        if (held) {
                            // اضغط واحكِ: الإفلات بعد ثانية يرسل. إفلات أسرع أو إلغاء: يكمل التسجيل حتى «إرسال» أو السكوت.
                            if (event.getActionMasked() == MotionEvent.ACTION_UP) VoiceActivity.bubbleReleased(System.currentTimeMillis() - heldAt);
                            v.animate().alpha(idleAlpha()).scaleX(1f).scaleY(1f).setDuration(200).start();
                            return true;
                        }
                        boolean drop = moved && overTrash(v);
                        hideTrash();
                        if (drop) { dismissBubble(); return true; }
                        v.animate().alpha(idleAlpha()).scaleX(1f).scaleY(1f).setDuration(200).start();
                        if (!moved && event.getActionMasked() == MotionEvent.ACTION_UP) { v.performClick(); openPanel(null, null); return true; }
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

    // ------------------------------------------------------------------ الحذف بالسحب إلى ×

    /** دائرة × أسفل منتصف الشاشة تظهر أثناء السحب؛ الإفلات فوقها يحذف الفقاعة. */
    private void showTrash() {
        if (trash != null) return;
        int size = dp(64);
        FrameLayout view = new FrameLayout(this);
        GradientDrawable circle = new GradientDrawable();
        circle.setShape(GradientDrawable.OVAL);
        circle.setColor(Color.parseColor("#CC1F1F1F"));
        circle.setStroke(dp(2), Color.parseColor("#66FFFFFF"));
        view.setBackground(circle);
        TextView mark = text("✕", 26, Color.WHITE, true);
        mark.setGravity(Gravity.CENTER);
        view.addView(mark, new FrameLayout.LayoutParams(size, size));
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(size, size, overlayType(),
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
        params.y = dp(56);
        try {
            windows.addView(view, params);
            trash = view;
            view.setAlpha(0f);
            view.setTranslationY(dp(40));
            view.animate().alpha(1f).translationY(0).setDuration(160).start();
        } catch (Exception ignored) { /* */ }
    }

    private boolean overTrash(View bubbleView) {
        if (trash == null) return false;
        int[] at = new int[2];
        trash.getLocationOnScreen(at);
        float trashX = at[0] + trash.getWidth() / 2f, trashY = at[1] + trash.getHeight() / 2f;
        int[] b = new int[2];
        bubbleView.getLocationOnScreen(b);
        float bubbleX = b[0] + bubbleView.getWidth() / 2f, bubbleY = b[1] + bubbleView.getHeight() / 2f;
        return Math.hypot(trashX - bubbleX, trashY - bubbleY) < dp(70);
    }

    private void highlightTrash(boolean over) {
        if (trash == null) return;
        float scale = over ? 1.25f : 1f;
        if (trash.getScaleX() != scale) trash.animate().scaleX(scale).scaleY(scale).setDuration(100).start();
    }

    private void hideTrash() {
        if (trash == null) return;
        try { windows.removeView(trash); } catch (Exception ignored) { /* */ }
        trash = null;
    }

    private void dismissBubble() {
        prefs.setBubbleVisible(false);
        removeBubble();
        refreshServiceNotification();
        android.widget.Toast.makeText(this, "انخفت الفقاعة. رجّعها من الإشعار أو من التطبيق.", android.widget.Toast.LENGTH_LONG).show();
    }

    private void removeBubble() {
        hideTrash();
        if (bubble == null) return;
        try { windows.removeView(bubble); } catch (Exception ignored) { /* */ }
        bubble = null;
        badgeProposals = null;
        badgeProofs = null;
    }

    /** بلا طلب: النافذة الصغيرة الأصلية. مع طلب: صفحة الموقع (نافذة تفاصيل الطلب). */
    private void openPanel(String orderId, String conversationId) {
        if (orderId == null) {
            startActivity(new Intent(this, MiniPanelActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    .putExtra(MiniPanelActivity.EXTRA_CONVERSATION, conversationId));
            return;
        }
        Intent intent = new Intent(this, PanelActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(PanelActivity.EXTRA_ORDER, orderId)
                .putExtra(PanelActivity.EXTRA_CONVERSATION, conversationId);
        startActivity(intent);
    }

    // ------------------------------------------------------------------ بطاقة المتصل

    /**
     * البحث عن المتصل بخيوطه الخاصة: كان على نفس خيط رفع تسجيلات المكالمات ومزامنة التذكيرات، فإذا كان رفع
     * تسجيل شغّال تتأخر البطاقة لحد ما يخلص. هلق البطاقة تطلع فورًا (من آخر معلومات محفوظة للرقم، أو «عم جيب…»)
     * وتتحدّث لما توصل المعلومات الجديدة.
     */
    private final ExecutorService callerWorker = Executors.newCachedThreadPool();
    private static final String CALLER_CACHE = "caller_cache";
    private static final int CALLER_CACHE_MAX = 400;
    private static final int CARD_LOADING = 0, CARD_CACHED = 1, CARD_FRESH = 2, CARD_OFFLINE = 3;
    private FrameLayout cardFrame;

    /** رقم عم ندوّر عليه هلق بلا بطاقة ظاهرة: الحدث يصل مرتين أحيانًا، فما نبعت طلبين. */
    private String pendingLookup = "";

    /**
     * البطاقة للزبونة المسجلة بالنظام بس (قرار المالك 2026-12-12): رقم مو بالنظام ما بيطلّع بطاقة أبدًا.
     * لهيك ما في بطاقة «عم جيب معلوماتها…» لرقم ما منعرفه: الزبونة المحفوظة بالذاكرة بتطلع فورًا،
     * والباقي بيطلع بس لما يرجع الجواب ويطلع الرقم إله طلبات أو تعديلات. زر «جرّب البطاقة» بيضل يورجي كل شي.
     */
    private void lookupCaller(String phone, String direction, boolean test) {
        if (phone == null || phone.trim().isEmpty()) return;
        if ((!prefs.callerCard() && !test) || !Settings.canDrawOverlays(this)) return;
        if (!test && prefs.isMuted(phone)) return; // «لا تقترح بطاقة لهذا الرقم»
        if (!test && phone.equals(cardPhone) && (card != null || phone.equals(pendingLookup))) return; // الحدث يصل مرتين أحيانًا
        cardPhone = phone;
        pendingLookup = phone;
        JSONObject cached = cachedCaller(phone);
        String contact = CallRecordings.contactName(this, phone);
        if (test || Api.isCustomer(cached)) showCard(phone, direction, cached, contact, cached == null ? CARD_LOADING : CARD_CACHED);
        callerWorker.execute(() -> {
            try {
                JSONObject caller = Api.caller(this, phone);
                cacheCaller(phone, caller);
                main.post(() -> {
                    if (phone.equals(pendingLookup)) pendingLookup = "";
                    if (!phone.equals(cardPhone)) return;
                    if (test || Api.isCustomer(caller)) {
                        // بعد ما تخلص المكالمة ما منطلّع بطاقة جديدة (كانت رح تضل معلّقة)
                        if (card != null || inCall || test) showCard(phone, direction, caller, contact, CARD_FRESH);
                    } else {
                        hideCard(); // كانت محفوظة كزبونة وهلق ما إلها شي بالنظام
                    }
                });
            } catch (Exception error) {
                main.post(() -> {
                    if (phone.equals(pendingLookup)) pendingLookup = "";
                    if (test) { showError(Api.friendly(error)); return; }
                    // بلا نت: الزبونة المحفوظة بتضل بطاقتها ظاهرة، والرقم المجهول ما بيطلّع شي
                });
            }
        });
    }

    private android.content.SharedPreferences callerCache() {
        return getSharedPreferences(CALLER_CACHE, MODE_PRIVATE);
    }

    private JSONObject cachedCaller(String phone) {
        String key = Prefs.phoneKey(phone);
        if (key.isEmpty()) return null;
        try {
            String raw = callerCache().getString(key, null);
            return raw == null ? null : new JSONObject(raw).optJSONObject("caller");
        } catch (Exception error) {
            return null;
        }
    }

    private void cacheCaller(String phone, JSONObject caller) {
        String key = Prefs.phoneKey(phone);
        if (key.isEmpty() || caller == null) return;
        try {
            android.content.SharedPreferences store = callerCache();
            android.content.SharedPreferences.Editor edit = store.edit()
                    .putString(key, new JSONObject().put("at", System.currentTimeMillis()).put("caller", caller).toString());
            java.util.Map<String, ?> all = store.getAll();
            if (all.size() > CALLER_CACHE_MAX) {
                // الأقدم يطلع
                String oldest = null;
                long oldestAt = Long.MAX_VALUE;
                for (java.util.Map.Entry<String, ?> entry : all.entrySet()) {
                    long at = new JSONObject(String.valueOf(entry.getValue())).optLong("at");
                    if (at < oldestAt) { oldestAt = at; oldest = entry.getKey(); }
                }
                if (oldest != null && !oldest.equals(key)) edit.remove(oldest);
            }
            edit.apply();
        } catch (Exception ignored) { /* الذاكرة إضافية */ }
    }

    /** الكاش يُدفَّأ من الشبكة بلا انتظار البطاقة: بعد كل مكالمة (معلومات أحدث للمرة الجاية). */
    private void refreshCallerCache(String phone) {
        if (phone == null || phone.isEmpty() || !Auth.isLinked(this)) return;
        callerWorker.execute(() -> {
            try { cacheCaller(phone, Api.caller(this, phone)); } catch (Exception ignored) { /* */ }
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

    /** أيام من اليوم (بتوقيت الجوال) لتاريخ yyyy-MM-dd؛ Integer.MIN_VALUE إن لم يصلح. */
    private static int daysFromToday(String iso) {
        if (iso == null || iso.length() < 10 || "null".equals(iso)) return Integer.MIN_VALUE;
        try {
            java.time.LocalDate date = java.time.LocalDate.parse(iso.substring(0, 10));
            return (int) java.time.temporal.ChronoUnit.DAYS.between(java.time.LocalDate.now(), date);
        } catch (Exception error) {
            return Integer.MIN_VALUE;
        }
    }

    /** «اليوم» «بكرا» «بعد 3 أيام» «5 ديسمبر». */
    private static String when(String iso) {
        int days = daysFromToday(iso);
        if (days == Integer.MIN_VALUE) return "";
        if (days == 0) return "اليوم";
        if (days == 1) return "بكرا";
        if (days == -1) return "مبارح";
        if (days == 2) return "بعد يومين";
        if (days > 2 && days <= 10) return "بعد " + days + " أيام";
        return shortDate(iso);
    }

    private static boolean isOpen(JSONObject order) {
        String status = order.optString("status");
        return !"delivered".equals(status) && !"cancelled".equals(status);
    }

    /** الطلب الأهم للمكالمة: المفتوح صاحب أقرب بروفا/تسليم (المتأخر أولًا)، وإلا آخر طلب. */
    private static JSONObject focusOrder(JSONArray orders) {
        JSONObject best = null;
        int bestDays = Integer.MAX_VALUE;
        for (int i = 0; orders != null && i < orders.length(); i++) {
            JSONObject order = orders.optJSONObject(i);
            if (order == null || !isOpen(order)) continue;
            int proof = daysFromToday(order.optString("proofDate", ""));
            int due = daysFromToday(order.optString("dueDate", ""));
            int days = proof != Integer.MIN_VALUE ? Math.min(proof, due == Integer.MIN_VALUE ? proof : due) : due;
            if (days == Integer.MIN_VALUE) days = 9_999;
            if (best == null || days < bestDays) { best = order; bestDays = days; }
        }
        if (best == null && orders != null) best = orders.optJSONObject(0);
        return best;
    }

    private static int openCount(JSONArray orders) {
        int count = 0;
        for (int i = 0; orders != null && i < orders.length(); i++) {
            JSONObject order = orders.optJSONObject(i);
            if (order != null && isOpen(order)) count++;
        }
        return count;
    }

    private View pill(String value, int textColor, int background) {
        TextView view = text(value, 13, textColor, true);
        view.setPadding(dp(10), dp(5), dp(10), dp(5));
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(background);
        shape.setCornerRadius(dp(10));
        view.setBackground(shape);
        return view;
    }

    /**
     * البطاقة وقت الرنين: مختصرة ومدروسة. سطر الاسم، ثم الطلب الأهم وحده (حالته، أقرب موعد أو تأخيره، الباقي)،
     * ثم سطر واحد من آخر مكالمة. أزرار: «افتح طلبها» فقط، و✕، و«لا تقترح بطاقة لهذا الرقم».
     * state: CARD_LOADING (ما في معلومات بعد) · CARD_CACHED (من آخر مرة، عم تتحدث) · CARD_FRESH · CARD_OFFLINE.
     */
    private void showCard(String phone, String direction, JSONObject caller, String contact, int state) {
        int dark = Color.parseColor("#183D32");
        int muted = Color.parseColor("#5F7A70");
        int gold = Color.parseColor("#C8902E");
        int red = Color.parseColor("#B3261E");
        boolean known = caller != null && Api.isCustomer(caller);

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        box.setPadding(dp(16), dp(12), dp(16), dp(14));
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(Color.WHITE);
        shape.setCornerRadius(dp(22));
        shape.setStroke(dp(1), Color.parseColor("#CFE0D4"));
        box.setBackground(shape);
        box.setElevation(dp(10));

        // الرأس: عم تتصل فيك · ✕
        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        String header = ("out".equals(direction) ? "📞 عم تتصل بـ" : "📞 عم تتصل فيك")
                + (state == CARD_LOADING ? " · عم جيب معلوماتها…" : state == CARD_OFFLINE ? " · ما في نت" : "");
        top.addView(text(header, 12, state == CARD_LOADING ? gold : muted, false),
                new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        TextView close = text("✕", 15, muted, true);
        close.setGravity(Gravity.CENTER);
        close.setPadding(dp(8), dp(2), dp(2), dp(2));
        close.setContentDescription("إخفاء");
        close.setOnClickListener(v -> hideCard());
        top.addView(close);
        box.addView(top);

        // الاسم
        String name = known ? caller.optString("name", "") : "";
        if (name.isEmpty() || "null".equals(name)) name = contact == null ? "" : contact;
        String shown = CallRecordings.displayPhone(phone);
        TextView title = text(name.isEmpty() ? shown : name, 20, dark, true);
        title.setMaxLines(1);
        title.setEllipsize(TextUtils.TruncateAt.END);
        title.setPadding(0, dp(2), 0, 0);
        box.addView(title);
        if (!name.isEmpty()) box.addView(text(shown, 12.5f, muted, false));

        String firstOrderId = null;
        LinearLayout.LayoutParams spaced = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        spaced.topMargin = dp(10);
        if (known) {
            JSONArray orders = caller.optJSONArray("orders");
            JSONObject focus = focusOrder(orders);
            if (focus != null) {
                firstOrderId = focus.optString("id");
                boolean open = isOpen(focus);
                LinearLayout panel = new LinearLayout(this);
                panel.setOrientation(LinearLayout.VERTICAL);
                panel.setPadding(dp(12), dp(10), dp(12), dp(10));
                GradientDrawable soft = new GradientDrawable();
                soft.setColor(Color.parseColor(open ? "#F1F7F2" : "#F4F5F1"));
                soft.setCornerRadius(dp(14));
                panel.setBackground(soft);
                panel.addView(text((open ? "طلب " : "آخر طلب ") + focus.optString("number") + " · " + focus.optString("statusLabel"), 15, dark, true));
                if (open) {
                    // سطر الموعد: متأخر؟ جاهز؟ وإلا أقرب بروفا أو تسليم
                    String status = focus.optString("status");
                    int due = daysFromToday(focus.optString("dueDate", ""));
                    String proof = when(focus.optString("proofDate", ""));
                    String line;
                    int color = muted;
                    if ("completed".equals(status)) { line = "✓ جاهز وناطر التسليم"; color = Color.parseColor("#2F7A55"); }
                    else if (due != Integer.MIN_VALUE && due < 0) { line = "⚠ متأخر " + (-due == 1 ? "يوم" : -due == 2 ? "يومين" : -due + " أيام") + " عن التسليم"; color = red; }
                    else if (!proof.isEmpty()) line = "البروفا " + proof;
                    else if (due != Integer.MIN_VALUE) line = "التسليم " + when(focus.optString("dueDate", ""));
                    else line = "";
                    double remaining = focus.optDouble("remaining", 0);
                    if (remaining >= 1) line += (line.isEmpty() ? "" : " · ") + "الباقي " + Math.round(remaining) + " ر.س";
                    if (!line.isEmpty()) {
                        TextView row = text(line, 13.5f, color, color == red);
                        row.setPadding(0, dp(3), 0, 0);
                        panel.addView(row);
                    }
                }
                box.addView(panel, spaced);
                int others = openCount(orders) - (open ? 1 : 0);
                if (others > 0) {
                    TextView more = text("+ " + (others == 1 ? "طلب مفتوح كمان" : others == 2 ? "طلبين مفتوحين كمان" : others + " طلبات مفتوحة كمان"), 12.5f, muted, false);
                    more.setPadding(dp(4), dp(5), 0, 0);
                    box.addView(more);
                }
            }
            if (focus == null || !isOpen(focus)) {
                JSONArray alterations = caller.optJSONArray("alterations");
                JSONObject alteration = alterations == null ? null : alterations.optJSONObject(0);
                if (alteration != null) {
                    String due = when(alteration.optString("dueDate", ""));
                    TextView row = text("✂ تعديل " + alteration.optString("number") + (due.isEmpty() ? "" : " · موعده " + due), 14, dark, false);
                    row.setPadding(0, dp(8), 0, 0);
                    box.addView(row);
                }
            }
        } else if (state == CARD_FRESH || state == CARD_CACHED) {
            LinearLayout.LayoutParams pillParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            pillParams.topMargin = dp(8);
            box.addView(pill("رقم مو بالنظام · ما إلها طلبات", Color.parseColor("#8A5A12"), Color.parseColor("#FFF3DC")), pillParams);
        }

        String memory = caller == null ? "" : lastCallLine(caller);
        if (!memory.isEmpty()) {
            TextView row = text("🗂 " + memory, 12.5f, muted, false);
            row.setMaxLines(2);
            row.setEllipsize(TextUtils.TruncateAt.END);
            row.setPadding(0, dp(8), 0, 0);
            box.addView(row);
        }

        // الأزرار: المهم فقط
        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        actions.setGravity(Gravity.CENTER_VERTICAL);
        actions.setPadding(0, dp(12), 0, 0);
        String label = known ? caller.optString("name", "") : contact;
        View.OnClickListener mute = v -> {
            prefs.mute(phone, label == null || "null".equals(label) ? "" : label);
            hideCard();
            android.widget.Toast.makeText(this, "تمام، ما رح تطلع بطاقة لهالرقم. بترجعها من التطبيق ← الإعدادات.", android.widget.Toast.LENGTH_LONG).show();
        };
        if (firstOrderId != null) {
            String orderId = firstOrderId;
            actions.addView(button("افتح طلبها", dark, Color.parseColor("#F1DCB2"), v -> { hideCard(); openPanel(orderId, null); }),
                    new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            TextView quiet = text("🔕 لا تقترح\nلهالرقم", 11.5f, muted, false);
            quiet.setGravity(Gravity.CENTER);
            quiet.setPadding(dp(12), dp(4), dp(4), dp(4));
            quiet.setOnClickListener(mute);
            actions.addView(quiet);
        } else if (state != CARD_LOADING) {
            actions.addView(button("🔕 لا تقترح بطاقة لهذا الرقم", Color.parseColor("#EEF2EC"), dark, mute),
                    new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        }
        if (actions.getChildCount() > 0) box.addView(actions);

        if (card != null && cardFrame != null && card == cardFrame) {
            // نفس المكالمة: نحدّث محتوى البطاقة مكانها بلا وميض
            cardFrame.removeAllViews();
            cardFrame.addView(box);
            return;
        }
        hideCard();
        cardPhone = phone;
        FrameLayout frame = new FrameLayout(this);
        frame.addView(box);
        DisplayMetrics metrics = getResources().getDisplayMetrics();
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                Math.min(metrics.widthPixels - dp(24), dp(420)), WindowManager.LayoutParams.WRAP_CONTENT, overlayType(),
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
        params.y = Math.round(metrics.heightPixels * 0.28f);
        try {
            windows.addView(frame, params);
            card = frame;
            cardFrame = frame;
            frame.setAlpha(0f);
            frame.animate().alpha(1f).setDuration(120).start();
        } catch (Exception error) {
            card = null;
            cardFrame = null;
        }
        // لا تبقى للأبد إن لم تصل نهاية المكالمة
        main.postDelayed(() -> { if (card == frame) hideCard(); }, 15 * 60_000);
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
        cardFrame = null;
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

    /** الضغط على إشعار: النافذة الصغيرة ومعها نص الإشعار نفسه (ومحادثته إن وُجدت)، لا نافذة فاضية. */
    private PendingIntent noticeIntent(String key, String kind, String title, String body, String conversationId, String orderId, String phone) {
        return PendingIntent.getActivity(this, ("notice" + key).hashCode(),
                Inbox.openIntent(this, key, kind, title, body, conversationId, orderId, phone),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private PendingIntent panelIntent(String orderId, String conversationId) {
        Intent intent = orderId == null
                ? new Intent(this, MiniPanelActivity.class).putExtra(MiniPanelActivity.EXTRA_CONVERSATION, conversationId)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                : new Intent(this, PanelActivity.class).putExtra(PanelActivity.EXTRA_CONVERSATION, conversationId)
                .putExtra(PanelActivity.EXTRA_ORDER, orderId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(this, (orderId + "|" + conversationId).hashCode(), intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** زر «✓ …» يفتح ActionActivity الذي ينفّذ الاقتراح. */
    private PendingIntent actionIntent(JSONObject action, int notificationId, String conversationId) {
        String link = action.optString("link", "");
        Intent intent = new Intent(this, ActionActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION | Intent.FLAG_ACTIVITY_MULTIPLE_TASK)
                .putExtra(ActionActivity.EXTRA_ACTION_ID, action.optString("id"))
                .putExtra(ActionActivity.EXTRA_KIND, action.optString("kind"))
                .putExtra(ActionActivity.EXTRA_LINK, link.isEmpty() || "null".equals(link) ? null : link)
                .putExtra(ActionActivity.EXTRA_SUMMARY, action.optString("summary"))
                .putExtra(ActionActivity.EXTRA_NOTIFICATION_ID, notificationId)
                .putExtra(ActionActivity.EXTRA_CONVERSATION, conversationId);
        return PendingIntent.getActivity(this, ("act" + action.optString("id")).hashCode(), intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static String actionLabel(JSONObject action) {
        String kind = action.optString("kind");
        String summary = action.optString("summary", "نفّذ");
        if ("whatsapp_message".equals(kind)) return "واتساب ✓";
        if ("whatsapp_reply".equals(kind)) return "أرسل الرد ✓";
        return "✓ " + (summary.length() > 22 ? summary.substring(0, 21) + "…" : summary);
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

    @Override public void replied(String conversationId, String title, String text, JSONArray actions) {
        String body = TextUtils.isEmpty(text) ? "جاهز الملخص." : text;
        int id = conversationId.hashCode();
        StringBuilder proposed = new StringBuilder();
        String heading = title.startsWith("أمرك") ? title : title + " · ملخص المساعد";
        String key = "reply:" + conversationId + ":" + body.hashCode();
        Inbox.add(this, key, Inbox.KIND_REPLY, heading, body, conversationId, null, null, true);
        PendingIntent open = noticeIntent(key, Inbox.KIND_REPLY, heading, body, conversationId, null, null);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_sparkle)
                .setContentTitle(heading)
                .setContentText(body)
                .setAutoCancel(true)
                .setContentIntent(open);
        int buttons = 0;
        for (int i = 0; actions != null && i < actions.length(); i++) {
            JSONObject action = actions.optJSONObject(i);
            if (action == null || !"proposed".equals(action.optString("status"))) continue;
            proposed.append("\n▫️ ").append(action.optString("summary"));
            if (buttons < 2) { builder.addAction(0, actionLabel(action), actionIntent(action, id, conversationId)); buttons++; }
        }
        if (buttons > 0) builder.addAction(0, "افتح", open);
        String full = (body.length() > 600 ? body.substring(0, 600) + "…" : body) + (proposed.length() > 0 ? "\n\nاقتراحات:" + proposed : "");
        builder.setStyle(new NotificationCompat.BigTextStyle().bigText(full));
        post(id, builder);
        if (buttons > 0) main.post(badgeTick);
    }

    @Override public void failed(String conversationId, String title, String text) {
        String key = "failed:" + conversationId;
        Inbox.add(this, key, Inbox.KIND_FAILED, title, text, conversationId, null, null, true);
        post(conversationId.hashCode(), new NotificationCompat.Builder(this, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_sparkle)
                .setContentTitle(title)
                .setContentText(text)
                .setAutoCancel(true)
                .setContentIntent(noticeIntent(key, Inbox.KIND_FAILED, title, text, conversationId, null, null)));
    }
}

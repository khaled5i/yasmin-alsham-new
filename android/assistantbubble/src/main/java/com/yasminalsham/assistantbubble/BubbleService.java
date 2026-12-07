package com.yasminalsham.assistantbubble;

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
        if (!prefs.serviceEnabled()) { stopSelf(); return START_NOT_STICKY; }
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
            if (Auth.isLinked(BubbleService.this)) worker.execute(BubbleService.this::refreshBadge);
            main.postDelayed(this, BADGE_MS);
        }
    };

    private void refreshBadge() {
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
                post(BRIEF_NOTIFICATION_ID, new NotificationCompat.Builder(this, CHANNEL_CALLS)
                        .setSmallIcon(R.drawable.ic_sparkle)
                        .setContentTitle("صباح الخير ☀️ المهم اليوم")
                        .setContentText(first)
                        .setStyle(new NotificationCompat.BigTextStyle().bigText(body.toString()))
                        .setAutoCancel(true)
                        .setContentIntent(panelIntent(null)));
            } catch (Exception error) {
                prefs.setLastBriefDate(""); // نعيد المحاولة مع فتح القفل التالي
            }
        });
    }

    private void digestReady(JSONObject digest) {
        String conversationId = digest.optString("conversationId");
        String preview = digest.optString("preview", "");
        post(DIGEST_NOTIFICATION_ID, new NotificationCompat.Builder(this, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_sparkle)
                .setContentTitle("📊 تحليل مكالمات الأسبوع جاهز")
                .setContentText(preview.isEmpty() || "null".equals(preview) ? "شو سألوا الزبونات هالأسبوع وشو منحسّن" : preview)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(preview.isEmpty() || "null".equals(preview) ? "افتحه لتشوف التحليل." : preview))
                .setAutoCancel(true)
                .setContentIntent(panelIntent(conversationId)));
    }

    // ------------------------------------------------------------------ مكالمة فائتة

    private void missedCall(String phone) {
        if (phone == null || phone.trim().isEmpty() || !prefs.missedCalls()) return;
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
        PendingIntent call = PendingIntent.getActivity(this, id + 1, new Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + dial))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_sparkle)
                .setContentTitle("اتصلت " + name + " وما رديت")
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

    private void lookupCaller(String phone, String direction, boolean test) {
        if (phone == null || phone.trim().isEmpty()) return;
        if ((!prefs.callerCard() && !test) || !Settings.canDrawOverlays(this)) return;
        if (!test && phone.equals(cardPhone) && card != null) return; // الحدث يصل مرتين أحيانًا
        cardPhone = phone;
        worker.execute(() -> {
            try {
                JSONObject caller = Api.caller(this, phone);
                // رقم مو بالنظام: بطاقة «رقم غير مسجّل بالنظام» (مع اسمه بجهاتي إن وُجد)
                String contact = Api.isCustomer(caller) ? "" : CallRecordings.contactName(this, phone);
                main.post(() -> showCard(caller, phone, direction, contact));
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

    private void showCard(JSONObject caller, String phone, String direction, String contact) {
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
        if (!Api.isCustomer(caller)) {
            boolean named = contact != null && !contact.isEmpty();
            box.addView(text(named ? contact : CallRecordings.displayPhone(phone), 19, dark, true));
            if (named) box.addView(text(CallRecordings.displayPhone(phone), 13, muted, false));
            TextView unknown = text("⚠ رقم غير مسجّل بالنظام", 14, Color.parseColor("#8A5A12"), true);
            unknown.setPadding(dp(12), dp(7), dp(12), dp(7));
            GradientDrawable pill = new GradientDrawable();
            pill.setColor(Color.parseColor("#FFF3DC"));
            pill.setCornerRadius(dp(12));
            unknown.setBackground(pill);
            LinearLayout.LayoutParams pillParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            pillParams.topMargin = dp(8);
            box.addView(unknown, pillParams);
            TextView hint = text("ما إلها طلبات ولا تعديلات.", 13, muted, false);
            hint.setPadding(0, dp(6), 0, 0);
            box.addView(hint);
            String memory = caller == null ? "" : lastCallLine(caller);
            if (!memory.isEmpty()) {
                TextView row = text("🗂 " + memory, 13, muted, false);
                row.setMaxLines(3);
                row.setEllipsize(TextUtils.TruncateAt.END);
                row.setPadding(0, dp(6), 0, 0);
                box.addView(row);
            }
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
            String memory = lastCallLine(caller);
            if (!memory.isEmpty()) {
                TextView row = text("🗂 " + memory, 13, muted, false);
                row.setMaxLines(3);
                row.setEllipsize(TextUtils.TruncateAt.END);
                row.setPadding(dp(10), dp(8), dp(10), dp(8));
                GradientDrawable note = new GradientDrawable();
                note.setColor(Color.parseColor("#F4F7F2"));
                note.setCornerRadius(dp(10));
                row.setBackground(note);
                LinearLayout.LayoutParams spaced = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                spaced.topMargin = dp(8);
                box.addView(row, spaced);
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

    private PendingIntent panelIntent(String conversationId) { return panelIntent(null, conversationId); }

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
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_sparkle)
                .setContentTitle(title.startsWith("أمرك") ? title : title + " · ملخص المساعد")
                .setContentText(body)
                .setAutoCancel(true)
                .setContentIntent(panelIntent(conversationId));
        int buttons = 0;
        for (int i = 0; actions != null && i < actions.length(); i++) {
            JSONObject action = actions.optJSONObject(i);
            if (action == null || !"proposed".equals(action.optString("status"))) continue;
            proposed.append("\n▫️ ").append(action.optString("summary"));
            if (buttons < 2) { builder.addAction(0, actionLabel(action), actionIntent(action, id, conversationId)); buttons++; }
        }
        if (buttons > 0) builder.addAction(0, "افتح", panelIntent(conversationId));
        String full = (body.length() > 600 ? body.substring(0, 600) + "…" : body) + (proposed.length() > 0 ? "\n\nاقتراحات:" + proposed : "");
        builder.setStyle(new NotificationCompat.BigTextStyle().bigText(full));
        post(id, builder);
        if (buttons > 0) main.post(badgeTick);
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

package com.yasminalsham.shop.bubble;

import com.yasminalsham.shop.R;

import android.Manifest;
import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.animation.DecelerateInterpolator;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

import java.io.File;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * نافذة المساعد الصغيرة (كبسة على الفقاعة): بطاقة تطلع من تحت فوق أي تطلع، أصلية بلا موقع، فتفتح فورًا.
 * فيها: «المهم هلق» وأسئلة جاهزة، المحادثة (فقاعات)، اقتراحات المساعد بزر «تنفيذ/لا»، روابط الطلبات،
 * كتابة أو مايك، و«إيقاف» أثناء الرد. نفس مسارات الموقع (/api/assistant/chat و actions و briefing).
 * فتح طلب أو «المحادثة الكاملة» ⇒ PanelActivity (صفحة الموقع)، لأن نافذة الطلب نفسها بالموقع.
 */
public final class MiniPanelActivity extends Activity implements VoiceRecorder.Listener {
    static final String EXTRA_CONVERSATION = "conversation";
    /** الإشعار اللي انضغط (أو عنصر من سجل الإشعارات): يُعرض نصه أعلى النافذة بدل نافذة فاضية. */
    static final String EXTRA_NOTICE_KEY = "notice_key";
    static final String EXTRA_NOTICE_KIND = "notice_kind";
    static final String EXTRA_NOTICE_TITLE = "notice_title";
    static final String EXTRA_NOTICE_BODY = "notice_body";
    static final String EXTRA_NOTICE_ORDER = "notice_order";
    static final String EXTRA_NOTICE_PHONE = "notice_phone";
    private static final long FRESH_MS = 3 * 60 * 60_000L;
    private static final long POLL_MS = 1_500;
    private static final int REQUEST_MIC = 42;
    private static final String[] QUICK = {
            "شو بروفات اليوم؟", "مين ما رديناله بالواتساب؟", "مبيعات اليوم", "شو الطلبات المتأخرة؟", "مين الخياط الأقل ضغط؟",
    };

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private Ui ui;
    private VoiceRecorder recorder;

    private LinearLayout sheet;
    private LinearLayout list;
    private ScrollView scroll;
    private TextView status;
    private TextView newChat;
    private LinearLayout inputBar;
    private LinearLayout recordBar;
    private TextView recordText;
    private TextView recordDot;
    private EditText input;
    private TextView sendButton;

    private String conversationId;
    private JSONArray messages = new JSONArray();
    private JSONArray briefing;
    private boolean online = true;
    private boolean loading = true;
    private boolean sending;
    private boolean closing;
    private String rendered = "";
    private boolean notLinked;
    /** الإشعار المعروض أعلى النافذة (null = لا شيء). */
    private JSONObject notice;
    /** فشل تحميل المحادثة المطلوبة: رسالة + زر «حاول مرة ثانية» بدل شاشة فاضية. */
    private String loadError;
    private final List<ObjectAnimator> pulses = new ArrayList<>();

    // ------------------------------------------------------------------ دورة الحياة

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        ui = new Ui(this);
        recorder = new VoiceRecorder(this, this);
        build();
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::close);
        }
        open(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        open(intent);
    }

    @Override protected void onResume() {
        super.onResume();
        if (notLinked && Auth.isLinked(this)) open(getIntent());
        else if (conversationId != null && waiting()) poll();
    }

    @Override protected void onPause() {
        super.onPause();
        main.removeCallbacks(pollTask);
        if (recorder.isRecording()) { recorder.cancel(); showInput(); }
    }

    @Override protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        recorder.cancel();
        io.shutdownNow();
        super.onDestroy();
    }

    /** أندرويد 12 وأقدم فقط؛ الأحدث عبر OnBackInvokedDispatcher. */
    @SuppressLint("GestureBackNavigation")
    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() { close(); }

    private void close() {
        if (closing) return;
        closing = true;
        recorder.cancel();
        sheet.animate().translationY(sheet.getHeight() + ui.dp(40)).setDuration(180).withEndAction(this::finish).start();
    }

    private void open(Intent intent) {
        notLinked = !Auth.isLinked(this);
        if (notLinked) { loading = false; renderNotLinked(); return; }
        inputBar.setVisibility(View.VISIBLE);
        String requested = intent.getStringExtra(EXTRA_CONVERSATION);
        notice = readNotice(intent);
        if (notice != null) Inbox.markRead(this, notice.optString("key"));
        // إشعار بلا محادثة (تنبيه، ملخص الصبح، مكالمة فائتة): نعرض الإشعار نفسه بنافذة جديدة، لا آخر محادثة.
        boolean noticeOnly = notice != null && requested == null;
        main.removeCallbacks(pollTask);
        loadError = null;
        loading = true;
        if (noticeOnly) { conversationId = null; messages = new JSONArray(); }
        render();
        io.execute(() -> {
            try {
                JSONObject data = Api.chat(this, requested);
                JSONArray loaded = data.optJSONArray("messages");
                String id = data.optString("conversationId", "");
                boolean fresh = !noticeOnly && (requested != null || loaded != null && loaded.length() > 0 && isFresh(loaded));
                main.post(() -> {
                    loading = false;
                    online = data.optBoolean("assistantOnline", true);
                    if (fresh && !id.isEmpty() && !"null".equals(id)) {
                        conversationId = id;
                        messages = loaded == null ? new JSONArray() : loaded;
                    } else {
                        conversationId = null;
                        messages = new JSONArray();
                    }
                    render();
                    if (waiting()) poll();
                    if (messages.length() == 0) loadBriefing();
                });
            } catch (Exception error) {
                main.post(() -> {
                    loading = false;
                    // محادثة مطلوبة ما انحمّلت: نقول ليش ونعطي زر إعادة، والإشعار نفسه يبقى ظاهر.
                    if (requested != null) loadError = Api.friendly(error);
                    else toast(Api.friendly(error));
                    render();
                });
            }
        });
    }

    private static JSONObject readNotice(Intent intent) {
        String title = intent.getStringExtra(EXTRA_NOTICE_TITLE);
        String body = intent.getStringExtra(EXTRA_NOTICE_BODY);
        if (Inbox.empty(title) && Inbox.empty(body)) return null;
        try {
            return new JSONObject()
                    .put("key", Inbox.clean(intent.getStringExtra(EXTRA_NOTICE_KEY)))
                    .put("kind", Inbox.clean(intent.getStringExtra(EXTRA_NOTICE_KIND)))
                    .put("title", Inbox.clean(title)).put("body", Inbox.clean(body))
                    .put("orderId", Inbox.clean(intent.getStringExtra(EXTRA_NOTICE_ORDER)))
                    .put("phone", Inbox.clean(intent.getStringExtra(EXTRA_NOTICE_PHONE)));
        } catch (Exception error) {
            return null;
        }
    }

    /** آخر رسالة خلال 3 ساعات: نكمل نفس المحادثة؛ أقدم: نبدأ من جديد. */
    private static boolean isFresh(JSONArray loaded) {
        try {
            String last = loaded.getJSONObject(loaded.length() - 1).optString("created_at");
            return System.currentTimeMillis() - OffsetDateTime.parse(last).toInstant().toEpochMilli() < FRESH_MS;
        } catch (Exception error) {
            return false;
        }
    }

    private void loadBriefing() {
        if (briefing != null) return;
        io.execute(() -> {
            try {
                JSONArray items = Api.briefing(this);
                main.post(() -> { briefing = items; if (messages.length() == 0) render(); });
            } catch (Exception ignored) { /* «المهم هلق» اختياري */ }
        });
    }

    // ------------------------------------------------------------------ البناء

    private void build() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#59000000"));
        root.setOnClickListener(v -> close());

        sheet = ui.sheet();
        sheet.setPadding(ui.dp(16), ui.dp(10), ui.dp(16), ui.dp(12));
        sheet.addView(ui.handle());
        sheet.addView(header());

        int maxHeight = Math.round(getResources().getDisplayMetrics().heightPixels * 0.66f);
        scroll = new ScrollView(this) {
            @Override protected void onMeasure(int widthSpec, int heightSpec) {
                int available = MeasureSpec.getSize(heightSpec);
                int limit = MeasureSpec.getMode(heightSpec) == MeasureSpec.UNSPECIFIED ? maxHeight : Math.min(maxHeight, available);
                super.onMeasure(widthSpec, MeasureSpec.makeMeasureSpec(limit, MeasureSpec.AT_MOST));
            }
        };
        scroll.setVerticalScrollBarEnabled(false);
        scroll.setOverScrollMode(View.OVER_SCROLL_NEVER);
        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        list.setPadding(0, ui.dp(6), 0, ui.dp(10));
        scroll.addView(list);
        LinearLayout.LayoutParams scrollParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        sheet.addView(scroll, scrollParams);

        sheet.addView(inputBar());
        sheet.addView(recordBar());

        root.addView(sheet, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM));
        ui.fitBottomInsets(root, sheet);
        setContentView(root);

        sheet.setTranslationY(ui.dp(500));
        sheet.post(() -> sheet.animate().translationY(0).setDuration(260).setInterpolator(new DecelerateInterpolator(2f)).start());
    }

    private View header() {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(0, 0, 0, ui.dp(8));

        FrameLayout avatar = new FrameLayout(this);
        avatar.setBackgroundResource(R.drawable.bubble_bg);
        ImageView sparkle = new ImageView(this);
        sparkle.setImageResource(R.drawable.ic_sparkle);
        int pad = ui.dp(9);
        sparkle.setPadding(pad, pad, pad, pad);
        avatar.addView(sparkle, new FrameLayout.LayoutParams(ui.dp(42), ui.dp(42)));
        row.addView(avatar, new LinearLayout.LayoutParams(ui.dp(42), ui.dp(42)));

        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        titles.setPadding(ui.dp(10), 0, ui.dp(10), 0);
        titles.addView(ui.text("مساعد ياسمين", 17, Ui.DARK, true));
        status = ui.text("", 12, Ui.GREEN, false);
        titles.addView(status);
        row.addView(titles, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

        newChat = ui.iconButton("＋", Ui.SOFT, Ui.DARK, 36, v -> startNewChat());
        newChat.setContentDescription("محادثة جديدة");
        row.addView(newChat, iconParams());
        TextView full = ui.iconButton("⤢", Ui.SOFT, Ui.DARK, 36, v -> openFull(null));
        full.setContentDescription("المحادثة الكاملة");
        row.addView(full, iconParams());
        TextView x = ui.iconButton("✕", Ui.SOFT, Ui.DARK, 36, v -> close());
        x.setContentDescription("إغلاق");
        row.addView(x, iconParams());
        return row;
    }

    private LinearLayout.LayoutParams iconParams() {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(ui.dp(36), ui.dp(36));
        params.setMarginStart(ui.dp(6));
        return params;
    }

    private View inputBar() {
        inputBar = new LinearLayout(this);
        inputBar.setOrientation(LinearLayout.HORIZONTAL);
        inputBar.setGravity(Gravity.BOTTOM);
        inputBar.setPadding(0, ui.dp(6), 0, 0);

        input = new EditText(this);
        input.setHint("اكتب سؤالك…");
        input.setHintTextColor(Color.parseColor("#93A59C"));
        input.setTextColor(Ui.DARK);
        input.setTextSize(15);
        input.setTextDirection(View.TEXT_DIRECTION_ANY_RTL);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setMaxLines(4);
        input.setImeOptions(EditorInfo.IME_ACTION_SEND);
        input.setBackground(ui.round(Color.WHITE, 24, Ui.LINE));
        input.setPadding(ui.dp(16), ui.dp(11), ui.dp(16), ui.dp(11));
        input.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_SEND) { sendTyped(); return true; }
            return false;
        });
        input.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable s) { updateSendButton(); }
        });
        inputBar.addView(input, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

        sendButton = ui.iconButton("🎙", Ui.GREEN, Color.WHITE, 46, v -> {
            if (input.getText().toString().trim().isEmpty()) startMic();
            else sendTyped();
        });
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(ui.dp(46), ui.dp(46));
        params.setMarginStart(ui.dp(8));
        inputBar.addView(sendButton, params);
        return inputBar;
    }

    private void updateSendButton() {
        boolean typed = !input.getText().toString().trim().isEmpty();
        sendButton.setText(typed ? "➤" : "🎙");
        sendButton.setRotation(typed ? 180 : 0); // السهم لليسار (اتجاه الإرسال بالعربي)
        sendButton.setBackground(ui.circle(typed ? Ui.DARK : Ui.GREEN));
        sendButton.setTextColor(typed ? Ui.GOLD_LIGHT : Color.WHITE);
        sendButton.setContentDescription(typed ? "إرسال" : "احكي");
    }

    private View recordBar() {
        recordBar = new LinearLayout(this);
        recordBar.setOrientation(LinearLayout.HORIZONTAL);
        recordBar.setGravity(Gravity.CENTER_VERTICAL);
        recordBar.setPadding(ui.dp(12), ui.dp(8), ui.dp(8), ui.dp(8));
        recordBar.setBackground(ui.round(Color.WHITE, 26, Ui.LINE));
        recordBar.setVisibility(View.GONE);

        recordDot = ui.iconButton("", Ui.RED, Color.WHITE, 14, null);
        recordBar.addView(recordDot, new LinearLayout.LayoutParams(ui.dp(14), ui.dp(14)));
        recordText = ui.text("عم اسمعك… احكي وبيوقف لحاله", 14, Ui.DARK, true);
        recordText.setPadding(ui.dp(10), 0, ui.dp(10), 0);
        recordBar.addView(recordText, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        recordBar.addView(ui.chip("إرسال", Ui.DARK, Ui.GOLD_LIGHT, 0, v -> recorder.stop()));
        TextView cancel = ui.iconButton("✕", Ui.SOFT, Ui.DARK, 34, v -> { recorder.cancel(); showInput(); });
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(ui.dp(34), ui.dp(34));
        params.setMarginStart(ui.dp(6));
        recordBar.addView(cancel, params);
        return recordBar;
    }

    // ------------------------------------------------------------------ العرض

    private boolean waiting() {
        for (int i = 0; i < messages.length(); i++) {
            JSONObject message = messages.optJSONObject(i);
            if (message != null && "user".equals(message.optString("role"))) {
                String state = message.optString("status");
                if ("pending".equals(state) || "processing".equals(state)) return true;
            }
        }
        return false;
    }

    private void render() {
        String snapshot = loading + "|" + online + "|" + messages + "|" + (briefing == null ? "" : briefing.length())
                + "|" + notice + "|" + loadError;
        if (snapshot.equals(rendered)) return;
        rendered = snapshot;
        for (ObjectAnimator animator : pulses) animator.cancel();
        pulses.clear();
        boolean wait = waiting();
        status.setText(wait ? "● عم يكتب…" : online ? "● جاهز" : "● كمبيوتر المساعد مطفي");
        status.setTextColor(wait ? Ui.GOLD : online ? Ui.GREEN : Ui.AMBER);
        newChat.setVisibility(messages.length() > 0 || notice != null ? View.VISIBLE : View.GONE);

        list.removeAllViews();
        // الإشعار اللي انضغط: فوق، إلا إذا محادثته انفتحت وفيها الرد نفسه.
        boolean showNotice = notice != null && (messages.length() == 0 || loadError != null
                || !Inbox.KIND_REPLY.equals(notice.optString("kind")));
        if (showNotice) list.addView(noticeCard(notice));
        if (loadError != null) list.addView(errorCard(loadError));
        if (!online && messages.length() == 0) list.addView(banner("كمبيوتر المساعد مطفي هلق؛ سؤالك بيستنى لحد ما يشتغل."));
        if (loading) {
            TextView dots = ui.text("● ● ●", 16, Ui.MUTED, true);
            dots.setGravity(Gravity.CENTER);
            dots.setPadding(0, ui.dp(30), 0, ui.dp(30));
            pulse(dots);
            list.addView(dots, matchWidth());
        } else if (messages.length() == 0 && loadError == null) {
            renderWelcome(showNotice);
        } else {
            for (int i = 0; i < messages.length(); i++) renderMessage(messages.optJSONObject(i));
            if (wait) list.addView(typing());
        }
        scroll.post(() -> scroll.fullScroll(View.FOCUS_DOWN));
    }

    private LinearLayout.LayoutParams matchWidth() {
        return new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    }

    private View banner(String message) {
        TextView view = ui.text(message, 12.5f, Ui.AMBER, false);
        view.setBackground(ui.round(Color.parseColor("#FFF6E5"), 12));
        view.setPadding(ui.dp(12), ui.dp(8), ui.dp(12), ui.dp(8));
        LinearLayout.LayoutParams params = matchWidth();
        params.bottomMargin = ui.dp(8);
        view.setLayoutParams(params);
        return view;
    }

    private void renderNotLinked() {
        rendered = "";
        status.setText("● مو مربوط");
        status.setTextColor(Ui.AMBER);
        newChat.setVisibility(View.GONE);
        list.removeAllViews();
        TextView title = ui.text("خطوة وحدة وبتخلص 🔐", 20, Ui.DARK, true);
        title.setPadding(0, ui.dp(8), 0, ui.dp(4));
        list.addView(title);
        list.addView(ui.text("سجّل دخولك بالموقع مرة وحدة، وبعدها النافذة الصغيرة بتشتغل لحالها.", 14, Ui.MUTED, false));
        TextView login = ui.button("سجّل دخول", Ui.DARK, Ui.GOLD_LIGHT, v -> openFull(null));
        LinearLayout.LayoutParams params = matchWidth();
        params.topMargin = ui.dp(16);
        list.addView(login, params);
        inputBar.setVisibility(View.GONE);
    }

    private void renderWelcome(boolean afterNotice) {
        if (!afterNotice) {
            TextView hello = ui.text("أهلين 👋", 22, Ui.DARK, true);
            hello.setPadding(0, ui.dp(4), 0, 0);
            list.addView(hello);
            TextView sub = ui.text("اسألني عن أي طلب أو زبونة، أو احكيلي شو بدك نعمل.", 14, Ui.MUTED, false);
            sub.setPadding(0, ui.dp(2), 0, ui.dp(14));
            list.addView(sub);
        }

        if (briefing != null && briefing.length() > 0) {
            list.addView(sectionLabel("المهم هلق"));
            for (int i = 0; i < briefing.length() && i < 5; i++) {
                JSONObject item = briefing.optJSONObject(i);
                if (item != null) list.addView(briefingCard(item));
            }
        }
        list.addView(sectionLabel("اسأل بسرعة"));
        HorizontalScrollView strip = new HorizontalScrollView(this);
        strip.setHorizontalScrollBarEnabled(false);
        LinearLayout chips = new LinearLayout(this);
        chips.setOrientation(LinearLayout.HORIZONTAL);
        chips.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        for (String question : QUICK) {
            TextView chip = ui.chip(question, Color.WHITE, Ui.DARK, Ui.LINE, v -> send(question));
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            params.setMarginEnd(ui.dp(8));
            chips.addView(chip, params);
        }
        strip.addView(chips);
        list.addView(strip, matchWidth());
    }

    /** بطاقة الإشعار نفسه: عنوانه ونصه كاملًا، وأزرار حسب وجهته (طلب، رقم) و«اسأل المساعد». */
    private View noticeCard(JSONObject item) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(ui.round(Color.WHITE, 18, Ui.GOLD_LIGHT));
        card.setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(12));

        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        TextView label = ui.text("🔔 الإشعار", 12, Ui.GOLD, true);
        top.addView(label, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        TextView x = ui.iconButton("✕", Ui.SOFT, Ui.MUTED, 26, v -> { notice = null; rendered = ""; render(); });
        x.setContentDescription("إخفاء الإشعار");
        top.addView(x, new LinearLayout.LayoutParams(ui.dp(26), ui.dp(26)));
        card.addView(top);

        String title = item.optString("title");
        if (!title.isEmpty()) {
            TextView head = ui.text(title, 16, Ui.DARK, true);
            head.setPadding(0, ui.dp(4), 0, 0);
            card.addView(head);
        }
        String body = item.optString("body");
        if (!body.isEmpty()) {
            TextView text = ui.text(body, 14, Ui.DARK, false);
            text.setTextIsSelectable(true);
            text.setPadding(0, ui.dp(6), 0, 0);
            card.addView(text);
        }

        LinearLayout buttons = new LinearLayout(this);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        buttons.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        String orderId = item.optString("orderId");
        String phone = item.optString("phone");
        if (!orderId.isEmpty()) buttons.addView(ui.chip("📋 افتح الطلب", Ui.DARK, Ui.GOLD_LIGHT, 0, v -> openOrder(orderId)), chipParams());
        if (!phone.isEmpty()) {
            buttons.addView(ui.chip("📞 اتصل", Color.parseColor("#E9F3EC"), Ui.GREEN, 0, v -> {
                try { startActivity(Reminders.dialIntent(phone)); } catch (Exception error) { toast("ما انفتح الهاتف."); }
            }), chipParams());
            buttons.addView(ui.chip("واتساب", Color.parseColor("#E9F3EC"), Ui.GREEN, 0, v -> {
                try { startActivity(Reminders.whatsappIntent(phone)); } catch (Exception error) { toast("ما في واتساب على الجوال."); }
            }), chipParams());
        }
        if (!Inbox.KIND_REPLY.equals(item.optString("kind"))) {
            String question = "بخصوص هالإشعار: «" + title + "»" + (body.isEmpty() ? "" : "\n" + body) + "\nشو لازم أعمل؟";
            buttons.addView(ui.chip("✨ اسأل المساعد", Ui.SOFT, Ui.DARK, 0, v -> {
                if (send(question.length() > 1800 ? question.substring(0, 1800) : question)) notice = null;
            }), chipParams());
        }
        if (buttons.getChildCount() > 0) {
            HorizontalScrollView strip = new HorizontalScrollView(this);
            strip.setHorizontalScrollBarEnabled(false);
            strip.addView(buttons);
            strip.setPadding(0, ui.dp(10), 0, 0);
            card.addView(strip, matchWidth());
        }
        LinearLayout.LayoutParams params = matchWidth();
        params.bottomMargin = ui.dp(10);
        card.setLayoutParams(params);
        return card;
    }

    private View errorCard(String message) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(ui.round(Color.parseColor("#FFF6E5"), 16));
        card.setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(12));
        card.addView(ui.text("ما انفتحت المحادثة: " + message, 13.5f, Ui.AMBER, true));
        TextView retry = ui.chip("حاول مرة ثانية", Ui.DARK, Ui.GOLD_LIGHT, 0, v -> open(getIntent()));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = ui.dp(10);
        card.addView(retry, params);
        LinearLayout.LayoutParams outer = matchWidth();
        outer.bottomMargin = ui.dp(10);
        card.setLayoutParams(outer);
        return card;
    }

    private View sectionLabel(String label) {
        TextView view = ui.text(label, 12.5f, Ui.GOLD, true);
        view.setPadding(ui.dp(2), ui.dp(6), 0, ui.dp(6));
        return view;
    }

    private View briefingCard(JSONObject item) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.HORIZONTAL);
        card.setGravity(Gravity.CENTER_VERTICAL);
        card.setBackground(ui.round(Color.WHITE, 16, Ui.LINE));
        card.setPadding(ui.dp(12), ui.dp(11), ui.dp(12), ui.dp(11));
        View dot = new View(this);
        dot.setBackground(ui.circle("alert".equals(item.optString("tone")) ? Ui.RED : Ui.GREEN));
        card.addView(dot, new LinearLayout.LayoutParams(ui.dp(8), ui.dp(8)));
        TextView text = ui.text(item.optString("text"), 14, Ui.DARK, false);
        text.setPadding(ui.dp(10), 0, ui.dp(6), 0);
        card.addView(text, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        String ask = item.optString("ask", "");
        if (!ask.isEmpty() && !"null".equals(ask)) {
            card.addView(ui.text("‹", 20, Ui.MUTED, true));
            card.setOnClickListener(v -> send(ask));
        }
        LinearLayout.LayoutParams params = matchWidth();
        params.bottomMargin = ui.dp(8);
        card.setLayoutParams(params);
        return card;
    }

    private void renderMessage(JSONObject message) {
        if (message == null) return;
        String role = message.optString("role");
        String content = message.optString("content", "");
        int maxWidth = Math.round(getResources().getDisplayMetrics().widthPixels * 0.78f);

        if ("user".equals(role)) {
            if (content.startsWith("📞") || content.startsWith("📊")) {
                TextView pill = ui.text(content, 12.5f, Ui.MUTED, true);
                pill.setGravity(Gravity.CENTER);
                pill.setBackground(ui.round(Ui.SOFT, 14));
                pill.setPadding(ui.dp(12), ui.dp(6), ui.dp(12), ui.dp(6));
                LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                params.gravity = Gravity.CENTER_HORIZONTAL;
                params.topMargin = ui.dp(6);
                params.bottomMargin = ui.dp(6);
                list.addView(pill, params);
            } else {
                TextView bubble = ui.text(content, 15, Color.parseColor("#FBF6EA"), false);
                bubble.setMaxWidth(maxWidth);
                bubble.setBackground(ui.round(Ui.DARK, 18));
                bubble.setPadding(ui.dp(14), ui.dp(9), ui.dp(14), ui.dp(9));
                list.addView(aligned(bubble, Gravity.START));
            }
            if ("failed".equals(message.optString("status"))) {
                TextView error = ui.text("⚠ " + message.optString("error", "ما انبعت"), 12, Ui.RED, false);
                error.setPadding(ui.dp(6), ui.dp(2), ui.dp(6), 0);
                list.addView(aligned(error, Gravity.START));
            }
            return;
        }

        TextView bubble = ui.text(content, 15, Ui.DARK, false);
        bubble.setMaxWidth(maxWidth);
        bubble.setTextIsSelectable(true);
        bubble.setBackground(ui.round(Color.WHITE, 18, Ui.LINE));
        bubble.setPadding(ui.dp(14), ui.dp(10), ui.dp(14), ui.dp(10));
        list.addView(aligned(bubble, Gravity.END));

        // روابط الطلبات + «افتحلي» ⇒ نافذة الطلب بالموقع
        LinearLayout chips = new LinearLayout(this);
        chips.setOrientation(LinearLayout.HORIZONTAL);
        chips.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        JSONArray links = message.optJSONArray("orderLinks");
        StringBuilder seen = new StringBuilder("|");
        for (int i = 0; links != null && i < links.length() && i < 4; i++) {
            JSONObject link = links.optJSONObject(i);
            if (link == null) continue;
            String id = link.optString("id");
            seen.append(id).append('|');
            chips.addView(orderChip("📋 الطلب " + link.optString("number"), id), chipParams());
        }
        JSONObject screen = message.optJSONObject("screen");
        if (screen != null && "order".equals(screen.optString("kind")) && !seen.toString().contains("|" + screen.optString("id") + "|")) {
            chips.addView(orderChip("افتح الطلب " + screen.optString("number"), screen.optString("id")), chipParams());
        }
        if (chips.getChildCount() > 0) {
            HorizontalScrollView strip = new HorizontalScrollView(this);
            strip.setHorizontalScrollBarEnabled(false);
            strip.addView(chips);
            strip.setPadding(0, ui.dp(6), 0, 0);
            list.addView(strip, matchWidth());
        }

        JSONArray actions = message.optJSONArray("actions");
        for (int i = 0; actions != null && i < actions.length(); i++) {
            JSONObject action = actions.optJSONObject(i);
            if (action != null) list.addView(actionCard(action));
        }
        View gap = new View(this);
        list.addView(gap, new LinearLayout.LayoutParams(1, ui.dp(6)));
    }

    private LinearLayout.LayoutParams chipParams() {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.setMarginEnd(ui.dp(8));
        return params;
    }

    private View orderChip(String label, String orderId) {
        return ui.chip(label, Color.parseColor("#E9F3EC"), Ui.GREEN, 0, v -> openOrder(orderId));
    }

    private View aligned(View child, int gravity) {
        LinearLayout row = new LinearLayout(this);
        row.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        row.setGravity(gravity);
        row.setPadding(0, ui.dp(4), 0, ui.dp(2));
        row.addView(child, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        row.setLayoutParams(matchWidth());
        return row;
    }

    private View actionCard(JSONObject action) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(ui.round(Color.parseColor("#FFF9EE"), 16, Ui.GOLD_LIGHT));
        card.setPadding(ui.dp(12), ui.dp(10), ui.dp(12), ui.dp(10));
        String kind = action.optString("kind");
        String state = action.optString("status");
        String result = action.optString("result", "");
        if ("null".equals(result)) result = "";

        card.addView(ui.text("✨ " + action.optString("summary"), 14, Ui.DARK, true));
        if ("proposed".equals(state)) {
            LinearLayout buttons = new LinearLayout(this);
            buttons.setOrientation(LinearLayout.HORIZONTAL);
            buttons.setPadding(0, ui.dp(10), 0, 0);
            String label = "whatsapp_message".equals(kind) ? "افتح واتساب" : "whatsapp_reply".equals(kind) ? "أرسل الرد" : "تنفيذ";
            TextView go = ui.button(label, Ui.DARK, Ui.GOLD_LIGHT, null);
            TextView no = ui.button("لا", Color.WHITE, Ui.DARK, null);
            no.setBackground(ui.round(Color.WHITE, 14, Ui.LINE));
            go.setOnClickListener(v -> decide(action, "execute", go, no));
            no.setOnClickListener(v -> decide(action, "reject", go, no));
            buttons.addView(go, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 2f));
            buttons.addView(new View(this), new LinearLayout.LayoutParams(ui.dp(8), 1));
            buttons.addView(no, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            card.addView(buttons);
        } else {
            String line = "executed".equals(state) ? "✓ تم" + (result.isEmpty() ? "" : " · " + result)
                    : "rejected".equals(state) ? "انلغى" : "ما انفّذ" + (result.isEmpty() ? "" : ": " + result);
            TextView done = ui.text(line, 13, "executed".equals(state) ? Ui.GREEN : "rejected".equals(state) ? Ui.MUTED : Ui.RED, true);
            done.setPadding(0, ui.dp(6), 0, 0);
            card.addView(done);
        }
        LinearLayout.LayoutParams params = matchWidth();
        params.topMargin = ui.dp(8);
        card.setLayoutParams(params);
        return card;
    }

    private View typing() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.HORIZONTAL);
        box.setGravity(Gravity.CENTER_VERTICAL);
        box.setBackground(ui.round(Color.WHITE, 18, Ui.LINE));
        box.setPadding(ui.dp(14), ui.dp(9), ui.dp(10), ui.dp(9));
        TextView dots = ui.text("● ● ●", 11, Ui.GOLD, true);
        pulse(dots);
        box.addView(dots);
        String progress = "عم يفكّر…";
        for (int i = messages.length() - 1; i >= 0; i--) {
            JSONObject message = messages.optJSONObject(i);
            String value = message == null ? "" : message.optString("progress", "");
            if (!value.isEmpty() && !"null".equals(value)) { progress = value; break; }
        }
        TextView text = ui.text(progress, 13, Ui.MUTED, false);
        text.setPadding(ui.dp(8), 0, ui.dp(10), 0);
        box.addView(text);
        TextView stop = ui.chip("إيقاف", Ui.SOFT, Ui.DARK, 0, v -> stopReply());
        box.addView(stop);
        return aligned(box, Gravity.END);
    }

    private void pulse(View view) {
        ObjectAnimator animator = ObjectAnimator.ofFloat(view, View.ALPHA, 0.25f, 1f);
        animator.setDuration(650);
        animator.setRepeatMode(ValueAnimator.REVERSE);
        animator.setRepeatCount(ValueAnimator.INFINITE);
        animator.start();
        pulses.add(animator);
    }

    // ------------------------------------------------------------------ أفعال

    private void sendTyped() {
        String text = input.getText().toString().trim();
        if (text.isEmpty()) return;
        if (send(text)) input.setText("");
    }

    private boolean send(String text) {
        if (!Auth.isLinked(this)) { renderNotLinked(); return false; }
        if (sending || waiting()) { toast("استنى يخلص الرد اللي قبله."); return false; }
        sending = true;
        try {
            messages.put(new JSONObject().put("role", "user").put("content", text).put("status", "pending").put("id", "local"));
        } catch (Exception ignored) { /* */ }
        render();
        String target = conversationId;
        io.execute(() -> {
            try {
                JSONObject data = Api.ask(this, text.length() > 1900 ? text.substring(0, 1900) : text, target);
                main.post(() -> {
                    sending = false;
                    conversationId = data.optString("conversationId", target);
                    JSONArray loaded = data.optJSONArray("messages");
                    if (loaded != null) messages = loaded;
                    online = data.optBoolean("assistantOnline", online);
                    render();
                    poll();
                });
            } catch (Exception error) {
                main.post(() -> {
                    sending = false;
                    removeLocal();
                    render();
                    toast(Api.friendly(error));
                });
            }
        });
        return true;
    }

    private void removeLocal() {
        JSONArray keep = new JSONArray();
        for (int i = 0; i < messages.length(); i++) {
            JSONObject message = messages.optJSONObject(i);
            if (message != null && !"local".equals(message.optString("id"))) keep.put(message);
        }
        messages = keep;
    }

    private final Runnable pollTask = this::poll;

    private void poll() {
        main.removeCallbacks(pollTask);
        String target = conversationId;
        if (target == null || closing) return;
        io.execute(() -> {
            try {
                JSONObject data = Api.chat(this, target);
                main.post(() -> {
                    if (!target.equals(conversationId)) return;
                    JSONArray loaded = data.optJSONArray("messages");
                    if (loaded != null) messages = loaded;
                    online = data.optBoolean("assistantOnline", online);
                    render();
                    if (waiting()) main.postDelayed(pollTask, POLL_MS);
                    else BubbleService.start(this, BubbleService.ACTION_REFRESH_BADGE);
                });
            } catch (Exception error) {
                main.postDelayed(pollTask, POLL_MS * 3);
            }
        });
    }

    private void stopReply() {
        String target = conversationId;
        if (target == null) return;
        io.execute(() -> {
            try {
                JSONObject data = Api.stop(this, target);
                main.post(() -> {
                    JSONArray loaded = data.optJSONArray("messages");
                    if (loaded != null) messages = loaded;
                    render();
                });
            } catch (Exception error) {
                main.post(() -> toast(Api.friendly(error)));
            }
        });
    }

    private void decide(JSONObject action, String decision, TextView go, TextView no) {
        go.setEnabled(false);
        no.setEnabled(false);
        go.setAlpha(0.6f);
        boolean whatsapp = "execute".equals(decision) && "whatsapp_message".equals(action.optString("kind"));
        String link = action.optString("link", "");
        if (whatsapp && link.startsWith("https://")) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(link)));
            } catch (Exception error) {
                toast("ما في واتساب على الجوال.");
                go.setEnabled(true); no.setEnabled(true); go.setAlpha(1f);
                return;
            }
        }
        io.execute(() -> {
            try {
                Api.decide(this, action.optString("id"), decision);
            } catch (Exception error) {
                main.post(() -> toast(Api.friendly(error)));
            }
            main.post(() -> { rendered = ""; poll(); BubbleService.start(this, BubbleService.ACTION_REFRESH_BADGE); });
        });
    }

    private void startNewChat() {
        main.removeCallbacks(pollTask);
        notice = null;
        loadError = null;
        conversationId = null;
        messages = new JSONArray();
        render();
        loadBriefing();
    }

    private void openFull(String orderId) {
        startActivity(new Intent(this, PanelActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(PanelActivity.EXTRA_ORDER, orderId)
                .putExtra(PanelActivity.EXTRA_CONVERSATION, orderId == null ? conversationId : null));
        finish();
    }

    private void openOrder(String orderId) {
        if (orderId == null || orderId.isEmpty()) return;
        openFull(orderId);
    }

    private void toast(String message) {
        Toast.makeText(getApplicationContext(), message, Toast.LENGTH_LONG).show();
    }

    // ------------------------------------------------------------------ المايك

    private void startMic() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, REQUEST_MIC);
            return;
        }
        if (sending || waiting()) { toast("استنى يخلص الرد اللي قبله."); return; }
        inputBar.setVisibility(View.GONE);
        recordBar.setVisibility(View.VISIBLE);
        recordText.setText("عم اسمعك… احكي وبيوقف لحاله");
        recorder.start();
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        if (requestCode == REQUEST_MIC && results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) startMic();
        else if (requestCode == REQUEST_MIC) toast("بدنا إذن المايك لنسمعك.");
    }

    private void showInput() {
        recordBar.setVisibility(View.GONE);
        inputBar.setVisibility(View.VISIBLE);
        recordDot.setScaleX(1f);
        recordDot.setScaleY(1f);
    }

    @Override public void level(float value) {
        recordDot.setScaleX(1f + value * 0.9f);
        recordDot.setScaleY(1f + value * 0.9f);
    }

    @Override public void finished(File file) {
        recordText.setText("عم افهم كلامك…");
        recordDot.setScaleX(1f);
        recordDot.setScaleY(1f);
        io.execute(() -> {
            try {
                String text = Api.transcribe(this, file);
                main.post(() -> {
                    showInput();
                    if (text.isEmpty()) toast("ما طلع كلام واضح.");
                    else send(text);
                });
            } catch (Exception error) {
                main.post(() -> { showInput(); toast(Api.friendly(error)); });
            } finally {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            }
        });
    }

    @Override public void failed(String message) {
        showInput();
        toast(message);
    }
}

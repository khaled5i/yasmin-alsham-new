package com.yasminalsham.assistantbubble;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.File;
import java.lang.ref.WeakReference;

/**
 * ضغطة مطوّلة على الفقاعة ⇒ «عم اسمعك…»: تسجيل أمر صوتي ⇒ نص (Soniox) ⇒ سؤال جديد للمساعد ⇒ الرد يصل إشعارًا
 * (مع أزرار التنفيذ). ينتهي التسجيل بـ: إفلات الفقاعة بعد ثانية على الأقل، أو «إرسال»، أو سكوت بعد الكلام، أو دقيقة.
 * لا يُحفظ التسجيل: يُحذف بعد التحويل.
 */
public final class VoiceActivity extends Activity implements VoiceRecorder.Listener {
    private static final int REQUEST_MIC = 41;
    private static final long MIN_HOLD_MS = 1_000;

    /** الفقاعة تُبلغ النشاط الحالي بإفلاتها (الضغط المطوّل = اضغط واحكِ). */
    private static volatile WeakReference<VoiceActivity> current = new WeakReference<>(null);

    private final Handler main = new Handler(Looper.getMainLooper());
    private VoiceRecorder recorder;
    private boolean finished;
    private Ui ui;
    private TextView title;
    private TextView detail;
    private TextView level;
    private LinearLayout buttons;

    static void bubbleReleased(long heldMs) {
        VoiceActivity activity = current.get();
        if (activity != null && heldMs >= MIN_HOLD_MS) activity.main.post(activity::send);
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        current = new WeakReference<>(this);
        ui = new Ui(this);
        recorder = new VoiceRecorder(this, this);
        buildUi();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) recorder.start();
        else requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, REQUEST_MIC);
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) recorder.start();
        else failed("بدنا إذن المايك لنسمع أمرك.");
    }

    @Override protected void onDestroy() {
        if (current.get() == this) current = new WeakReference<>(null);
        main.removeCallbacksAndMessages(null);
        recorder.cancel();
        super.onDestroy();
    }

    private void buildUi() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#66000000"));
        root.setOnClickListener(v -> send());

        LinearLayout box = ui.sheet();
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setPadding(ui.dp(20), ui.dp(14), ui.dp(20), ui.dp(22));
        box.addView(ui.handle());
        title = ui.text("عم اسمعك…", 20, Ui.DARK, true);
        title.setGravity(Gravity.CENTER);
        box.addView(title);
        detail = ui.text("احكي أمرك، مثلًا: «شو صار بطلب أم خالد؟» أو «أجّل بروفة طلب 2121 لبكرا»", 13, Ui.MUTED, false);
        detail.setGravity(Gravity.CENTER);
        detail.setPadding(0, ui.dp(6), 0, ui.dp(12));
        box.addView(detail);
        level = ui.micDot(64);
        box.addView(level, new LinearLayout.LayoutParams(ui.dp(64), ui.dp(64)));

        buttons = new LinearLayout(this);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        buttons.setPadding(0, ui.dp(16), 0, 0);
        LinearLayout.LayoutParams grow = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        buttons.addView(ui.button("إرسال", Ui.DARK, Ui.GOLD_LIGHT, v -> send()), grow);
        buttons.addView(new View(this), new LinearLayout.LayoutParams(ui.dp(10), 1));
        buttons.addView(ui.button("إلغاء", Ui.SOFT, Ui.DARK, v -> finish()), grow);
        box.addView(buttons, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        root.addView(box, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM));
        ui.fitBottomInsets(root, box);
        setContentView(root);
    }

    private void send() {
        if (!finished && recorder.isRecording()) recorder.stop();
    }

    @Override public void level(float value) {
        level.setScaleX(1f + value * 0.35f);
        level.setScaleY(1f + value * 0.35f);
    }

    @Override public void finished(File file) {
        buttons.setVisibility(View.GONE);
        level.setScaleX(1f);
        level.setScaleY(1f);
        level.setText("…");
        title.setText("عم افهم كلامك…");
        detail.setText("");
        new Thread(() -> {
            try {
                String text = Api.transcribe(this, file);
                file.delete();
                if (text.isEmpty()) { main.post(() -> failed("ما طلع كلام واضح بالتسجيل.")); return; }
                String clipped = text.length() > 1900 ? text.substring(0, 1900) : text;
                String conversationId = Api.ask(this, clipped, null).optString("conversationId");
                CallRecordings.follow(this, conversationId, "أمرك: " + (text.length() > 40 ? text.substring(0, 40) + "…" : text));
                BubbleService.start(this, BubbleService.ACTION_POLL);
                main.post(() -> done("«" + text + "»\nالرد بيوصلك إشعار، ومعه أزرار التنفيذ."));
            } catch (Exception error) {
                file.delete();
                main.post(() -> failed(Api.friendly(error)));
            }
        }).start();
    }

    private void done(String body) {
        finished = true;
        level.setText("✓");
        title.setText("وصل للمساعد ✓");
        detail.setText(body);
        main.postDelayed(this::finish, 2_600);
    }

    @Override public void failed(String message) {
        finished = true;
        if (buttons != null) buttons.setVisibility(View.GONE);
        if (level != null) { level.setText("!"); level.setScaleX(1f); level.setScaleY(1f); }
        if (title != null) { title.setText("ما زبطت"); detail.setText(message); }
        main.postDelayed(this::finish, 3_000);
    }
}

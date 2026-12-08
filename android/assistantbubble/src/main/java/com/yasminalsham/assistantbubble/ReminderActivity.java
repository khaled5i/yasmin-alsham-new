package com.yasminalsham.assistantbubble;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Locale;

import org.json.JSONObject;

/**
 * شاشة التذكير الكاملة (مثل المنبّه): تطلع فوق القفل وتشعل الشاشة، والرنّة شغّالة دقيقة (Reminders.startRinging).
 * «اتصل» و«واتساب» و«افتح الطلب» تعتبر التذكير منجز. «أجّل» 10 د / 30 د / ساعة.
 */
public final class ReminderActivity extends Activity {
    private JSONObject reminder;
    private boolean decided;
    private Ui ui;

    @SuppressWarnings("deprecation")
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (Build.VERSION.SDK_INT >= 33) {
            // إيماءة الرجوع بأندرويد 13+ (onBackPressed ما عاد ينادى لها)
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, () -> {
                Reminders.stopRinging();
                finish();
            });
        }
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setStatusBarColor(Color.parseColor("#0F2A22"));
        getWindow().setNavigationBarColor(Color.parseColor("#0F2A22"));
        ui = new Ui(this);
        load(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        decided = false;
        load(intent);
    }

    private void load(Intent intent) {
        try { reminder = new JSONObject(intent.getStringExtra(Reminders.EXTRA_JSON)); } catch (Exception error) { finish(); return; }
        render();
    }

    private void render() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setPadding(ui.dp(24), ui.dp(56), ui.dp(24), ui.dp(32));

        TextView bell = ui.text("⏰", 64, Color.WHITE, false);
        bell.setGravity(Gravity.CENTER);
        box.addView(bell);

        TextView when = ui.text("تذكير · " + time(reminder.optString("dueAt")), 15, Ui.GOLD_LIGHT, true);
        when.setGravity(Gravity.CENTER);
        when.setPadding(0, ui.dp(8), 0, ui.dp(12));
        box.addView(when);

        TextView title = ui.text(reminder.optString("title", "تذكير"), 30, Color.WHITE, true);
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        String detail = Reminders.detail(reminder);
        if (!detail.isEmpty()) {
            TextView body = ui.text(detail, 17, Color.parseColor("#D7E4DD"), false);
            body.setGravity(Gravity.CENTER);
            body.setPadding(0, ui.dp(14), 0, 0);
            box.addView(body);
        }

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.VERTICAL);
        actions.setPadding(0, ui.dp(36), 0, 0);
        String phone = Reminders.clean(reminder.optString("phone"));
        String customer = Reminders.clean(reminder.optString("customerName"));
        String orderId = Reminders.clean(reminder.optString("orderId"));
        if (!phone.isEmpty()) {
            add(actions, ui.button("📞 اتصل" + (customer.isEmpty() ? "" : " بـ" + customer), Ui.GOLD, Color.WHITE, v -> doneThen(Reminders.dialIntent(phone))));
            add(actions, ui.button("💬 واتساب", Color.parseColor("#25D366"), Color.WHITE, v -> doneThen(Reminders.whatsappIntent(phone))));
        }
        if (!orderId.isEmpty()) {
            add(actions, ui.button("افتح الطلب " + Reminders.clean(reminder.optString("orderNumber")), Color.parseColor("#2B5A4A"), Color.WHITE,
                    v -> doneThen(new Intent(this, PanelActivity.class).putExtra(PanelActivity.EXTRA_ORDER, orderId).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))));
        }
        add(actions, ui.button("تم ✓", Color.WHITE, Ui.DARK, v -> decide("done", 0)));

        LinearLayout snooze = new LinearLayout(this);
        snooze.setOrientation(LinearLayout.HORIZONTAL);
        snooze.setGravity(Gravity.CENTER);
        snooze.setPadding(0, ui.dp(14), 0, 0);
        TextView label = ui.text("أجّل:", 15, Color.parseColor("#D7E4DD"), true);
        label.setPadding(ui.dp(8), 0, ui.dp(8), 0);
        snooze.addView(label);
        int[] minutes = {10, 30, 60};
        String[] labels = {"10 د", "30 د", "ساعة"};
        for (int i = 0; i < minutes.length; i++) {
            int value = minutes[i];
            TextView chip = ui.chip(labels[i], Color.TRANSPARENT, Color.WHITE, Color.parseColor("#7FA595"), v -> decide("snooze", value));
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            params.setMarginStart(ui.dp(6));
            snooze.addView(chip, params);
        }
        actions.addView(snooze);
        box.addView(actions);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Color.parseColor("#183D32"));
        scroll.addView(box);
        setContentView(scroll);
    }

    private void add(LinearLayout parent, View view) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = ui.dp(10);
        parent.addView(view, params);
    }

    private static String time(String iso) {
        try {
            return OffsetDateTime.parse(iso).atZoneSameInstant(ZoneId.systemDefault())
                    .format(DateTimeFormatter.ofPattern("h:mm a", new Locale("ar")));
        } catch (Exception error) {
            return "هلق";
        }
    }

    private void decide(String action, int minutes) {
        if (record(action, minutes)) finish();
    }

    /** يبلّغ مرة وحدة فقط؛ false إن كان تقرر قبل. */
    private boolean record(String action, int minutes) {
        if (decided) return false;
        decided = true;
        Reminders.stopRinging();
        JSONObject current = reminder;
        new Thread(() -> Reminders.decide(getApplicationContext(), current, action, minutes)).start();
        return true;
    }

    /** اتصل/واتساب/افتح الطلب: التذكير منجز، والجوال يُفتح أولًا إن كان مقفولًا. */
    private void doneThen(Intent next) {
        if (!record("done", 0)) return;
        KeyguardManager keyguard = (KeyguardManager) getSystemService(KEYGUARD_SERVICE);
        if (keyguard != null && keyguard.isKeyguardLocked()) {
            keyguard.requestDismissKeyguard(this, new KeyguardManager.KeyguardDismissCallback() {
                @Override public void onDismissSucceeded() { safeStart(next); finish(); }
                @Override public void onDismissCancelled() { finish(); }
                @Override public void onDismissError() { finish(); }
            });
        } else {
            safeStart(next);
            finish();
        }
    }

    private void safeStart(Intent intent) {
        try { startActivity(intent); } catch (Exception ignored) { /* */ }
    }

    /** أندرويد 12 وأقدم فقط؛ الأحدث عبر OnBackInvokedDispatcher. */
    @android.annotation.SuppressLint("GestureBackNavigation")
    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        // الرجوع يسكّت فقط؛ التذكير يبقى بالإشعار ليرجع له.
        Reminders.stopRinging();
        super.onBackPressed();
    }
}

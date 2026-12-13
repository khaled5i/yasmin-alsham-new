package com.yasminalsham.shop.bubble;

import com.yasminalsham.shop.BuildConfig;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.CompoundButton;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.SeekBar;
import android.widget.Switch;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

/**
 * شاشة التطبيق: تبويبان. «الإشعارات» = كل ما أرسلته الفقاعة (ردود المساعد، التنبيهات، المكالمات الفائتة، التذكيرات)
 * محفوظ هنا حتى لو انمسح من شريط الإشعارات (Inbox). «الإعدادات» = الأذونات خطوة خطوة، ربط الحساب، الفقاعة، والمكالمات.
 * بعد ما يكتمل الإعداد يفتح التطبيق على «الإشعارات».
 */
public final class MainActivity extends Activity {
    static final String EXTRA_TAB = "tab";
    private static final String TAB_INBOX = "inbox";
    private static final String TAB_SETTINGS = "settings";
    private static final int REQUEST_PERMISSIONS = 21;
    private static final int DARK = Color.parseColor("#183D32");
    private static final int MUTED = Color.parseColor("#527367");
    private static final int OK = Color.parseColor("#2F7A55");
    private static final int WARN = Color.parseColor("#B8641B");

    private Prefs prefs;
    private LinearLayout list;
    private ScrollView scroll;
    private TextView tabInbox;
    private TextView tabSettings;
    private String tab;

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = new Prefs(this);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        root.setBackgroundColor(Color.parseColor("#F6F7F2"));

        LinearLayout head = new LinearLayout(this);
        head.setOrientation(LinearLayout.VERTICAL);
        head.setPadding(dp(18), dp(16), dp(18), dp(4));
        head.addView(text("✨ فقاعة مساعد ياسمين الشام", 21, DARK, true));
        LinearLayout tabs = new LinearLayout(this);
        tabs.setOrientation(LinearLayout.HORIZONTAL);
        tabs.setPadding(dp(4), dp(4), dp(4), dp(4));
        GradientDrawable track = new GradientDrawable();
        track.setColor(Color.parseColor("#E6EBE3"));
        track.setCornerRadius(dp(16));
        tabs.setBackground(track);
        tabInbox = tabButton(v -> showTab(TAB_INBOX));
        tabSettings = tabButton(v -> showTab(TAB_SETTINGS));
        tabs.addView(tabInbox, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        tabs.addView(tabSettings, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        LinearLayout.LayoutParams tabsParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        tabsParams.topMargin = dp(12);
        head.addView(tabs, tabsParams);
        root.addView(head);

        scroll = new ScrollView(this);
        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        int pad = dp(18);
        list.setPadding(pad, dp(4), pad, dp(40));
        scroll.addView(list);
        root.addView(scroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);
        tab = pickTab(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        tab = pickTab(intent);
    }

    /** مطلوب صراحة، وإلا «الإشعارات» بعد ما يكتمل الإعداد (مربوط والفقاعة شغّالة). */
    private String pickTab(Intent intent) {
        String wanted = intent == null ? null : intent.getStringExtra(EXTRA_TAB);
        if (TAB_INBOX.equals(wanted) || TAB_SETTINGS.equals(wanted)) return wanted;
        if (tab != null) return tab;
        return Auth.isLinked(this) && prefs.serviceEnabled() ? TAB_INBOX : TAB_SETTINGS;
    }

    @Override protected void onResume() {
        super.onResume();
        render();
        if (prefs.serviceEnabled()) BubbleService.start(this, BubbleService.ACTION_START);
        try { com.yasminalsham.selfupdate.SelfUpdate.maybeCheck(this, Updates.config(), 15 * 60_000L); } catch (Throwable ignored) { /* */ }
    }

    /** آخر انهيار (CrashLog): بطاقة حمرا فوق، فيها السبب وزر «ابعت الخطأ». */
    private void crashCard() {
        String crash = CrashLog.last(this);
        if (crash.isEmpty()) return;
        LinearLayout box = card("صار خطأ بالتطبيق", false, "ابعت الخطأ (واتساب أو أي مكان) ليتصلّح. بعدها اضغط «امسحه».");
        ((GradientDrawable) box.getBackground()).setStroke(dp(2), WARN);
        String[] lines = crash.split("\n");
        StringBuilder head = new StringBuilder();
        for (int i = 0; i < lines.length && i < 9; i++) head.append(lines[i]).append('\n');
        TextView trace = text(head.toString().trim(), 11, DARK, false);
        trace.setTextDirection(View.TEXT_DIRECTION_LTR);
        trace.setTextIsSelectable(true);
        trace.setPadding(0, dp(8), 0, 0);
        box.addView(trace);
        box.addView(button("ابعت الخطأ", true, v -> {
            Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, crash);
            startActivity(Intent.createChooser(send, "ابعت الخطأ"));
        }));
        box.addView(button("امسحه", false, v -> { CrashLog.clear(this); render(); }));
    }

    private TextView tabButton(View.OnClickListener onClick) {
        TextView view = text("", 14.5f, DARK, true);
        view.setGravity(Gravity.CENTER);
        view.setPadding(dp(8), dp(10), dp(8), dp(10));
        view.setOnClickListener(onClick);
        return view;
    }

    private void showTab(String value) {
        if (value.equals(tab)) return;
        tab = value;
        render();
        scroll.scrollTo(0, 0);
    }

    private void render() {
        int unread = Inbox.unread(this);
        tabInbox.setText(unread > 0 ? "🔔 الإشعارات (" + unread + ")" : "🔔 الإشعارات");
        tabSettings.setText("⚙ الإعدادات");
        boolean inbox = TAB_INBOX.equals(tab);
        styleTab(tabInbox, inbox);
        styleTab(tabSettings, !inbox);
        if (inbox) renderInbox();
        else renderSettings();
    }

    private void styleTab(TextView view, boolean active) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(active ? Color.WHITE : Color.TRANSPARENT);
        shape.setCornerRadius(dp(13));
        view.setBackground(shape);
        view.setElevation(active ? dp(1) : 0);
        view.setTextColor(active ? DARK : MUTED);
    }

    // ------------------------------------------------------------------ الإشعارات

    private void renderInbox() {
        list.removeAllViews();
        crashCard();
        org.json.JSONArray items = Inbox.list(this);
        if (items.length() == 0) {
            TextView empty = text("ما في إشعارات لسا.\nردود المساعد، تنبيهات الواتساب والطلبات، المكالمات الفائتة والتذكيرات بيتجمعوا هون.", 14, MUTED, false);
            empty.setGravity(Gravity.CENTER);
            empty.setPadding(dp(8), dp(60), dp(8), dp(20));
            list.addView(empty);
            return;
        }
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(0, dp(8), 0, 0);
        bar.addView(text("آخر " + items.length(), 12, MUTED, false), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        if (Inbox.unread(this) > 0) bar.addView(link("علّم الكل مقروء", v -> { Inbox.markRead(this, null); render(); }));
        bar.addView(link("مسح الكل", v -> { Inbox.clear(this); render(); }));
        list.addView(bar);
        String lastDay = "";
        for (int i = 0; i < items.length(); i++) {
            org.json.JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            String day = dayLabel(item.optLong("at"));
            if (!day.equals(lastDay)) {
                TextView label = text(day, 12.5f, Color.parseColor("#C8902E"), true);
                label.setPadding(dp(2), dp(14), 0, dp(2));
                list.addView(label);
                lastDay = day;
            }
            list.addView(inboxRow(item));
        }
    }

    private TextView link(String label, View.OnClickListener onClick) {
        TextView view = text(label, 12.5f, OK, true);
        view.setPadding(dp(10), dp(6), dp(4), dp(6));
        view.setOnClickListener(onClick);
        return view;
    }

    private static String icon(String kind) {
        switch (kind) {
            case Inbox.KIND_REPLY: return "✨";
            case Inbox.KIND_FAILED: return "⚠";
            case Inbox.KIND_BRIEF: return "☀";
            case Inbox.KIND_MISSED: return "📞";
            case Inbox.KIND_ALERT: return "🔔";
            case Inbox.KIND_REMINDER: return "⏰";
            default: return "•";
        }
    }

    private View inboxRow(org.json.JSONObject item) {
        boolean unread = !item.optBoolean("read");
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setPadding(dp(14), dp(12), dp(14), dp(12));
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(unread ? Color.WHITE : Color.parseColor("#FBFCF9"));
        shape.setCornerRadius(dp(16));
        shape.setStroke(dp(1), Color.parseColor(unread ? "#E8D3A6" : "#E1E6DC"));
        row.setBackground(shape);
        TextView glyph = text(icon(item.optString("kind")), 18, DARK, false);
        glyph.setPadding(0, 0, 0, 0);
        row.addView(glyph, new LinearLayout.LayoutParams(dp(30), LinearLayout.LayoutParams.WRAP_CONTENT));
        LinearLayout texts = new LinearLayout(this);
        texts.setOrientation(LinearLayout.VERTICAL);
        texts.setPadding(dp(8), 0, 0, 0);
        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        TextView title = text(item.optString("title"), 14.5f, DARK, unread);
        title.setMaxLines(2);
        title.setEllipsize(android.text.TextUtils.TruncateAt.END);
        top.addView(title, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        TextView time = text(new java.text.SimpleDateFormat("h:mm a", new java.util.Locale("ar")).format(new java.util.Date(item.optLong("at"))), 11, MUTED, false);
        time.setPadding(dp(8), dp(2), 0, 0);
        top.addView(time);
        texts.addView(top);
        String body = item.optString("body");
        if (!body.isEmpty()) {
            TextView line = text(body, 13, MUTED, false);
            line.setMaxLines(3);
            line.setEllipsize(android.text.TextUtils.TruncateAt.END);
            line.setPadding(0, dp(3), 0, 0);
            texts.addView(line);
        }
        row.addView(texts, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        row.setOnClickListener(v -> {
            Inbox.markRead(this, item.optString("key"));
            startActivity(Inbox.openIntent(this, item));
        });
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(8);
        row.setLayoutParams(params);
        return row;
    }

    private static String dayLabel(long at) {
        java.time.LocalDate day = java.time.Instant.ofEpochMilli(at).atZone(java.time.ZoneId.systemDefault()).toLocalDate();
        java.time.LocalDate today = java.time.LocalDate.now();
        if (day.equals(today)) return "اليوم";
        if (day.equals(today.minusDays(1))) return "مبارح";
        String[] months = {"يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"};
        return day.getDayOfMonth() + " " + months[day.getMonthValue() - 1];
    }

    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private TextView text(String value, float sp, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(sp);
        view.setTextColor(color);
        view.setTextDirection(View.TEXT_DIRECTION_RTL);
        view.setGravity(Gravity.START);
        view.setLineSpacing(0, 1.15f);
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        return view;
    }

    private TextView button(String label, boolean primary, View.OnClickListener onClick) {
        TextView view = text(label, 15, primary ? Color.parseColor("#F1DCB2") : DARK, true);
        view.setGravity(Gravity.CENTER);
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(primary ? DARK : Color.WHITE);
        shape.setCornerRadius(dp(14));
        if (!primary) shape.setStroke(dp(1), Color.parseColor("#CFE0D4"));
        view.setBackground(shape);
        view.setPadding(dp(14), dp(12), dp(14), dp(12));
        view.setOnClickListener(onClick);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(8);
        view.setLayoutParams(params);
        return view;
    }

    private LinearLayout card(String title, boolean done, String detail) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(16), dp(14), dp(16), dp(14));
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(Color.WHITE);
        shape.setCornerRadius(dp(18));
        shape.setStroke(dp(1), Color.parseColor("#E1E6DC"));
        box.setBackground(shape);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(12);
        box.setLayoutParams(params);
        box.addView(text((done ? "✓ " : "• ") + title, 16, done ? OK : DARK, true));
        if (detail != null) {
            TextView line = text(detail, 13, MUTED, false);
            line.setPadding(0, dp(4), 0, 0);
            box.addView(line);
        }
        list.addView(box);
        return box;
    }

    private Switch toggle(LinearLayout box, String label, boolean checked, CompoundButton.OnCheckedChangeListener listener) {
        Switch view = new Switch(this);
        view.setText(label);
        view.setTextSize(14);
        view.setTextColor(DARK);
        view.setChecked(checked);
        view.setPadding(0, dp(10), 0, 0);
        view.setOnCheckedChangeListener(listener);
        box.addView(view);
        return view;
    }

    interface Label { String of(int value); }
    interface Save { void to(int value); }

    /** شريط سحب؛ يحفظ ويعيد رسم الفقاعة عند رفع الإصبع. */
    private void slider(LinearLayout box, String title, int min, int max, int value, Label label, Save save) {
        TextView caption = text(title + ": " + label.of(value), 14, DARK, false);
        caption.setPadding(0, dp(12), 0, 0);
        box.addView(caption);
        SeekBar bar = new SeekBar(this);
        bar.setMax(max - min);
        bar.setProgress(value - min);
        bar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar seekBar, int progress, boolean fromUser) {
                caption.setText(title + ": " + label.of(progress + min));
                if (fromUser) save.to(progress + min);
            }
            @Override public void onStartTrackingTouch(SeekBar seekBar) { }
            @Override public void onStopTrackingTouch(SeekBar seekBar) {
                if (prefs.serviceEnabled()) BubbleService.start(MainActivity.this, BubbleService.ACTION_REFRESH_BUBBLE);
            }
        });
        box.addView(bar);
    }

    private boolean granted(String permission) { return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED; }

    private String[] wantedPermissions() {
        List<String> wanted = new ArrayList<>();
        wanted.add(Manifest.permission.RECORD_AUDIO);
        wanted.add(Manifest.permission.READ_PHONE_STATE);
        wanted.add(Manifest.permission.READ_CALL_LOG);
        wanted.add(Manifest.permission.READ_CONTACTS);
        wanted.add(CallRecordings.audioPermission());
        if (Build.VERSION.SDK_INT >= 33) wanted.add(Manifest.permission.POST_NOTIFICATIONS);
        return wanted.toArray(new String[0]);
    }

    // ------------------------------------------------------------------ الإعدادات

    private void renderSettings() {
        list.removeAllViews();
        crashCard();
        TextView intro = text("زر عائم نص شفاف فوق كل التطبيقات يفتح المساعد. لما ترن زبونة بتطلع بطاقة فيها طلبها وزر «افتح طلبها»، "
                + "وتسجيل المكالمة بيروح للمساعد ليلخّص شو بدها ويقترح عليك.", 14, MUTED, false);
        intro.setPadding(0, dp(6), 0, dp(4));
        list.addView(intro);

        // 1) الظهور فوق التطبيقات
        boolean overlay = Settings.canDrawOverlays(this);
        LinearLayout one = card("١. الظهور فوق التطبيقات", overlay, overlay ? null : "اختر «فقاعة المساعد» وفعّل «السماح بالظهور في الأعلى».");
        if (!overlay) one.addView(button("فتح الإعداد", true, v -> startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())))));

        // 2) الأذونات
        List<String> missing = new ArrayList<>();
        for (String permission : wantedPermissions()) if (!granted(permission)) missing.add(permission);
        LinearLayout two = card("٢. الأذونات", missing.isEmpty(), missing.isEmpty() ? null
                : "المايك، الهاتف وسجل المكالمات (لمعرفة المتصل)، جهات الاتصال (حتى ما نرسل مكالمات أهلك)، الملفات الصوتية (تسجيلات المكالمات)، والإشعارات.");
        if (!missing.isEmpty()) {
            two.addView(button("السماح", true, v -> requestPermissions(wantedPermissions(), REQUEST_PERMISSIONS)));
            two.addView(button("إذا انرفض إذن «سجل المكالمات»: معلومات التطبيق", false,
                    v -> startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())))));
            two.addView(text("بسامسونج: معلومات التطبيق ← ⋮ فوق ← «السماح بالإعدادات المقيدة»، وبعدين ارجع واضغط «السماح».", 12, MUTED, false));
        }

        // 3) البطارية
        PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
        boolean battery = power.isIgnoringBatteryOptimizations(getPackageName());
        LinearLayout three = card("٣. البطارية بلا قيود", battery, battery ? null : "حتى ما يوقف سامسونج الفقاعة بعد شوي.");
        if (!battery) three.addView(button("السماح", true, v -> startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())))));

        // 4) تسجيل الدخول والربط
        boolean linked = Auth.isLinked(this);
        LinearLayout four = card("٤. حسابك", linked, linked ? "الجوال مربوط بحسابك." : "افتح المساعد وسجّل دخولك مرة وحدة؛ الربط بيصير لحاله.");
        four.addView(button(linked ? "افتح المساعد" : "تسجيل الدخول", !linked, v -> startActivity(new Intent(this, PanelActivity.class))));
        if (linked) four.addView(button("فك الربط", false, v -> { Auth.unlink(this); render(); }));

        // 5) تشغيل
        LinearLayout five = card("٥. الفقاعة", prefs.serviceEnabled(), null);
        toggle(five, "تشغيل فقاعة المساعد", prefs.serviceEnabled(), (b, on) -> {
            prefs.setServiceEnabled(on);
            if (on) BubbleService.start(this, BubbleService.ACTION_START);
            else stopService(new Intent(this, BubbleService.class));
            render();
        });
        toggle(five, "إظهار الزر العائم", prefs.bubbleVisible(), (b, on) -> { prefs.setBubbleVisible(on); BubbleService.start(this, BubbleService.ACTION_START); });
        toggle(five, "بطاقة الزبونة لما ترن", prefs.callerCard(), (b, on) -> prefs.setCallerCard(on));
        slider(five, "الحجم", Prefs.SIZE_MIN, Prefs.SIZE_MAX, prefs.bubbleSizeDp(), value -> {
            int percent = Math.round(100f * value / 54);
            return percent + "٪";
        }, value -> prefs.setBubbleSizeDp(value));
        slider(five, "الوضوح وهي ساكنة", Prefs.OPACITY_MIN, 100, prefs.bubbleOpacity(), value -> value + "٪",
                value -> prefs.setBubbleOpacity(value));
        toggle(five, "ملخص الصبح أول ما تفتح الجوال", prefs.morningBrief(), (b, on) -> prefs.setMorningBrief(on));
        TextView remove = text("كبسة = يفتح المساعد. ضغطة مطوّلة = احكي أمرك بالصوت (فلّت بعد ما تخلص أو اضغط «إرسال»).\n"
                + "الشارة الذهبية = اقتراحات بتنطر قرارك، والخضرا = بروفات اليوم.\n"
                + "لتحذفها عن الشاشة: اسحبها لعلامة ✕ تحت. بترجعها من هون أو من الإشعار.", 12, MUTED, false);
        remove.setPadding(0, dp(8), 0, 0);
        five.addView(remove);

        // 6) المكالمات
        LinearLayout six = card("٦. تسجيلات المكالمات للمساعد", prefs.sendCalls(), null);
        toggle(six, "أرسل مكالمات الزبونات تلقائيًا", prefs.sendCalls(), (b, on) -> {
            prefs.setSendCalls(on);
            if (on) prefs.setLastRecordingSeen(System.currentTimeMillis() / 1000); // من هلق وطالع، مو القديم
        });
        toggle(six, "أرقام مو بالنظام ومو بجهاتي: اسألني بإشعار", prefs.askUnknown(), (b, on) -> prefs.setAskUnknown(on));
        toggle(six, "زبونة اتصلت وما رديت: إشعار بحالة طلبها وزر واتساب", prefs.missedCalls(), (b, on) -> prefs.setMissedCalls(on));
        TextView how = text("فعّل التسجيل التلقائي بسامسونج: تطبيق الهاتف ← ⋮ ← الإعدادات ← تسجيل المكالمات ← «تسجيل المكالمات تلقائيًا» ← كل المكالمات.\n"
                + "الأرقام المحفوظة بجهات اتصالك ما بتنبعت أبدًا. الصوت بينحذف من الخادم بعد ما يتفرّغ، والنص بيضل بمحادثة المساعد.\n"
                + "منيح تخبّر الزبونات إنه المكالمات بتتسجّل لخدمة أفضل.", 12, MUTED, false);
        how.setPadding(0, dp(8), 0, 0);
        six.addView(how);

        // 7) التذكيرات والتنبيهات
        android.app.AlarmManager alarms = (android.app.AlarmManager) getSystemService(ALARM_SERVICE);
        boolean exact = Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms();
        android.app.NotificationManager notifications = (android.app.NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        boolean fullScreen = Build.VERSION.SDK_INT < 34 || notifications.canUseFullScreenIntent();
        LinearLayout reminders = card("٧. التذكيرات والتنبيهات", exact && fullScreen,
                "قول للمساعد «ذكّرني بعد ساعة دق لأم فيصل» أو «كل يوم الساعة 9 ذكّرني بالبروفات»، وبيرن الجوال بموعده بشاشة كاملة.");
        if (!exact) reminders.addView(button("اسمح بالمنبّهات بوقتها بالضبط", true,
                v -> startActivity(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + getPackageName())))));
        if (!fullScreen) reminders.addView(button("اسمح بشاشة التذكير الكاملة", true,
                v -> startActivity(new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:" + getPackageName())))));
        toggle(reminders, "نبّهني لحاله: زبونة ناطرة رد على واتساب من 3 ساعات، وطلب موعده اليوم أو بكرا وما إله خياط", prefs.alerts(), (b, on) -> {
            prefs.setAlerts(on);
            Reminders.syncLater(this);
        });
        reminders.addView(button("جرّب التذكير (بيرن بعد 10 ثواني)", false, v -> {
            Reminders.scheduleTest(this, 10);
            android.widget.Toast.makeText(this, "سكّر الشاشة واستنى 10 ثواني", android.widget.Toast.LENGTH_LONG).show();
        }));

        // 8) تجربة
        LinearLayout seven = card("٨. جرّب البطاقة", false, "اكتب رقم زبونة وشوف البطاقة متل ما رح تطلع وقت الرنين.");
        EditText phone = new EditText(this);
        phone.setInputType(InputType.TYPE_CLASS_PHONE);
        phone.setHint("05xxxxxxxx");
        seven.addView(phone);
        seven.addView(button("اعرض البطاقة", false, v -> {
            if (!prefs.serviceEnabled()) { prefs.setServiceEnabled(true); render(); }
            startService(new Intent(this, BubbleService.class).setAction(BubbleService.ACTION_TEST_CALLER)
                    .putExtra(BubbleService.EXTRA_PHONE, phone.getText().toString()));
        }));

        // 9) أرقام بلا بطاقة
        org.json.JSONArray muted = prefs.mutedNumbers();
        LinearLayout nine = card("٩. أرقام ما بتطلع إلها بطاقة", false, muted.length() == 0
                ? "لما تضغط «لا تقترح بطاقة لهذا الرقم» على بطاقة المكالمة، بيطلع الرقم هون: لا بطاقة، ولا إشعار مكالمة فائتة، ولا يُرسل تسجيله للمساعد."
                : "هالأرقام ما بتطلع إلها بطاقة ولا إشعار فائتة ولا يُرسل تسجيلها. اضغط «رجّعها» لترجع.");
        for (int i = 0; i < muted.length(); i++) {
            org.json.JSONObject item = muted.optJSONObject(i);
            if (item == null) continue;
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(0, dp(10), 0, 0);
            String label = item.optString("label", "");
            String number = CallRecordings.displayPhone(item.optString("phone", item.optString("key")));
            row.addView(text(label.isEmpty() ? number : label + " · " + number, 14, DARK, false),
                    new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            String key = item.optString("key");
            row.addView(link("رجّعها", v -> { prefs.unmute(key); render(); }));
            nine.addView(row);
        }

        String ready = com.yasminalsham.selfupdate.SelfUpdate.readyVersion(this, BuildConfig.VERSION_CODE);
        LinearLayout updates = card("التحديثات", ready == null, ready == null
                ? "التطبيق بيشيّك لحاله، ولما يجي تحديث بيطلعلك إشعار «اضغط للتثبيت»."
                : "في نسخة جديدة " + ready + " جاهزة.");
        if (ready != null) updates.addView(button("ثبّت التحديث " + ready, true, v -> com.yasminalsham.selfupdate.SelfUpdate.openInstaller(this)));
        updates.addView(button("شيّك على تحديث", false, v -> {
            android.widget.Toast.makeText(this, "عم شيّك…", android.widget.Toast.LENGTH_SHORT).show();
            new Thread(() -> {
                String status = com.yasminalsham.selfupdate.SelfUpdate.checkNow(this, Updates.config());
                runOnUiThread(() -> { android.widget.Toast.makeText(this, status, android.widget.Toast.LENGTH_LONG).show(); render(); });
            }).start();
        }));
        String lastCheck = com.yasminalsham.selfupdate.SelfUpdate.lastStatus(this);
        if (!lastCheck.isEmpty()) updates.addView(text("آخر فحص: " + lastCheck, 12, MUTED, false));
        // card() بيضيف البطاقة للقائمة بنفسه: إضافتها مرة تانية سكّرت التطبيق بـ 1.6.0 و1.6.1.

        TextView version = text("الإصدار " + BuildConfig.VERSION_NAME, 11, MUTED, false);
        version.setPadding(0, dp(16), 0, 0);
        list.addView(version);
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        render();
    }
}

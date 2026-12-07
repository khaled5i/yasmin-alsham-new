package com.yasminalsham.assistantbubble;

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

/** شاشة الإعداد: الأذونات خطوة خطوة، ربط الحساب، تشغيل الفقاعة، وإعدادات المكالمات. */
public final class MainActivity extends Activity {
    private static final int REQUEST_PERMISSIONS = 21;
    private static final int DARK = Color.parseColor("#183D32");
    private static final int MUTED = Color.parseColor("#527367");
    private static final int OK = Color.parseColor("#2F7A55");
    private static final int WARN = Color.parseColor("#B8641B");

    private Prefs prefs;
    private LinearLayout list;

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = new Prefs(this);
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.parseColor("#F6F7F2"));
        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        int pad = dp(18);
        list.setPadding(pad, pad, pad, dp(40));
        scroll.addView(list);
        setContentView(scroll);
    }

    @Override protected void onResume() {
        super.onResume();
        render();
        if (prefs.serviceEnabled()) BubbleService.start(this, BubbleService.ACTION_START);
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

    private void render() {
        list.removeAllViews();
        list.addView(text("✨ فقاعة مساعد ياسمين الشام", 22, DARK, true));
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

        // 7) تجربة
        LinearLayout seven = card("٧. جرّب البطاقة", false, "اكتب رقم زبونة وشوف البطاقة متل ما رح تطلع وقت الرنين.");
        EditText phone = new EditText(this);
        phone.setInputType(InputType.TYPE_CLASS_PHONE);
        phone.setHint("05xxxxxxxx");
        seven.addView(phone);
        seven.addView(button("اعرض البطاقة", false, v -> {
            if (!prefs.serviceEnabled()) { prefs.setServiceEnabled(true); render(); }
            startService(new Intent(this, BubbleService.class).setAction(BubbleService.ACTION_TEST_CALLER)
                    .putExtra(BubbleService.EXTRA_PHONE, phone.getText().toString()));
        }));

        TextView version = text("الإصدار " + BuildConfig.VERSION_NAME, 11, MUTED, false);
        version.setPadding(0, dp(16), 0, 0);
        list.addView(version);
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        render();
    }
}

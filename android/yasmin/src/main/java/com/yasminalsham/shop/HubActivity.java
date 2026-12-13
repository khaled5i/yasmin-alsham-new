package com.yasminalsham.shop;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputFilter;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.CompoundButton;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;

import com.yasminalsham.selfupdate.SelfUpdate;

import java.util.List;

/**
 * الشاشة الرئيسية لـ«ياسمين الشام»: ربط الجهاز، المهام (مفتاح لكل مهمة + زر لشاشتها)، الأذونات،
 * التطبيقات القديمة، والتحديث. كل المهام الثقيلة بخيط خلفي؛ الشاشة بتتحدّث كل 3 ثواني.
 */
public final class HubActivity extends Activity {
    private static final int C_BG = Color.parseColor("#FAF7F5");
    private static final int C_CARD = Color.WHITE;
    private static final int C_TEXT = Color.parseColor("#1C1917");
    private static final int C_MUTED = Color.parseColor("#78716C");
    private static final int C_BRAND = Color.parseColor("#7F1D1D");
    private static final int C_OK = Color.parseColor("#15803D");
    private static final int C_WARN = Color.parseColor("#B45309");
    private static final int C_BAD = Color.parseColor("#B91C1C");
    private static final int NOTIFICATIONS_REQUEST = 41;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private LinearLayout root;
    private boolean busy;
    private String typedCode = "";
    private String lastSignature = "";

    private final Runnable refresher = new Runnable() {
        @Override
        public void run() {
            // يعيد البناء بس إذا شي تغيّر: إعادة البناء كل 3 ثواني كانت تبلع الضغطات وترجّع التمرير.
            if (!busy && !signature().equals(lastSignature)) render();
            ui.postDelayed(this, 3_000);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(C_BG);
        scroll.setFillViewport(true);
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        int pad = dp(16);
        root.setPadding(pad, pad, pad, dp(40));
        scroll.addView(root);
        setContentView(scroll);
        CoreService.start(this);
        CoreWorker.schedule(this);
    }

    @Override
    protected void onResume() {
        super.onResume();
        CoreService.start(this);
        render();
        ui.postDelayed(refresher, 3_000);
    }

    @Override
    protected void onPause() {
        ui.removeCallbacks(refresher);
        super.onPause();
    }

    // ------------------------------------------------------------------ render

    /** «هلق» / «من 5 دقايق» / «من ساعتين»: عربي دايمًا مهما كانت لغة الجهاز. */
    static String ago(long at) {
        long minutes = Math.max(0, (System.currentTimeMillis() - at) / 60_000L);
        if (minutes < 1) return "هلق";
        if (minutes < 60) return "من " + minutes + " دقيقة";
        long hours = minutes / 60;
        if (hours < 24) return "من " + hours + " ساعة";
        return "من " + (hours / 24) + " يوم";
    }

    /** كل اللي بيبين عالشاشة، كنص واحد: إذا ما تغيّر ما في داعي لإعادة البناء. */
    private String signature() {
        StringBuilder out = new StringBuilder();
        long at = DeviceLink.lastSyncAt(this);
        out.append(DeviceLink.isLinked(this)).append('|').append(DeviceLink.deviceName(this)).append('|')
                .append(at > 0 && System.currentTimeMillis() - at < 3 * 60_000L).append('|')
                .append(at / 60_000L).append('|').append(DeviceLink.lastError(this)).append('|')
                .append(OldApps.installed(this)).append('|');
        try {
            out.append(Report.permissions(this)).append('|');
        } catch (Exception ignored) {
        }
        for (Tasks.Task task : Tasks.Task.values()) {
            boolean on = Tasks.isOn(this, task);
            out.append(on);
            if (on) {
                TaskState state = Tasks.state(this, task);
                out.append(state.ok).append(state.configured).append(state.line);
            }
            out.append('|');
        }
        out.append(SelfUpdate.lastStatus(this)).append('|').append(SelfUpdate.readyVersion(this, BuildConfig.VERSION_CODE)).append('|');
        List<String> log = Log.lines(this);
        out.append(log.isEmpty() ? "" : log.get(0));
        return out.toString();
    }

    private void render() {
        lastSignature = signature();
        root.removeAllViews();
        header();
        linkCard();
        oldAppsCard();
        setupCard();
        for (Tasks.Task task : Tasks.Task.values()) taskCard(task);
        updateCard();
        logCard();
    }

    private void header() {
        TextView title = text("ياسمين الشام", 26, C_BRAND, true);
        root.addView(title);
        String name = DeviceLink.deviceName(this);
        TextView sub = text(DeviceLink.isLinked(this) && !name.isEmpty()
                ? "هالجهاز: «" + name + "»"
                : "تطبيق واحد لكل مهام أجهزة المحل", 15, C_MUTED, false);
        sub.setPadding(0, dp(2), 0, dp(12));
        root.addView(sub);
    }

    private void linkCard() {
        LinearLayout card = card();
        if (DeviceLink.isLinked(this)) {
            long at = DeviceLink.lastSyncAt(this);
            String error = DeviceLink.lastError(this);
            boolean fresh = at > 0 && System.currentTimeMillis() - at < 3 * 60_000L;
            card.addView(text(fresh ? "● متصل بصفحة «أجهزة المحل»" : "● ما في اتصال بالموقع هلأ", 16, fresh ? C_OK : C_WARN, true));
            card.addView(text(at > 0
                    ? "آخر اتصال " + ago(at)
                    : "لسا ما صار اتصال", 14, C_MUTED, false));
            if (!error.isEmpty() && !fresh) card.addView(text(error, 13, C_BAD, false));
            card.addView(text("المهام بتنشغل وبتنطفى من الموقع كمان (أجهزة المحل)، والتغيير بيوصل خلال دقيقة.", 13, C_MUTED, false));
            Button unlink = button("فك ربط الجهاز", false);
            unlink.setOnClickListener(v -> confirm("فك ربط الجهاز؟",
                    "المهام بتضل شغالة على الجهاز، بس الموقع ما عاد بيشوفه ولا بيتحكم فيه لحتى تربطه من جديد.",
                    () -> { DeviceLink.unlink(this); render(); }));
            card.addView(unlink);
        } else {
            String error = DeviceLink.lastError(this);
            card.addView(text("اربط هالجهاز بالموقع", 17, C_TEXT, true));
            card.addView(text("بالموقع: «أجهزة المحل» ← «إضافة جهاز» ← بيطلع رمز من 8 أحرف. اكتبه هون.", 14, C_MUTED, false));
            if (!error.isEmpty()) card.addView(text(error, 13, C_BAD, false));
            EditText code = new EditText(this);
            code.setHint("مثال: K7M2Q9XP");
            code.setText(typedCode);
            code.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
            code.setFilters(new InputFilter[] {new InputFilter.LengthFilter(12), new InputFilter.AllCaps()});
            code.setTextSize(22);
            code.setLetterSpacing(0.15f);
            code.setGravity(Gravity.CENTER);
            code.setTextDirection(View.TEXT_DIRECTION_LTR);
            code.setOnFocusChangeListener((v, focused) -> busy = focused);
            card.addView(code);
            Button link = button("اربط الجهاز", true);
            link.setOnClickListener(v -> {
                typedCode = code.getText().toString();
                busy = true;
                link.setEnabled(false);
                link.setText("عم يربط…");
                new Thread(() -> {
                    String message;
                    try {
                        DeviceLink.pair(this, typedCode);
                        typedCode = "";
                        message = "انربط الجهاز ✅";
                    } catch (Exception failure) {
                        message = failure.getMessage() == null ? "ما زبط الربط" : failure.getMessage();
                    }
                    String shown = message;
                    ui.post(() -> {
                        busy = false;
                        toast(shown);
                        render();
                    });
                }).start();
            });
            card.addView(link);
        }
        root.addView(card);
    }

    private void oldAppsCard() {
        List<String> old = OldApps.installed(this);
        if (old.isEmpty()) return;
        LinearLayout card = card();
        card.addView(text("التطبيقات القديمة لسا مركّبة", 17, C_BAD, true));
        card.addView(text("«ياسمين الشام» بيعمل شغلها. احذفها بعد ما تشغّل المهمة هون، حتى ما يشتغلوا التنين مع بعض.", 14, C_MUTED, false));
        for (String pkg : old) {
            Button remove = button("احذف «" + OldApps.label(pkg) + "»", false);
            remove.setOnClickListener(v -> {
                try {
                    startActivity(OldApps.uninstall(pkg));
                } catch (RuntimeException error) {
                    toast("افتح الإعدادات ← التطبيقات واحذفه من هناك");
                }
            });
            card.addView(remove);
        }
        root.addView(card);
    }

    private void setupCard() {
        boolean notifications = Build.VERSION.SDK_INT < 33
                || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
        boolean battery = power == null || power.isIgnoringBatteryOptimizations(getPackageName());
        boolean install = Build.VERSION.SDK_INT < 26 || getPackageManager().canRequestPackageInstalls();
        if (notifications && battery && install) return;
        LinearLayout card = card();
        card.addView(text("إعداد مرة وحدة لهالجهاز", 17, C_TEXT, true));
        if (!notifications) {
            card.addView(text("• الإشعارات: حتى تشوف حالة المهام والتحديثات.", 14, C_MUTED, false));
            Button b = button("اسمح بالإشعارات", true);
            b.setOnClickListener(v -> requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATIONS_REQUEST));
            card.addView(b);
        }
        if (!battery) {
            card.addView(text("• توفير البطارية: لازم ينطفى لهالتطبيق، وإلا أندرويد بيوقف الطباعة والاتصال والشاشة مطفية.", 14, C_MUTED, false));
            Button b = button("أوقف توفير البطارية للتطبيق", true);
            b.setOnClickListener(v -> openBatterySettings());
            card.addView(b);
        }
        if (!install) {
            card.addView(text("• التحديثات: اسمح «التثبيت من هذا المصدر» مرة وحدة، وبعدها التحديثات بتنزل وبتتثبّت لحالها.", 14, C_MUTED, false));
            Button b = button("اسمح بتثبيت التحديثات", true);
            b.setOnClickListener(v -> {
                try {
                    startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
                } catch (RuntimeException error) {
                    toast("افتح الإعدادات ← التطبيقات ← ياسمين الشام ← تثبيت تطبيقات غير معروفة");
                }
            });
            card.addView(b);
        }
        root.addView(card);
    }

    @SuppressWarnings("BatteryLife")
    private void openBatterySettings() {
        try {
            startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
        } catch (RuntimeException error) {
            try {
                startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            } catch (RuntimeException ignored) {
                toast("افتح الإعدادات ← البطارية ← ياسمين الشام ← بلا قيود");
            }
        }
    }

    private void taskCard(Tasks.Task task) {
        LinearLayout card = card();
        boolean on = Tasks.isOn(this, task);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = text(task.title, 17, C_TEXT, true);
        row.addView(title, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        Switch toggle = new Switch(this);
        toggle.setChecked(on);
        toggle.setEnabled(task.supported());
        row.addView(toggle);
        card.addView(row);
        card.addView(text(task.description, 13, C_MUTED, false));

        if (on) {
            TaskState state = Tasks.state(this, task);
            int color = state.ok ? C_OK : (state.configured ? C_WARN : C_BAD);
            card.addView(text("● " + state.line, 14, color, false));
            Button open = button(state.configured ? "افتح المهمة" : "كمّل إعداد المهمة", !state.configured);
            open.setOnClickListener(v -> openTask(task));
            card.addView(open);
        } else if (!task.supported()) {
            card.addView(text("مش مدعومة على أندرويد هالجهاز (بدها أندرويد 8 أو أحدث)", 13, C_BAD, false));
        }

        toggle.setOnCheckedChangeListener((CompoundButton b, boolean checked) -> {
            if (checked) {
                change(task, true);
            } else {
                b.setChecked(true);
                confirm("إطفاء «" + task.title + "»؟", "رح تتوقف هالمهمة على هالجهاز.", () -> change(task, false));
            }
        });
        root.addView(card);
    }

    private void change(Tasks.Task task, boolean on) {
        busy = true;
        new Thread(() -> {
            String message = null;
            boolean opened = false;
            try {
                if (DeviceLink.isLinked(this)) DeviceLink.setTaskRemote(this, task, on);
                boolean started = Tasks.set(this, task, on, "من الجهاز");
                if (on) {
                    TaskState state = Tasks.state(this, task);
                    opened = !started || !state.configured;
                }
            } catch (Exception error) {
                message = "ما في اتصال بالموقع، ما تغيّر شي. جرّب كمان شوي.";
            }
            String shown = message;
            boolean openNow = opened;
            ui.post(() -> {
                busy = false;
                if (shown != null) toast(shown);
                render();
                if (openNow) openTask(task);
            });
        }).start();
    }

    private void openTask(Tasks.Task task) {
        Intent intent = Tasks.screen(this, task);
        if (intent == null) return;
        try {
            startActivity(intent);
        } catch (RuntimeException error) {
            toast("تعذر فتح المهمة: " + error.getMessage());
        }
    }

    private void updateCard() {
        LinearLayout card = card();
        card.addView(text("التحديثات", 17, C_TEXT, true));
        card.addView(text("النسخة " + BuildConfig.VERSION_NAME + " (" + BuildConfig.VERSION_CODE + ")"
                + ". التحديثات بتنزل وبتتثبّت لحالها والجهاز فاضي.", 14, C_MUTED, false));
        String status = SelfUpdate.lastStatus(this);
        if (!status.isEmpty()) card.addView(text("آخر فحص: " + status, 13, C_MUTED, false));
        String ready = SelfUpdate.readyVersion(this, BuildConfig.VERSION_CODE);
        if (ready != null) {
            Button install = button("ثبّت التحديث " + ready + " هلأ", true);
            install.setOnClickListener(v -> SelfUpdate.openInstaller(this));
            card.addView(install);
        }
        Button check = button("شيّك على تحديث", false);
        check.setOnClickListener(v -> {
            check.setEnabled(false);
            check.setText("عم يشيّك…");
            busy = true;
            new Thread(() -> {
                String result = SelfUpdate.checkNow(this, Updates.config());
                com.yasminalsham.selfupdate.AutoInstaller.maybeInstall(this);
                ui.post(() -> {
                    busy = false;
                    toast(result);
                    render();
                });
            }).start();
        });
        card.addView(check);
        root.addView(card);
    }

    private void logCard() {
        List<String> lines = Log.lines(this);
        if (lines.isEmpty()) return;
        LinearLayout card = card();
        card.addView(text("آخر الأحداث", 15, C_TEXT, true));
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < Math.min(10, lines.size()); i++) out.append(lines.get(i)).append('\n');
        TextView log = text(out.toString().trim(), 12, C_MUTED, false);
        card.addView(log);
        root.addView(card);
    }

    // ------------------------------------------------------------------ helpers

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        render();
    }

    private void confirm(String title, String message, Runnable yes) {
        new AlertDialog.Builder(this)
                .setTitle(title)
                .setMessage(message)
                .setPositiveButton("نعم", (d, w) -> yes.run())
                .setNegativeButton("لا", null)
                .show();
    }

    private LinearLayout card() {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(14);
        card.setPadding(pad, pad, pad, pad);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(C_CARD);
        bg.setCornerRadius(dp(16));
        bg.setStroke(dp(1), Color.parseColor("#E7E5E4"));
        card.setBackground(bg);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.bottomMargin = dp(12);
        card.setLayoutParams(params);
        return card;
    }

    private TextView text(String value, int sp, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(sp);
        view.setTextColor(color);
        view.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
        view.setPadding(0, dp(3), 0, dp(3));
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        return view;
    }

    private Button button(String label, boolean primary) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextSize(15);
        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(dp(12));
        if (primary) {
            bg.setColor(C_BRAND);
            button.setTextColor(Color.WHITE);
        } else {
            bg.setColor(Color.parseColor("#F5F5F4"));
            bg.setStroke(dp(1), Color.parseColor("#D6D3D1"));
            button.setTextColor(C_TEXT);
        }
        button.setBackground(bg);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(48));
        params.topMargin = dp(8);
        button.setLayoutParams(params);
        return button;
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}

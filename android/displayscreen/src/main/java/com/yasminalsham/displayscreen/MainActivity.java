package com.yasminalsham.displayscreen;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * شاشة إعداد التطبيق على التلفزيون (بالريموت): حالة الاتصال، إذن الظهور فوق التطبيقات، طريقة العرض ومدته، والتجربة.
 * الخدمة تشتغل من هون ومع كل تشغيل للتلفزيون.
 */
public class MainActivity extends Activity {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private TextView status;
    private Button permission;
    private Button mode;
    private Button duration;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        ScreenService.start(this);

        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        int pad = dp(32);
        column.setPadding(pad, pad, pad, pad);

        TextView title = text("شاشة العرض — ياسمين الشام", 28, Color.rgb(244, 114, 182));
        title.setTypeface(Typeface.DEFAULT_BOLD);
        column.addView(title);
        column.addView(text("لما الموظفة تكبس «اعرض عالشاشة» على صورة فستان بالموقع، بتطلع الصورة هون فوق الكاميرات، وبترجع الكاميرات بعد المدة أو بزر الرجوع.", 16, Color.LTGRAY));

        status = text("", 18, Color.WHITE);
        status.setPadding(0, dp(16), 0, dp(16));
        column.addView(status);

        permission = button(view -> openOverlaySettings());
        column.addView(permission);
        mode = button(view -> {
            Prefs.setMode(this, Prefs.MODE_OVERLAY.equals(Prefs.mode(this)) ? Prefs.MODE_ACTIVITY : Prefs.MODE_OVERLAY);
            refresh();
        });
        column.addView(mode);
        duration = button(view -> {
            int current = Prefs.seconds(this);
            int next = Prefs.DURATIONS[0];
            for (int index = 0; index < Prefs.DURATIONS.length; index++) {
                if (Prefs.DURATIONS[index] == current) next = Prefs.DURATIONS[(index + 1) % Prefs.DURATIONS.length];
            }
            Prefs.setSeconds(this, next);
            refresh();
        });
        column.addView(duration);

        Button test = button(view -> Display.get(this).showTest());
        test.setText("تجربة العرض الآن");
        column.addView(test);
        Button delayed = button(view -> {
            handler.postDelayed(() -> Display.get(this).showTest(), 15_000L);
            status.setText("خلال 15 ثانية رجّعي التلفزيون على الكاميرات (HDMI) وشوفي إذا طلعت شاشة التجربة فوقها.");
        });
        delayed.setText("تجربة فوق الكاميرات (بعد 15 ثانية)");
        column.addView(delayed);

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.BLACK);
        scroll.addView(column);
        setContentView(scroll);
        permission.requestFocus();
    }

    @Override
    protected void onResume() {
        super.onResume();
        refresh();
        handler.post(ticker);
    }

    @Override
    protected void onPause() {
        handler.removeCallbacks(ticker);
        super.onPause();
    }

    private final Runnable ticker = new Runnable() {
        @Override public void run() {
            refreshStatus();
            handler.postDelayed(this, 2_000L);
        }
    };

    private void refresh() {
        boolean allowed = Display.get(this).canOverlay();
        permission.setText(allowed ? "✓ مسموح الظهور فوق التطبيقات" : "اسمحي بالظهور فوق التطبيقات (ضروري)");
        mode.setText(Prefs.MODE_OVERLAY.equals(Prefs.mode(this))
                ? "طريقة العرض: طبقة فوق الكاميرات (اكبسي للتبديل)"
                : "طريقة العرض: شاشة كاملة ثم رجوع للكاميرات (اكبسي للتبديل)");
        duration.setText("مدة العرض: " + label(Prefs.seconds(this)) + " (اكبسي للتغيير)");
        refreshStatus();
    }

    private void refreshStatus() {
        String overlay = Display.get(this).canOverlay() ? "" : "\n⚠ بدون إذن الظهور فوق التطبيقات ما رح تطلع الصور فوق الكاميرات.";
        status.setText("الاتصال: " + ScreenService.state + overlay);
    }

    private void openOverlaySettings() {
        Intent intent = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName()));
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException error) {
            status.setText("هالتلفزيون ما فيه صفحة الإذن مباشرة. افتحي: الإعدادات ← التطبيقات ← وصول خاص للتطبيقات ← الظهور فوق التطبيقات الأخرى ← شاشة العرض.");
        }
    }

    private static String label(int seconds) {
        return seconds < 60 ? seconds + " ثانية" : (seconds / 60) + (seconds / 60 == 1 ? " دقيقة" : " دقائق");
    }

    private TextView text(String value, int sp, int color) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextColor(color);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        view.setGravity(Gravity.START);
        view.setTextDirection(View.TEXT_DIRECTION_RTL);
        view.setPadding(0, dp(6), 0, dp(6));
        return view;
    }

    private Button button(View.OnClickListener listener) {
        Button view = new Button(this);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        view.setAllCaps(false);
        view.setOnClickListener(listener);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(8);
        view.setLayoutParams(params);
        return view;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}

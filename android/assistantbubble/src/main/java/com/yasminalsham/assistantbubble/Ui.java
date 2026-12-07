package com.yasminalsham.assistantbubble;

import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.widget.LinearLayout;
import android.widget.TextView;

/** ألوان وأشكال واجهات التطبيق الأصلية (النافذة الصغيرة، «عم اسمعك…»): أخضر ياسمين الشام الداكن + ذهبي + كريمي. */
final class Ui {
    static final int DARK = Color.parseColor("#183D32");
    static final int GREEN = Color.parseColor("#2F7A55");
    static final int MUTED = Color.parseColor("#5F7A70");
    static final int GOLD = Color.parseColor("#C8902E");
    static final int GOLD_LIGHT = Color.parseColor("#F1DCB2");
    static final int CREAM = Color.parseColor("#F7F4EC");
    static final int SOFT = Color.parseColor("#ECEFE8");
    static final int LINE = Color.parseColor("#E2E6DC");
    static final int RED = Color.parseColor("#B3261E");
    static final int AMBER = Color.parseColor("#B7791F");

    private final Context context;

    Ui(Context context) { this.context = context; }

    int dp(float value) { return Math.round(value * context.getResources().getDisplayMetrics().density); }

    TextView text(String value, float sp, int color, boolean bold) {
        TextView view = new TextView(context);
        view.setText(value);
        view.setTextSize(sp);
        view.setTextColor(color);
        view.setTextDirection(View.TEXT_DIRECTION_ANY_RTL);
        view.setLineSpacing(dp(2), 1f);
        if (bold) view.setTypeface(Typeface.create("sans-serif-medium", Typeface.BOLD));
        return view;
    }

    GradientDrawable round(int color, float radiusDp) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radiusDp));
        return shape;
    }

    GradientDrawable round(int color, float radiusDp, int stroke) {
        GradientDrawable shape = round(color, radiusDp);
        shape.setStroke(dp(1), stroke);
        return shape;
    }

    GradientDrawable circle(int color) {
        GradientDrawable shape = new GradientDrawable();
        shape.setShape(GradientDrawable.OVAL);
        shape.setColor(color);
        return shape;
    }

    TextView button(String label, int background, int color, View.OnClickListener onClick) {
        TextView view = text(label, 15, color, true);
        view.setGravity(Gravity.CENTER);
        view.setBackground(round(background, 14));
        view.setPadding(dp(18), dp(12), dp(18), dp(12));
        view.setOnClickListener(onClick);
        return view;
    }

    /** زر صغير بشكل حبة (اقتراحات، روابط الطلبات). */
    TextView chip(String label, int background, int color, int stroke, View.OnClickListener onClick) {
        TextView view = text(label, 13.5f, color, true);
        view.setGravity(Gravity.CENTER);
        view.setBackground(stroke == 0 ? round(background, 18) : round(background, 18, stroke));
        view.setPadding(dp(14), dp(8), dp(14), dp(8));
        view.setOnClickListener(onClick);
        return view;
    }

    /** زر دائري بأيقونة نصية (✕، ＋، ⤢، المايك). */
    TextView iconButton(String glyph, int background, int color, float sizeDp, View.OnClickListener onClick) {
        TextView view = text(glyph, sizeDp * 0.42f, color, true);
        view.setGravity(Gravity.CENTER);
        view.setIncludeFontPadding(false);
        view.setBackground(circle(background));
        view.setOnClickListener(onClick);
        return view;
    }

    TextView micDot(float sizeDp) {
        TextView view = iconButton("🎙", GREEN, Color.WHITE, sizeDp, null);
        view.setClickable(false);
        return view;
    }

    /** البطاقة السفلية: زوايا علوية مدوّرة، كريمية، مع ظل. */
    LinearLayout sheet() {
        LinearLayout box = new LinearLayout(context);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(CREAM);
        float r = dp(28);
        shape.setCornerRadii(new float[] {r, r, r, r, 0, 0, 0, 0});
        box.setBackground(shape);
        box.setElevation(dp(16));
        box.setClickable(true);
        return box;
    }

    /** مقبض صغير أعلى البطاقة. */
    View handle() {
        View bar = new View(context);
        bar.setBackground(round(Color.parseColor("#CDD3C8"), 3));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(dp(42), dp(5));
        params.gravity = Gravity.CENTER_HORIZONTAL;
        params.bottomMargin = dp(10);
        bar.setLayoutParams(params);
        return bar;
    }

    /** الشاشة كاملة (edge-to-edge): البطاقة ترتفع فوق شريط التنقل والكيبورد. */
    @SuppressWarnings("deprecation")
    void fitBottomInsets(View root, View sheet) {
        int base = sheet.getPaddingBottom();
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            int bottom = Build.VERSION.SDK_INT >= 30
                    ? insets.getInsets(WindowInsets.Type.ime() | WindowInsets.Type.systemBars()).bottom
                    : insets.getSystemWindowInsetBottom();
            sheet.setPadding(sheet.getPaddingLeft(), sheet.getPaddingTop(), sheet.getPaddingRight(), base + bottom);
            return insets;
        });
    }
}

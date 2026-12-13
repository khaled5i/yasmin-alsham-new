package com.yasminalsham.displayscreen;

import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.TextView;

/** واجهة العرض نفسها (للطبقة فوق الكاميرات وللشاشة الكاملة): شعار فوق، الصورة بالنص، تلميح الإغلاق تحت. */
final class ScreenViews {
    final FrameLayout root;
    final ImageView image;
    final TextView status;

    private ScreenViews(FrameLayout root, ImageView image, TextView status) {
        this.root = root;
        this.image = image;
        this.status = status;
    }

    static ScreenViews build(Context context) {
        FrameLayout root = new FrameLayout(context);
        root.setBackgroundColor(Color.rgb(12, 10, 12));
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);

        ImageView image = new ImageView(context);
        image.setScaleType(ImageView.ScaleType.FIT_CENTER);
        image.setAdjustViewBounds(false);
        FrameLayout.LayoutParams imageParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT);
        imageParams.setMargins(dp(context, 24), dp(context, 64), dp(context, 24), dp(context, 40));
        root.addView(image, imageParams);

        TextView title = text(context, "ياسمين الشام", 26, Color.rgb(244, 114, 182));
        title.setTypeface(Typeface.DEFAULT_BOLD);
        FrameLayout.LayoutParams titleParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        titleParams.topMargin = dp(context, 14);
        root.addView(title, titleParams);

        TextView status = text(context, "جاري تحميل التصميم…", 28, Color.WHITE);
        root.addView(status, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER));

        TextView hint = text(context, "زر الرجوع بالريموت للإغلاق", 14, Color.rgb(140, 140, 140));
        FrameLayout.LayoutParams hintParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        hintParams.bottomMargin = dp(context, 10);
        root.addView(hint, hintParams);

        root.setFocusable(true);
        root.setFocusableInTouchMode(true);
        return new ScreenViews(root, image, status);
    }

    private static TextView text(Context context, String value, int sp, int color) {
        TextView view = new TextView(context);
        view.setText(value);
        view.setTextColor(color);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        view.setGravity(Gravity.CENTER);
        return view;
    }

    private static int dp(Context context, int value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }
}

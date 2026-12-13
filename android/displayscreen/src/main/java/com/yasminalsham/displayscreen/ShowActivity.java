package com.yasminalsham.displayscreen;

import android.app.Activity;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.WindowManager;

/** طريقة العرض البديلة: شاشة كاملة. الإغلاق (زر الرجوع، المدة، أو الموقع) يرجّع التلفزيون للي كان عليه. */
public class ShowActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        ScreenViews views = ScreenViews.build(this);
        setContentView(views.root);
        Display.get(this).attach(this, views);
    }

    @Override
    public boolean onKeyUp(int keyCode, KeyEvent event) {
        if (Display.closesScreen(keyCode)) {
            Display.get(this).hide();
            return true;
        }
        return super.onKeyUp(keyCode, event);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        return Display.closesScreen(keyCode) || super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onDestroy() {
        Display.get(this).detach(this);
        super.onDestroy();
    }
}

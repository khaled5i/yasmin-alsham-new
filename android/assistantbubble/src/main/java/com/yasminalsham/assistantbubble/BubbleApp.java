package com.yasminalsham.assistantbubble;

import android.app.Application;

/** يشتغل قبل أي خدمة أو شاشة أو مستقبل: بيركّب سجل الانهيار (CrashLog). */
public final class BubbleApp extends Application {
    @Override public void onCreate() {
        super.onCreate();
        CrashLog.install(this);
    }
}

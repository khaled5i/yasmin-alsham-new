package com.yasminalsham.shop;

import android.app.Application;

import com.yasminalsham.shop.bubble.CrashLog;

/** قبل أي خدمة أو شاشة أو مستقبل: سجل الانهيار (يبين بشاشة الفقاعة وبصفحة «أجهزة المحل») والقنوات. */
public final class ShopApp extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        CrashLog.install(this);
        Notify.channels(this);
    }
}

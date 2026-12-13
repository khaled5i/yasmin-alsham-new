package com.yasminalsham.shop;

import com.yasminalsham.selfupdate.SelfUpdate;

/** التحديث الذاتي للتطبيق الموحّد: قناة واحدة «yasmin» (src/lib/app-updates.ts). */
public final class Updates {
    public static final String APP = "yasmin";

    private Updates() {}

    public static SelfUpdate.Config config() {
        return new SelfUpdate.Config(APP, "ياسمين الشام", BuildConfig.VERSION_CODE, BuildConfig.SITE_URL, BuildConfig.APP_UPDATE_SECRET);
    }
}

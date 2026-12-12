package com.yasminalsham.whatsappbridge;

import com.yasminalsham.selfupdate.SelfUpdate;

/** التحديث الذاتي لجسر واتساب (android/selfupdate): إعدادات هالتطبيق. */
final class Updates {
    private Updates() {}

    static SelfUpdate.Config config() {
        return new SelfUpdate.Config("whatsappbridge", "جسر واتساب", BuildConfig.VERSION_CODE, BuildConfig.SITE_URL, BuildConfig.APP_UPDATE_SECRET);
    }
}

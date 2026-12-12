package com.yasminalsham.assistantbubble;

import com.yasminalsham.selfupdate.SelfUpdate;

/** التحديث الذاتي للفقاعة (android/selfupdate): إعدادات هالتطبيق. */
final class Updates {
    private Updates() {}

    static SelfUpdate.Config config() {
        return new SelfUpdate.Config("assistantbubble", "فقاعة المساعد", BuildConfig.VERSION_CODE, BuildConfig.SITE_URL, BuildConfig.APP_UPDATE_SECRET);
    }
}

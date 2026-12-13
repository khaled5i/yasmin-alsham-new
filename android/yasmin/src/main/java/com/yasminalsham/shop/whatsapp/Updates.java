package com.yasminalsham.shop.whatsapp;

import com.yasminalsham.selfupdate.SelfUpdate;

/** بالتطبيق الموحّد: التحديث واحد للتطبيق كله («ياسمين الشام»)، فكل المهام بتسأل عن نفس القناة. */
final class Updates {
    private Updates() {}

    static SelfUpdate.Config config() {
        return com.yasminalsham.shop.Updates.config();
    }
}

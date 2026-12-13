package com.yasminalsham.shop;

import android.os.SystemClock;

/** «الجهاز مشغول»: الطابعة عم تطبع ⇒ التحديث التلقائي بيستنى (AutoInstaller). */
public final class Busy {
    private static volatile long until;

    private Busy() {}

    /** مشغول لـ ms من هلأ (بيستبدل المهلة السابقة). */
    public static void mark(long ms) {
        until = SystemClock.elapsedRealtime() + ms;
    }

    public static boolean now() {
        return SystemClock.elapsedRealtime() < until;
    }
}

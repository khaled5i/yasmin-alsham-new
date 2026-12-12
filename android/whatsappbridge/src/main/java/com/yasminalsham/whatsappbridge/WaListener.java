package com.yasminalsham.whatsappbridge;

import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import java.util.List;

import org.json.JSONObject;

/**
 * يستلم كل إشعارات الجوال من أندرويد (بعد إذن «الوصول للإشعارات») ويأخذ منها واتساب بس.
 * ما بيرد ولا بيلمس الإشعار: قراءة فقط.
 */
public final class WaListener extends NotificationListenerService {
    @Override
    public void onListenerConnected() {
        Scheduler.ensure(this);
        // رسائل وصلت قبل ما ينربط الإشعار (بعد إعادة تشغيل): خذها من الإشعارات الظاهرة الآن.
        try {
            StatusBarNotification[] active = getActiveNotifications();
            if (active != null) for (StatusBarNotification sbn : active) handle(sbn);
        } catch (Exception ignored) { /* */ }
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        handle(sbn);
    }

    private void handle(StatusBarNotification sbn) {
        if (sbn == null || !NotificationParser.PACKAGES.contains(sbn.getPackageName())) return;
        try {
            List<JSONObject> messages = NotificationParser.parse(this, sbn);
            if (messages.isEmpty() || Store.enqueue(this, messages) == 0) return;
            Scheduler.syncNow(this);
            // الفويس بينزل ملفه بعد الإشعار بثواني: دورة تانية بعد شوي ترفعه وتربطه بالرسالة.
            for (JSONObject message : messages) {
                if ("audio".equals(message.optString("type"))) { Scheduler.syncLater(this, 30); break; }
            }
        } catch (Exception ignored) {
            // ما نوقف خدمة الإشعارات بسبب إشعار واحد
        }
    }
}

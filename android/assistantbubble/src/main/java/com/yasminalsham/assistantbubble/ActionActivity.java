package com.yasminalsham.assistantbubble;

import android.app.Activity;
import android.app.NotificationManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;

/**
 * زر «✓ …» في إشعار رد المساعد: ينفّذ الاقتراح مباشرة (نفس زر «تنفيذ» في المحادثة) بلا فتح المساعد.
 * whatsapp_message: يفتح واتساب على الرسالة الجاهزة أولًا (المدير يضغط إرسال بنفسه) ثم يسجّلها منفّذة.
 * نشاط شفاف بلا واجهة: أندرويد 12+ يمنع فتح التطبيقات من خدمة بعد ضغط زر إشعار، فالنشاط هو من يفتح واتساب.
 */
public final class ActionActivity extends Activity {
    static final String EXTRA_ACTION_ID = "action_id";
    static final String EXTRA_KIND = "kind";
    static final String EXTRA_LINK = "link";
    static final String EXTRA_SUMMARY = "summary";
    static final String EXTRA_NOTIFICATION_ID = "notification_id";
    static final String EXTRA_CONVERSATION = "conversation";

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent intent = getIntent();
        String actionId = intent.getStringExtra(EXTRA_ACTION_ID);
        String kind = String.valueOf(intent.getStringExtra(EXTRA_KIND));
        String link = intent.getStringExtra(EXTRA_LINK);
        String summary = String.valueOf(intent.getStringExtra(EXTRA_SUMMARY));
        int notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, 0);
        String conversationId = intent.getStringExtra(EXTRA_CONVERSATION);
        if (actionId == null) { finish(); return; }

        boolean whatsapp = "whatsapp_message".equals(kind) && link != null && link.startsWith("https://");
        if (whatsapp) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(link)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception error) {
                Toast.makeText(this, "ما في واتساب على الجوال.", Toast.LENGTH_LONG).show();
                finish();
                return;
            }
        }
        Toast.makeText(this, whatsapp ? "فتحت واتساب على الرسالة" : "عم نفّذ: " + summary, Toast.LENGTH_SHORT).show();
        new Thread(() -> {
            String message;
            boolean done;
            try {
                org.json.JSONObject action = Api.execute(this, actionId);
                done = "executed".equals(action.optString("status"));
                String result = action.optString("result", "");
                message = done ? (whatsapp ? "" : "تم ✓ " + (result.isEmpty() || "null".equals(result) ? summary : result))
                        : "ما انفّذ: " + (result.isEmpty() || "null".equals(result) ? "افتح المساعد وشوف" : result);
            } catch (Http.HttpError error) {
                done = false;
                message = error.status == 409 ? "هالاقتراح انحسم قبل." : "ما انفّذ: " + error.getMessage();
            } catch (Auth.NotLinkedException error) {
                done = false;
                message = "الجوال مو مربوط بحسابك. افتح المساعد مرة.";
            } catch (Exception error) {
                done = false;
                message = "ما في نت هلق. جرّب كمان شوي.";
            }
            boolean executed = done;
            String text = message;
            runOnUiThread(() -> {
                if (!text.isEmpty()) Toast.makeText(getApplicationContext(), text, Toast.LENGTH_LONG).show();
                if (executed && notificationId != 0) {
                    ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).cancel(notificationId);
                } else if (!executed && conversationId != null && !whatsapp) {
                    // الفشل يحتاج قرار: نفتح المحادثة نفسها
                    startActivity(new Intent(this, MiniPanelActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            .putExtra(MiniPanelActivity.EXTRA_CONVERSATION, conversationId));
                }
                finish();
            });
        }).start();
    }
}

package com.yasminalsham.selfupdate;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * شاشة صغيرة تثبّت النسخة اللي نزّلها SelfUpdate: تتأكد من إذن «التثبيت من هذا التطبيق»،
 * تتحقق من البصمة، وتفتح شاشة أندرويد «تثبيت» (PackageInstaller). بعد التثبيت أندرويد بيسكّر
 * التطبيق ويرجّعه بالنسخة الجديدة (BootReceiver على MY_PACKAGE_REPLACED بيشغّل الخدمات).
 */
public final class InstallActivity extends Activity {
    private static final String ACTION_STATUS = "com.yasminalsham.selfupdate.STATUS";
    private TextView message;
    private Button action;
    private boolean started;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setGravity(Gravity.CENTER);
        layout.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        layout.setBackgroundColor(Color.parseColor("#FAF7F5"));
        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        layout.setPadding(pad, pad, pad, pad);
        message = new TextView(this);
        message.setTextSize(17);
        message.setTextColor(Color.parseColor("#1C1917"));
        message.setGravity(Gravity.CENTER);
        action = new Button(this);
        action.setAllCaps(false);
        action.setVisibility(View.GONE);
        layout.addView(message);
        layout.addView(action);
        setContentView(layout);
        handleStatus(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleStatus(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (!started) prepare();
    }

    private void prepare() {
        File apk = SelfUpdate.readyFile(this);
        String name = SelfUpdate.prefs(this).getString("readyName", "");
        if (apk == null || !apk.isFile()) {
            show("ما في تحديث جاهز. التطبيق بيشيّك لحاله كل كم ساعة.", null, null);
            return;
        }
        if (android.os.Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            show("أول مرة بس: اسمح لهالتطبيق يثبّت تحديثاته.\nبالشاشة الجاية فعّل «السماح من هذا المصدر» وارجع.", "افتح الإعداد", v ->
                    startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()))));
            return;
        }
        show("عم جهّز النسخة " + name + "…", null, null);
        started = true;
        new Thread(() -> {
            try {
                String expected = SelfUpdate.prefs(this).getString("readySha", "");
                if (!expected.equals(SelfUpdate.sha256(apk))) {
                    SelfUpdate.clearReady(this);
                    runOnUiThread(() -> show("الملف تالف وانحذف. التطبيق رح ينزّله من جديد.", null, null));
                    return;
                }
                install(apk);
            } catch (Exception error) {
                started = false;
                runOnUiThread(() -> show("تعذر التثبيت: " + error.getMessage(), "جرّب مرة تانية", v -> prepare()));
            }
        }).start();
    }

    private void install(File apk) throws Exception {
        PackageInstaller installer = getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(getPackageName());
        if (android.os.Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("update.apk", 0, apk.length())) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
                session.fsync(out);
            }
            Intent status = new Intent(this, InstallActivity.class).setAction(ACTION_STATUS).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (android.os.Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            session.commit(PendingIntent.getActivity(this, id, status, flags).getIntentSender());
        }
        runOnUiThread(() -> show("اضغط «تثبيت» بالشاشة اللي رح تطلع.", null, null));
    }

    private void handleStatus(Intent intent) {
        if (intent == null || !ACTION_STATUS.equals(intent.getAction())) return;
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return;
        }
        started = false;
        if (status == PackageInstaller.STATUS_SUCCESS) {
            SelfUpdate.clearReady(this);
            show("تم التحديث ✅", null, null);
        } else if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            show("ألغيت التثبيت. التحديث لسا جاهز.", "ثبّت الآن", v -> prepare());
        } else {
            String detail = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            show("ما زبط التثبيت" + (detail == null ? "" : ": " + detail), "جرّب مرة تانية", v -> prepare());
        }
    }

    private void show(String text, String button, View.OnClickListener click) {
        message.setText(text);
        if (button == null) {
            action.setVisibility(View.GONE);
        } else {
            action.setText(button);
            action.setOnClickListener(click);
            action.setVisibility(View.VISIBLE);
        }
    }
}

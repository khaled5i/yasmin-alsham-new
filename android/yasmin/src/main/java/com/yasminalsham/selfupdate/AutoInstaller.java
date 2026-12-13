package com.yasminalsham.selfupdate;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.os.Build;

import com.yasminalsham.shop.BuildConfig;
import com.yasminalsham.shop.Busy;
import com.yasminalsham.shop.Log;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * تثبيت التحديث بلا ضغطة (التطبيق الموحّد فقط؛ الكود المشترك SelfUpdate ما تغيّر).
 *
 * أندرويد 12+ بيسمح لتطبيق يحدّث حاله بلا سؤال إذا: عنده REQUEST_INSTALL_PACKAGES و
 * UPDATE_PACKAGES_WITHOUT_USER_ACTION، وانسمح له «التثبيت من هذا المصدر» مرة، والنسخة الجديدة
 * بنفس التوقيع. إذا الجهاز أصر على السؤال (STATUS_PENDING_USER_ACTION) بيضل إشعار SelfUpdate
 * «اضغط للتثبيت» متل التطبيقات القديمة.
 *
 * ما بيثبّت والطابعة عم تطبع (Busy): التثبيت بيسكّر التطبيق ثواني وبيرجع لحاله.
 */
public final class AutoInstaller {
    static final String ACTION_RESULT = "com.yasminalsham.shop.UPDATE_RESULT";
    private static final long RETRY_MS = 30 * 60_000L;

    private AutoInstaller() {}

    /** من CoreService بعد كل فحص، وكل دقيقة: إذا في نسخة جاهزة والجهاز فاضي، ثبّتها. */
    public static void maybeInstall(Context context) {
        Context app = context.getApplicationContext();
        String ready = SelfUpdate.readyVersion(app, BuildConfig.VERSION_CODE);
        if (ready == null) return;
        if (Build.VERSION.SDK_INT < 31) return; // أقدم من أندرويد 12: لازم ضغطة، والإشعار موجود
        if (!app.getPackageManager().canRequestPackageInstalls()) return; // الإذن من الشاشة الرئيسية
        if (Busy.now()) return;
        SharedPreferences prefs = SelfUpdate.prefs(app);
        int readyCode = prefs.getInt("readyCode", 0);
        if (prefs.getInt("autoAskedCode", 0) == readyCode) return; // الجهاز طلب ضغطة لهالنسخة: الإشعار كافي
        if (prefs.getInt("autoCode", 0) == readyCode
                && System.currentTimeMillis() - prefs.getLong("autoAt", 0) < RETRY_MS) return;
        prefs.edit().putInt("autoCode", readyCode).putLong("autoAt", System.currentTimeMillis()).commit();
        File apk = SelfUpdate.readyFile(app);
        try {
            if (apk == null || !apk.isFile()) return;
            String expected = prefs.getString("readySha", "");
            if (!expected.equals(SelfUpdate.sha256(apk))) {
                SelfUpdate.clearReady(app);
                Log.note(app, "ملف التحديث تالف وانحذف، رح ينزل من جديد");
                return;
            }
            Log.note(app, "عم يثبّت التحديث " + ready + " لحاله");
            commit(app, apk);
        } catch (Exception error) {
            Log.note(app, "تعذر التثبيت التلقائي: " + error.getMessage());
        }
    }

    @androidx.annotation.RequiresApi(31)
    private static void commit(Context context, File apk) throws Exception {
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(context.getPackageName());
        params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        if (Build.VERSION.SDK_INT >= 34) {
            params.setPackageSource(PackageInstaller.PACKAGE_SOURCE_OTHER);
        }
        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("update.apk", 0, apk.length())) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
                session.fsync(out);
            }
            Intent result = new Intent(context, InstallResultReceiver.class).setAction(ACTION_RESULT);
            PendingIntent pending = PendingIntent.getBroadcast(context, id, result,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
            session.commit(pending.getIntentSender());
        }
    }

    /** نتيجة التثبيت (لما ما بيكمل لحاله). */
    static void onResult(Context context, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        SharedPreferences prefs = SelfUpdate.prefs(context);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            // الجهاز بدّه موافقة: ما منفتح شاشة من الخلفية، إشعار «اضغط للتثبيت» بيكفي.
            prefs.edit().putInt("autoAskedCode", prefs.getInt("readyCode", 0)).apply();
            Log.note(context, "الجهاز طلب ضغطة لتثبيت التحديث: اضغط على إشعار «تحديث جديد»");
            return;
        }
        if (status == PackageInstaller.STATUS_SUCCESS) {
            SelfUpdate.clearReady(context);
            return;
        }
        String detail = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        Log.note(context, "التثبيت التلقائي ما زبط (" + status + ")" + (detail == null ? "" : ": " + detail));
    }

    /** بعد ما ينتهي التحديث (MY_PACKAGE_REPLACED): امسح الملف والإشعار إذا صرنا على النسخة الجديدة. */
    public static void afterUpdate(Context context) {
        // clearReady بيمسح إشعار «تحديث جديد — اضغط للتثبيت» كمان.
        if (SelfUpdate.readyVersion(context, BuildConfig.VERSION_CODE) == null) SelfUpdate.clearReady(context);
        // بدل «نسخة X جاهزة للتثبيت» اللي بيضل معلّق بعد ما تثبّتت.
        String stamp = new java.text.SimpleDateFormat("MM-dd HH:mm", java.util.Locale.ROOT).format(new java.util.Date());
        SelfUpdate.prefs(context).edit()
                .putString("status", stamp + " — انحدّث للنسخة " + BuildConfig.VERSION_NAME)
                .apply();
    }
}

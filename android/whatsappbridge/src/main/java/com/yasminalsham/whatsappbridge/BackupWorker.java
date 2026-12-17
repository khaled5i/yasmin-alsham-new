package com.yasminalsham.whatsappbridge;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

import org.json.JSONObject;

/**
 * النسخة الاحتياطية المشفّرة (msgstore.db.crypt15، يكتبها واتساب كل ليلة) ⇒ أجزاء 4 ميغا عبر الموقع للتخزين.
 * تبقى مشفّرة؛ المفتاح على كمبيوتر المالك فقط (scripts/whatsapp/device-sync.mjs يفكها ويستوردها).
 * يكمّل من آخر جزء وصل إذا انقطع (الدورة محدودة بـ 10 دقائق من أندرويد). على الواي فاي فقط، إلا «ارفع الآن».
 */
public final class BackupWorker extends Worker {
    /** حدّ جسم الطلب على Vercel 4.5 ميغا: قطع 4 ميغا (نسخة 157 ميغا ≈ 40 قطعة). */
    static final long PART_BYTES = 4L * 1024 * 1024;
    /** واتساب لسا عم يكتب النسخة؟ ننتظر لتهدأ. */
    private static final long SETTLE_MS = 10 * 60_000;
    private static final long RUN_BUDGET_MS = 8 * 60_000;

    public BackupWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        try {
            boolean finished = upload(context, System.currentTimeMillis() + RUN_BUDGET_MS);
            Store.ok(context, "backup");
            // ما خلص بهالدورة (الوقت): دورة تانية فورًا تكمّل من آخر جزء.
            if (!finished) Scheduler.backupNow(context, getInputData().getBoolean("anyNetwork", false));
            return Result.success();
        } catch (Exception error) {
            Store.error(context, "backup", error);
            return getRunAttemptCount() < 4 ? Result.retry() : Result.failure();
        }
    }

    static String backupId(File file) {
        SimpleDateFormat day = new SimpleDateFormat("yyyy-MM-dd", Locale.ROOT);
        day.setTimeZone(TimeZone.getTimeZone("Asia/Riyadh"));
        return day.format(new Date(file.lastModified())) + "-" + (file.lastModified() / 1000L);
    }

    /** يرجع true إذا ما في شي لازم يكمل. */
    static synchronized boolean upload(Context context, long deadline) throws Exception {
        if (!WaFiles.canRead()) return true;
        File file = WaFiles.backup();
        if (file == null || System.currentTimeMillis() - file.lastModified() < SETTLE_MS) return true;
        String id = backupId(file);
        if (!id.equals(Store.backupUploaded(context)) && !uploadFull(context, file, id, deadline)) return false;
        return uploadIncrements(context, id, deadline);
    }

    /**
     * واتساب صار يكتب النسخة الكاملة نادرًا، وكل ليلة msgstore-increment-<n>.db.crypt15 بتغييرات اليوم (مئات الكيلوبايت).
     * كل ملف بقطعة وحدة، مربوط بالنسخة الكاملة اللي قبله.
     */
    private static boolean uploadIncrements(Context context, String id, long deadline) throws Exception {
        for (File increment : WaFiles.increments()) {
            if (System.currentTimeMillis() > deadline) return false;
            if (System.currentTimeMillis() - increment.lastModified() < SETTLE_MS) continue;
            int index = WaFiles.incrementIndex(increment);
            long seconds = increment.lastModified() / 1000L;
            String key = index + "-" + seconds;
            if (Store.incrementUploaded(context, id, key)) continue;
            long size = increment.length();
            if (size > PART_BYTES) throw new IllegalStateException(increment.getName() + " أكبر من 4 ميغا (" + size + ")");
            byte[] data = new byte[(int) size];
            try (java.io.RandomAccessFile input = new java.io.RandomAccessFile(increment, "r")) {
                input.readFully(data);
            }
            if (increment.lastModified() / 1000L != seconds) continue; // واتساب عم يكتبه هلق: الدورة الجاية
            Api.upload("backup-increment", id + "/increment-" + index + "-" + seconds, data);
            Store.incrementFinished(context, id, key);
        }
        return true;
    }

    private static boolean uploadFull(Context context, File file, String id, long deadline) throws Exception {
        long size = file.length();
        int parts = (int) ((size + PART_BYTES - 1) / PART_BYTES);
        int start = id.equals(Store.backupInProgress(context)) ? Store.backupPartsDone(context) : 0;
        for (int part = start; part < parts; part++) {
            if (System.currentTimeMillis() > deadline) return false;
            if (!id.equals(backupId(file))) throw new IllegalStateException("واتساب كتب نسخة جديدة أثناء الرفع، رح نبدأ من جديد");
            long offset = part * PART_BYTES;
            long length = Math.min(PART_BYTES, size - offset);
            byte[] data = new byte[(int) length];
            try (java.io.RandomAccessFile input = new java.io.RandomAccessFile(file, "r")) {
                input.seek(offset);
                input.readFully(data);
            }
            Api.upload("backup-part", id + "/" + part, data);
            Store.backupProgress(context, id, part + 1);
        }
        Api.post(new JSONObject().put("step", "backup-done").put("backupId", id).put("parts", parts)
                .put("totalSize", size).put("modifiedAt", Store.iso(file.lastModified())));
        Store.backupFinished(context, id);
        return true;
    }
}

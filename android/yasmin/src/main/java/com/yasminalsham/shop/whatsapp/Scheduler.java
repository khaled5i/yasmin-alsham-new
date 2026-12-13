package com.yasminalsham.shop.whatsapp;

import android.content.Context;

import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import java.util.concurrent.TimeUnit;

/** جدولة الدورات: سريعة عند كل إشعار + كل 15 دقيقة، والنسخة الاحتياطية كل ساعة على الواي فاي. */
final class Scheduler {
    private Scheduler() {}

    private static Constraints network(NetworkType type) {
        return new Constraints.Builder().setRequiredNetworkType(type).build();
    }

    static void ensure(Context context) {
        WorkManager work = WorkManager.getInstance(context);
        work.enqueueUniquePeriodicWork("wa-sync-periodic", ExistingPeriodicWorkPolicy.KEEP,
                new PeriodicWorkRequest.Builder(SyncWorker.class, 15, TimeUnit.MINUTES)
                        .setConstraints(network(NetworkType.CONNECTED)).build());
        work.enqueueUniquePeriodicWork("wa-backup-periodic", ExistingPeriodicWorkPolicy.KEEP,
                new PeriodicWorkRequest.Builder(BackupWorker.class, 1, TimeUnit.HOURS)
                        .setConstraints(network(NetworkType.UNMETERED)).build());
    }

    /** رسالة جديدة: أرسل الآن (وإذا في دورة شغالة، بعدها مباشرة). */
    static void syncNow(Context context) {
        WorkManager.getInstance(context).enqueueUniqueWork("wa-sync-now", ExistingWorkPolicy.APPEND_OR_REPLACE,
                new OneTimeWorkRequest.Builder(SyncWorker.class)
                        .setConstraints(network(NetworkType.CONNECTED))
                        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS).build());
    }

    static void syncLater(Context context, int seconds) {
        WorkManager.getInstance(context).enqueueUniqueWork("wa-sync-later", ExistingWorkPolicy.REPLACE,
                new OneTimeWorkRequest.Builder(SyncWorker.class)
                        .setInitialDelay(seconds, TimeUnit.SECONDS)
                        .setConstraints(network(NetworkType.CONNECTED)).build());
    }

    /** anyNetwork: من زر «ارفع النسخة الآن» حتى على بيانات الجوال. */
    static void backupNow(Context context, boolean anyNetwork) {
        WorkManager.getInstance(context).enqueueUniqueWork("wa-backup-now", ExistingWorkPolicy.APPEND_OR_REPLACE,
                new OneTimeWorkRequest.Builder(BackupWorker.class)
                        .setConstraints(network(anyNetwork ? NetworkType.CONNECTED : NetworkType.UNMETERED))
                        .setInputData(new Data.Builder().putBoolean("anyNetwork", anyNetwork).build())
                        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 60, TimeUnit.SECONDS).build());
    }
}

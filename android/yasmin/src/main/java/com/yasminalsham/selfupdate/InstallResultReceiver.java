package com.yasminalsham.selfupdate;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** نتيجة جلسة PackageInstaller اللي بلّشها AutoInstaller. */
public final class InstallResultReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !AutoInstaller.ACTION_RESULT.equals(intent.getAction())) return;
        AutoInstaller.onResult(context.getApplicationContext(), intent);
    }
}

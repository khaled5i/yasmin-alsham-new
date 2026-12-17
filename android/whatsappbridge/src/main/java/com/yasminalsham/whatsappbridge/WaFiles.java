package com.yasminalsham.whatsappbridge;

import android.os.Build;
import android.os.Environment;

import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * مجلدات واتساب على ذاكرة الجوال (تحتاج «الوصول لكل الملفات»):
 *   Android/media/com.whatsapp.w4b/WhatsApp Business/Media/WhatsApp Business Voice Notes/<أسبوع>/PTT-….opus
 *   Android/media/com.whatsapp.w4b/WhatsApp Business/Databases/msgstore.db.crypt15
 * (والمسارات القديمة قبل أندرويد 11، وواتساب العادي احتياطًا.)
 */
final class WaFiles {
    static final Pattern VOICE_NAME = Pattern.compile("^PTT-\\d{8}-WA\\d{3,6}\\.(opus|ogg|m4a|aac|amr)$", Pattern.CASE_INSENSITIVE);

    private WaFiles() {}

    static boolean canRead() {
        return Build.VERSION.SDK_INT < 30 || Environment.isExternalStorageManager();
    }

    private static List<File> roots() {
        File storage = Environment.getExternalStorageDirectory();
        List<File> roots = new ArrayList<>();
        roots.add(new File(storage, "Android/media/com.whatsapp.w4b/WhatsApp Business"));
        roots.add(new File(storage, "WhatsApp Business"));
        roots.add(new File(storage, "Android/media/com.whatsapp/WhatsApp"));
        roots.add(new File(storage, "WhatsApp"));
        return roots;
    }

    /** أول مجلد واتساب موجود (للأعمال أولًا). */
    static File root() {
        for (File root : roots()) if (new File(root, "Databases").isDirectory() || new File(root, "Media").isDirectory()) return root;
        return null;
    }

    static List<File> voiceNotes(long sinceMs) {
        List<File> out = new ArrayList<>();
        File root = root();
        if (root == null) return out;
        File media = new File(root, "Media");
        File[] folders = media.listFiles((dir, name) -> name.endsWith("Voice Notes"));
        if (folders == null) return out;
        for (File folder : folders) {
            File[] weeks = folder.listFiles(File::isDirectory);
            if (weeks == null) continue;
            for (File week : weeks) {
                if (week.lastModified() < sinceMs) continue; // مجلد أسبوع قديم ما تغيّر
                File[] files = week.listFiles((dir, name) -> VOICE_NAME.matcher(name).matches());
                if (files == null) continue;
                for (File file : files) if (file.lastModified() >= sinceMs && file.length() > 0) out.add(file);
            }
        }
        out.sort((a, b) -> Long.compare(a.lastModified(), b.lastModified()));
        return out;
    }

    static final Pattern INCREMENT_NAME = Pattern.compile("^msgstore-increment-(\\d{1,4})\\.db\\.crypt15$");

    /** رقم الملف التزايدي من اسمه، أو -1. */
    static int incrementIndex(File file) {
        java.util.regex.Matcher match = INCREMENT_NAME.matcher(file.getName());
        return match.matches() ? Integer.parseInt(match.group(1)) : -1;
    }

    /** Databases/msgstore-increment-<n>.db.crypt15 (تغييرات كل ليلة بعد النسخة الكاملة)، بالترتيب. */
    static List<File> increments() {
        List<File> out = new ArrayList<>();
        File root = root();
        if (root == null) return out;
        File[] files = new File(root, "Databases").listFiles((dir, name) -> INCREMENT_NAME.matcher(name).matches());
        if (files == null) return out;
        for (File file : files) if (file.isFile() && file.length() > 0) out.add(file);
        out.sort((a, b) -> Integer.compare(incrementIndex(a), incrementIndex(b)));
        return out;
    }

    static File backup() {
        File root = root();
        if (root == null) return null;
        File file = new File(root, "Databases/msgstore.db.crypt15");
        return file.isFile() ? file : null;
    }
}

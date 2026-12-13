package com.yasminalsham.displayscreen;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** ينزّل صورة الفستان ويصغّرها لحدود شاشة Full HD حتى ما تملى ذاكرة التلفزيون. */
final class ImageLoader {
    private static final int MAX_BYTES = 25 * 1024 * 1024;

    private ImageLoader() {}

    static Bitmap load(String url, int maxWidth, int maxHeight) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        byte[] bytes;
        try {
            connection.setConnectTimeout(20_000);
            connection.setReadTimeout(60_000);
            int status = connection.getResponseCode();
            if (status != 200) throw new IOException("الصورة ما نزلت (" + status + ")");
            try (InputStream in = connection.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                    if (out.size() > MAX_BYTES) throw new IOException("الصورة كبيرة كتير");
                }
                bytes = out.toByteArray();
            }
        } finally {
            connection.disconnect();
        }
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new IOException("ملف الصورة تالف");
        int sample = 1;
        while (bounds.outWidth / (sample * 2) >= maxWidth || bounds.outHeight / (sample * 2) >= maxHeight) sample *= 2;
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inSampleSize = sample;
        Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        if (bitmap == null) throw new IOException("ملف الصورة تالف");
        return bitmap;
    }
}

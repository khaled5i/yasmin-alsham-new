package com.yasminalsham.shop.bubble;

import com.yasminalsham.shop.BuildConfig;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

import java.util.concurrent.Executors;

/**
 * نافذة المساعد: صفحة /dashboard/assistant/ من الموقع في WebView (نفس المساعد بكل ميزاته: الصوت، الاقتراحات،
 * فتح الطلبات). تسجيل الدخول أول مرة من صفحة الموقع نفسها ويبقى محفوظًا.
 * «إغلاق» يرجعها للخلف (moveTaskToBack) فتفتح المرة الجاية فورًا بلا تحميل.
 * window.YasminBubble متاحة لصفحات الموقع فقط (Prefs.isSiteUrl).
 */
public final class PanelActivity extends Activity {
    static final String EXTRA_ORDER = "order";
    static final String EXTRA_CONVERSATION = "conversation";
    private static final int REQUEST_MIC = 11;
    private static final int REQUEST_FILE = 12;

    private WebView web;
    private ProgressBar progress;
    private volatile String currentUrl = "";
    private PermissionRequest pendingMic;
    private ValueCallback<Uri[]> pendingFiles;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.parseColor("#0F2A22"));
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#F6F7F2"));
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(true);
        root.addView(progress, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 8));
        setContentView(root);

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUserAgentString(settings.getUserAgentString() + " YasminBubble/" + BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptCookie(true);
        web.addJavascriptInterface(new Bridge(), "YasminBubble");

        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (Prefs.isSiteUrl(url)) return false;
                // واتساب، اتصال، روابط خارجية: تطبيقاتها
                try { startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
                catch (ActivityNotFoundException ignored) { /* */ }
                return true;
            }
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                currentUrl = url;
                progress.setVisibility(View.VISIBLE);
            }
            @Override public void onPageFinished(WebView view, String url) {
                currentUrl = url;
                progress.setVisibility(View.GONE);
            }
            @Override public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) { currentUrl = url; }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                boolean site = Prefs.isSiteUrl(request.getOrigin().toString());
                boolean audio = false;
                for (String resource : request.getResources()) if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) audio = true;
                if (!site || !audio) { request.deny(); return; }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                } else {
                    pendingMic = request;
                    requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, REQUEST_MIC);
                }
            }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFiles != null) pendingFiles.onReceiveValue(null);
                pendingFiles = callback;
                try {
                    startActivityForResult(params.createIntent(), REQUEST_FILE);
                    return true;
                } catch (ActivityNotFoundException error) {
                    pendingFiles = null;
                    return false;
                }
            }
        });

        // أندرويد 16 لا يستدعي onBackPressed للتطبيقات الحديثة
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
        web.loadUrl(urlFor(getIntent()));
    }

    private void goBack() {
        if (web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    private static String urlFor(Intent intent) {
        return Prefs.panelUrl(intent == null ? null : intent.getStringExtra(EXTRA_ORDER),
                intent == null ? null : intent.getStringExtra(EXTRA_CONVERSATION));
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        boolean specific = intent.getStringExtra(EXTRA_ORDER) != null || intent.getStringExtra(EXTRA_CONVERSATION) != null;
        // فتح عادي من الفقاعة: نرجع لنافذة المساعد كما تُركت (إلا إن كانت على صفحة أخرى من الموقع)
        String path = Uri.parse(currentUrl).getPath();
        boolean onPanel = path != null && path.replaceAll("/$", "").equals(Prefs.PANEL_PATH.replaceAll("/$", ""));
        if (specific || !onPanel) web.loadUrl(urlFor(intent));
    }

    /** أندرويد 12 وأقدم فقط؛ الأحدث عبر OnBackInvokedDispatcher أعلاه. */
    @SuppressLint("GestureBackNavigation")
    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() { goBack(); }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        if (requestCode == REQUEST_MIC && pendingMic != null) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) pendingMic.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            else pendingMic.deny();
            pendingMic = null;
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQUEST_FILE && pendingFiles != null) {
            pendingFiles.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            pendingFiles = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }

    /** window.YasminBubble — يُستدعى من خيط WebView الخلفي. */
    private final class Bridge {
        @JavascriptInterface public void close() {
            if (!Prefs.isSiteUrl(currentUrl)) return;
            runOnUiThread(() -> moveTaskToBack(true));
        }

        @JavascriptInterface public boolean needsLink() {
            return Prefs.isSiteUrl(currentUrl) && !Auth.isLinked(PanelActivity.this);
        }

        @JavascriptInterface public void link(String email, String tokenHash) {
            if (!Prefs.isSiteUrl(currentUrl) || tokenHash == null || tokenHash.isEmpty()) return;
            Executors.newSingleThreadExecutor().execute(() -> {
                try {
                    Auth.link(PanelActivity.this, email, tokenHash);
                    runOnUiThread(() -> Toast.makeText(PanelActivity.this, "انربط الجوال بحسابك ✓", Toast.LENGTH_SHORT).show());
                    if (new Prefs(PanelActivity.this).serviceEnabled()) BubbleService.start(PanelActivity.this, BubbleService.ACTION_START);
                } catch (Exception error) {
                    runOnUiThread(() -> Toast.makeText(PanelActivity.this, "تعذر ربط الجوال: " + error.getMessage(), Toast.LENGTH_LONG).show());
                }
            });
        }
    }
}

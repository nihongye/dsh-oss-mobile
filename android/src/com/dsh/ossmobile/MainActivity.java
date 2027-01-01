package com.dsh.ossmobile;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.graphics.Insets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedDispatcher;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

public class MainActivity extends Activity {
    private static final String ASSET_HOST = "appassets.local";
    private static final String START_URL = "https://appassets.local/index.html";
    private static final int FILE_CHOOSER_REQUEST = 1001;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private DownloadBridge downloadBridge;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window window = getWindow();
        int chromeColor = Color.parseColor("#F3F6FB");
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.getDecorView().setBackgroundColor(chromeColor);
        if (Build.VERSION.SDK_INT >= 35) {
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor(Color.TRANSPARENT);
        } else {
            window.setStatusBarColor(chromeColor);
            window.setNavigationBarColor(chromeColor);
        }
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(mask, mask);
            }
        } else {
            View decor = window.getDecorView();
            int flags = decor.getSystemUiVisibility();
            if (Build.VERSION.SDK_INT >= 23) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= 26) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            decor.setSystemUiVisibility(flags);
        }

        webView = new WebView(this);
        webView.setBackgroundColor(chromeColor);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(chromeColor);
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 35) {
            // Android 15+ enforces edge-to-edge for targetSdk 35+. Pad the
            // root container by system bars/cutout/IME so the PWA viewport
            // stays clear of the status/navigation bars and the keyboard.
            root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View view, WindowInsets insets) {
                    Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                            | WindowInsets.Type.displayCutout()
                            | WindowInsets.Type.ime());
                    view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                    return WindowInsets.CONSUMED;
                }
            });
            root.requestApplyInsets();
        }

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // Always load freshly bundled PWA assets; never serve stale JS/CSS cached
        // by a previous APK version through WebView's HTTP cache.
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setUserAgentString(settings.getUserAgentString() + " DSHMobileApp/1.1");
        WebView.setWebContentsDebuggingEnabled(true);

        webView.clearCache(true);
        downloadBridge = new DownloadBridge();
        webView.addJavascriptInterface(downloadBridge, "DshAndroid");
        webView.setWebViewClient(new LocalAssetClient());
        webView.setWebChromeClient(new ChromeClient());
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                () -> handleBackRequest()
            );
        }
        webView.loadUrl(buildLaunchUrl(getIntent()));
    }

    private String buildLaunchUrl(Intent intent) {
        if (intent == null) return START_URL;
        String token = intent.getStringExtra("pair_token");
        if (token != null && !token.isEmpty()) {
            return START_URL + "#pair=" + token;
        }
        String pairUrl = intent.getStringExtra("pair_url");
        if (pairUrl != null && !pairUrl.isEmpty()) {
            int idx = pairUrl.indexOf("#pair=");
            if (idx >= 0) return START_URL + pairUrl.substring(idx);
            String trimmed = pairUrl.trim();
            if (!trimmed.startsWith("http") && trimmed.matches("[A-Za-z0-9_-]+")) {
                return START_URL + "#pair=" + trimmed;
            }
        }
        return START_URL;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String url = buildLaunchUrl(intent);
        if (url.startsWith(START_URL + "#pair=") && webView != null) {
            webView.loadUrl(url);
        }
    }

    private String mimeFor(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "text/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".webmanifest")) return "application/manifest+json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".txt") || lower.endsWith(".md")) return "text/plain";
        return "application/octet-stream";
    }

    private boolean isTextMime(String mime) {
        return mime.startsWith("text/") || mime.contains("json") || mime.contains("javascript") || mime.contains("svg") || mime.contains("manifest");
    }

    private WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null,
                new ByteArrayInputStream("Not found".getBytes(StandardCharsets.UTF_8)));
    }

    private WebResourceResponse assetResponse(Uri uri) {
        String path = uri.getPath();
        if (path == null || path.isEmpty() || path.equals("/")) path = "/index.html";
        String clean = path.startsWith("/") ? path.substring(1) : path;
        if (clean.endsWith("/")) clean += "index.html";
        if (clean.contains("..") || clean.contains("\\") || clean.contains("\0")) return notFound();
        String mime = mimeFor(clean);
        try {
            InputStream stream = getAssets().open("www/" + clean);
            WebResourceResponse response = new WebResourceResponse(mime, isTextMime(mime) ? "utf-8" : null, stream);
            if (Build.VERSION.SDK_INT >= 21) {
                java.util.HashMap<String, String> headers = new java.util.HashMap<String, String>();
                headers.put("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
                headers.put("Pragma", "no-cache");
                headers.put("Expires", "0");
                response.setResponseHeaders(headers);
            }
            return response;
        } catch (IOException missing) {
            if (!clean.contains(".")) {
                try {
                    InputStream stream = getAssets().open("www/index.html");
                    return new WebResourceResponse("text/html", "utf-8", stream);
                } catch (IOException ignored) { /* fall through */ }
            }
            return notFound();
        }
    }

    private class LocalAssetClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri != null && "https".equals(uri.getScheme()) && ASSET_HOST.equals(uri.getHost())) {
                return assetResponse(uri);
            }
            return null;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null) return false;
            if ("https".equals(uri.getScheme()) && ASSET_HOST.equals(uri.getHost())) return false;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception ignored) { /* no handler */ }
            return true;
        }
    }

    private class ChromeClient extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(null);
            }
            filePathCallback = callback;
            boolean multiple = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
            String mime = "*/*";
            String[] accept = params.getAcceptTypes();
            if (accept != null) {
                for (String item : accept) {
                    if (item != null && item.toLowerCase(Locale.ROOT).contains("image/")) {
                        mime = "image/*";
                        break;
                    }
                }
            }
            Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType(mime);
            if (multiple) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try {
                startActivityForResult(Intent.createChooser(intent, "选择文件"), FILE_CHOOSER_REQUEST);
                return true;
            } catch (Exception error) {
                filePathCallback = null;
                return false;
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    results = new Uri[clip.getItemCount()];
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        results[i] = clip.getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[] { data.getData() };
                }
            }
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    private String sanitizeName(String name) {
        if (name == null) return "download";
        String cleaned = name.replace('/', '_').replace('\\', '_').replace("\0", "");
        cleaned = cleaned.trim();
        if (cleaned.isEmpty() || cleaned.equals(".") || cleaned.equals("..")) cleaned = "download";
        return cleaned;
    }

    private static class DownloadSession {
        final OutputStream output;
        final Uri uri;
        final File file;
        final String name;
        final boolean mediaStore;

        DownloadSession(OutputStream output, Uri uri, File file, String name, boolean mediaStore) {
            this.output = output;
            this.uri = uri;
            this.file = file;
            this.name = name;
            this.mediaStore = mediaStore;
        }
    }

    private class DownloadBridge {
        private final Map<String, DownloadSession> downloads = new HashMap<>();

        @JavascriptInterface
        public String beginDownload(String name, String mime) {
            String safeName = sanitizeName(name);
            String type = (mime == null || mime.isEmpty()) ? "application/octet-stream" : mime;
            try {
                DownloadSession session;
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, type);
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                    ContentResolver resolver = getContentResolver();
                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return null;
                    OutputStream out = resolver.openOutputStream(uri);
                    if (out == null) {
                        resolver.delete(uri, null, null);
                        return null;
                    }
                    session = new DownloadSession(out, uri, null, safeName, true);
                } else {
                    File dir = new File(getExternalFilesDir(null), "Download");
                    if (!dir.exists() && !dir.mkdirs()) return null;
                    File file = new File(dir, safeName);
                    OutputStream out = new FileOutputStream(file);
                    session = new DownloadSession(out, null, file, safeName, false);
                }
                String handle = UUID.randomUUID().toString();
                synchronized (downloads) {
                    downloads.put(handle, session);
                }
                return handle;
            } catch (Exception error) {
                return null;
            }
        }

        @JavascriptInterface
        public boolean writeDownloadChunk(String handle, String base64Data) {
            DownloadSession session;
            synchronized (downloads) {
                session = downloads.get(handle);
            }
            if (session == null) return false;
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                session.output.write(bytes);
                return true;
            } catch (Exception error) {
                return false;
            }
        }

        @JavascriptInterface
        public String finishDownload(String handle) {
            DownloadSession session;
            synchronized (downloads) {
                session = downloads.remove(handle);
            }
            if (session == null) return null;
            try {
                session.output.flush();
                session.output.close();
                if (session.mediaStore) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    getContentResolver().update(session.uri, values, null, null);
                    return "Download/" + session.name;
                }
                return session.file.getAbsolutePath();
            } catch (Exception error) {
                abortSession(session);
                return null;
            }
        }

        @JavascriptInterface
        public void abortDownload(String handle) {
            DownloadSession session;
            synchronized (downloads) {
                session = downloads.remove(handle);
            }
            if (session != null) abortSession(session);
        }

        void abortAll() {
            Map<String, DownloadSession> pending;
            synchronized (downloads) {
                pending = new HashMap<>(downloads);
                downloads.clear();
            }
            for (DownloadSession session : pending.values()) abortSession(session);
        }

        private void abortSession(DownloadSession session) {
            try {
                session.output.close();
            } catch (Exception ignored) {
            }
            if (session.mediaStore && session.uri != null) {
                try {
                    getContentResolver().delete(session.uri, null, null);
                } catch (Exception ignored) {
                }
            } else if (session.file != null) {
                //noinspection ResultOfMethodCallIgnored
                session.file.delete();
            }
        }

        @JavascriptInterface
        public String saveDownload(String name, String mime, String base64Data) {
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                String safeName = sanitizeName(name);
                String type = (mime == null || mime.isEmpty()) ? "application/octet-stream" : mime;
                String savedPath;
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, type);
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                    ContentResolver resolver = getContentResolver();
                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return null;
                    try (OutputStream out = resolver.openOutputStream(uri)) {
                        if (out == null) return null;
                        out.write(bytes);
                    }
                    values.clear();
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    resolver.update(uri, values, null, null);
                    savedPath = "Download/" + safeName;
                } else {
                    File dir = new File(getExternalFilesDir(null), "Download");
                    if (!dir.exists() && !dir.mkdirs()) return null;
                    File file = new File(dir, safeName);
                    try (FileOutputStream out = new FileOutputStream(file)) {
                        out.write(bytes);
                    }
                    savedPath = file.getAbsolutePath();
                }
                return savedPath;
            } catch (Exception error) {
                return null;
            }
        }
    }

    private void handleBackRequest() {
        if (webView == null) {
            finish();
            return;
        }
        webView.evaluateJavascript(
            "(window.__dshHandleBack && window.__dshHandleBack()) === true",
            new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if ("true".equals(value)) return;
                    if (webView != null && webView.canGoBack()) {
                        webView.goBack();
                    } else {
                        finish();
                    }
                }
            }
        );
    }

    @Override
    public void onBackPressed() {
        handleBackRequest();
    }

    @Override
    protected void onDestroy() {
        if (downloadBridge != null) {
            downloadBridge.abortAll();
            downloadBridge = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}

package app.khadimi.mobile;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.net.IDN;
import java.net.URI;
import java.util.Locale;

public class MainActivity extends Activity {
    private static final String PREFS = "khadimi";
    private static final String KEY_SERVER = "server_url";
    private static final String SETUP_URL = "file:///android_asset/setup.html";
    private static final int REQ_FILE = 1001;
    private static final int REQ_MIC = 1002;
    private static final int REQ_STORAGE = 1003;

    // Official Khadimi server baked in at build time (empty in dev builds).
    // When present the app opens Khadimi directly: no link screen, no
    // visible change-link buttons for the normal user.
    private static final String BUILT_IN_SERVER = BuildConfig.KHADIMI_SERVER_URL;

    private WebView webView;
    private LinearLayout topBar;
    private Button retryButton;
    private Button changeButton;
    private ProgressBar progress;
    private SharedPreferences prefs;
    private String configuredServer;
    private boolean showingSetup = true;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest pendingPermission;
    private String pendingDownloadUrl;
    private String pendingDownloadDisposition;
    private String pendingDownloadMime;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        configuredServer = hasBuiltInServer()
                ? BUILT_IN_SERVER
                : prefs.getString(KEY_SERVER, "");

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        root.setBackgroundColor(Color.WHITE);
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override public android.view.WindowInsets onApplyWindowInsets(View v, android.view.WindowInsets insets) {
                v.setPadding(0, insets.getSystemWindowInsetTop(), 0, insets.getSystemWindowInsetBottom());
                return insets;
            }
        });

        LinearLayout bar = new LinearLayout(this);
        topBar = bar;
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(14), dp(8), dp(14), dp(8));
        bar.setBackgroundColor(Color.rgb(7, 94, 85));

        TextView title = new TextView(this);
        title.setText("خادمي");
        title.setTextColor(Color.WHITE);
        title.setTextSize(24);
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        title.setOnLongClickListener(new View.OnLongClickListener() {
            @Override public boolean onLongClick(View v) {
                // Hidden developer setup (change server link). Normal users
                // never see a link screen in official builds.
                loadSetup();
                return true;
            }
        });
        bar.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));

        Button retry = barButton("إعادة المحاولة");
        retryButton = retry;
        retry.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                if (showingSetup || configuredServer == null || configuredServer.isEmpty()) loadSetup();
                else webView.reload();
            }
        });
        bar.addView(retry);

        Button change = barButton("تغيير اللينك");
        changeButton = change;
        change.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { loadSetup(); }
        });
        bar.addView(change);
        root.addView(bar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setMax(100);
        progress.setVisibility(View.GONE);
        root.addView(progress, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(4)));

        webView = new WebView(this);
        root.addView(webView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(root);
        configureWebView();

        updateBarVisibility();
        if (handleAuthDeepLink(getIntent())) {
            // Returned from Google sign-in in the phone browser.
        } else if (savedInstanceState != null && webView.restoreState(savedInstanceState) != null) {
            String url = webView.getUrl();
            showingSetup = url == null || url.startsWith("file:///android_asset/");
            if (!showingSetup) webView.removeJavascriptInterface("KhadimiAndroid");
            updateBarVisibility();
        } else if (configuredServer != null && !configuredServer.isEmpty()
                && validateServer(configuredServer).startsWith("OK")) {
            openServer(configuredServer);
        } else {
            loadSetup();
        }
    }

    private static boolean hasBuiltInServer() {
        return BUILT_IN_SERVER != null && !BUILT_IN_SERVER.trim().isEmpty()
                && validateServer(BUILT_IN_SERVER).startsWith("OK");
    }

    private void updateBarVisibility() {
        if (topBar == null) return;
        // Official build + inside Khadimi: no link buttons at all. The bar
        // (with retry/change) only appears on the developer setup page.
        boolean hideButtons = hasBuiltInServer() && !showingSetup;
        if (retryButton != null) retryButton.setVisibility(hideButtons ? View.GONE : View.VISIBLE);
        if (changeButton != null) changeButton.setVisibility(hideButtons ? View.GONE : View.VISIBLE);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleAuthDeepLink(intent);
    }

    /** khadimi://auth-complete?code=... from the browser Google sign-in. */
    private boolean handleAuthDeepLink(Intent intent) {
        if (intent == null || intent.getData() == null) return false;
        Uri data = intent.getData();
        if (!"khadimi".equals(data.getScheme()) || !"auth-complete".equals(data.getHost())) return false;
        String code = data.getQueryParameter("code");
        if (code == null || code.isEmpty() || configuredServer == null || configuredServer.isEmpty()) {
            toast("دخول جوجل ما كملش. جرّب تاني.");
            if (configuredServer != null && !configuredServer.isEmpty()) openServer(configuredServer);
            else loadSetup();
            return true;
        }
        String base = configuredServer.replaceAll("/+$", "");
        openServer(base + "/api/auth/app-exchange?code=" + Uri.encode(code));
        return true;
    }

    private Button barButton(String text) {
        Button b = new Button(this);
        b.setText(text);
        b.setTextSize(15);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        b.setBackgroundColor(Color.rgb(11, 122, 110));
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        p.setMargins(dp(4), 0, dp(4), 0);
        b.setLayoutParams(p);
        return b;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void configureWebView() {
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);       // only our bundled setup page is loaded from file://
        s.setAllowContentAccess(true);    // file picker content URIs
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setLoadsImagesAutomatically(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        if (Build.VERSION.SDK_INT >= 26) s.setSafeBrowsingEnabled(true);

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(webView, false);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleNavigation(request.getUrl().toString(), request.isForMainFrame());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleNavigation(url, true);
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (isPublicHttp(url)) {
                    return new WebResourceResponse("text/plain", "utf-8",
                            new ByteArrayInputStream(new byte[0]));
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                progress.setVisibility(View.GONE);
                CookieManager.getInstance().flush();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && !showingSetup) {
                    showLoadProblem("مش قادر أوصل لخادمي. اتأكد إن النت شغال وإن لينك السيرفر صح، وبعدين دوس إعادة المحاولة.");
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                showLoadProblem("شهادة أمان السيرفر مش سليمة، فوقفنا التحميل لحمايتك. ما تكملش إلا لو متأكد من اللينك والسيرفر.");
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                progress.setProgress(newProgress);
                progress.setVisibility(newProgress >= 100 ? View.GONE : View.VISIBLE);
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try {
                    Intent intent = params.createIntent();
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }
                    startActivityForResult(Intent.createChooser(intent, "اختار ملف أو صورة"), REQ_FILE);
                    return true;
                } catch (ActivityNotFoundException e) {
                    fileCallback = null;
                    toast("مفيش تطبيق على الموبايل لاختيار الملفات.");
                    return false;
                }
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                boolean wantsMic = false;
                for (String resource : request.getResources()) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) wantsMic = true;
                }
                Uri origin = request.getOrigin();
                boolean trustedOrigin = origin != null && configuredServer != null
                        && sameOrigin(origin.toString(), configuredServer);
                if (!wantsMic || !trustedOrigin) {
                    request.deny();
                    return;
                }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                        == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                } else {
                    if (pendingPermission != null) pendingPermission.deny();
                    pendingPermission = request;
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
                }
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin,
                                                           GeolocationPermissions.Callback callback) {
                callback.invoke(origin, false, false);
            }
        });

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimeType, long contentLength) {
                startDownload(url, contentDisposition, mimeType);
            }
        });
    }

    private boolean handleNavigation(String url, boolean mainFrame) {
        if (url == null) return true;
        if (url.startsWith("file:///android_asset/")) return false;
        if (url.startsWith("about:") || url.startsWith("data:") || url.startsWith("blob:")) return false;

        String scheme = schemeOf(url);
        if ("mailto".equals(scheme) || "tel".equals(scheme) || "sms".equals(scheme)) {
            openExternal(Uri.parse(url));
            return true;
        }
        if (!"https".equals(scheme) && !"http".equals(scheme)) {
            toast("الرابط ده مش مدعوم جوه خادمي.");
            return true;
        }
        if (isPublicHttp(url)) {
            toast("وقفنا لينك http غير مشفر لبره الشبكة المحلية. استخدم https.");
            return true;
        }
        if (!showingSetup && configuredServer != null && sameOrigin(url, configuredServer)) {
            if (mainFrame && isGoogleStart(url)) {
                // Google refuses sign-in inside WebViews, so run it in the
                // phone browser; the server sends the user back through
                // khadimi://auth-complete with a one-time code.
                String sep = url.contains("?") ? "&" : "?";
                openExternal(Uri.parse(url + sep + "client=app"));
                toast("هنفتح دخول جوجل في المتصفح، وبعدين ترجع لخادمي على طول.");
                return true;
            }
            return false;
        }
        if (mainFrame) {
            // Source links and other sites open in the user's browser, not inside Khadimi.
            openExternal(Uri.parse(url));
            return true;
        }
        return false;
    }

    private void openExternal(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException e) {
            toast("مفيش تطبيق يفتح الرابط ده.");
        }
    }

    private static boolean isGoogleStart(String url) {
        try {
            String path = new URI(url).getPath();
            return "/api/auth/google/start".equals(path);
        } catch (Exception e) {
            return false;
        }
    }

    private void loadSetup() {
        showingSetup = true;
        updateBarVisibility();
        webView.stopLoading();
        webView.addJavascriptInterface(new SetupBridge(), "KhadimiAndroid");
        webView.loadUrl(SETUP_URL);
    }

    private void openServer(String url) {
        showingSetup = false;
        updateBarVisibility();
        webView.removeJavascriptInterface("KhadimiAndroid");
        webView.loadUrl(url);
    }

    private void showLoadProblem(String message) {
        if (isFinishing()) return;
        new AlertDialog.Builder(this)
                .setTitle("خادمي مش بيفتح")
                .setMessage(message)
                .setPositiveButton("إعادة المحاولة", new android.content.DialogInterface.OnClickListener() {
                    @Override public void onClick(android.content.DialogInterface d, int w) {
                        if (configuredServer != null && !configuredServer.isEmpty()) openServer(configuredServer);
                        else loadSetup();
                    }
                })
                .setNeutralButton(hasBuiltInServer() ? null : "تغيير اللينك",
                        new android.content.DialogInterface.OnClickListener() {
                    @Override public void onClick(android.content.DialogInterface d, int w) { loadSetup(); }
                })
                .setNegativeButton("إغلاق", null)
                .show();
    }

    private void startDownload(String url, String disposition, String mime) {
        if (url == null || url.startsWith("blob:") || url.startsWith("data:")) {
            toast("نوع التنزيل ده مش مدعوم في نسخة الموبايل دي. جرّب من المتصفح.");
            return;
        }
        if (isPublicHttp(url)) {
            toast("وقفنا تنزيل http غير مشفر لبره الشبكة المحلية.");
            return;
        }
        if (Build.VERSION.SDK_INT <= 28
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                != PackageManager.PERMISSION_GRANTED) {
            pendingDownloadUrl = url;
            pendingDownloadDisposition = disposition;
            pendingDownloadMime = mime;
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
            return;
        }
        doDownload(url, disposition, mime);
    }

    private void doDownload(String url, String disposition, String mime) {
        try {
            String fileName = URLUtil.guessFileName(url, disposition, mime);
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
            request.setTitle(fileName);
            request.setDescription("تنزيل من خادمي");
            if (mime != null && !mime.isEmpty()) request.setMimeType(mime);
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);
            if (configuredServer != null && sameOrigin(url, configuredServer)) {
                String cookie = CookieManager.getInstance().getCookie(url);
                if (cookie != null && !cookie.isEmpty()) request.addRequestHeader("Cookie", cookie);
            }
            DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager == null) throw new IllegalStateException("no download manager");
            manager.enqueue(request);
            toast("بدأ التنزيل. هتلاقيه في مجلد التنزيلات.");
        } catch (Exception e) {
            toast("التنزيل ما بدأش. جرّب تاني أو افتح اللينك في المتصفح.");
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_FILE || fileCallback == null) return;
        Uri[] result = null;
        if (resultCode == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                int count = data.getClipData().getItemCount();
                result = new Uri[count];
                for (int i = 0; i < count; i++) result[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) {
                result = new Uri[]{data.getData()};
            }
        }
        fileCallback.onReceiveValue(result);
        fileCallback = null;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        if (requestCode == REQ_MIC && pendingPermission != null) {
            if (granted) pendingPermission.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            else {
                pendingPermission.deny();
                toast("الميكروفون مقفول. تقدر تسمح بيه من إعدادات التطبيق لو عايز تسجل.");
            }
            pendingPermission = null;
        } else if (requestCode == REQ_STORAGE) {
            if (granted && pendingDownloadUrl != null) {
                doDownload(pendingDownloadUrl, pendingDownloadDisposition, pendingDownloadMime);
            } else {
                toast("التنزيل محتاج سماح التخزين على نسخة أندرويد دي.");
            }
            pendingDownloadUrl = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onDestroy() {
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        if (pendingPermission != null) pendingPermission.deny();
        if (webView != null) {
            ViewGroup parent = (ViewGroup) webView.getParent();
            if (parent != null) parent.removeView(webView);
            webView.destroy();
        }
        super.onDestroy();
    }

    private void toast(String text) {
        Toast.makeText(this, text, Toast.LENGTH_LONG).show();
    }

    /** Bridge is attached only while the bundled setup page is visible. */
    public class SetupBridge {
        @JavascriptInterface
        public String getSavedServer() {
            return configuredServer == null ? "" : configuredServer;
        }

        @JavascriptInterface
        public String saveAndOpenServer(String raw) {
            String checked = validateServer(raw);
            if (!checked.startsWith("OK\n")) return checked;
            final String normalized = checked.substring(3);
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (hasBuiltInServer()) {
                        // Developer override for this session only; the
                        // official built-in server returns on next launch.
                        configuredServer = normalized;
                    } else {
                        configuredServer = normalized;
                        prefs.edit().putString(KEY_SERVER, normalized).apply();
                    }
                    openServer(normalized);
                }
            });
            return "OK";
        }

        @JavascriptInterface
        public void clearSavedServer() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    configuredServer = "";
                    prefs.edit().remove(KEY_SERVER).apply();
                }
            });
        }
    }

    static String validateServer(String raw) {
        if (raw == null) return "الصق لينك خادمي الأول.";
        String value = raw.trim();
        if (value.isEmpty()) return "الصق لينك خادمي الأول.";
        if (value.length() > 2048) return "اللينك طويل أوي. اتأكد إنك ناسخه صح.";
        if (!value.contains("://")) value = "https://" + value;
        URI uri;
        try {
            uri = new URI(value);
        } catch (Exception e) {
            return "اللينك مش مظبوط. مثال: https://example.com";
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.US);
        if (!"https".equals(scheme) && !"http".equals(scheme)) {
            return "اللينك لازم يبدأ بـ https:// أو http:// للشبكة المحلية بس.";
        }
        if (uri.getUserInfo() != null) return "شيل اسم المستخدم وكلمة السر من اللينك.";
        String host = uri.getHost();
        if (host == null || host.isEmpty()) return "مش شايف اسم السيرفر في اللينك. مثال: https://example.com";
        host = host.toLowerCase(Locale.US);
        try { host = IDN.toASCII(host); } catch (Exception ignored) { }
        if ("http".equals(scheme) && !isLocalHost(host)) {
            return "لينك http ده بره شبكتك المحلية ومش مشفر، فمش هنقبله. استخدم https://";
        }
        int port = uri.getPort();
        if (port < -1 || port == 0 || port > 65535) return "رقم المنفذ في اللينك مش مظبوط.";
        String path = uri.getRawPath() == null || uri.getRawPath().isEmpty() ? "/" : uri.getRawPath();
        StringBuilder out = new StringBuilder();
        out.append(scheme).append("://");
        if (host.contains(":")) out.append('[').append(host).append(']');
        else out.append(host);
        if (port != -1) out.append(':').append(port);
        out.append(path);
        if (uri.getRawQuery() != null) out.append('?').append(uri.getRawQuery());
        return "OK\n" + out.toString();
    }

    static boolean isLocalHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.US);
        if (h.equals("localhost") || h.endsWith(".local") || h.equals("::1")) return true;
        String[] p = h.split("\\.");
        if (p.length != 4) return false;
        int[] n = new int[4];
        try {
            for (int i = 0; i < 4; i++) {
                if (p[i].isEmpty() || p[i].length() > 3) return false;
                n[i] = Integer.parseInt(p[i]);
                if (n[i] < 0 || n[i] > 255) return false;
            }
        } catch (NumberFormatException e) {
            return false;
        }
        return n[0] == 127 || n[0] == 10
                || (n[0] == 192 && n[1] == 168)
                || (n[0] == 172 && n[1] >= 16 && n[1] <= 31)
                || (n[0] == 169 && n[1] == 254);
    }

    private static boolean isPublicHttp(String url) {
        if (url == null) return false;
        try {
            URI uri = new URI(url);
            return "http".equalsIgnoreCase(uri.getScheme()) && !isLocalHost(uri.getHost());
        } catch (Exception e) {
            return url.toLowerCase(Locale.US).startsWith("http://");
        }
    }

    private static String schemeOf(String url) {
        int i = url.indexOf(':');
        return i > 0 ? url.substring(0, i).toLowerCase(Locale.US) : "";
    }

    private static boolean sameOrigin(String a, String b) {
        try {
            URI x = new URI(a), y = new URI(b);
            return equalsIgnoreCase(x.getScheme(), y.getScheme())
                    && equalsIgnoreCase(x.getHost(), y.getHost())
                    && effectivePort(x) == effectivePort(y);
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean equalsIgnoreCase(String a, String b) {
        return a == null ? b == null : a.equalsIgnoreCase(b);
    }

    private static int effectivePort(URI uri) {
        if (uri.getPort() != -1) return uri.getPort();
        return "https".equalsIgnoreCase(uri.getScheme()) ? 443 : 80;
    }
}

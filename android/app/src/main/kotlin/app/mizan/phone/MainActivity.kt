package app.mizan.phone

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.provider.Settings
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import androidx.webkit.WebViewFeature
import app.mizan.phone.texts.toJson
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import java.util.concurrent.Executors
import org.json.JSONObject

/** One window onto the published Mizan, plus the few things a web page cannot do on a phone. */
class MainActivity : ComponentActivity() {
    private lateinit var root: FrameLayout
    private lateinit var page: WebView
    private lateinit var offline: View
    private val answers by lazy { Answers(this) }
    private val worker = Executors.newSingleThreadExecutor()

    private var openedFromAlert = false
    private var pageFailed = false
    private var permissionReply: PageBridge.Reply? = null
    private var fileReply: ValueCallback<Array<Uri>>? = null
    private var saving: Pair<String, PageBridge.Reply>? = null

    private val askPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (canReadTexts(this)) answers.startAlerts(System.currentTimeMillis())
        permissionReply?.ok(status().toString())
        permissionReply = null
    }

    private val chooseFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        fileReply?.onReceiveValue(if (result.resultCode == RESULT_OK) chosenFiles(result.data) else null)
        fileReply = null
    }

    private val createFile: ActivityResultLauncher<String> =
        registerForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
            val (text, reply) = saving ?: return@registerForActivityResult
            saving = null
            if (uri == null) reply.fail("cancelled") else worker.execute {
                val written = runCatching {
                    checkNotNull(contentResolver.openOutputStream(uri, "wt")).use { it.write(text.toByteArray()) }
                }
                runOnUiThread { if (written.isSuccess) reply.ok() else reply.fail("not-saved") }
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        openedFromAlert = intent.getBooleanExtra(FROM_ALERT, false)
        // Keep amounts out of the recent-apps preview; screenshots someone takes on purpose still work.
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        root = FrameLayout(this)
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        applyTheme(resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES)

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            root.addView(message(getString(R.string.old_webview), null))
            return
        }
        page = createPage()
        offline = message(getString(R.string.offline_body), getString(R.string.offline_title)).apply { visibility = View.GONE }
        root.addView(page, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        root.addView(offline, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // The page closes what is open first; at the top level Android's own behaviour is to leave.
                page.evaluateJavascript("Boolean(window.__mizanBack && window.__mizanBack())") { handled ->
                    if (handled != "true") moveTaskToBack(true)
                }
            }
        })
        page.loadUrl(BuildConfig.ORIGIN + "/")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.getBooleanExtra(FROM_ALERT, false)) openedFromAlert = true
    }

    override fun onResume() {
        super.onResume()
        // Fires visibilitychange in the page, which is when it reads the phone again.
        if (::page.isInitialized) page.onResume()
    }

    override fun onPause() {
        if (::page.isInitialized) page.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        worker.shutdown()
        if (::page.isInitialized) {
            root.removeAllViews()
            page.destroy()
        }
        super.onDestroy()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createPage() = WebView(this).apply {
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        setBackgroundColor(Color.TRANSPARENT)
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
            setGeolocationEnabled(false)
        }
        webViewClient = PageClient()
        webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams,
            ): Boolean {
                fileReply?.onReceiveValue(null)
                fileReply = callback
                // Statement and backup extensions have no reliable file type on Android, so every file is offered.
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                return try {
                    chooseFiles.launch(intent)
                    true
                } catch (_: ActivityNotFoundException) {
                    fileReply = null
                    false
                }
            }
        }
        PageBridge(BuildConfig.ORIGIN, ::handle).attach(this)
    }

    private inner class PageClient : WebViewClient() {
        /** Mizan stays inside; every other address belongs in the person's own browser. */
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val url = request.url
            if (url.toString() == BuildConfig.ORIGIN || url.toString().startsWith(BuildConfig.ORIGIN + "/")) return false
            if (url.scheme == "https" && request.hasGesture()) open(Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE))
            return true
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
            pageFailed = false
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) pageFailed = true
        }

        override fun onPageFinished(view: WebView, url: String?) {
            page.visibility = if (pageFailed) View.INVISIBLE else View.VISIBLE
            offline.visibility = if (pageFailed) View.VISIBLE else View.GONE
        }
    }

    private fun handle(type: String, request: JSONObject, reply: PageBridge.Reply) {
        when (type) {
            "status" -> {
                reply.ok(status().toString())
                openedFromAlert = false
            }
            "allowTexts" -> {
                permissionReply?.fail("replaced")
                permissionReply = reply
                askPermissions.launch(buildList {
                    add(Manifest.permission.READ_SMS)
                    add(Manifest.permission.RECEIVE_SMS)
                    if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
                }.toTypedArray())
            }
            "openSettings" -> {
                open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
                reply.ok()
            }
            "read" -> {
                if (!canReadTexts(this)) return reply.fail("not-allowed")
                answers.startAlerts(System.currentTimeMillis())
                val since = request.optLong("since", 0)
                worker.execute {
                    val report = runCatching { readPhone(this).toJson(since, answers.all(), answers.notOurs) }
                    runOnUiThread { report.fold(reply::ok) { reply.fail("not-read") } }
                }
            }
            "answer" -> {
                val id = request.optString("missingId")
                val answer = request.optString("answer").ifEmpty { null }
                if (!id.matches(Regex("[0-9a-f]{20}")) || answer !in setOf(null, "known", "unknown")) return reply.fail("not-valid")
                answers.answer(id, answer)
                reply.ok()
            }
            "notOurs" -> {
                val account = request.optString("account")
                if (!account.matches(Regex("""[A-Za-z']{2,20}\|(account|card)\|\d{2,4}"""))) return reply.fail("not-valid")
                answers.setNotOurs(account, request.optBoolean("notOurs"))
                reply.ok()
            }
            "alertFrom" -> {
                answers.alertFromCents = request.optLong("cents", answers.alertFromCents)
                reply.ok(status().toString())
            }
            "theme" -> {
                applyTheme(request.optBoolean("dark"))
                reply.ok()
            }
            "save" -> {
                val name = request.optString("name").replace(Regex("""[^\w.\- ]"""), "_").take(80)
                if (name.isBlank()) return reply.fail("not-valid")
                saving?.second?.fail("replaced")
                saving = request.optString("text") to reply
                try {
                    createFile.launch(name)
                } catch (_: ActivityNotFoundException) {
                    saving = null
                    reply.fail("not-saved")
                }
            }
            "share" -> {
                val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, request.optString("text"))
                if (open(Intent.createChooser(send, getString(R.string.share)))) reply.ok() else reply.fail("not-shared")
            }
            "signIn" -> signIn(reply)
            "lockState", "lockSeal", "lockOpen", "lockForget" ->
                if (Build.VERSION.SDK_INT >= 30) handleLock(type, request, reply)
                else if (type == "lockState") reply.ok("\"unsupported\"") else reply.fail("unsupported")
            else -> reply.fail("unknown-request")
        }
    }

    @RequiresApi(30)
    private fun handleLock(type: String, request: JSONObject, reply: PageBridge.Reply) {
        val lock = DeviceLock(this)
        val sealed = request.optString("sealed")
        when (type) {
            "lockState" -> reply.ok(if (lock.ready()) "\"ready\"" else "\"no-screen-lock\"")
            "lockSeal" -> {
                val secret = runCatching { Base64.decode(request.optString("secret"), Base64.NO_WRAP) }.getOrNull()
                if (secret?.size == 32) lock.seal(secret, reply) else reply.fail("not-valid")
            }
            "lockOpen" -> lock.open(sealed, reply)
            "lockForget" -> {
                lock.forgetSealed(sealed)
                reply.ok()
            }
        }
    }

    private fun status() = JSONObject()
        .put("version", BuildConfig.VERSION_NAME)
        .put("texts", when {
            canReadTexts(this) -> "allowed"
            !packageManager.hasSystemFeature("android.hardware.telephony") -> "unavailable"
            else -> "not-allowed"
        })
        .put("alerts", Build.VERSION.SDK_INT < 33 ||
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED)
        .put("alertFromCents", answers.alertFromCents)
        .put("canSignIn", BuildConfig.WEB_CLIENT_ID.isNotEmpty())
        .put("openedFromAlert", openedFromAlert)

    /** Google refuses its sign-in page inside apps, so Android's own account picker supplies the proof instead. */
    private fun signIn(reply: PageBridge.Reply) {
        if (BuildConfig.WEB_CLIENT_ID.isEmpty()) return reply.fail("not-set-up")
        val request = GetCredentialRequest.Builder()
            .addCredentialOption(GetSignInWithGoogleOption.Builder(BuildConfig.WEB_CLIENT_ID).build())
            .build()
        CredentialManager.create(this).getCredentialAsync(this, request, CancellationSignal(), ContextCompat.getMainExecutor(this),
            object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
                override fun onResult(result: GetCredentialResponse) {
                    val credential = result.credential
                    val token = if (credential is CustomCredential && credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                        runCatching { GoogleIdTokenCredential.createFrom(credential.data).idToken }.getOrNull()
                    } else null
                    if (token == null) reply.fail("not-signed-in") else reply.ok(JSONObject.quote(token))
                }

                override fun onError(e: GetCredentialException) {
                    reply.fail(when (e) {
                        is GetCredentialCancellationException -> "cancelled"
                        is NoCredentialException -> "no-account"
                        else -> "not-signed-in"
                    })
                }
            })
    }

    /** Android reports several files separately from one; its own helper would keep only the first. */
    private fun chosenFiles(data: Intent?): Array<Uri>? {
        val several = data?.clipData ?: return data?.data?.let { arrayOf(it) }
        return Array(several.itemCount) { several.getItemAt(it).uri }
    }

    private fun open(intent: Intent): Boolean = try {
        startActivity(intent)
        true
    } catch (_: ActivityNotFoundException) {
        false
    }

    /** The strips behind the clock and the gesture bar follow Mizan's own light or dark choice. */
    private fun applyTheme(dark: Boolean) {
        root.setBackgroundColor(if (dark) DARK else LIGHT)
        WindowCompat.getInsetsController(window, root).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    private fun message(body: String, title: String?) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER
        val space = (24 * resources.displayMetrics.density).toInt()
        setPadding(space, space, space, space)
        if (title != null) addView(TextView(context).apply { text = title; textSize = 22f; gravity = Gravity.CENTER })
        addView(TextView(context).apply { text = body; textSize = 16f; gravity = Gravity.CENTER; setPadding(0, space / 2, 0, space) })
        if (title != null) addView(Button(context).apply {
            text = getString(R.string.retry)
            textSize = 16f
            isAllCaps = false
            stateListAnimator = null
            setTextColor(getColor(R.color.on_brand))
            background = GradientDrawable().apply { setColor(getColor(R.color.brand)); cornerRadius = space / 2f }
            minHeight = space * 2
            setPadding(space, 0, space, 0)
            setOnClickListener { page.loadUrl(BuildConfig.ORIGIN + "/") }
        }, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
    }

    companion object {
        const val FROM_ALERT = "fromAlert"
        private val LIGHT = 0xFFE8ECF1.toInt()
        private val DARK = 0xFF10131B.toInt()
    }
}

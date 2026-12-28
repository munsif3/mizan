package app.mizan.phone

import android.net.Uri
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

/** The only door between the page and the phone. Each request gets exactly one reply. */
class PageBridge(private val origin: String, private val handle: (type: String, request: JSONObject, reply: Reply) -> Unit) :
    WebViewCompat.WebMessageListener {

    class Reply(private val proxy: JavaScriptReplyProxy, private val id: String) {
        fun ok(data: String = "null") = send("""{"id":${JSONObject.quote(id)},"ok":true,"data":$data}""")
        fun fail(reason: String) = send("""{"id":${JSONObject.quote(id)},"ok":false,"error":${JSONObject.quote(reason)}}""")
        // The page may have reloaded while the phone was working; there is nobody left to tell.
        private fun send(message: String) {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) runCatching { proxy.postMessage(message) }
        }
    }

    fun attach(view: WebView) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(view, NAME, setOf(origin), this)
        }
    }

    override fun onPostMessage(
        view: WebView, message: WebMessageCompat, sourceOrigin: Uri, isMainFrame: Boolean, replyProxy: JavaScriptReplyProxy,
    ) {
        if (!isMainFrame || sourceOrigin.toString().trimEnd('/') != origin) return
        val request = runCatching { JSONObject(message.data.orEmpty()) }.getOrNull() ?: return
        val reply = Reply(replyProxy, request.optString("id"))
        handle(request.optString("type"), request, reply)
    }

    private companion object {
        const val NAME = "MizanPhone"
    }
}

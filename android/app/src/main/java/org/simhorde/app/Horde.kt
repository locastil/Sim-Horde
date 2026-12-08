package org.simhorde.app

import android.content.Context
import androidx.javascriptengine.IsolateStartupParameters
import androidx.javascriptengine.JavaScriptIsolate
import androidx.javascriptengine.JavaScriptSandbox
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * Talks to sim-horde.org and runs pieces of the shared world, the same way the "Help from this device" button does in a
 * browser: the same model file (web/worker/kernel.js, fetched from the site, so the app never goes out of date when the
 * model changes), run in Android's own JavaScript engine (a sandbox with no access to the phone), and the same answers.
 */
class Horde(private val ctx: Context) {
    companion object {
        const val SITE = "https://sim-horde.org"
        const val CAP = 45000                  // people per piece: phone-sized, like the browser on a phone
        const val GPU = "Android app (phone)"
    }

    private val prefs = ctx.getSharedPreferences("horde", Context.MODE_PRIVATE)
    var kernelSha: String? = null
    private var kernelSrc: String? = null
    private var sandbox: JavaScriptSandbox? = null
    private var isolate: JavaScriptIsolate? = null
    private val pieces = LinkedHashMap<String, Pair<Long, String>>()   // detailed pieces kept month to month (epoch, state)

    var key: String?
        get() = prefs.getString("key", null)
        set(v) { prefs.edit().putString("key", v).apply() }

    data class Reply(val code: Int, val body: JSONObject)

    fun post(path: String, body: JSONObject, timeoutMs: Int = 60000): Reply {
        return try {
            val c = URL("$SITE/api/v1/$path").openConnection() as HttpURLConnection
            c.requestMethod = "POST"
            c.connectTimeout = 20000
            c.readTimeout = timeoutMs
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            c.outputStream.use { it.write(body.toString().toByteArray()) }
            val code = c.responseCode
            val text = (if (code < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: "{}"
            Reply(code, try { JSONObject(text) } catch (e: Exception) { JSONObject() })
        } catch (e: Exception) {
            Reply(0, JSONObject().put("error", "no connection"))
        }
    }

    /** The model, straight from the site; its fingerprint is what the coordinator checks. */
    fun loadKernel() {
        val c = URL("$SITE/worker/kernel.js").openConnection() as HttpURLConnection
        c.setRequestProperty("Cache-Control", "no-cache")
        c.connectTimeout = 20000; c.readTimeout = 60000
        val bytes = c.inputStream.use { it.readBytes() }
        kernelSha = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        if (String(bytes) != kernelSrc) {
            kernelSrc = String(bytes)
            closeEngine()
        }
    }

    fun register(name: String) {
        val r = post("workers", JSONObject().put("name", name).put("gpu", GPU).put("vram_gb", 0)
            .put("client", "browser").put("kernel", kernelSha))
        if (r.code != 200) throw Exception(r.body.optString("error", "couldn't join (${r.code})"))
        key = r.body.getString("key")
        prefs.edit().putString("joinedAs", r.body.optString("name", name)).apply()
    }

    // atob and btoa come with browsers but not with a bare JavaScript engine; the model uses them to pack its state
    private val polyfill = """
        var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        var B64R = {}; for (var i = 0; i < 64; i++) B64R[B64.charAt(i)] = i;
        globalThis.btoa = function (s) {
          var out = [], i = 0;
          for (; i + 2 < s.length; i += 3) {
            var n = (s.charCodeAt(i) << 16) | (s.charCodeAt(i + 1) << 8) | s.charCodeAt(i + 2);
            out.push(B64[n >> 18 & 63] + B64[n >> 12 & 63] + B64[n >> 6 & 63] + B64[n & 63]);
          }
          if (s.length - i === 1) { var a = s.charCodeAt(i) << 16; out.push(B64[a >> 18 & 63] + B64[a >> 12 & 63] + "=="); }
          else if (s.length - i === 2) { var b = (s.charCodeAt(i) << 16) | (s.charCodeAt(i + 1) << 8); out.push(B64[b >> 18 & 63] + B64[b >> 12 & 63] + B64[b >> 6 & 63] + "="); }
          return out.join("");
        };
        globalThis.atob = function (s) {
          s = s.replace(/=+$/, "");
          var out = [], buf = 0, bits = 0;
          for (var i = 0; i < s.length; i++) {
            var v = B64R[s.charAt(i)]; if (v === undefined) throw new Error("bad base64");
            buf = (buf << 6) | v; bits += 6;
            if (bits >= 8) { bits -= 8; out.push(String.fromCharCode((buf >> bits) & 255)); }
            if (out.length >= 8192) { out = [out.join("")]; }
          }
          return out.join("");
        };
    """.trimIndent()

    private fun engine(): JavaScriptIsolate {
        isolate?.let { return it }
        if (!JavaScriptSandbox.isSupported()) throw Exception("this phone's Android System WebView is too old: update it in the Play Store")
        val sb = sandbox ?: JavaScriptSandbox.createConnectedInstanceAsync(ctx).get(30, TimeUnit.SECONDS).also { sandbox = it }
        val iso = if (sb.isFeatureSupported(JavaScriptSandbox.JS_FEATURE_ISOLATE_MAX_HEAP_SIZE))
            sb.createIsolate(IsolateStartupParameters().apply { maxHeapSizeBytes = 512L * 1024 * 1024 })
        else sb.createIsolate()
        iso.evaluateJavaScriptAsync(polyfill + "\n" + kernelSrc + "\n;'ok'").get(60, TimeUnit.SECONDS)
        isolate = iso
        return iso
    }

    fun closeEngine() {
        try { isolate?.close() } catch (_: Exception) {}
        isolate = null
        try { sandbox?.close() } catch (_: Exception) {}
        sandbox = null
    }

    /** Runs one piece: the payload goes in as plain numbers, the answers come back as plain numbers. */
    private fun run(payload: JSONObject): JSONObject {
        val code = "(function(){ var p = $payload; var e = checkWorldJob(p); if (e) return JSON.stringify({error: e});" +
            " var t0 = Date.now(); var out = runShard(p, null); return JSON.stringify({out: out, secs: (Date.now() - t0) / 1000}); })()"
        val text = try {
            engine().evaluateJavaScriptAsync(code).get(15, TimeUnit.MINUTES)
        } catch (e: Exception) {
            closeEngine()                      // start the engine fresh next time
            throw Exception("the model stopped: ${e.message ?: e.javaClass.simpleName}")
        }
        val r = JSONObject(text)
        if (r.has("error")) throw Exception(r.getString("error"))
        return r
    }

    /** One step: ask for a piece, run it, hand it in. Returns what happened, for the status line. */
    fun step(onStatus: (String) -> Unit): Step {
        val k = key ?: return Step.NEEDS_JOIN
        val r = post("jobs/pop", JSONObject().put("key", k).put("kernel", kernelSha).put("client", "browser")
            .put("cap", CAP).put("gpu", GPU).put("status", "ready"))
        when {
            r.code == 401 -> { key = null; return Step.NEEDS_JOIN }
            r.code == 426 -> return Step.OUTDATED
            r.code != 200 -> return Step.AWAY
        }
        val job = r.body.optJSONObject("job")
        if (job == null || job.optString("kind") != "world") return Step.NOTHING
        val id = job.getString("id")
        val p = job.getJSONObject("payload")
        val piece = p.opt("piece") as? String
        var resumed = false
        val resume = p.opt("resume") as? String
        if (piece != null && resume != null) {
            val have = pieces[piece]
            if (have != null && have.first.toString() == resume.substringAfter("@")) { p.put("state", have.second); resumed = true }
        }
        val nations = p.getJSONArray("nations")
        var people = 0
        for (i in 0 until nations.length()) people += nations.getJSONObject(i).getInt("agents")
        onStatus(if (piece != null) "Simulating ${nations.length()} region(s) at ${p.optString("level")} detail (%,d people) for a month".format(people)
                 else "Simulating ${nations.length()} countr${if (nations.length() == 1) "y" else "ies"} (%,d people) for a month".format(people))
        val res = run(p)
        var out = res.getJSONObject("out")
        if (piece != null) {
            pieces.remove(piece)
            pieces[piece] = Pair(id.substring(1).substringBefore(".").toLong(), out.getString("state"))
            while (pieces.size > 8) pieces.remove(pieces.keys.first())
            out = JSONObject().put("nations", out.getJSONObject("nations")).put("resumed", resumed)
        }
        val body = JSONObject().put("key", k).put("kernel", kernelSha).put("client", "browser").put("job", id)
            .put("out", out).put("secs", res.getDouble("secs"))
        // hand it in; if the server is restarting, keep trying for up to 5 minutes so the work isn't lost
        val t0 = System.currentTimeMillis()
        var s = post("world/result", body, 300000)
        while ((s.code == 0 || s.code >= 500 || s.code == 429) && System.currentTimeMillis() - t0 < 300000) {
            onStatus("The world's server is restarting; holding the finished piece")
            Thread.sleep(10000)
            s = post("world/result", body, 300000)
        }
        if (s.code == 200) {
            lastKudos = s.body.optDouble("kudos", 0.0)
            return if (s.body.optBoolean("world_advanced")) Step.DONE_ADVANCED else Step.DONE
        }
        lastError = s.body.optString("error", "code ${s.code}")
        return Step.REJECTED
    }

    var lastKudos = 0.0
    var lastError = ""

    enum class Step { NEEDS_JOIN, OUTDATED, AWAY, NOTHING, DONE, DONE_ADVANCED, REJECTED }
}

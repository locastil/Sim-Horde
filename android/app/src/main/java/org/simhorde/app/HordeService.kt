package org.simhorde.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.ServiceCompat

/**
 * Keeps helping with the screen off and while other apps are in front: a foreground service (Android shows its
 * notification the whole time it runs) with a partial wake lock, so the processor keeps going. It pauses by itself when
 * the battery is low, the phone is hot, or (if the person chose so) off Wi-Fi or not charging.
 */
class HordeService : Service() {
    companion object {
        @Volatile var running = false
        @Volatile var status = "Not helping right now."
        @Volatile var done = 0
        @Volatile var kudos = 0.0
        const val CHANNEL = "helping"
        const val ID = 1
        const val ACTION_STOP = "org.simhorde.app.STOP"

        fun start(ctx: Context) { ctx.startForegroundService(Intent(ctx, HordeService::class.java)) }
        fun stop(ctx: Context) { ctx.stopService(Intent(ctx, HordeService::class.java)) }
    }

    private var thread: Thread? = null
    private var wake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {                // the notification's Stop button
            getSharedPreferences("horde", MODE_PRIVATE).edit().putBoolean("helping", false).apply()
            stopSelf()
            return START_NOT_STICKY
        }
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Helping the world", NotificationManager.IMPORTANCE_LOW))
        ServiceCompat.startForeground(this, ID, note("Starting..."),
            if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0)
        if (thread == null) {
            running = true
            wake = (getSystemService(Context.POWER_SERVICE) as PowerManager)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SimHorde:helping").apply { acquire() }
            thread = Thread { loop() }.also { it.start() }
        }
        getSharedPreferences("horde", MODE_PRIVATE).edit().putBoolean("helping", true).apply()
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        thread?.interrupt()
        thread = null
        try { wake?.release() } catch (_: Exception) {}
        status = if (done > 0) "Stopped. Thanks for helping." else "Not helping right now."
        super.onDestroy()
    }

    private fun note(text: String): Notification {
        val open = PendingIntent.getActivity(this, 0,
            Intent(this, MainActivity::class.java).putExtra(MainActivity.EXTRA_SECTION, "help").addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val stop = PendingIntent.getService(this, 1, Intent(this, HordeService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CHANNEL)
            .addAction(Notification.Action.Builder(null as android.graphics.drawable.Icon?, "Stop", stop).build())
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Sim Horde is helping")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .build()
    }

    private fun say(text: String) {
        status = text
        getSystemService(NotificationManager::class.java).notify(ID, note(text))
    }

    /** Why helping should wait right now, or null. */
    private fun blocked(): String? {
        val prefs = getSharedPreferences("horde", MODE_PRIVATE)
        val b = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = if (b != null) b.getIntExtra(BatteryManager.EXTRA_LEVEL, 100) * 100 / maxOf(1, b.getIntExtra(BatteryManager.EXTRA_SCALE, 100)) else 100
        val charging = (b?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0
        if (prefs.getBoolean("chargingOnly", false) && !charging) return "Paused until the phone is charging."
        if (!charging && level < 30) return "Paused: battery under 30%. Plug in to keep helping."
        if (prefs.getBoolean("wifiOnly", true)) {
            val cm = getSystemService(ConnectivityManager::class.java)
            val caps = cm.getNetworkCapabilities(cm.activeNetwork)
            if (caps == null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) && !caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))
                return "Paused until the phone is on Wi-Fi."
        }
        if (Build.VERSION.SDK_INT >= 29) {
            val pm = getSystemService(PowerManager::class.java)
            if (pm.currentThermalStatus >= PowerManager.THERMAL_STATUS_SEVERE) return "Paused while the phone cools down."
        }
        return null
    }

    private fun nap(ms: Long) { try { Thread.sleep(ms) } catch (_: InterruptedException) {} }

    private fun loop() {
        val h = Horde(this)
        val prefs = getSharedPreferences("horde", MODE_PRIVATE)
        var away = false
        while (running) {
            val why = blocked()
            if (why != null) { say(why); nap(30000); continue }
            try {
                if (h.kernelSha == null) { say("Getting the world model..."); h.loadKernel() }
                if (h.key == null) h.register(prefs.getString("name", "")?.trim().orEmpty().ifEmpty { "Anonymous phone" })
                when (h.step { say(it) }) {
                    Horde.Step.NEEDS_JOIN -> continue
                    Horde.Step.OUTDATED -> {                 // the model changed on the site: take the new one
                        val old = h.kernelSha
                        h.loadKernel()
                        if (h.kernelSha == old) { say("The site's model is being updated; trying again in a minute."); nap(60000) }
                        continue
                    }
                    Horde.Step.AWAY -> {
                        if (!away) say("The world's server isn't answering; trying every 10 seconds.")
                        away = true; nap(10000); continue
                    }
                    Horde.Step.NOTHING -> { away = false; say("Waiting for the next month of the world to open..."); nap(15000); continue }
                    Horde.Step.DONE, Horde.Step.DONE_ADVANCED -> {
                        away = false
                        done++; kudos += h.lastKudos
                        say("%d piece%s done, %.1f kudos earned. Thank you.".format(done, if (done == 1) "" else "s", kudos))
                    }
                    Horde.Step.REJECTED -> say("That piece wasn't accepted (${h.lastError}). Trying another...")
                }
            } catch (e: InterruptedException) {
                break
            } catch (e: Exception) {
                say("${e.message ?: "Something went wrong"}. Trying again shortly.")
                nap(10000)
            }
            nap(3000)
        }
        h.closeEngine()
    }
}

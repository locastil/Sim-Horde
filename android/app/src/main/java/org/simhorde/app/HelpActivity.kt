package org.simhorde.app

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/** The helper screen: a name, a start/stop button, when to help, and what it's doing now. */
class HelpActivity : Activity() {
    private val ui = Handler(Looper.getMainLooper())
    private lateinit var status: TextView
    private lateinit var button: Button
    private lateinit var unrestricted: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = getSharedPreferences("horde", MODE_PRIVATE)
        val dp = resources.displayMetrics.density
        val pad = (20 * dp).toInt()
        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(pad, pad * 2, pad, pad) }

        col.addView(TextView(this).apply { text = "Sim Horde"; textSize = 28f; typeface = Typeface.DEFAULT_BOLD })
        col.addView(TextView(this).apply {
            text = "Lend this phone to the shared world at sim-horde.org. It keeps helping with the screen off and while you use " +
                "other apps, and pauses by itself when the battery is low or the phone gets hot. A notification shows " +
                "whenever it's running; stop it here or from the notification."
            textSize = 15f; setPadding(0, pad / 2, 0, pad)
        })
        col.addView(TextView(this).apply { text = "Name on the volunteers list (blank: Anonymous phone)"; textSize = 13f })
        val name = EditText(this).apply {
            setText(prefs.getString("name", "")); hint = "Anonymous phone"; setSingleLine()
            addTextChangedListener(object : TextWatcher {
                override fun afterTextChanged(s: Editable?) { prefs.edit().putString("name", s.toString()).apply() }
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            })
        }
        col.addView(name, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        col.addView(CheckBox(this).apply {
            text = "Only on Wi-Fi"; isChecked = prefs.getBoolean("wifiOnly", true)
            setOnCheckedChangeListener { _, on -> prefs.edit().putBoolean("wifiOnly", on).apply() }
        })
        col.addView(CheckBox(this).apply {
            text = "Only while charging"; isChecked = prefs.getBoolean("chargingOnly", false)
            setOnCheckedChangeListener { _, on -> prefs.edit().putBoolean("chargingOnly", on).apply() }
        })
        button = Button(this).apply {
            textSize = 18f
            setOnClickListener {
                if (HordeService.running) {
                    prefs.edit().putBoolean("helping", false).apply()
                    HordeService.stop(this@HelpActivity)
                } else {
                    askForNotifications()
                    HordeService.start(this@HelpActivity)
                }
                ui.postDelayed({ refresh() }, 300)
            }
        }
        col.addView(button, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = pad })
        unrestricted = Button(this).apply {
            text = "Let it keep going with the screen off (in the list, pick Sim Horde, then Don't optimize)"
            setOnClickListener {
                // Opens the battery settings list (no special permission): Google Play restricts the direct "allow" dialog
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            }
        }
        col.addView(unrestricted, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = pad / 2 })
        status = TextView(this).apply { textSize = 15f; setPadding(0, pad, 0, 0) }
        col.addView(status)
        col.addView(TextView(this).apply {
            text = "sim-horde.org"; textSize = 13f; setTextColor(Color.rgb(31, 75, 255)); gravity = Gravity.START; setPadding(0, pad, 0, 0)
            setOnClickListener { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(Horde.SITE))) }
        })
        setContentView(ScrollView(this).apply { fitsSystemWindows = true; addView(col) })   // Android 15+ draws edge to edge
    }

    private fun askForNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
    }

    private fun refresh() {
        button.text = if (HordeService.running) "Stop helping" else "Start helping"
        status.text = HordeService.status
        val pm = getSystemService(PowerManager::class.java)
        unrestricted.visibility = if (pm.isIgnoringBatteryOptimizations(packageName)) android.view.View.GONE else android.view.View.VISIBLE
    }

    private val tick = object : Runnable { override fun run() { refresh(); ui.postDelayed(this, 1000) } }
    override fun onResume() { super.onResume(); ui.post(tick) }
    override fun onPause() { ui.removeCallbacks(tick); super.onPause() }
}

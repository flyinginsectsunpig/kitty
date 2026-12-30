package za.kitty.push

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.security.MessageDigest

// What pulse sends (services/pulse/internal/notify/fcm.go), and what an alert's tap carries.
internal const val BINDING = "kitty_binding"
internal const val ID = "kitty_id"
private const val TITLE = "kitty_title"
private const val BODY = "kitty_body"
internal const val LINK = "kitty_link"

/** The channel src/notifications/registerDevice.ts creates. */
private const val CHANNEL = "default"
internal const val ACTION_OPEN = "za.kitty.push.OPEN"

/** One alert, for whoever was signed in when the token behind `binding` was registered. */
internal class Alert(val binding: String, val id: String, val title: String, val body: String, val link: String)

/**
 * Gets every push, with the app running or not. Pulse sends data only, so Android shows nothing by itself: PushGate
 * decides. A message without all of Kitty's keys is dropped.
 */
class KittyMessagingService : FirebaseMessagingService() {
  override fun onMessageReceived(message: RemoteMessage) {
    val data = message.data
    val alert = Alert(
      binding = data[BINDING] ?: return,
      id = data[ID] ?: return,
      title = data[TITLE] ?: return,
      body = data[BODY] ?: return,
      link = data[LINK] ?: return,
    )
    PushGate.show(this, alert)
  }
}

/**
 * Whose alerts this phone may show: those sent to the one token whose SHA-256 is saved as the binding. It's on disk, so
 * it holds with the app killed. Nothing saved at all is the safe state: no alert shows, and the phone's token has to be
 * deleted before it can be registered again (it may still be the last person's). Checking, showing and clearing share
 * one lock, so no alert can land after a block has cleared the tray.
 */
internal object PushGate {
  private const val FILE = "za.kitty.push"
  /** The last person's token is gone from this phone. */
  private const val TOKEN_CLEAN = "token_clean"
  /** The alerts this sign-in has opened: Android hands their intents back when it restores a killed app. */
  private const val OPENED = "opened_ids"

  private var blocks = 0

  private fun prefs(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)

  /** Shows nothing more until the next activate, empties the tray and forgets a tap still waiting. */
  @Synchronized
  fun block(context: Context) {
    blocks++
    KittyTapInbox.clear()
    if (!prefs(context).edit().clear().commit()) context.deleteSharedPreferences(FILE) // a full disk can still delete
    context.getSystemService(NotificationManager::class.java).cancelAll()
  }

  /** The phone's token may still be registered to someone who has signed out. */
  @Synchronized
  fun owesDeletion(context: Context): Boolean = prefs(context).run { !contains(BINDING) && !getBoolean(TOKEN_CLEAN, false) }

  /** Goes with `tokenDeleted`: a deletion counts only when nothing was blocked while it ran. */
  @Synchronized
  fun blockCount(): Int = blocks

  @Synchronized
  fun tokenDeleted(context: Context, since: Int) {
    if (since == blocks) prefs(context).edit().remove(BINDING).putBoolean(TOKEN_CLEAN, true).commit()
  }

  /** Lets alerts sent to `token` through, once the ledger has it. False: refused, its deletion is still owed. */
  @Synchronized
  fun activate(context: Context, token: String): Boolean {
    if (owesDeletion(context)) return false
    if (prefs(context).edit().putString(BINDING, sha256(token)).commit()) return true
    block(context)
    return false
  }

  @Synchronized
  fun show(context: Context, alert: Alert) {
    if (!isCurrent(context, alert.binding)) return
    val app = context.packageManager.getLaunchIntentForPackage(context.packageName)?.component ?: return
    // No data URI: that would open as a deep link, with no one checking whose it is.
    val tap = Intent(ACTION_OPEN)
      .setComponent(app)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      .putExtra(BINDING, alert.binding)
      .putExtra(ID, alert.id)
      .putExtra(LINK, alert.link)
    // Android 8.0's status bar crashes on an adaptive icon.
    val icon = if (Build.VERSION.SDK_INT == Build.VERSION_CODES.O) android.R.drawable.sym_def_app_icon else context.applicationInfo.icon
    val notification = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(icon)
      .setContentTitle(alert.title)
      .setContentText(alert.body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(alert.body))
      .setAutoCancel(true)
      .setContentIntent(
        PendingIntent.getActivity(context, alert.id.hashCode(), tap, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE),
      )
      .build()
    context.getSystemService(NotificationManager::class.java).notify(alert.id, 0, notification)
  }

  /** Whether `binding` is the one let through: an alert or a tap with any other is from an earlier sign-in. */
  @Synchronized
  fun isCurrent(context: Context, binding: String): Boolean = binding == prefs(context).getString(BINDING, null)

  @Synchronized
  fun wasOpened(context: Context, id: String): Boolean = id in prefs(context).getStringSet(OPENED, null).orEmpty()

  /** Never trimmed, as any of them may come back: it's one short ID for each alert tapped, and a sign-out clears them. */
  @Synchronized
  fun markOpened(context: Context, id: String) {
    val prefs = prefs(context)
    prefs.edit().putStringSet(OPENED, prefs.getStringSet(OPENED, null).orEmpty() + id).commit()
  }

  /** Lowercase hex, as pulse writes it. */
  private fun sha256(token: String): String =
    MessageDigest.getInstance("SHA-256").digest(token.toByteArray()).joinToString("") { "%02x".format(it) }
}

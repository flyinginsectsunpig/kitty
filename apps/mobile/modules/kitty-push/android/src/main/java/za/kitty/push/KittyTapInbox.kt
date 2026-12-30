package za.kitty.push

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.Log

/**
 * The tapped alert whose page isn't on show yet. MainActivity hands over every intent itself, before React Native sees it
 * (plugins/withKittyPush.js writes the calls): when a tap brings back an app Android had killed, it can arrive before
 * anything in React Native or Expo listens, and they drop it. In memory only, so a tap never outlives the app; one lock
 * with PushGate, so none is kept once a block has cleared it.
 */
object KittyTapInbox {
  private const val TAG = "KittyTap"

  private class Tap(val binding: String, val id: String, val link: String)

  private var pending: Tap? = null

  /** Set while the app listens for taps. It asks for one itself when it starts to. */
  @Volatile
  internal var onTap: (() -> Unit)? = null

  /** First thing in MainActivity.onCreate. A restored activity (`savedState`) has the intent it first started with. */
  fun onCreate(activity: Activity, savedState: Bundle?) {
    mark(if (savedState == null) "activity created" else "activity restored")
    capture(activity, activity.intent, fresh = savedState == null)
  }

  /** First thing in MainActivity.onNewIntent. */
  fun onNewIntent(activity: Activity, intent: Intent) {
    mark("new intent")
    capture(activity, intent, fresh = true)
  }

  private fun capture(context: Context, intent: Intent?, fresh: Boolean) {
    val tap = read(intent)
    val kept = synchronized(PushGate) {
      when {
        tap == null -> {
          // A link opened since (a table's QR code, say) is what they want now.
          if (fresh && intent?.data != null) drop(context)
          mark("no tap")
          false
        }
        !PushGate.isCurrent(context, tap.binding) -> {
          mark("tap refused: not this sign-in's")
          false
        }
        PushGate.wasOpened(context, tap.id) -> {
          mark("tap ignored: opened before")
          false
        }
        else -> {
          if (pending?.id != tap.id) drop(context)
          pending = tap
          mark("tap kept")
          true
        }
      }
    }
    if (kept) onTap?.invoke()
  }

  /** The tap to open, for as long as it's the signed-in person's and `opened` hasn't been called for it. */
  internal fun pending(context: Context): Map<String, String>? = synchronized(PushGate) {
    if (pending?.let { PushGate.isCurrent(context, it.binding) } == false) clear()
    mark(if (pending == null) "app asked: no tap" else "app asked: tap given")
    pending?.let { mapOf("id" to it.id, "link" to it.link) }
  }

  /** Its page is on show: it's never given again, nor taken from an intent Android hands back later. */
  internal fun opened(context: Context, id: String) = synchronized(PushGate) {
    if (pending?.id == id) {
      drop(context)
      mark("tap opened")
    }
  }

  /** The session ended. PushGate.block calls it, holding the lock. */
  internal fun clear() {
    if (pending != null) mark("tap cleared")
    pending = null
  }

  /** Done with the tap, opened or overtaken: a restored activity's intent must not bring it back. */
  private fun drop(context: Context) {
    pending?.let { PushGate.markOpened(context, it.id) }
    pending = null
  }

  private fun read(intent: Intent?): Tap? {
    if (intent == null || intent.action != ACTION_OPEN) return null
    return try {
      Tap(
        binding = intent.getStringExtra(BINDING) ?: return null,
        id = intent.getStringExtra(ID) ?: return null,
        link = intent.getStringExtra(LINK) ?: return null,
      )
    } catch (e: RuntimeException) {
      null // any app can start this activity: unreadable extras mustn't stop Kitty opening
    }
  }

  /**
   * What happened to a tap, for `adb logcat -s KittyTap` after `adb shell setprop log.tag.KittyTap DEBUG`; off otherwise.
   * Fixed words only: never an ID, a link or anything of anyone's.
   */
  private fun mark(step: String) {
    if (Log.isLoggable(TAG, Log.DEBUG)) Log.d(TAG, step)
  }
}

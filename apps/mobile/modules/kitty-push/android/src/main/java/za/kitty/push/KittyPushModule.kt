package za.kitty.push

import android.content.Context
import com.google.firebase.messaging.FirebaseMessaging
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Kitty's push gate: the app says whose alerts may show, and KittyMessagingService keeps to it with the app killed. The
 * token itself is never saved or logged here.
 */
class KittyPushModule : Module() {
  private val tellApp: () -> Unit = { sendEvent("onTap", emptyMap<String, Any?>()) }

  private val app: Context
    get() = requireNotNull(appContext.reactContext) { "The app isn't ready." }

  override fun definition() = ModuleDefinition {
    Name("KittyPush")

    Events("onTap")

    Function("block") {
      PushGate.block(app)
    }

    Function("owesDeletion") {
      PushGate.owesDeletion(app)
    }

    AsyncFunction("deleteToken") { promise: Promise ->
      val context = app
      val since = PushGate.blockCount()
      try {
        FirebaseMessaging.getInstance().deleteToken().addOnCompleteListener { task ->
          if (task.isSuccessful) {
            PushGate.tokenDeleted(context, since)
            promise.resolve(null)
          } else {
            promise.reject("ERR_PUSH_DELETE", "The phone's Firebase token couldn't be deleted.", task.exception)
          }
        }
      } catch (e: IllegalStateException) {
        promise.reject("ERR_PUSH_CONFIG", "This build has no Firebase config.", e)
      }
    }

    Function("activate") { token: String ->
      PushGate.activate(app, token)
    }

    Function("pendingTap") {
      appContext.reactContext?.let { KittyTapInbox.pending(it) }
    }

    Function("tapOpened") { id: String ->
      KittyTapInbox.opened(app, id)
    }

    OnStartObserving {
      KittyTapInbox.onTap = tellApp
    }

    OnStopObserving {
      stopTelling()
    }

    OnDestroy {
      stopTelling()
    }
  }

  /** Unless a reloaded app's own module listens by now. */
  private fun stopTelling() {
    if (KittyTapInbox.onTap === tellApp) KittyTapInbox.onTap = null
  }
}

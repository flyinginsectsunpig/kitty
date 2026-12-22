package expo.modules.kittymoment

import android.os.Build
import android.view.HapticFeedbackConstants
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Kitty's moment tap (phase 6): one light haptic for a save the ledger confirmed, through the window's own view, so the
 * phone's touch feedback setting decides whether it's felt at all. No permission, no vibrator, no sound.
 */
class KittyMomentModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("KittyMoment")

    Function("tap") {
      val activity = appContext.currentActivity
      activity?.runOnUiThread {
        val view = activity.window?.decorView ?: return@runOnUiThread
        val kind = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.CONTEXT_CLICK
        view.performHapticFeedback(kind)
      }
      Unit
    }
  }
}

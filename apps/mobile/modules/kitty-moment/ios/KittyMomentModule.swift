import ExpoModulesCore
import UIKit

/**
 * Kitty's moment tap (phase 6): one light impact for a save the ledger confirmed. The system skips it when the phone's
 * haptics are off. No sound.
 */
public class KittyMomentModule: Module {
  public func definition() -> ModuleDefinition {
    Name("KittyMoment")

    Function("tap") {
      DispatchQueue.main.async {
        let generator = UIImpactFeedbackGenerator(style: .light)
        generator.impactOccurred()
      }
    }
  }
}

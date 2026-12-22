import ExpoModulesCore
import ImageIO
import Vision

/** Bigger than any phone photo: anything over it isn't read. */
private let maxBytes = 40 * 1024 * 1024
private let maxSourcePixels = 120_000_000
/** Decoded no larger than this on its longest side: plenty for print on a slip, a bounded amount of memory. */
private let maxSide = 3000
private let maxFragments = 1000
/** Where expo-image-picker puts its copies, under the app's caches. */
private let pickerFolder = "ImagePicker"

/**
 * Kitty's slip reader (phase 5): the text on a photo the image picker just put in its folder in the app's caches,
 * recognised on the phone by Vision. Nothing leaves the phone or is logged. The picker's copy is deleted once it's been
 * handled, read or not; nothing outside the picker's folder is ever read or deleted.
 */
public class KittySlipModule: Module {
  public func definition() -> ModuleDefinition {
    Name("KittySlip")

    AsyncFunction("recognise") { (uri: String, promise: Promise) in
      guard let file = KittySlipModule.pickerCopy(uri) else {
        promise.reject("ERR_SLIP_SOURCE", "Only a photo the app just picked can be read.")
        return
      }
      DispatchQueue.global(qos: .userInitiated).async {
        defer { try? FileManager.default.removeItem(at: file) }
        // Empty or too big to be a phone photo: the picker's copy still goes.
        guard KittySlipModule.photoSized(file), let image = KittySlipModule.decode(file) else {
          promise.reject("ERR_SLIP_IMAGE", "The photo couldn't be opened.")
          return
        }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        do {
          try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        } catch {
          promise.reject("ERR_SLIP_READ", "The slip couldn't be read.")
          return
        }
        // One over, so the reader can tell a slip it shouldn't trust in part.
        let fragments: [[String: Any]] = (request.results ?? []).prefix(maxFragments + 1).compactMap { observation in
          guard let text = observation.topCandidates(1).first?.string else { return nil }
          let box = observation.boundingBox // normalised, from the bottom left
          return ["text": text, "x": Double(box.minX), "y": Double(1 - box.maxY), "w": Double(box.width), "h": Double(box.height)]
        }
        promise.resolve(fragments)
      }
    }
  }

  /**
   * The file behind a file:// URI, only if it's a file inside the image picker's folder in the app's own caches
   * (symlinks and `..` resolved first). It's then always deleted, so nothing else may pass.
   */
  private static func pickerCopy(_ uri: String) -> URL? {
    guard let url = URL(string: uri), url.isFileURL,
          let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return nil }
    let file = url.standardizedFileURL.resolvingSymlinksInPath()
    let root = caches.appendingPathComponent(pickerFolder, isDirectory: true).standardizedFileURL.resolvingSymlinksInPath().path + "/"
    guard file.path.hasPrefix(root),
          let values = try? file.resourceValues(forKeys: [.isRegularFileKey]),
          values.isRegularFile == true else { return nil }
    return file
  }

  private static func photoSized(_ file: URL) -> Bool {
    guard let size = (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize else { return false }
    return size > 0 && size <= maxBytes
  }

  /** The photo decoded at most maxSide on its longest side, turned upright as its EXIF says. */
  private static func decode(_ file: URL) -> CGImage? {
    guard let source = CGImageSourceCreateWithURL(file as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let w = properties[kCGImagePropertyPixelWidth] as? Int,
          let h = properties[kCGImagePropertyPixelHeight] as? Int,
          w > 0, h > 0, w * h <= maxSourcePixels else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: min(max(w, h), maxSide),
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
  }
}

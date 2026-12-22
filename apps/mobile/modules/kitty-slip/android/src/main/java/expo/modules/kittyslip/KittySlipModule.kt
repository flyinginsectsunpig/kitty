package expo.modules.kittyslip

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.ExifInterface
import android.net.Uri
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/** Bigger than any phone photo: anything over it isn't read. */
private const val MAX_BYTES = 40L * 1024 * 1024
private const val MAX_SOURCE_PIXELS = 120_000_000L
/** Decoded no larger than this on its longest side: plenty for print on a slip, a bounded amount of memory. */
private const val MAX_SIDE = 3000
private const val MAX_FRAGMENTS = 1000

private class Slip(val bitmap: Bitmap, val rotation: Int) {
  val width get() = if (rotation % 180 == 0) bitmap.width else bitmap.height
  val height get() = if (rotation % 180 == 0) bitmap.height else bitmap.width
}

/**
 * Kitty's slip reader (phase 5): the text on a photo the image picker just put in the app's cache, recognised on the
 * phone by ML Kit's bundled Latin model. Nothing leaves the phone or is logged, and the photo is deleted once read.
 */
class KittySlipModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("KittySlip")

    AsyncFunction("recognise") { uri: String, promise: Promise ->
      val cache = appContext.reactContext?.cacheDir
      val file = cache?.let { ownPhoto(uri, it) }
      if (file == null) {
        promise.reject("ERR_SLIP_SOURCE", "Only a photo the app just picked can be read.", null)
        return@AsyncFunction
      }
      val slip = try {
        decode(file)
      } catch (e: Throwable) {
        null
      }
      if (slip == null) {
        file.delete()
        promise.reject("ERR_SLIP_IMAGE", "The photo couldn't be opened.", null)
        return@AsyncFunction
      }
      val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
      recognizer.process(InputImage.fromBitmap(slip.bitmap, slip.rotation))
        .addOnSuccessListener { text -> promise.resolve(fragments(text, slip)) }
        .addOnFailureListener { promise.reject("ERR_SLIP_READ", "The slip couldn't be read.", null) }
        .addOnCompleteListener {
          recognizer.close()
          slip.bitmap.recycle()
          file.delete()
        }
    }
  }

  /** The file behind a file:// URI, only if it's a photo-sized file inside the app's own cache. */
  private fun ownPhoto(uri: String, cache: File): File? {
    val parsed = Uri.parse(uri)
    if (parsed.scheme != "file") return null
    val path = parsed.path ?: return null
    val file = File(path).canonicalFile
    if (!file.path.startsWith(cache.canonicalPath + File.separator)) return null
    if (!file.isFile || file.length() <= 0L || file.length() > MAX_BYTES) return null
    return file
  }

  /** The photo decoded at most MAX_SIDE on its longest side, with the turn its EXIF says it needs to be upright. */
  private fun decode(file: File): Slip? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, bounds)
    val w = bounds.outWidth
    val h = bounds.outHeight
    if (w <= 0 || h <= 0 || w.toLong() * h > MAX_SOURCE_PIXELS) return null
    var sample = 1
    while (maxOf(w, h) / sample > MAX_SIDE) sample *= 2
    val options = BitmapFactory.Options().apply {
      inSampleSize = sample
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val bitmap = BitmapFactory.decodeFile(file.path, options) ?: return null
    val rotation = when (ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
      ExifInterface.ORIENTATION_ROTATE_90 -> 90
      ExifInterface.ORIENTATION_ROTATE_180 -> 180
      ExifInterface.ORIENTATION_ROTATE_270 -> 270
      else -> 0
    }
    return Slip(bitmap, rotation)
  }

  /** Each recognised line with its box as fractions of the upright photo, from the top left. */
  private fun fragments(text: Text, slip: Slip): List<Map<String, Any>> {
    val w = slip.width.toDouble()
    val h = slip.height.toDouble()
    return text.textBlocks.asSequence()
      .flatMap { it.lines.asSequence() }
      .mapNotNull { line ->
        val box = line.boundingBox ?: return@mapNotNull null
        mapOf(
          "text" to line.text,
          "x" to box.left / w,
          "y" to box.top / h,
          "w" to box.width() / w,
          "h" to box.height() / h,
        )
      }
      .take(MAX_FRAGMENTS + 1) // one over, so the reader can tell a slip it shouldn't trust in part
      .toList()
  }
}

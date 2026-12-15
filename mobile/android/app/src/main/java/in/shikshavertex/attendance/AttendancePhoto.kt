package `in`.shikshavertex.attendance

import android.app.Dialog
import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.Paint
import android.graphics.Path
import android.net.Uri
import android.util.Base64
import android.view.Gravity
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.view.Window
import android.widget.LinearLayout
import android.widget.SeekBar
import java.io.ByteArrayOutputStream

internal object AttendancePhoto {
    private const val MaxBytes = 10 * 1024 * 1024

    fun decode(content: ContentResolver, uri: Uri): Bitmap {
        // Read only a bounded amount, even when the gallery provider supplies no file size.
        val bytes = content.openInputStream(uri)?.use { stream ->
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(16384)
            while (true) {
                val size = stream.read(buffer)
                if (size < 0) break
                require(out.size() + size <= MaxBytes) { "Choose a profile photo no larger than 10 MB." }
                out.write(buffer, 0, size)
            }
            out.toByteArray()
        } ?: error("This photo could not be opened. Choose another photo.")
        val header = bytes.take(32).toByteArray()
        fun tag(start: Int, length: Int) = if (header.size >= start + length) String(header, start, length, Charsets.ISO_8859_1) else ""
        val supported = (header.size >= 2 && header[0] == 0xff.toByte() && header[1] == 0xd8.toByte()) ||
            (header.isNotEmpty() && header[0] == 0x89.toByte() && tag(1, 3) == "PNG") || (tag(0, 4) == "RIFF" && tag(8, 4) == "WEBP") ||
            (tag(4, 4) == "ftyp" && tag(8, 4) !in setOf("avif", "avis") && Regex("heic|heix|hevc|hevx|heim|heis|mif1|msf1").containsMatchIn(tag(8, header.size - 8)))
        require(supported) { "Choose a JPG, PNG, HEIC, HEIF, or WEBP photo." }
        return try {
            // ImageDecoder applies the encoded orientation before providing pixels.
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(java.nio.ByteBuffer.wrap(bytes))) { decoder, info, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                val factor = maxOf(1.0, maxOf(info.size.width, info.size.height) / 2400.0)
                decoder.setTargetSize((info.size.width / factor).toInt().coerceAtLeast(1), (info.size.height / factor).toInt().coerceAtLeast(1))
            }
        } catch (_: Exception) { error("This photo could not be opened. Choose another photo.") }
    }

    fun crop(context: Context, image: Bitmap, save: (String) -> Unit) {
        val ui = AttendanceUi(context)
        val dialog = Dialog(context, android.R.style.Theme_Material_NoActionBar)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        val body = ui.column().apply {
            setBackgroundColor(Color.rgb(17, 24, 39))
            setPadding(ui.dp(16), ui.dp(12), ui.dp(16), ui.dp(12))
            gravity = Gravity.CENTER_HORIZONTAL
        }
        body.addView(ui.text("Crop profile photo", 22f, Color.WHITE, true))
        val crop = CropView(context, image)
        val live = object : View(context) {
            override fun onDraw(canvas: Canvas) {
                super.onDraw(canvas)
                crop.render(canvas, width.toFloat(), false)
            }
        }.apply { contentDescription = "Live circular preview" }
        body.addView(crop, LinearLayout.LayoutParams(-1, 0, 1f))
        val controls = ui.row()
        body.addView(controls, LinearLayout.LayoutParams(-1, -2))
        controls.addView(live, LinearLayout.LayoutParams(ui.dp(52), ui.dp(52)))
        val slider = SeekBar(context).apply { max = 400; contentDescription = "Zoom" }
        controls.addView(slider, LinearLayout.LayoutParams(0, ui.dp(48), 1f))
        crop.onChange = { live.invalidate(); slider.progress = ((crop.zoom - 1) * 100).toInt() }
        slider.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onStartTrackingTouch(bar: SeekBar) {}
            override fun onStopTrackingTouch(bar: SeekBar) {}
            override fun onProgressChanged(bar: SeekBar, progress: Int, fromUser: Boolean) {
                if (fromUser) crop.zoomTo(1f + progress / 100f)
            }
        })
        fun actions(vararg entries: Pair<String, () -> Unit>) {
            val row = ui.row()
            body.addView(row, LinearLayout.LayoutParams(-1, -2))
            entries.forEach { (label, action) ->
                ui.button(row, label, action = action).apply {
                    layoutParams = LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = ui.dp(5); topMargin = ui.dp(5) }
                    if (label == "Use photo") {
                        background = ui.rounded(Color.rgb(37, 99, 235), Color.rgb(37, 99, 235))
                        setTextColor(Color.WHITE)
                    }
                }
            }
        }
        actions("Rotate 90°" to crop::rotate, "Reset" to crop::reset)
        actions("Cancel" to { dialog.dismiss() }, "Use photo" to { val result = crop.jpeg(); dialog.dismiss(); save(result) })
        dialog.setContentView(body)
        dialog.setOnDismissListener { image.recycle() }
        dialog.show()
        dialog.window?.setLayout(-1, -1)
    }
}

private class CropView(context: Context, private val image: Bitmap) : View(context) {
    private var angle = 0
    private var x = 0f
    private var y = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var side = 0f
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    var onChange: () -> Unit = {}
    var zoom = 1f
        private set
    private val detector = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScale(detector: ScaleGestureDetector): Boolean {
            zoomTo(zoom * detector.scaleFactor)
            return true
        }
    })
    init { contentDescription = "Drag to move the photo. Pinch or use the zoom slider."; isClickable = true }

    private fun changed() {
        val sideways = angle % 180 != 0
        val scale = zoom / minOf(image.width, image.height)
        val horizontal = (((if (sideways) image.height else image.width) * scale - 1) / 2).coerceAtLeast(0f)
        val vertical = (((if (sideways) image.width else image.height) * scale - 1) / 2).coerceAtLeast(0f)
        x = x.coerceIn(-horizontal, horizontal); y = y.coerceIn(-vertical, vertical)
        invalidate()
        onChange()
    }
    fun rotate() { angle = (angle + 90) % 360; val oldX = x; x = -y; y = oldX; changed() }
    fun reset() { zoom = 1f; angle = 0; x = 0f; y = 0f; changed() }
    fun zoomTo(value: Float) {
        val next = value.coerceIn(1f, 5f)
        val ratio = next / zoom
        zoom = next; x *= ratio; y *= ratio; changed()
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        detector.onTouchEvent(event)
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> { lastX = event.x; lastY = event.y }
            MotionEvent.ACTION_MOVE -> {
                if (event.pointerCount == 1 && !detector.isInProgress && side > 0) {
                    x += (event.x - lastX) / side; y += (event.y - lastY) / side; changed()
                }
                lastX = event.x; lastY = event.y
            }
            MotionEvent.ACTION_POINTER_UP -> {
                val remaining = if (event.actionIndex == 0) 1 else 0
                lastX = event.getX(remaining); lastY = event.getY(remaining)
            }
            MotionEvent.ACTION_UP -> performClick()
        }
        return true
    }

    override fun performClick(): Boolean = super.performClick()

    override fun onDraw(canvas: Canvas) {
        side = minOf(width, height).toFloat()
        canvas.save()
        canvas.translate((width - side) / 2, (height - side) / 2)
        render(canvas, side, true)
        canvas.restore()
    }

    fun render(canvas: Canvas, size: Float, grid: Boolean) {
        if (size <= 0f || image.isRecycled) return
        val middle = size / 2
        val scale = size * zoom / minOf(image.width, image.height)
        val circle = Path().apply { addCircle(middle, middle, middle, Path.Direction.CW) }
        canvas.save()
        canvas.clipPath(circle)
        canvas.drawColor(Color.WHITE)
        canvas.save()
        canvas.translate(size * (.5f + x), size * (.5f + y))
        canvas.rotate(angle.toFloat())
        canvas.scale(scale, scale)
        canvas.drawBitmap(image, -image.width / 2f, -image.height / 2f, paint)
        canvas.restore()
        if (grid) {
            paint.color = 0xBBFFFFFF.toInt()
            for (line in 1..2) {
                val point = size * line / 3
                canvas.drawLine(point, 0f, point, size, paint)
                canvas.drawLine(0f, point, size, point, paint)
            }
        }
        canvas.restore()
        if (grid) {
            paint.color = Color.WHITE
            paint.style = Paint.Style.STROKE; paint.strokeWidth = 2f
            canvas.drawCircle(middle, middle, middle - 1, paint)
            paint.style = Paint.Style.FILL
        }
    }

    fun jpeg(): String {
        val bitmap = Bitmap.createBitmap(512, 512, Bitmap.Config.ARGB_8888)
        bitmap.eraseColor(Color.WHITE)
        render(Canvas(bitmap), 512f, false)
        val buffer = ByteArrayOutputStream()
        var quality = 80
        do {
            buffer.reset()
            bitmap.compress(Bitmap.CompressFormat.JPEG, quality, buffer)
            quality -= 10
        } while (buffer.size() > 195000 && quality >= 40)
        bitmap.recycle()
        return "data:image/jpeg;base64," + Base64.encodeToString(buffer.toByteArray(), Base64.NO_WRAP)
    }
}

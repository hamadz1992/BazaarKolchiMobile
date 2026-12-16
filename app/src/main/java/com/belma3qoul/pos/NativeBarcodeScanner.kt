package com.belma3qoul.pos

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import androidx.camera.camera2.interop.Camera2Interop
import androidx.camera.core.CameraSelector
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.LifecycleOwner
import com.google.android.material.card.MaterialCardView
import com.google.android.material.button.MaterialButton
import zxingcpp.BarcodeReader
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native Android barcode scanner used by the POS WebView.
 *
 * CameraX supplies high-resolution YUV frames directly to ZXing-C++.
 * This is intentionally based on the scanner architecture used by
 * Fabi019/hid-barcode-scanner: CameraX ImageAnalysis + zxing-cpp,
 * continuous autofocus, high resolution, KEEP_ONLY_LATEST and "try harder"
 * decoding options.
 */
class NativeBarcodeScanner(
    private val context: Context,
    private val lifecycleOwner: LifecycleOwner,
    private val qrMode: Boolean = false,
    private val onResult: (String) -> Unit
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val analyzerExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private var cameraProvider: ProcessCameraProvider? = null
    private var cameraControl: androidx.camera.core.CameraControl? = null
    private var dialogRoot: ViewGroup? = null
    private var previewView: PreviewView? = null
    private var torchOn = false
    private var finished = AtomicBoolean(false)
    private var lastValue = ""
    private var lastDetectedAt = 0L

    @SuppressLint("SetTextI18n")
    fun show() {
        finished.set(false)
        lastValue = ""
        lastDetectedAt = 0L

        val root = FrameLayout(context).apply {
            setBackgroundColor(Color.BLACK)
            isClickable = true
        }
        dialogRoot = root

        val preview = PreviewView(context).apply {
            implementationMode = PreviewView.ImplementationMode.PERFORMANCE
            scaleType = PreviewView.ScaleType.FILL_CENTER
        }
        previewView = preview
        root.addView(
            preview,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )

        // Dark top/bottom gradients are simulated with solid translucent panels
        // so the barcode area remains large and easy to align.
        val top = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(8), dp(12), dp(8))
            setBackgroundColor(0x99000000.toInt())
        }
        val title = TextView(context).apply {
            text = if (qrMode) "مسح رمز QR لتسجيل الدخول" else "مسح الباركود"
            textSize = 22f
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
        }
        top.addView(title, LinearLayout.LayoutParams(0, dp(58), 1f))

        val close = ImageButton(context).apply {
            setImageResource(android.R.drawable.ic_menu_close_clear_cancel)
            setColorFilter(Color.WHITE)
            setBackgroundColor(Color.TRANSPARENT)
            contentDescription = "إغلاق"
            setOnClickListener { close() }
        }
        top.addView(close, LinearLayout.LayoutParams(dp(52), dp(52)))

        root.addView(
            top,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                dp(76),
                Gravity.TOP
            )
        )

        val guide = MaterialCardView(context).apply {
            radius = dp(18).toFloat()
            strokeWidth = dp(2)
            strokeColor = 0xFFB7F5D0.toInt()
            setCardBackgroundColor(Color.TRANSPARENT)
            cardElevation = 0f
        }
        val guideParams = FrameLayout.LayoutParams(dp(330), dp(180), Gravity.CENTER)
        root.addView(guide, guideParams)

        val bottom = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(18), dp(12), dp(18), dp(18))
            setBackgroundColor(0x99000000.toInt())
        }
        val hint = TextView(context).apply {
            text = if (qrMode) "وجّه الكاميرا نحو رمز QR الظاهر على شاشة الكمبيوتر." else "قرّب الكود داخل الإطار. التركيز والوضوح تلقائيان."
            textSize = 15f
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
        }
        bottom.addView(hint, LinearLayout.LayoutParams(-1, dp(48)))

        val actions = LinearLayout(context).apply {
            gravity = Gravity.CENTER
        }
        val torch = MaterialButton(context).apply {
            text = "⚡ الفلاش"
            setOnClickListener {
                torchOn = !torchOn
                cameraControl?.enableTorch(torchOn)
            }
        }
        actions.addView(torch, LinearLayout.LayoutParams(dp(150), dp(52)))
        bottom.addView(actions, LinearLayout.LayoutParams(-2, dp(56)))

        root.addView(
            bottom,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                dp(132),
                Gravity.BOTTOM
            )
        )

        val decor = (context as android.app.Activity).window.decorView as ViewGroup
        decor.addView(
            root,
            ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        ViewCompat.requestApplyInsets(root)

        startCamera()
    }

    @androidx.annotation.OptIn(androidx.camera.camera2.interop.ExperimentalCamera2Interop::class)
    private fun startCamera() {
        val providerFuture = ProcessCameraProvider.getInstance(context)
        providerFuture.addListener({
            if (finished.get()) return@addListener
            try {
                val provider = providerFuture.get()
                cameraProvider = provider

                val preview = Preview.Builder()
                    .setResolutionSelector(
                        ResolutionSelector.Builder()
                            .setAspectRatioStrategy(
                                AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY
                            )
                            .setResolutionStrategy(
                                ResolutionStrategy(
                                    android.util.Size(1920, 1080),
                                    ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER
                                )
                            )
                            .build()
                    )
                    .build()
                    .also { it.setSurfaceProvider(previewView?.surfaceProvider) }

                val options = BarcodeReader.Options().apply {
                    formats = if (qrMode) {
                        setOf(BarcodeReader.Format.QR_CODE)
                    } else {
                        setOf(
                            BarcodeReader.Format.EAN_13,
                            BarcodeReader.Format.EAN_8,
                            BarcodeReader.Format.UPC_A,
                            BarcodeReader.Format.UPC_E,
                            BarcodeReader.Format.CODE_128,
                            BarcodeReader.Format.CODE_39,
                            BarcodeReader.Format.ITF
                        )
                    }
                    tryHarder = true
                    tryRotate = true
                    tryInvert = true
                    tryDownscale = true
                    tryDenoise = true
                }
                val reader = BarcodeReader(options)

                val analysisBuilder = ImageAnalysis.Builder()
                    .setResolutionSelector(
                        ResolutionSelector.Builder()
                            .setResolutionStrategy(
                                ResolutionStrategy(
                                    android.util.Size(1920, 1080),
                                    ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER
                                )
                            )
                            .build()
                    )
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_YUV_420_888)

                // Continuous picture autofocus is important for small EAN labels.
                Camera2Interop.Extender(analysisBuilder).setCaptureRequestOption(
                    android.hardware.camera2.CaptureRequest.CONTROL_AF_MODE,
                    android.hardware.camera2.CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE
                )

                val analysis = analysisBuilder.build()
                analysis.setAnalyzer(analyzerExecutor) { image ->
                    try {
                        val now = System.currentTimeMillis()
                        // Avoid decoding every frame after a successful read.
                        if (now - lastDetectedAt < 900L) return@setAnalyzer

                        val results = reader.read(image)
                        val candidate = results.firstOrNull { r ->
                            val value = r.text?.trim().orEmpty()
                            value.isNotEmpty()
                        }?.text?.trim()

                        if (!candidate.isNullOrEmpty()) {
                            lastDetectedAt = now
                            if (candidate != lastValue && finished.compareAndSet(false, true)) {
                                mainHandler.post {
                                    onResult(candidate)
                                    closeInternal()
                                }
                            }
                        }
                    } catch (_: Throwable) {
                        // Bad individual frames must never stop the analyzer.
                    } finally {
                        image.close()
                    }
                }

                provider.unbindAll()
                val camera = provider.bindToLifecycle(
                    lifecycleOwner,
                    CameraSelector.DEFAULT_BACK_CAMERA,
                    preview,
                    analysis
                )
                cameraControl = camera.cameraControl

                // Force an initial focus metering operation at the center of the
                // barcode guide. The camera then remains in continuous AF.
                previewView?.post {
                    val point = previewView?.meteringPointFactory
                        ?.createPoint(
                            (previewView?.width ?: 1) / 2f,
                            (previewView?.height ?: 1) / 2f
                        )
                    if (point != null) {
                        cameraControl?.startFocusAndMetering(
                            FocusMeteringAction.Builder(point)
                                .setAutoCancelDuration(2, java.util.concurrent.TimeUnit.SECONDS)
                                .build()
                        )
                    }
                }
            } catch (_: Throwable) {
                close()
            }
        }, ContextCompat.getMainExecutor(context))
    }

    fun close() {
        if (finished.compareAndSet(false, true)) {
            closeInternal()
        } else {
            closeInternal()
        }
    }

    private fun closeInternal() {
        mainHandler.post {
            try { cameraControl?.enableTorch(false) } catch (_: Throwable) {}
            cameraProvider?.unbindAll()
            cameraProvider = null
            cameraControl = null
            previewView = null
            dialogRoot?.let { root ->
                (root.parent as? ViewGroup)?.removeView(root)
            }
            dialogRoot = null
        }
        analyzerExecutor.shutdownNow()
    }

    private fun dp(value: Int): Int =
        (value * context.resources.displayMetrics.density + 0.5f).toInt()
}

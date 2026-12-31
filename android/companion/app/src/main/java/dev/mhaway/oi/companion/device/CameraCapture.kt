package dev.mhaway.oi.companion.device

import android.content.Context
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import kotlinx.coroutines.suspendCancellableCoroutine
import java.io.File
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** One-shot camera capture through CameraX.
 *
 *  The camera is bound ONLY while the companion service runs and ONLY
 *  when the Gateway invokes the tool AND the user granted the CAMERA
 *  permission (the permission gate lives in NativeCapabilities). No
 *  recording, no background capture: a single frame per invocation.
 *
 *  CameraX 1.3.4 API: the use case is built with ImageCapture.Builder()
 *  and the completion callback is ImageCapture.OnImageSavedCallback
 *  (onImageSaved(OutputFileResults) / onError(ImageCaptureException)). */
object CameraCapture {

    suspend fun capture(owner: LifecycleOwner, context: Context): ByteArray {
        val provider = awaitProvider(context, owner)
        val selector = CameraSelector.DEFAULT_BACK_CAMERA
        val imageCapture = ImageCapture.Builder().build()
        provider.bindToLifecycle(owner, selector, imageCapture)
        val file = File(context.cacheDir, "capture-" + System.currentTimeMillis() + ".jpg")
        val output = ImageCapture.OutputFileOptions.Builder(file).build()
        suspendCancellableCoroutine<Unit> { cont ->
            imageCapture.takePicture(
                output,
                ContextCompat.getMainExecutor(context),
                object : ImageCapture.OnImageSavedCallback {
                    override fun onImageSaved(outputFileResults: ImageCapture.OutputFileResults) {
                        if (cont.isActive) cont.resume(Unit)
                    }

                    override fun onError(exception: ImageCaptureException) {
                        if (cont.isActive) cont.resumeWithException(exception)
                    }
                },
            )
        }
        val bytes = try {
            file.readBytes()
        } finally {
            file.delete()
        }
        if (bytes.isEmpty()) {
            throw java.io.IOException("the capture produced no data")
        }
        return bytes
    }

    private suspend fun awaitProvider(
        context: Context,
        owner: LifecycleOwner,
    ): ProcessCameraProvider {
        return suspendCancellableCoroutine { cont ->
            val future = ProcessCameraProvider.getInstance(context)
            future.addListener(
                {
                    try {
                        if (cont.isActive) cont.resume(future.get())
                    } catch (t: Throwable) {
                        if (cont.isActive) cont.resumeWithException(t)
                    }
                },
                ContextCompat.getMainExecutor(context),
            )
        }
    }
}

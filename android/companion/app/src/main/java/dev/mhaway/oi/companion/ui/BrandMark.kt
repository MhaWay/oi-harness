package dev.mhaway.oi.companion.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** The brand colours, matching res/drawable/ic_companion.xml and
 *  packages/gateway/src/ui/icon.svg (ring #5ba0ff on plate #0d1117). */
val BrandRingColor = Color(0xFF5BA0FF)

/** The ⦾ product identity mark, drawn as a BUNDLED VECTOR (an outlined
 *  ring + a solid centre bullet). Never a font glyph => no tofu risk.
 *  Geometry mirrors ic_companion.xml / icon.svg (512 viewBox scaled by
 *  24/512): ring radius = 0.2734 * size (140/512), stroke = 0.1094 *
 *  size (56/512), bullet radius = 0.1094 * size.
 *
 *  [contentDescription] is the readable accessibility fallback ("OI
 *  Companion") announced by screen readers. */
@Composable
fun BrandMark(
    markSize: Dp = 24.dp,
    contentDescription: String? = "OI Companion",
    modifier: Modifier = Modifier,
) {
    val semanticsModifier = if (contentDescription != null) {
        modifier.semantics { this.contentDescription = contentDescription }
    } else {
        modifier
    }
    Canvas(modifier = semanticsModifier.size(markSize)) {
        val strokeWidth = this.size.width * 0.1094f
        drawCircle(
            color = BrandRingColor,
            radius = this.size.width * 0.2734f,
            center = Offset(this.size.width / 2f, this.size.height / 2f),
            style = Stroke(width = strokeWidth),
        )
        drawCircle(
            color = BrandRingColor,
            radius = strokeWidth,
            center = Offset(this.size.width / 2f, this.size.height / 2f),
        )
    }
}

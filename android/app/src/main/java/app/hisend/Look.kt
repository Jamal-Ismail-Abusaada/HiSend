package app.hisend

import android.content.Context
import android.content.res.Configuration
import androidx.annotation.DrawableRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale

/** The calm palette of design/tokens.v1.json. */
class Palette(
    val ground: Color, val surface: Color, val sunk: Color, val ink: Color, val muted: Color, val line: Color, val edge: Color,
    val primary: Color, val onPrimary: Color, val tint: Color, val accent: Color, val danger: Color, val dangerTint: Color,
)

private val light = Palette(
    Color(0xFFF4F7F8), Color(0xFFFFFFFF), Color(0xFFEDF2F3), Color(0xFF182F38), Color(0xFF526970), Color(0xFFD9E3E5), Color(0xFF7D9297),
    Color(0xFF0B6B60), Color(0xFFFFFFFF), Color(0xFFE2F1EC), Color(0xFFF4BD55), Color(0xFFA62F3D), Color(0xFFFBEAED),
)
private val dark = Palette(
    Color(0xFF142329), Color(0xFF1C3037), Color(0xFF233C44), Color(0xFFEDF5F5), Color(0xFFAEC3C8), Color(0xFF39535C), Color(0xFF7D9DA7),
    Color(0xFF91DBBF), Color(0xFF123B30), Color(0xFF25473E), Color(0xFFF4BD55), Color(0xFFFFAAB5), Color(0xFF4E2B35),
)
private val LocalPalette = staticCompositionLocalOf { light }
val look: Palette @Composable get() = LocalPalette.current

@Composable
fun Look(content: @Composable () -> Unit) {
    val night = LocalConfiguration.current.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    CompositionLocalProvider(LocalPalette provides if (night) dark else light, content = content)
}

@Composable
fun Words(
    text: String, modifier: Modifier = Modifier, size: Int = 18, color: Color = look.ink, bold: Boolean = false,
    center: Boolean = false, lines: Int = Int.MAX_VALUE, direction: TextDirection = TextDirection.Unspecified,
) = BasicText(
    text, modifier, maxLines = lines, overflow = TextOverflow.Ellipsis,
    style = TextStyle(
        color = color, fontSize = size.sp, lineHeight = (size * 1.45f).sp, textDirection = direction,
        fontWeight = if (bold) FontWeight.SemiBold else FontWeight.Normal, textAlign = if (center) TextAlign.Center else TextAlign.Start,
    ),
)

@Composable
fun Title(text: String, modifier: Modifier = Modifier, center: Boolean = false) =
    Words(text, modifier.semantics { heading() }, size = 26, bold = true, center = center)

@Composable
fun Sign(@DrawableRes icon: Int, size: Dp = 26.dp, color: Color = look.ink, label: String? = null) =
    Image(painterResource(icon), label, Modifier.size(size), colorFilter = ColorFilter.tint(color))

@Composable
fun RoundSign(@DrawableRes icon: Int, size: Dp = 52.dp, back: Color = look.tint, color: Color = look.primary) =
    Box(Modifier.size(size).background(back, CircleShape), Alignment.Center) { Sign(icon, size / 2, color) }

enum class Tone { Main, Quiet, Danger }

@Composable
fun BigButton(text: String, modifier: Modifier = Modifier, tone: Tone = Tone.Main, @DrawableRes icon: Int? = null, enabled: Boolean = true, onClick: () -> Unit) {
    val (back, ink) = when {
        !enabled -> look.sunk to look.muted
        tone == Tone.Main -> look.primary to look.onPrimary
        tone == Tone.Danger -> look.dangerTint to look.danger
        else -> look.surface to look.ink
    }
    Row(
        modifier.fillMaxWidth().heightIn(min = 60.dp).clip(RoundedCornerShape(20.dp)).background(back)
            .then(if (enabled && tone == Tone.Quiet) Modifier.border(1.5.dp, look.edge, RoundedCornerShape(20.dp)) else Modifier)
            .clickable(enabled, role = Role.Button, onClick = onClick).padding(horizontal = 20.dp, vertical = 14.dp),
        Arrangement.Center, Alignment.CenterVertically,
    ) {
        if (icon != null) {
            Sign(icon, 24.dp, ink)
            Spacer(Modifier.width(10.dp))
        }
        Words(text, size = 19, color = ink, bold = true, center = true)
    }
}

@Composable
fun Card(modifier: Modifier = Modifier, onClick: (() -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) = Column(
    modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(look.surface).border(1.dp, look.line, RoundedCornerShape(24.dp))
        .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier).padding(20.dp),
    content = content,
)

/** A large touch row: a picture, a name and one short line. */
@Composable
fun BigRow(@DrawableRes icon: Int, title: String, sub: String? = null, name: Boolean = false, onClick: (() -> Unit)? = null, end: (@Composable RowScope.() -> Unit)? = null) =
    Card(onClick = onClick) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            RoundSign(icon)
            Spacer(Modifier.width(16.dp))
            Column(Modifier.weight(1f)) {
                Words(title, size = 20, bold = true, lines = 2, direction = if (name) TextDirection.Content else TextDirection.Unspecified)
                if (sub != null) Words(sub, size = 16, color = look.muted)
            }
            end?.invoke(this)
        }
    }

@Composable
fun SwitchRow(title: String, sub: String, on: Boolean, onChange: (Boolean) -> Unit) = Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(look.surface).border(1.dp, look.line, RoundedCornerShape(24.dp))
        .toggleable(on, role = Role.Switch, onValueChange = onChange).padding(20.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    RoundSign(R.drawable.i_receive, back = if (on) look.tint else look.sunk, color = if (on) look.primary else look.muted)
    Spacer(Modifier.width(16.dp))
    Column(Modifier.weight(1f)) {
        Words(title, size = 20, bold = true)
        Words(sub, size = 16, color = look.muted)
    }
    Spacer(Modifier.width(12.dp))
    Box(Modifier.size(58.dp, 34.dp).background(if (on) look.primary else look.muted, CircleShape).padding(4.dp)) {
        Box(Modifier.offset(x = if (on) 24.dp else 0.dp).size(26.dp).background(if (on) look.onPrimary else look.surface, CircleShape))
    }
}

@Composable
fun Field(value: String, onChange: (String) -> Unit, hint: String, modifier: Modifier = Modifier, single: Boolean = true, keyboard: KeyboardOptions = KeyboardOptions.Default) =
    BasicTextField(
        value, onChange, modifier.fillMaxWidth(), singleLine = single, keyboardOptions = keyboard,
        textStyle = TextStyle(color = look.ink, fontSize = 19.sp, lineHeight = 28.sp, textDirection = TextDirection.Content), cursorBrush = SolidColor(look.primary),
        decorationBox = { inner ->
            Box(Modifier.background(look.surface, RoundedCornerShape(16.dp)).border(1.5.dp, look.muted, RoundedCornerShape(16.dp)).padding(16.dp).heightIn(min = 28.dp)) {
                if (value.isEmpty()) Words(hint, size = 19, color = look.muted)
                inner()
            }
        },
    )

@Composable
fun Progress(part: Float) = Box(Modifier.fillMaxWidth().clip(CircleShape).background(look.line).heightIn(min = 14.dp)) {
    Box(Modifier.fillMaxWidth(part).heightIn(min = 14.dp).widthIn(min = 14.dp).background(look.primary, CircleShape))
}

@Composable
fun BackBar(title: String, onBack: () -> Unit) = Row(Modifier.fillMaxWidth().padding(bottom = 16.dp), verticalAlignment = Alignment.CenterVertically) {
    Box(Modifier.size(52.dp).clip(CircleShape).background(look.sunk).clickable(role = Role.Button, onClick = onBack), Alignment.Center) {
        Sign(R.drawable.i_back, label = stringResource(R.string.back))
    }
    Spacer(Modifier.width(14.dp))
    Title(title, Modifier.weight(1f))
}

fun Context.size(bytes: Long): String {
    val units = resources.getStringArray(R.array.units)
    var value = bytes.toDouble()
    var unit = 0
    while (value >= 1000 && unit < units.lastIndex) {
        value /= 1000
        unit++
    }
    // Western digits everywhere, like the pairing number.
    return String.format(Locale.US, if (unit > 0 && value < 10) "%.1f" else "%.0f", value) + " " + units[unit]
}

fun Context.files(count: Int): String = resources.getQuantityString(R.plurals.n_files, count, count.toString())

fun Context.requestText(t: Transfer): String =
    if (t.text != null) getString(R.string.wants_text, t.peer) else getString(R.string.wants_files, t.peer, files(t.count))

@DrawableRes
fun deviceIcon(kind: String) = if (kind == "computer") R.drawable.i_computer else R.drawable.i_phone

fun Modifier.tap(onClick: () -> Unit) = clip(RoundedCornerShape(28.dp)).clickable(role = Role.Button, onClick = onClick)

@Composable
fun IconSpot(@DrawableRes icon: Int, label: String, onClick: () -> Unit) =
    Box(Modifier.size(52.dp).clip(CircleShape).background(look.sunk).clickable(role = Role.Button, onClick = onClick), Alignment.Center) { Sign(icon, label = label) }

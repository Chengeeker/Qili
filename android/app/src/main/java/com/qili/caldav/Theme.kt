package com.qili.caldav

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

// Keep the same forest and apricot accents as the web client.
private val Day = lightColorScheme(
    primary = Color(0xFF135C49), onPrimary = Color.White,
    primaryContainer = Color(0xFFD6ECDF), onPrimaryContainer = Color(0xFF155240),
    secondary = Color(0xFF446358), onSecondary = Color.White,
    secondaryContainer = Color(0xFFDFEFE5), onSecondaryContainer = Color(0xFF234A3D),
    tertiary = Color(0xFFA34A20), onTertiary = Color.White,
    tertiaryContainer = Color(0xFFFCE5D1), onTertiaryContainer = Color(0xFF873D19),
    surface = Color(0xFFFCFDFA), onSurface = Color(0xFF18362F),
    surfaceContainerLow = Color(0xFFF0F5EF), surfaceContainer = Color(0xFFE7F0E9),
    surfaceContainerHigh = Color(0xFFE0EBE3), surfaceContainerHighest = Color(0xFFD6E4DB),
    surfaceVariant = Color(0xFFDFEAE3), onSurfaceVariant = Color(0xFF4D655D),
    outline = Color(0xFF6F8179), outlineVariant = Color(0xFFBACBC1),
    error = Color(0xFFAC3629), onError = Color.White,
    errorContainer = Color(0xFFFFDAD5), onErrorContainer = Color(0xFF7C2218),
)

private val Night = darkColorScheme(
    primary = Color(0xFF94DFBF), onPrimary = Color(0xFF07291F),
    primaryContainer = Color(0xFF265447), onPrimaryContainer = Color(0xFFB6F2D6),
    secondary = Color(0xFFAACCBF), onSecondary = Color(0xFF123226),
    secondaryContainer = Color(0xFF25473D), onSecondaryContainer = Color(0xFFCEF1E2),
    tertiary = Color(0xFFFFB18B), onTertiary = Color(0xFF482109),
    tertiaryContainer = Color(0xFF5C3927), onTertiaryContainer = Color(0xFFFFD2B4),
    surface = Color(0xFF192E28), onSurface = Color(0xFFEFF8F0),
    surfaceContainerLow = Color(0xFF112420), surfaceContainer = Color(0xFF1C342D),
    surfaceContainerHigh = Color(0xFF223B34), surfaceContainerHighest = Color(0xFF2A463C),
    surfaceVariant = Color(0xFF374D45), onSurfaceVariant = Color(0xFFB2C7BF),
    outline = Color(0xFF91A89D), outlineVariant = Color(0xFF4C655B),
    error = Color(0xFFFFAD9E), onError = Color(0xFF481009),
    errorContainer = Color(0xFF64291E), onErrorContainer = Color(0xFFFFDED8),
)

internal val PhotoShade = Color(0xFF061F19)
internal val PhotoInk = Color.White

private val Corners = Shapes(
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(14.dp),
    large = RoundedCornerShape(20.dp),
    extraLarge = RoundedCornerShape(26.dp),
)

@Composable
internal fun QiliTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = if (isSystemInDarkTheme()) Night else Day,
        shapes = Corners,
        content = content,
    )
}

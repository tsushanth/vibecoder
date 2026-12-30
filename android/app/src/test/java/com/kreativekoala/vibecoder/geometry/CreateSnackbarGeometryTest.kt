package com.kreativekoala.vibecoder.geometry

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddCircle
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.unit.dp
import com.kreativekoala.vibecoder.data.local.GoneProjects
import com.kreativekoala.vibecoder.navigation.GoneAppSnackbar
import com.kreativekoala.vibecoder.ui.theme.VibeBuildTheme
import com.kreativekoala.vibecoder.R
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ApplicationProvider
import android.content.Context
import com.kreativekoala.screengeometry.ScreenGeometryTest
import org.junit.After
import org.junit.Before

/**
 * Screen geometry (release-process item 6) for the Create tab with the deleted-app snackbar (#753). Build 121 drew the
 * snackbar at the bottom of the edge-to-edge window, behind the S22's 3-button bar (fixed in #760).
 *
 * The real Create screen needs Hilt view models, so the tab is a stand-in with the same chrome as MainScreen (a Material 3
 * NavigationBar with its default insets) and the REAL GoneAppSnackbar, placed the way VibeBuildNavGraph places it.
 * Renders under a 48 dp 3-button bar, gesture insets, and dark + German + 1.3x; fails if the message or the tabs sit
 * under a system bar or text is clipped.
 */
class CreateSnackbarGeometryTest : ScreenGeometryTest() {
    override val screenName = "create-gone-app-snackbar"

    @Before fun clearNotice() = GoneProjects.clear()
    @After fun clearNoticeAfter() = GoneProjects.clear()

    @Composable override fun Screen() {
        VibeBuildTheme {
            Box(Modifier.fillMaxSize()) {
                Scaffold(
                    bottomBar = {
                        NavigationBar {
                            listOf("Apps", "Create", "Browse", "Account").forEachIndexed { i, label ->
                                NavigationBarItem(
                                    selected = i == 1, onClick = {},
                                    icon = { Icon(Icons.Filled.AddCircle, contentDescription = null) },
                                    label = { Text(label) },
                                )
                            }
                        }
                    },
                ) { p ->
                    Column(Modifier.padding(p).padding(16.dp).statusBarsPadding()) {
                        OutlinedTextField(value = "", onValueChange = {}, modifier = Modifier.fillMaxWidth())
                    }
                }
                GoneAppSnackbar(aboveTabBar = true, modifier = Modifier.align(Alignment.BottomCenter))
            }
        }
    }

    /** A change answered 404: the notice is left, the snackbar shows. The clock is held so the snackbar stays up. */
    override fun ComposeContentTestRule.afterContent() {
        mainClock.autoAdvance = false
        runOnUiThread { GoneProjects.markDeletedDuringChange("p1") }
        mainClock.advanceTimeBy(1_000)
        // The check is meaningless if the snackbar is not there: make sure it is.
        onNodeWithText(ApplicationProvider.getApplicationContext<Context>().getString(R.string.app_deleted_change_not_made)).assertExists()
    }
}

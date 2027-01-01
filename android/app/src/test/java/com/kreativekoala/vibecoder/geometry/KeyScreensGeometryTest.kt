package com.kreativekoala.vibecoder.geometry

import android.content.Context
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddCircle
import androidx.compose.material.icons.filled.Apps
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.test.core.app.ApplicationProvider
import com.kreativekoala.screengeometry.ScreenGeometryTest
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.Project
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.data.repository.AuthUser
import com.kreativekoala.vibecoder.data.repository.ProjectRepository
import com.kreativekoala.vibecoder.ui.apps.AppsScreen
import com.kreativekoala.vibecoder.ui.apps.AppsViewModel
import com.kreativekoala.vibecoder.ui.apps.ProjectLoadProblem
import com.kreativekoala.vibecoder.ui.apps.ProjectLoadProblemView
import com.kreativekoala.vibecoder.ui.theme.VibeBuildTheme
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import java.io.IOException

/**
 * Screen geometry (release-process item 6) for key screens in their bad states: the Apps tab with a failed refresh over the list
 * (snackbar) and with nothing loaded (full-screen error + Retry), and the project page's "couldn't load" panel. Each renders
 * under a 48 dp 3-button bar, gesture insets, and dark + German + 1.3x font, and fails if a tappable sits under a system bar
 * or text is clipped.
 *
 * The real AppsScreen with a real AppsViewModel (fake repository) inside a stand-in of MainScreen's chrome (the same Material 3
 * Scaffold with default insets and the NavigationBar), the way MainScreen hosts the tab.
 */
private fun appsVm(projects: List<Project>): AppsViewModel {
    val ctx = ApplicationProvider.getApplicationContext<Context>()
    val repo = mockk<ProjectRepository>(relaxed = true)
    var first = true
    // the first read has the list (or nothing), every later read fails: the failed refresh stays on screen
    coEvery { repo.getMyProjects("u1") } answers { if (first && projects.isNotEmpty()) { first = false; projects } else throw IOException("offline") }
    val auth = mockk<AuthRepository>(relaxed = true)
    every { auth.currentUser } returns AuthUser("u1", "a@b.c", "Ann", null)
    return AppsViewModel(ctx, repo, auth)
}

@Composable
private fun MainChromeStandIn(content: @Composable (Modifier) -> Unit) {
    VibeBuildTheme {
        Scaffold(
            bottomBar = {
                NavigationBar {
                    listOf("Apps", "Create", "Browse", "Account").forEachIndexed { i, label ->
                        NavigationBarItem(
                            selected = i == 0, onClick = {},
                            icon = { Icon(if (i == 0) Icons.Filled.Apps else Icons.Filled.AddCircle, contentDescription = null) },
                            label = { Text(label) },
                        )
                    }
                }
            },
        ) { p -> Box(Modifier.padding(p)) { content(Modifier.fillMaxSize()) } }
    }
}

class AppsListRefreshFailedGeometryTest : ScreenGeometryTest() {
    override val screenName = "apps-list-refresh-failed"
    private val vm by lazy {
        appsVm(listOf(Project(id = "p1", title = "Meal planner", status = "ready"), Project(id = "p2", title = "Habit tracker", status = "ready")))
    }

    @Composable override fun Screen() = MainChromeStandIn { m -> AppsScreen(modifier = m, onProjectClick = {}, viewModel = vm) }

    override fun ComposeContentTestRule.afterContent() {
        mainClock.autoAdvance = false
        runOnUiThread { vm.loadProjects() } // the refresh fails: a snackbar over the list
        mainClock.advanceTimeBy(1_000)
        val msg = ApplicationProvider.getApplicationContext<Context>().getString(R.string.app_data_error_network)
        check(onAllNodesWithText(msg).fetchSemanticsNodes().isNotEmpty()) { "the failed-refresh snackbar is not showing" }
    }
}

class AppsListLoadFailedGeometryTest : ScreenGeometryTest() {
    override val screenName = "apps-list-load-failed"
    private val vm by lazy { appsVm(emptyList()) }

    @Composable override fun Screen() = MainChromeStandIn { m -> AppsScreen(modifier = m, onProjectClick = {}, viewModel = vm) }

    override fun ComposeContentTestRule.afterContent() {
        waitForIdle()
        val retry = ApplicationProvider.getApplicationContext<Context>().getString(R.string.retry)
        check(onAllNodesWithText(retry).fetchSemanticsNodes().isNotEmpty()) { "the full-screen error with Retry is not showing" }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
class ProjectPageLoadFailedGeometryTest : ScreenGeometryTest() {
    override val screenName = "project-page-load-failed"

    /** As ProjectDetailScreen: a Scaffold with a top app bar, the panel padded by the Scaffold's padding. */
    @Composable override fun Screen() {
        VibeBuildTheme {
            Scaffold(topBar = { TopAppBar(title = { Text("Meal planner") }) }) { p ->
                ProjectLoadProblemView(problem = ProjectLoadProblem.FAILED, onRetry = {}, onBack = {}, modifier = Modifier.padding(p))
            }
        }
    }
}

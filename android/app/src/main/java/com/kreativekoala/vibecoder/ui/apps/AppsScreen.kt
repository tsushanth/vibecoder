package com.kreativekoala.vibecoder.ui.apps

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import com.kreativekoala.vibecoder.MainActivity
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.model.Project
import com.kreativekoala.vibecoder.ui.theme.*
import kotlinx.coroutines.launch

@Composable
private fun ProUpsellBanner(onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(DarkSurfaceVariant)
            .border(1.dp, DarkBorder, RoundedCornerShape(12.dp))
            .padding(16.dp)
    ) {
        Column {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Default.Star, contentDescription = null, tint = VibeYellow, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text(stringResource(R.string.apps_pro_never_wait), color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
            }
            Spacer(Modifier.height(4.dp))
            Text(
                stringResource(R.string.apps_pro_never_wait_body),
                color = TextSecondary,
                fontSize = 13.sp,
                lineHeight = 18.sp
            )
            Spacer(Modifier.height(12.dp))
            Button(
                onClick = onClick,
                colors = ButtonDefaults.buttonColors(containerColor = VibePurple),
                contentPadding = PaddingValues(horizontal = 20.dp, vertical = 8.dp),
                shape = RoundedCornerShape(8.dp)
            ) {
                Text(stringResource(R.string.upgrade_to_pro), color = Color.White, fontWeight = FontWeight.Bold, fontSize = 13.sp)
            }
        }
    }
}

/** Projects listed on My apps. A failed build or one waiting for an answer has no app yet (its question is on the Create screen). */
internal fun appsVisible(projects: List<Project>): List<Project> =
    projects.filter { it.status != "failed" && it.status != "question" }

@Composable
fun AppsScreen(
    modifier: Modifier = Modifier,
    onProjectClick: (String) -> Unit,
    onUpgradeClick: () -> Unit = {},
    onCreateClick: () -> Unit = {},
    viewModel: AppsViewModel = hiltViewModel()
) {
    val uiState by viewModel.uiState.collectAsState()
    val visibleProjects = remember(uiState.projects) { appsOrder(appsVisible(uiState.projects)) }
    val context = LocalContext.current
    val isPremium = remember { MainActivity.isPremiumUser(context) }

    // Refresh projects whenever this screen becomes visible
    LaunchedEffect(Unit) {
        viewModel.loadProjects()
    }

    // Auto-refresh every 15s if any project is still building
    val hasBuilding = uiState.projects.any { it.status == "building" }
    LaunchedEffect(hasBuilding) {
        if (hasBuilding) {
            while (true) {
                kotlinx.coroutines.delay(15_000)
                viewModel.loadProjects()
            }
        }
    }

    // With apps on screen, an error (a failed delete or refresh) is a snackbar; with none, it is the full-screen error below.
    val snackbarHostState = remember { SnackbarHostState() }
    val snackbarScope = rememberCoroutineScope()
    val hasProjects = uiState.projects.isNotEmpty()
    LaunchedEffect(uiState.errorMessage, hasProjects) {
        val message = uiState.errorMessage
        if (message != null && hasProjects) {
            viewModel.clearError()
            snackbarScope.launch { snackbarHostState.showSnackbar(message) }
        }
    }

    Box(modifier = modifier.fillMaxSize()) {
    Column(
        modifier = Modifier
            .fillMaxSize()
    ) {
        // Header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = stringResource(R.string.apps_screen_title),
                style = MaterialTheme.typography.headlineMedium,
                color = TextPrimary,
                fontWeight = FontWeight.Bold
            )

            IconButton(onClick = { viewModel.loadProjects() }) {
                Icon(
                    Icons.Default.Refresh,
                    contentDescription = stringResource(R.string.refresh),
                    tint = TextSecondary
                )
            }
        }

        when {
            uiState.isLoading -> {
                Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center
                ) {
                    CircularProgressIndicator(color = VibePurple)
                }
            }

            uiState.projects.isEmpty() && uiState.errorMessage != null -> {
                // The list could not be read: say so instead of showing "no apps yet"
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(48.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center
                ) {
                    Text(
                        text = uiState.errorMessage ?: stringResource(R.string.app_data_error_network),
                        style = MaterialTheme.typography.bodyLarge,
                        color = TextSecondary,
                        textAlign = TextAlign.Center
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    Button(
                        onClick = { viewModel.loadProjects() },
                        colors = ButtonDefaults.buttonColors(containerColor = VibePurple)
                    ) {
                        Text(stringResource(R.string.retry), color = Color.White)
                    }
                }
            }

            visibleProjects.isEmpty() -> {
                // Empty state
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(48.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center
                ) {
                    Icon(
                        Icons.Default.FolderOpen,
                        contentDescription = null,
                        modifier = Modifier.size(64.dp),
                        tint = TextTertiary
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    Text(
                        text = stringResource(R.string.apps_empty_title),
                        style = MaterialTheme.typography.titleLarge,
                        color = TextSecondary,
                        fontWeight = FontWeight.SemiBold
                    )
                    Text(
                        text = stringResource(R.string.apps_empty_subtitle),
                        style = MaterialTheme.typography.bodyMedium,
                        color = TextTertiary,
                        textAlign = TextAlign.Center
                    )
                    Spacer(modifier = Modifier.height(24.dp))
                    Button(
                        onClick = onCreateClick,
                        colors = ButtonDefaults.buttonColors(containerColor = VibePurple),
                        shape = RoundedCornerShape(8.dp)
                    ) {
                        Text(stringResource(R.string.tab_create), color = Color.White, fontWeight = FontWeight.Bold)
                    }
                }
            }

            else -> {
                LazyColumn(
                    contentPadding = PaddingValues(horizontal = 20.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    items(
                        items = visibleProjects,
                        key = { it.id }
                    ) { project ->
                        ProjectCardItem(
                            project = project,
                            onClick = { onProjectClick(project.id) },
                            onDelete = { viewModel.deleteProject(project.id) },
                            onRetry = null,
                            visits = uiState.visits[project.id],
                            onChangeChoice = { option -> viewModel.changeAutoChoice(project.id, option) }
                        )
                    }

                    item {
                        Spacer(modifier = Modifier.height(16.dp))
                    }
                }
            }
        }
    }
    SnackbarHost(snackbarHostState, modifier = Modifier.align(Alignment.BottomCenter))
    }
}

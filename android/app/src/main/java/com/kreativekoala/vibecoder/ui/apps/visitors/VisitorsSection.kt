package com.kreativekoala.vibecoder.ui.apps.visitors

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.ui.theme.*

/**
 * "Visitors" card on a project, for its creator: visitors, page views, returning visitors and sign-ups of the published app over the last
 * 7 or 30 days, its most counted events, and the exported Android app's installs, opens and downloads. Counts and event names only. Hidden when the server says the project is not this creator's.
 */
@Composable
fun VisitorsSection(projectId: String, modifier: Modifier = Modifier, viewModel: VisitorsViewModel = hiltViewModel()) {
    var days by rememberSaveable(projectId) { mutableIntStateOf(7) }
    val s by viewModel.state.collectAsState()
    LaunchedEffect(projectId, days) { viewModel.load(projectId, days) }
    if (s == VisitorsState.Hidden) return

    Card(
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, DarkBorder),
        colors = CardDefaults.cardColors(containerColor = DarkSurfaceVariant),
        modifier = modifier.fillMaxWidth()
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(stringResource(R.string.app_visitors_title), style = MaterialTheme.typography.titleSmall, color = TextPrimary, fontWeight = FontWeight.SemiBold)
            Text(stringResource(R.string.app_visitors_hint), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(7, 30).forEach { d ->
                    val label = stringResource(R.string.app_visitors_range, d)
                    if (d == days) Button(onClick = {}, colors = ButtonDefaults.buttonColors(containerColor = VibePurple), shape = RoundedCornerShape(10.dp)) { Text(label) }
                    else OutlinedButton(onClick = { days = d }, shape = RoundedCornerShape(10.dp)) { Text(label) }
                }
            }
            when (val st = s) {
                VisitorsState.Loading -> Text(stringResource(R.string.app_data_loading), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
                VisitorsState.Error -> {
                    Text(stringResource(R.string.app_visitors_error), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    OutlinedButton(onClick = { viewModel.load(projectId, days) }, shape = RoundedCornerShape(10.dp)) { Text(stringResource(R.string.app_data_retry)) }
                }
                is VisitorsState.Ready -> Ready(st)
                VisitorsState.Hidden -> Unit
            }
        }
    }
}

@Composable
private fun Ready(st: VisitorsState.Ready) {
    val t = st.data.totals ?: return
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
        Metric(stringResource(R.string.app_visitors_visitors), t.visitors ?: 0, Modifier.weight(1f))
        Metric(stringResource(R.string.app_visitors_pageviews), t.pageviews ?: 0, Modifier.weight(1f))
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
        Metric(stringResource(R.string.app_visitors_returning), t.returning ?: 0, Modifier.weight(1f))
        Metric(stringResource(R.string.app_visitors_signups), t.signups ?: 0, Modifier.weight(1f))
    }
    if ((t.pageviews ?: 0) == 0) {
        Text(stringResource(R.string.app_visitors_empty), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
    }
    st.data.apkTotals?.let { apk ->
        Text(stringResource(R.string.app_visitors_apk_title), style = MaterialTheme.typography.labelMedium, color = TextTertiary)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
            Metric(stringResource(R.string.app_visitors_apk_installs), apk.installs ?: 0, Modifier.weight(1f))
            Metric(stringResource(R.string.app_visitors_apk_active), apk.active ?: 0, Modifier.weight(1f))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
            Metric(stringResource(R.string.app_visitors_apk_opens), apk.opens ?: 0, Modifier.weight(1f))
            Metric(stringResource(R.string.app_visitors_apk_downloads), apk.downloads ?: 0, Modifier.weight(1f))
        }
        Text(stringResource(R.string.app_visitors_apk_hint), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
    }
    val events = st.data.topEvents()
    if (events.isNotEmpty()) {
        Text(stringResource(R.string.app_visitors_events), style = MaterialTheme.typography.labelMedium, color = TextTertiary)
        events.forEach { e ->
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(e.name.orEmpty(), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = TextSecondary, fontFamily = FontFamily.Monospace)
                Text((e.count ?: 0).toString(), style = MaterialTheme.typography.bodySmall, color = TextPrimary)
            }
        }
    }
}

@Composable
private fun Metric(label: String, value: Int, modifier: Modifier) {
    Column(modifier) {
        Text(label, style = MaterialTheme.typography.labelSmall, color = TextTertiary)
        Text(value.toString(), style = MaterialTheme.typography.titleLarge, color = TextPrimary, fontWeight = FontWeight.SemiBold)
    }
}

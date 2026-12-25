package com.familyguard.presentation.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.familyguard.presentation.state.MainUiState

@Composable
fun DeviceStatusScreen(
    state: MainUiState,
    onSyncNow: () -> Unit,
    onManagePermissions: () -> Unit,
    onUnpair: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text(
            text = "FamilyGuard Active",
            style = MaterialTheme.typography.headlineMedium,
            fontWeight = FontWeight.Bold,
        )
        Text(
            text = "Device: ${state.credentials?.deviceName ?: "Unpaired"} • Server: ${state.credentials?.serverBaseUrl ?: "-"}",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        Card(
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("Status Summary", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                StatusRow("Usage Access", if (state.usageStatsGranted) "Granted" else "Not Granted")
                StatusRow(
                    "Content Safety (IG/FB/YT)",
                    when {
                        state.accessibilityConnected -> "Active (Connected)"
                        state.accessibilityEnabled -> "Enabled (Re-toggle in Settings)"
                        else -> "Off"
                    },
                )
                if (state.contentDiagnostics.isNotBlank()) {
                    StatusRow("Content Scanner", state.contentDiagnostics)
                }
                StatusRow(
                    "Authorized Capture Session",
                    if (state.screenCaptureActive) "Active (On-Demand)" else "Off (Text-Only)",
                )
                StatusRow("Notifications", if (state.notificationsGranted) "Granted" else "Off")
                StatusRow("Tracked Installed Apps", "${state.trackedAppsCount} app(s)")
                StatusRow(
                    "Offline Queue Pending",
                    if (state.pendingScreenshotsCount > 0) {
                        "${state.pendingEventsCount} event(s), ${state.pendingScreenshotsCount} shot(s)"
                    } else {
                        "${state.pendingEventsCount} event(s)"
                    },
                )
                StatusRow("Last Successful Sync", state.lastSyncAtIso ?: "Not yet synced")
            }
        }

        Card(
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Today's Screen Time", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                val summary = state.todaySummary
                if (summary == null || !summary.permissionGranted) {
                    Text(
                        "Grant Usage Access to display local app usage statistics.",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    val totalMin = summary.totalDurationMs / 60_000L
                    Text("${totalMin} min tracked today across ${summary.apps.size} apps", fontWeight = FontWeight.Medium)
                    summary.apps.take(5).forEach { app ->
                        StatusRow(app.appName, "${app.totalDurationMs / 60_000L} min")
                    }
                }
            }
        }

        if (state.statusMessage != null) {
            Text(state.statusMessage, color = MaterialTheme.colorScheme.secondary, style = MaterialTheme.typography.bodyMedium)
        }
        if (state.errorMessage != null) {
            Text(state.errorMessage, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
        }

        Button(
            onClick = onSyncNow,
            enabled = !state.isSyncing,
            modifier = Modifier.fillMaxWidth().height(50.dp),
        ) {
            Text(if (state.isSyncing) "Syncing..." else "Sync Now")
        }

        OutlinedButton(
            onClick = onManagePermissions,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text("Manage Permissions")
        }

        Spacer(Modifier.weight(1f))
        TextButton(onClick = onUnpair, modifier = Modifier.fillMaxWidth()) {
            Text("Unpair This Device", color = MaterialTheme.colorScheme.error)
        }
    }
}

@Composable
private fun StatusRow(label: String, value: String) {
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
    }
}

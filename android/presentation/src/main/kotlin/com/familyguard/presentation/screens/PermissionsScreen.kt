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
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

@Composable
fun PermissionsScreen(
    usageStatsGranted: Boolean,
    accessibilityEnabled: Boolean,
    screenCaptureActive: Boolean,
    notificationsGranted: Boolean,
    batteryOptimizationIgnored: Boolean = false,
    onOpenUsageAccessSettings: () -> Unit,
    onOpenAccessibilitySettings: () -> Unit,
    onStartScreenCapture: () -> Unit,
    onStopScreenCapture: () -> Unit,
    onRequestNotifications: () -> Unit,
    onOpenBatterySettings: () -> Unit = {},
    onContinue: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Spacer(Modifier.height(12.dp))
        Text(
            text = "Permissions",
            style = MaterialTheme.typography.headlineMedium,
            fontWeight = FontWeight.Bold,
        )
        Text(
            text = "Android requires explicit user approval in Settings for usage tracking and content safety. We never bypass permission dialogs.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        PermissionCard(
            title = "Usage Access (Screen Time)",
            description = "Allows periodic reading of daily screen time per app via UsageStatsManager.",
            granted = usageStatsGranted,
            buttonLabel = "Open Usage Access",
            onClick = onOpenUsageAccessSettings,
        )

        PermissionCard(
            title = "Content Safety Service (Instagram, Facebook, YouTube)",
            description = "Enables on-device screening of available visible text in Instagram, Facebook, and YouTube only. Password fields and private DM threads are skipped. On Android 13+ sideloaded APKs, open App Info → ⋮ → Allow restricted settings first if grayed out.",
            granted = accessibilityEnabled,
            buttonLabel = "Open Accessibility Settings",
            onClick = onOpenAccessibilitySettings,
        )

        PermissionCard(
            title = "Authorized Safety Screenshot (Optional)",
            description = "When explicitly started, captures a single compressed screenshot ONLY when suspicious content is flagged (never continuous recording). Shows a visible notification with a Stop button. If off or denied, moderation continues with text only.",
            granted = screenCaptureActive,
            buttonLabel = "Start Authorized Capture Session",
            activeActionLabel = "Stop Capture Session",
            onClick = onStartScreenCapture,
            onActiveClick = onStopScreenCapture,
        )

        PermissionCard(
            title = "Background Reliability (Battery Optimization)",
            description = "Prevents aggressive battery managers (such as Honor / Huawei / Samsung) from killing Safety Capture or Content Safety in the background. Set FamilyGuard Child to Unrestricted / Manage manually (Allow auto-launch & run in background).",
            granted = batteryOptimizationIgnored,
            buttonLabel = "Open Battery Optimization Settings",
            onClick = onOpenBatterySettings,
        )

        PermissionCard(
            title = "Notifications (Android 13+ Optional)",
            description = "Used to show clear status updates when monitoring configuration changes.",
            granted = notificationsGranted,
            buttonLabel = "Grant Notifications",
            onClick = onRequestNotifications,
        )

        Spacer(Modifier.weight(1f))
        Button(
            onClick = onContinue,
            modifier = Modifier
                .fillMaxWidth()
                .height(52.dp),
        ) {
            Text(if (usageStatsGranted) "Continue to Status" else "Continue Without Usage Access")
        }
    }
}

@Composable
private fun PermissionCard(
    title: String,
    description: String,
    granted: Boolean,
    buttonLabel: String,
    activeActionLabel: String? = null,
    onClick: () -> Unit,
    onActiveClick: (() -> Unit)? = null,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                Text(
                    text = if (granted) "ACTIVE" else "OFF",
                    color = if (granted) MaterialTheme.colorScheme.secondary else MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Bold,
                )
            }
            Text(description, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (!granted) {
                OutlinedButton(onClick = onClick) {
                    Text(buttonLabel)
                }
            } else if (activeActionLabel != null && onActiveClick != null) {
                OutlinedButton(onClick = onActiveClick) {
                    Text(activeActionLabel)
                }
            }
        }
    }
}

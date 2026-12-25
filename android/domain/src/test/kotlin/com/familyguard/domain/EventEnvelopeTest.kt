package com.familyguard.domain

import com.familyguard.domain.model.EventEnvelope
import com.familyguard.domain.model.EventMetadata
import com.familyguard.domain.model.EventType
import com.familyguard.domain.model.RiskAssessment
import com.familyguard.domain.model.RiskLevel
import com.familyguard.domain.model.SourceApp
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Test

class EventEnvelopeTest {
    private val json = Json { encodeDefaults = true; ignoreUnknownKeys = true }

    @Test
    fun `serializes and deserializes unified event envelope v1_0_0`() {
        val original = EventEnvelope(
            eventId = "550e8400-e29b-41d4-a716-446655440000",
            deviceId = "7c9e6679-7425-40de-944b-e07fc1f90ae7",
            childProfileId = "f47ac10b-58cc-4372-a567-0e02b2c3d479",
            eventType = EventType.APP_USAGE,
            timestamp = "2026-12-23T18:00:00Z",
            sourceApp = SourceApp("com.google.android.youtube", "YouTube"),
            payload = buildJsonObject {
                put("usage_date", "2026-12-23")
                put("total_duration_ms", 3_600_000L)
            },
            risk = RiskAssessment(score = 0, level = RiskLevel.LOW),
            metadata = EventMetadata(appVersion = "1.0.0", androidVersion = 15, timezone = "UTC"),
        )

        val encoded = json.encodeToString(EventEnvelope.serializer(), original)
        val decoded = json.decodeFromString(EventEnvelope.serializer(), encoded)

        assertEquals(original, decoded)
        assertEquals("1.0.0", decoded.schemaVersion)
    }
}

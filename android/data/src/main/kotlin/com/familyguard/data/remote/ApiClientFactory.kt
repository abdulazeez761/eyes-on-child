package com.familyguard.data.remote

import com.familyguard.domain.repository.ITokenStore
import com.jakewharton.retrofit2.converter.kotlinx.serialization.asConverterFactory
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.Json
import okhttp3.Authenticator
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.Route
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Retrofit
import java.util.concurrent.TimeUnit

class AuthInterceptor(
    private val tokenStore: ITokenStore,
) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val original = chain.request()
        // Never attach Bearer header to public pairing/refresh endpoints
        val path = original.url.encodedPath
        if (path.endsWith("/devices/pair") || path.endsWith("/auth/device/refresh")) {
            return chain.proceed(original)
        }
        val token = tokenStore.getCredentials()?.accessToken
        val req = if (!token.isNullOrBlank()) {
            original.newBuilder()
                .header("Authorization", "Bearer $token")
                .build()
        } else {
            original
        }
        return chain.proceed(req)
    }
}

/**
 * Automatically rotates the device refresh token once on HTTP 401.
 */
class TokenAuthenticator(
    private val tokenStore: ITokenStore,
    private val refreshApiProvider: () -> MonitoringApiService,
) : Authenticator {
    override fun authenticate(route: Route?, response: Response): Request? {
        if (responseCount(response) >= 2) return null
        val path = response.request.url.encodedPath
        if (path.endsWith("/devices/pair") || path.endsWith("/auth/device/refresh")) {
            return null
        }

        synchronized(this) {
            val credentials = tokenStore.getCredentials() ?: return null
            val requestAuth = response.request.header("Authorization")
            val currentAuth = "Bearer ${credentials.accessToken}"
            // If another thread already refreshed the token, retry directly with the new one
            if (requestAuth != null && requestAuth != currentAuth) {
                return response.request.newBuilder()
                    .header("Authorization", currentAuth)
                    .build()
            }

            val refreshResp = runCatching {
                refreshApiProvider()
                    .refreshDeviceTokenCall(RefreshTokenRequestDto(credentials.refreshToken))
                    .execute()
            }.getOrNull() ?: return null

            if (!refreshResp.isSuccessful) return null
            val newPair = refreshResp.body() ?: return null
            tokenStore.updateTokens(newPair.accessToken, newPair.refreshToken)

            return response.request.newBuilder()
                .header("Authorization", "Bearer ${newPair.accessToken}")
                .build()
        }
    }

    private fun responseCount(response: Response): Int {
        var count = 1
        var prior = response.priorResponse
        while (prior != null) {
            count++
            prior = prior.priorResponse
        }
        return count
    }
}

object ApiClientFactory {
    @OptIn(ExperimentalSerializationApi::class)
    val json: Json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = false
    }

    fun normalizeBaseUrl(raw: String): String {
        val trimmed = raw.trim()
        return if (trimmed.endsWith("/")) trimmed else "$trimmed/"
    }

    fun create(
        baseUrl: String,
        tokenStore: ITokenStore,
        enableDebugLogging: Boolean = false,
    ): MonitoringApiService {
        val normalized = normalizeBaseUrl(baseUrl)
        val contentType = "application/json".toMediaType()

        val logging = HttpLoggingInterceptor().apply {
            level = if (enableDebugLogging) {
                HttpLoggingInterceptor.Level.BASIC
            } else {
                HttpLoggingInterceptor.Level.NONE
            }
            redactHeader("Authorization")
        }

        // Dedicated unauthenticated client solely for refresh-token calls
        val refreshOkHttp = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .addInterceptor(logging)
            .build()
        val refreshApi = Retrofit.Builder()
            .baseUrl(normalized)
            .client(refreshOkHttp)
            .addConverterFactory(json.asConverterFactory(contentType))
            .build()
            .create(MonitoringApiService::class.java)

        val okHttp = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .addInterceptor(AuthInterceptor(tokenStore))
            .addInterceptor(logging)
            .authenticator(TokenAuthenticator(tokenStore) { refreshApi })
            .build()

        return Retrofit.Builder()
            .baseUrl(normalized)
            .client(okHttp)
            .addConverterFactory(json.asConverterFactory(contentType))
            .build()
            .create(MonitoringApiService::class.java)
    }
}

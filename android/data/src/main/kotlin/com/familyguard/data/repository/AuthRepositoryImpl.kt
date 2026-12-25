package com.familyguard.data.repository

import com.familyguard.data.remote.ApiClientFactory
import com.familyguard.data.remote.MonitoringApiService
import com.familyguard.data.remote.PairDeviceRequestDto
import com.familyguard.domain.model.PairedDeviceCredentials
import com.familyguard.domain.model.PairingInput
import com.familyguard.domain.repository.IAuthRepository
import com.familyguard.domain.repository.ITokenStore

class AuthRepositoryImpl(
    private val tokenStore: ITokenStore,
    private val apiProvider: (String) -> MonitoringApiService,
) : IAuthRepository {
    override suspend fun pairDevice(input: PairingInput): Result<PairedDeviceCredentials> {
        val baseUrl = ApiClientFactory.normalizeBaseUrl(input.serverBaseUrl)
        return try {
            val api = apiProvider(baseUrl)
            val response = api.pairDevice(
                PairDeviceRequestDto(
                    pairingCode = input.pairingCode.trim().uppercase(),
                    deviceName = input.deviceName.trim(),
                    manufacturer = input.manufacturer,
                    model = input.model,
                    androidVersion = input.androidVersion,
                    appVersion = input.appVersion,
                ),
            )
            if (!response.isSuccessful || response.body() == null) {
                val errBody = response.errorBody()?.string().orEmpty()
                return Result.failure(
                    IllegalStateException("Pairing failed (HTTP ${response.code()}): $errBody"),
                )
            }
            val body = response.body()!!
            val credentials = PairedDeviceCredentials(
                serverBaseUrl = baseUrl,
                deviceId = body.device.id,
                childProfileId = body.device.childProfileId,
                deviceName = body.device.deviceName,
                accessToken = body.accessToken,
                refreshToken = body.refreshToken,
            )
            tokenStore.saveCredentials(credentials)
            Result.success(credentials)
        } catch (ex: Exception) {
            Result.failure(ex)
        }
    }
}

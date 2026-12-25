package com.familyguard.data.remote

import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.POST

interface MonitoringApiService {
    @POST("api/v1/devices/pair")
    suspend fun pairDevice(@Body body: PairDeviceRequestDto): Response<PairDeviceResponseDto>

    @POST("api/v1/auth/device/refresh")
    fun refreshDeviceTokenCall(@Body body: RefreshTokenRequestDto): retrofit2.Call<RefreshTokenResponseDto>

    @POST("api/v1/events/batch")
    suspend fun uploadEventBatch(@Body body: BatchEventsRequestDto): Response<BatchEventsResponseDto>

    @POST("api/v1/devices/heartbeat")
    suspend fun sendHeartbeat(@Body body: HeartbeatRequestDto): Response<HeartbeatResponseDto>

    @POST("api/v1/media/screenshots")
    suspend fun uploadScreenshot(@Body body: ScreenshotUploadRequestDto): Response<ScreenshotUploadResponseDto>
}

# FamilyGuard Release ProGuard / R8 Rules
# Keep Kotlinx Serialization models & Retrofit API interfaces
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt

-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.familyguard.domain.model.**$$serializer { *; }
-keepclassmembers class com.familyguard.domain.model.** {
    *** Companion;
}
-keep,includedescriptorclasses class com.familyguard.data.remote.**$$serializer { *; }
-keepclassmembers class com.familyguard.data.remote.** {
    *** Companion;
}

# Retrofit / OkHttp
-keepattributes Signature, Exceptions
-keep class com.familyguard.data.remote.MonitoringApiService { *; }
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn retrofit2.**

# Room
-keep class * extends androidx.room.RoomDatabase
-keep @androidx.room.Entity class *
-keep @androidx.room.Dao class * { *; }

# ML Kit on-device OCR & LiteRT visual safety
-dontwarn com.google.mlkit.**
-dontwarn org.tensorflow.lite.**
-keep class org.tensorflow.lite.** { *; }

# The companion keeps OkHttp + its Kotlin coroutines stack intact (no
# reflection-based shrinking rules are required by the app code itself).
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn org.slf4j.**

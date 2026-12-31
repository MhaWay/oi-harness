# OI v0.1.0 Android Companion

The Android companion app for the OI Gateway (ANDROID-001, release
governance directive section 3). Kotlin + Jetpack Compose (Material 3),
Gradle 8.7 / AGP 8.5.2 / Kotlin 2.0.20, compileSdk 34, minSdk 26,
targetSdk 34.

The absence of the Android SDK on the authoring host does NOT prevent
building the source and its debug artifacts: what is blocked on that
host is only the physical release gate (see below), not development.

## Project layout

    android/companion/
      settings.gradle.kts            Gradle settings (single :app module)
      build.gradle.kts                root build script (plugin versions)
      gradle.properties               JVM args, AndroidX flags
      gradle/wrapper/                 Gradle 8.7 wrapper (gradlew included)
      app/
        build.gradle.kts               app module (no release signing here)
        proguard-rules.pro
        src/main/
          AndroidManifest.xml          minimal permission set
          java/dev/mhaway/oi/companion/
            MainActivity.kt            single activity, Compose entry
            CompanionApp.kt             object graph (fail-closed store)
            gateway/
              GatewayClient.kt         WS /node device connection + pairing
              GatewayModels.kt         wire models + JSON parsing
              CompanionSession.kt      session states + revocation epoch
              SecureStore.kt           encrypted credential storage
            device/
              NativeCapabilities.kt    the offered tool surface
              NotificationHelper.kt    notification channel + delivery log
              CameraCapture.kt         one-shot CameraX capture
              DeviceActions.kt         battery/status + picked-document reads
              PermissionManager.kt     runtime permission catalogue
              CompanionService.kt      connection-keeping foreground service
            ui/
              AppRoot.kt               tab shell + connection state bar
              PairingScreen.kt         pairing redemption surface
              ConversationScreen.kt    chat + continuity
              DevicesScreen.kt         device status + disconnection
              PermissionsScreen.kt     Android + Gateway authorities
              NotificationsScreen.kt   notification state + delivery log
              FilesScreen.kt            user-picked document surface
          res/                         strings, theme, icon

## Protocol wiring (the existing Gateway surfaces ONLY)

The companion speaks the EXISTING Gateway device protocol; no new
protocol is invented (protocol inventory confirmed against the RC
checkout of the Gateway, ANDROID-BC01):

| Step | Surface | Where |
|---|---|---|
| 1. Desktop owner generates a pairing invitation | pairing.create / pairing.code / pairing.qr (desktop side) | host |
| 2. Companion redeems it | POST /pair (pair.redeem) -> { deviceId, secret } | GatewayClient.redeemPairingCode |
| 3. Authenticated device connection | WS /node with the device secret in the Authorization bearer header | GatewayClient.openSocket |
| 4. Capability declaration | hello frame { type, protocol: 1, name, kind: "mobile", platform, capabilities, tools, deviceId } | GatewayClient.sendHello |
| 5. Gateway recognition | welcome frame { ok, nodeId, protocol }; the node identity must equal the pairing device id (fail-closed on mismatch) | GatewayClient.handleWelcome |
| 6. Authorized native operation request | tool.invoke { tool, args } dispatched by the Gateway over the same connection | GatewayClient.handleRpcReq -> NativeCapabilities.invoke |
| 7. Execution or explicit refusal | rpc:res { result } or rpc:res { error } (refusal reasons are explicit) | NativeCapabilities + dispatchDeviceMethod |
| 8. Result return | the rpc:res frame travels back through the existing execution path (the Gateway settles the call) | GatewayClient |
| 9. Revocation | pairing.revoke (desktop side) -> the Gateway closes the connection (close 1008, "device revoked") + refuses further invocations at use time; the session becomes terminal REVOKED and the revocation epoch fences every call | GatewayClient.onClosing/onClosed + CompanionSession.markRevoked |

Surfaces the companion NEVER uses:

- POST /bootstrap/local — the desktop-only, loopback-restricted
  administrative bootstrap. The companion must never depend on it and
  never transmits the administrative bootstrap credential. There is no
  code path to it anywhere in this app.
- WS /api — the desktop WebUI client surface. The companion connects
  exclusively to /node (the device surface).

## First working vertical slice

The first authorized native operation is **notify** (gateway.ts routes
the notification capability through tool.invoke { tool: "notify", args:
{ title, body } }): an authorized, reversible action (the user can
dismiss the notification; nothing persists beyond it). It is wired end
to end: the Gateway dispatches it over the device connection; the
companion checks POST_NOTIFICATIONS (fail-closed refusal when denied),
posts the system notification and returns { ok, delivered }. The camera
and file.read capabilities exist behind the same double gate
(Android permission + Gateway authorization) but the notify slice is
the release-critical one.

## Build path (debug APK, on a host with the Android SDK)

This source was authored on a host WITHOUT the Android SDK, so no APK
was produced there (honest disclosure: the debug artifact was NOT
built here). On any host with the SDK:

1. Requirements: JDK 17+, Android SDK with platform 34 and build-tools;
   set ANDROID_HOME (or create local.properties with sdk.dir=...).
2. From this directory run:

       ./gradlew assembleDebug

3. The debug artifact lands at
   app/build/outputs/apk/debug/app-debug.apk (applicationId
   dev.mhaway.oi.companion.debug).

The Gradle wrapper (8.7) and the gradlew scripts are committed, so no
Gradle installation is needed — only the Android SDK.

## Release signing and the physical-device gate

A debug artifact is NOT a release. The release path requires, in order:

1. **Signing**: create a release keystore OUTSIDE this repository (never
   commit it). Wire it in a LOCAL, uncommitted Gradle property file
   (for example a signing block reading from gradle-local.properties:
   storeFile, storePassword, keyAlias, keyPassword) and run
   ./gradlew assembleRelease. The committed app/build.gradle.kts
   intentionally contains NO signing configuration.
2. **Physical-device gate** (the part the SDK-less host cannot perform):
   - install the signed APK on a real Android device (8.0+ / API 26+);
   - pair against a real OI Gateway through POST /pair;
   - verify the encrypted transport (see below) for pairing AND every
     operation;
   - verify server identity for the connection (wss certificate
     validation or the encrypted-overlay identity);
   - verify credential protection: the secret is stored encrypted at
     rest, is shown only as a fingerprint, and a full app restart
     restores the session without re-entering it;
   - run the vertical slice: pairing -> hello/welcome -> notify tool
     invocation -> visible notification -> revocation on the desktop ->
     the companion stops answering and requires re-pairing;
   - record the device model, Android version and the gateway commit in
     the release evidence.
3. Until the physical-device gate is passed, the release remains
   BLOCKED regardless of how complete the source is.

## Encrypted transport (release requirement)

The Gateway serves plain ws:// on the local network. For release
operation the companion requires an encrypted transport:

- wss:// through TLS termination in front of the Gateway, or
- an encrypted overlay (for example Tailscale) carrying ws:// inside
  the encrypted tunnel.

The client accepts ws://, wss://, http:// and https:// base addresses
(normalized pairwise). For wss/https the standard platform certificate
validation applies (server identity verification). usesCleartextTraffic
is enabled in the manifest ONLY because local-network development needs
plain ws; the README and the manifest comment disclose this, and the
release checklist above makes encrypted transport a gate condition.
The companion NEVER exposes the Gateway to the public internet: it
only dials the address the user typed at pairing time.

## Security boundaries and where each is enforced

- **No unrestricted remote shell**: exec / fs.read / fs.write methods
  are refused explicitly at the protocol boundary
  (GatewayClient.dispatchDeviceMethod); the companion offers no shell.
- **No silent permission acquisition**: every Android permission
  request originates from an explicit user tap (PermissionsScreen); a
  denied permission makes the related tool refuse (fail closed).
- **No indiscriminate filesystem access**: file.read works only on
  URIs the user explicitly picked through the system picker
  (FilesScreen + DeviceActions), bounded to 1 MiB; no enumeration.
- **No permanent unrestricted device control**: the connection lives
  only in the foreground service the user can stop; disconnection and
  local credential erasure are explicit user actions (DevicesScreen).
- **No accessibility-service dependency**: none is declared or used.
- **No automatic public exposure**: the app dials only the user-typed
  address; nothing listens, nothing forwards.
- **No administrative bootstrap credential transmission**: the
  bootstrap surface is never contacted (see the protocol table).
- **No capability invocation after effective revocation**: close 1008
  ("device revoked") + the revocation epoch fence (checked before and
  after every call) + the terminal REVOKED state in the UI.
- **Both Android permissions AND Gateway authority**: the Gateway
  authorizes each tool against the live grant/pairing state before
  dispatch; the companion independently enforces its permission gates.

## Known gaps (honest disclosure)

- The debug APK was NOT built on the authoring host (no SDK there);
  the build path above is the documented route.
- The camera capability is a single-frame capture (no recording, no
  background use); CameraX binds only while the companion service runs.
- The notification delivery log is session-scoped (bounded, 50
  entries); durable notification history is not implemented.
- Revocation detection relies on the Gateway close code and the
  use-time refusal; a silent network partition before revocation is
  handled by the reconnect backoff, not by a local authority decision.

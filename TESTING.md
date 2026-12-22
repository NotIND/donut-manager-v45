# Donut Manager 4.5 verification

The release was built from the previous 4.4 package and tested using Node 24.24.0.

- The native Node run passed 188 of 196 tests. This build environment rejected Unix socket creation with EPERM in eight worker and broker tests. All 196 passed with the test-only loopback TCP fixture. Production and the VPS upgrade preflight continue to use Unix sockets.
- Nine Python maintenance tests passed with disposable account data, real GPG encryption and decryption, simulated service operations, upgrade rollback, wrong-passphrase rejection and a restored private backup. The 4.4 timer import test preserves existing retry state and cannot revive an absent profile.
- Each edition simulated 125 successive maintenance rejections over more than one hour, followed by a teleport. Tests cover an uninterrupted AFK connection, a delayed end notice, a silent server, server message formatting, player messages, stale callbacks, stopping, independent accounts and the manual menu flow.
- Timer tests cover an hour online, a disconnect, offline time, reconnect, resuming, cancelling, worker shutdown and a save checkpoint. The dashboard test runs the real JavaScript with an in-memory DOM and confirms the displayed hour survives a reconnect.
- Local release checks cover JavaScript, Python and Bash syntax, the clean Git staging list, archive integrity and an authenticated HTTPS dashboard with a disposable certificate.

## Test the installed copy on Ubuntu

```bash
cd ~/donut-manager
export PATH="$PWD/.runtime/node/bin:$PATH"
node --test
node --test tests/maintenance.test.js
python3 -B tests/vps-maintenance.py
node scripts/check-java-menu.js
node scripts/check-bedrock.js
```

A development host without Unix socket support can run the alternate transport suite with `node --require ./scripts/loopback-fixture.cjs --test`.

## Live checks

Use an authorized test server with a direct saved home. Let the bot reconnect and let the server reject a home request with a maintenance message. Check that the bot stays connected and the card counts down to another request. Allow the teleport, confirm the actual destination and check that retries cease. Stop a second bot during its countdown and verify that it stays stopped. Compare the online timer before and after a disconnect.

The local tests did not use real Microsoft accounts, a live DonutSMP maintenance event, Minecraft codecs, a VPN provider, a physical browser, GitHub publishing or a running VPS. The installed codec checks and native socket tests run before the upgrade copies new files.

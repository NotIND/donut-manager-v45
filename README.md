# Donut Manager 4.5

Use [INSTALL_4.5.txt](INSTALL_4.5.txt) for Termux, private GitHub publishing, Ubuntu upgrades, encrypted backups, migration and automatic startup. For an upgrade from 4.4, leave the old workers running until the upgrade tool captures their online counters.

## Three layers of maintenance recovery

In **Account profiles → Auto recovery & reconnect**, save a command that takes the bot directly to its destination. For example, use `/home farm` if the home is named farm. A command that opens a GUI still requires manual selection. Clearing the saved command disables home recovery.

1. **Detect the outage.** Listen for maintenance in server notices, command responses and disconnect messages on Java and Bedrock. A bot that remains settled at its AFK spot stays connected. A maintenance notice alone does not start a new trip for a settled bot.
2. **Retry the saved destination.** After joining, the normal home delay remains 23–30 seconds. If the server reports maintenance, the bot stays connected and tries the saved destination every 30 seconds while those replies continue. An explicit end notice can bring the next attempt forward to five seconds. Each account has its own timer.
3. **Check the result.** A server success message or movement of at least eight blocks after the command ends the retry sequence. Movement suggests the bot teleported, but cannot prove it reached the intended farm. Positions stay in memory. If replies stop, the bot makes up to three extra attempts after 30, 60 and 120 seconds. It then flags the missing confirmation and waits for another server notice. The dashboard shows the recovery state, next check and retry count.

Automatic repeats are limited to saved `/home`, `/homes` or `/warp` commands with at most one simple destination argument. Other saved commands retain the one-shot behavior. Manual commands and GUI clicks are never replayed. A manual destination overrides pending home recovery. Editing or clearing a destination cancels the old retry. Stop and Stop All cancel reconnection and recovery.

## Online timer

**Online this run** adds time from each successful spawn, pauses during disconnects and resumes on reconnect. A new manual Start resets the run. **Total online** is separate. Active VPS workers save both timers on disconnect, orderly shutdown and approximately every 30 seconds. A crash can lose the last partial interval. A live 4.4 upgrade seeds the run timer from the old worker's available Total online value, which can include earlier manual runs. Earlier time that 4.4 already lost cannot be reconstructed.

## Operating notes

Connection attempts use the original 5, 10, 15, 20, 25 and then 30 second delays until stopped. A successful spawn resets the connection delay. VPN workers wait for the selected route. A changed destination, unavailable authentication, missing VPN, unsupported server messages or incompatible protocol may need attention. Bedrock Hold sneak still requires experimental stationary input on 1.26.60. Use automated clients only where permitted.

The upgrade supports standard 4.2, 4.3 and 4.4 VPS installations with matching dependencies. It retains account data and takes a private local snapshot. Store snapshots and encrypted exports outside GitHub. No personal credentials are included. See [TESTING.md](TESTING.md) for verification and limitations.

'use strict';

// Watch incoming traffic only. Never send chat, commands or menu clicks as probes.
const IDLE_MS = 90000;
function broken(s) {
  const c = s.client;
  if (!c) return true;
  if (s.edition === 'bedrock') {
    return c._closed || c.connection?.connected === false || c.status === 0;
  }
  const w = c._client;
  return w?.ended === true || w?.socket?.destroyed || w?.socket?.writable === false ||
    w?.serializer?.writable === false;
}

function inspect(manager, s) {
  if (manager.sessions.get(s.id) !== s || s.stopping || s.status === 'RECONNECT_WAIT') return;
  const now = manager.now();
  if (!s.spawned) {
    const j = manager.jobs.get(s.id);
    if (j?.busy && j.source === 'bot' && j.expiresAt > Date.now()) return;
    if (now - s.connectAt >= IDLE_MS) manager.drop(s, 'Login or spawn timed out.');
    return;
  }
  if (manager.ledger && now - s.lastSavedAt >= 30000) manager.checkpoint(s);
  if (broken(s) || now - s.lastPacketAt >= IDLE_MS) {
    manager.drop(s, 'Connection stopped receiving game packets.');
    return;
  }
  if (s.edition === 'bedrock' && s.watchedPacket) {
    if (!s.client.sendQ?.includes(s.watchedPacket)) s.watchedPacket = null;
    else if (now - s.queuedAt >= 5000) {
      manager.drop(s, 'Bedrock outgoing packet queue stalled.');
      return;
    }
  }
  const wire = s.client._client;
  if (s.edition === 'java' && wire?.state && wire.state !== 'play') {
    s.nonPlayAt ??= now;
    if (now - s.nonPlayAt >= 45000) manager.drop(s, 'Java client stuck outside play state.');
  } else s.nonPlayAt = null;
}

function watch(manager, s, current) {
  s.connectAt = s.lastPacketAt = manager.now();
  const incoming = s.edition === 'bedrock' ? s.client : s.client._client;
  incoming?.on('packet', () => { if (current()) s.lastPacketAt = manager.now(); });
  s.healthTimer = setInterval(() => inspect(manager, s), 5000);
  s.healthTimer.unref?.();
}

function ready(manager, s) {
  if (s?.status !== 'ONLINE' || !s.client) throw Error('Bot is not online.');
  inspect(manager, s);
  if (s.status !== 'ONLINE') throw Error('Connection lost. Reconnecting. Action was not sent.');
  const w = s.client._client;
  if (s.edition === 'java' && w?.state && w.state !== 'play') throw Error('Client is not ready. Wait for play state.');
}

// Mineflayer suppresses unchanged control states. When the server resets its
// input on a teleport, reassert the held state without briefly releasing sneak.
function syncSneak(manager, s) {
  if (manager.sessions.get(s.id) !== s || s.status !== 'ONLINE' || s.stopping) return;
  try {
    const enabled = manager.account(s.id).sneak === true;
    const bot = s.client;
    if (s.edition === 'bedrock') {
      s.inputController?.setSneak(enabled, true);
    } else if (enabled && bot.getControlState?.('sneak') === true &&
               bot.supportFeature && bot._client?.write) {
      if (bot._client.state && bot._client.state !== 'play') return;
      if (bot.supportFeature('newPlayerInputPacket')) {
        bot._client.write('player_input', { inputs: { shift: true } });
      } else if (bot.entity?.id != null) {
        bot._client.write('entity_action', { entityId: bot.entity.id, actionId: 'start_sneaking', jumpBoost: 0 });
      }
    } else bot.setControlState('sneak', enabled);
  } catch {
    manager.log(s.id, 'Could not restore the saved sneak setting.', 'warning');
  }
}

function afterMove(manager, s) {
  if (s.status !== 'ONLINE' || manager.sessions.get(s.id) !== s || !s.holdSneak) return;
  clearTimeout(s.sneakTimer);
  s.sneakTimer = setTimeout(() => syncSneak(manager, s), 350);
  s.sneakTimer.unref?.();
}

function cleanup(s) {
  clearInterval(s.healthTimer);
  clearTimeout(s.sneakTimer);
  clearTimeout(s.closeTimer);
  clearTimeout(s.stackTimer);
  s.abortMenu?.();
  s.inputController?.stop();
}
module.exports = { inspect, watch, ready, syncSneak, afterMove, cleanup };

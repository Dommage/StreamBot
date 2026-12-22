// Observe emit instead of adding listeners: the library changes its recovery
// behavior when an "invalidated" or "error" listener is present.
const secrets = ['TOKEN', 'SERVER_PASSWORD'].map(key => process.env[key]).filter(Boolean);

function clean(value) {
  let text = String(value ?? '');
  for (const secret of secrets) text = text.split(secret).join('[REDACTED]');
  return text.replace(/[\w-]{20,}\.[\w-]{6}\.[\w-]{20,}/g, '[REDACTED]')
    .replace(/mfa\.[\w-]+/g, '[REDACTED]').slice(0, 1000);
}

function errorFields(error) {
  return { name: clean(error?.name), code: clean(error?.code), message: clean(error?.message ?? error) };
}

function describe(event, args) {
  switch (event) {
    case 'ready':
      return { event };
    case 'shardReady':
    case 'shardReconnecting':
      return { event, shardId: args[0] };
    case 'shardResume':
      return { event, shardId: args[0], replayedEvents: args[1] };
    case 'shardDisconnect':
      return { event, shardId: args[1], code: args[0]?.code,
        reason: clean(args[0]?.reason), wasClean: args[0]?.wasClean };
    case 'invalidated':
      return { event, message: 'Discord session invalidated' };
    case 'error':
    case 'shardError':
      return { event, shardId: args[1], ...errorFields(args[0]) };
    case 'warn':
      return { event, message: clean(args[0]) };
    case 'raw':
      // Opcode 9 reports an invalid session; never log raw packet payloads.
      if (args[0]?.op === 9) return { event: 'invalidSession', resumable: args[0].d === true, shardId: args[1] };
      if (args[0]?.t === 'SESSION_LOGOUT') return { event: 'sessionLogout', shardId: args[1] };
      return null;
    case 'debug': {
      // The library reports all closures here, including recoverable ones.
      // Select fields explicitly: other debug lines may contain credentials.
      const message = String(args[0] ?? '');
      if (!message.includes('[CLOSE]')) return null;
      const code = message.match(/Event Code:\s*(\d+)/);
      const reason = message.match(/Reason\s*:\s*([^\r\n]*)/);
      const wasClean = message.match(/Clean\s*:\s*(true|false)/);
      return { event: 'gatewayClose', code: code ? Number(code[1]) : null,
        reason: clean(reason?.[1]), wasClean: wasClean ? wasClean[1] === 'true' : null };
    }
    default:
      return null;
  }
}

export function installDiscordDiagnostics(client) {
  const originalEmit = client.emit;
  client.emit = function (event, ...args) {
    try {
      const details = describe(event, args);
      if (details) console.log(`[${new Date().toISOString()}] discord: ${JSON.stringify(details)}`);
    } catch {
      // Diagnostics must not interrupt event delivery or reconnection.
    }
    return originalEmit.call(this, event, ...args);
  };

  console.log(`[${new Date().toISOString()}] discord: diagnostic logging enabled`);
}

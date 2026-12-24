// A stand-in for the app's main process: something keeps the process alive (a server and a timer), a signal handler runs the shared shutdown.
import http from 'node:http';
import { createShutdown, handleSignals } from '../../electron/lifecycle';

const server = http.createServer().listen(0, '127.0.0.1');
const keepAlive = setInterval(() => {}, 1000);
const shutdown = createShutdown({
  cleanup: async () => { await new Promise<void>(resolve => server.close(() => resolve())); clearInterval(keepAlive); console.log('cleaned'); },
  exit: code => { console.log('exit ' + code); process.exit(code); },
  limitMs: 5000
});
handleSignals(process, shutdown);
server.once('listening', () => {
  console.log('ready');
  // Windows cannot deliver a real SIGTERM to a child; running the same handler is the closest proof there.
  if (process.argv.includes('--self-signal')) setTimeout(() => { process.emit('SIGTERM'); process.emit('SIGINT'); }, 50);
});

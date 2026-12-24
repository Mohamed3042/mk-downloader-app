/**
 * One clean exit. `run()` does the cleanup once, however many times it is asked (a tray Quit, Cmd+Q, SIGTERM and SIGINT can overlap),
 * then calls `exit`. A step that throws or hangs cannot stop the exit: `limitMs` is the longest the cleanup may take.
 * The exit is a direct `exit(code)` and not another `app.quit()`: after a signal Electron is already shutting down and a second quit request is ignored,
 * which is how SIGTERM used to leave a windowless process alive.
 */
export function createShutdown(options: { cleanup: () => Promise<unknown> | unknown; exit: (code: number) => void; limitMs?: number }) {
  let started: Promise<void> | undefined;
  return {
    get started() { return Boolean(started); },
    run(code = 0): Promise<void> {
      if (started) return started;
      started = (async () => {
        let giveUp: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([Promise.resolve().then(options.cleanup), new Promise<void>(resolve => { giveUp = setTimeout(resolve, options.limitMs ?? 25_000); })]);
        } catch { /* The exit below still happens. */ }
        clearTimeout(giveUp);
        options.exit(code);
      })();
      return started;
    }
  };
}

/** Work that arrives before the app is ready (a second launch, a mkdownloader:// open) waits here and runs, in order, once `open()` is called. */
export function createReadyQueue() {
  let waiting: (() => void)[] | undefined = [];
  return {
    run(task: () => void) {
      if (waiting) waiting.push(task);
      else task();
    },
    open() {
      const tasks = waiting ?? [];
      waiting = undefined;
      for (const task of tasks) { try { task(); } catch { /* One bad task must not drop the others. */ } }
    },
    get pending() { return waiting?.length ?? 0; }
  };
}

/** Wires SIGTERM and SIGINT to one shutdown. Returns a function that removes the listeners. */
export function handleSignals(target: Pick<NodeJS.Process, 'on' | 'off'>, shutdown: { run(code?: number): unknown }) {
  const signals = ['SIGTERM', 'SIGINT'] as const;
  const handler = () => { void shutdown.run(0); };
  for (const signal of signals) target.on(signal, handler);
  return () => { for (const signal of signals) target.off(signal, handler); };
}

// TinyASR WASM helper thread worker.
// Shares the parent worker's WebAssembly.Memory and executes parallel_for slices.
'use strict';

self.onmessage = function (ev) {
  const w = ev.data;
  const ex = new WebAssembly.Instance(w.mod, {
    env: {
      memory: w.memory,
      now: function () { return performance.now() / 1000; },
      parallel_for: function () { throw new Error('nested parallel step'); }
    }
  }).exports;
  ex.__stack_pointer.value = w.top;
  ex.__wasm_init_tls(w.tls);
  self.postMessage('up');

  const ctl = w.ctl;
  const runTask = ex[w.name + '_web_task'];
  const spin = w.spin || 2000;
  let seen = 0;

  for (;;) {
    for (let k = 0; Atomics.load(ctl, 0) === seen; k++) {
      if (k > spin) Atomics.wait(ctl, 0, seen);
    }
    seen = Atomics.load(ctl, 0);
    const n = ctl[1];
    const task = ctl[4];
    const ctx = ctl[5];
    for (;;) {
      const i = Atomics.add(ctl, 2, 1);
      if (i >= n) break;
      runTask(task, ctx, i);
    }
    Atomics.add(ctl, 3, 1);
    Atomics.notify(ctl, 3);
  }
};

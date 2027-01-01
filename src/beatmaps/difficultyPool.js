const READY_TIMEOUT_MS = 8000;
const TASK_TIMEOUT_MS = 20000;

/**
 * @typedef {{ id: number, text: string, resolve: (value: number | null) => void }} Task
 * @typedef {{ worker: Worker, task: Task | null, ready: boolean, timer: number }} Slot
 */

/** @param {Task} task */
async function rateOnMainThread(task) {
  try {
    const { difficultyOf } = await import('./difficulty.js');
    task.resolve(difficultyOf(task.text));
  } catch (err) {
    console.warn('[customania] difficulty engine unavailable:', err);
    task.resolve(null);
  }
}

export function createDifficultyPool() {
  const limit = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
  /** @type {Set<Slot>} */
  const slots = new Set();
  /** @type {Task[]} */
  const queue = [];
  let nextId = 0, started = 0;
  let closed = false;

  /** @param {Slot} slot */
  function dispose(slot) {
    slots.delete(slot);
    clearTimeout(slot.timer);
    slot.worker.terminate();
  }

  /** @param {Slot} slot @param {unknown} reason */
  function dropWorker(slot, reason) {
    if (!slots.has(slot)) return;
    console.warn('[customania] difficulty worker failed:', reason);
    dispose(slot);
    if (!slots.size) started = limit;
    if (slot.task) void rateOnMainThread(slot.task);
    dispatch();
  }

  function spawn() {
    const worker = new Worker(new URL('./difficultyWorker.js', import.meta.url), { type: 'module' });
    /** @type {Slot} */
    const slot = { worker, task: null, ready: false, timer: 0 };
    slots.add(slot);
    slot.timer = setTimeout(() => dropWorker(slot, 'ready timeout'), READY_TIMEOUT_MS);
    worker.onerror = event => {
      event.preventDefault();
      dropWorker(slot, event.message);
    };
    worker.onmessage = ({ data }) => {
      if (!slots.has(slot)) return;
      if (data.ready && !slot.ready) slot.ready = true;
      else if (slot.task && data.id === slot.task.id) {
        slot.task.resolve(data.difficulty ?? null);
        slot.task = null;
      } else return;
      clearTimeout(slot.timer);
      dispatch();
    };
  }

  function dispatch() {
    for (const slot of slots) {
      if (!queue.length) return;
      if (!slot.ready || slot.task) continue;
      const task = /** @type {Task} */ (queue.shift());
      slot.task = task;
      slot.timer = setTimeout(() => dropWorker(slot, `task ${task.id} timeout`), TASK_TIMEOUT_MS);
      slot.worker.postMessage({ id: task.id, text: task.text });
    }
    if (!queue.length) return;
    if (started < limit) {
      try {
        spawn();
        started++;
      } catch (err) {
        started = limit;
        console.warn('[customania] difficulty worker unavailable:', err);
      }
    }
    if (!slots.size) for (const task of queue.splice(0)) void rateOnMainThread(task);
  }

  return {
    /** @param {string} text @returns {Promise<number | null>} */
    rate(text) {
      if (closed) throw new Error('difficulty pool already closed');
      return new Promise(resolve => {
        queue.push({ id: nextId++, text, resolve });
        dispatch();
      });
    },
    close() {
      closed = true;
      for (const slot of slots) {
        dispose(slot);
        slot.task?.resolve(null);
      }
      for (const task of queue.splice(0)) task.resolve(null);
    },
  };
}

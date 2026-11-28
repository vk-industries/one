import { HttpError } from "./http.js";

/**
 * Bounded FIFO work queue with live position updates.
 * Heavy tools (ffmpeg, AI) run through one of these so a burst of users makes people wait
 * politely ("2 ahead of you") instead of exhausting RAM and crashing the whole server.
 */
export class TaskQueue {
  constructor({ name, concurrency = 1, maxQueue = 10 }) {
    this.name = name;
    this.concurrency = concurrency;
    this.maxQueue = maxQueue;
    this.active = 0;
    this.waiting = [];
  }

  get stats() {
    return { name: this.name, active: this.active, waiting: this.waiting.length, concurrency: this.concurrency };
  }

  /** fn: async () => result.  onPosition(n): called while waiting (n = 1 means next in line). */
  run(fn, { onPosition } = {}) {
    if (this.waiting.length >= this.maxQueue) {
      return Promise.reject(new HttpError(503, "The server is busy right now. Please try again in a minute.", { retryAfter: 30 }));
    }
    return new Promise((resolve, reject) => {
      this.waiting.push({ fn, resolve, reject, onPosition });
      this.#notify();
      this.#pump();
    });
  }

  #pump() {
    while (this.active < this.concurrency && this.waiting.length) {
      const item = this.waiting.shift();
      this.active++;
      this.#notify();
      Promise.resolve()
        .then(item.fn)
        .then(item.resolve, item.reject)
        .finally(() => {
          this.active--;
          this.#pump();
        });
    }
  }

  #notify() {
    this.waiting.forEach((it, i) => {
      try { it.onPosition?.(i + 1); } catch { /* callbacks must never break the queue */ }
    });
  }
}

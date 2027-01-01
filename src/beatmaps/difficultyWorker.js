import { difficultyOf } from './difficulty.js';

self.postMessage({ ready: true });

self.onmessage = (event) => {
  const { id, text } = /** @type {{ id: number, text: string }} */ (event.data);
  self.postMessage({ id, difficulty: difficultyOf(text) });
};

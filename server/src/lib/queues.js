import { config } from "../config.js";
import { TaskQueue } from "./queue.js";

// One queue per resource type. Tools of the same kind share it, so total CPU/RAM stays bounded.
export const mediaQueue = new TaskQueue({ name: "media", concurrency: config.ffmpegConcurrency, maxQueue: config.maxQueue });
export const mlQueue = new TaskQueue({ name: "ml", concurrency: config.mlConcurrency, maxQueue: config.maxQueue });
export const lightQueue = new TaskQueue({ name: "light", concurrency: 2, maxQueue: config.maxQueue * 2 });
export const allQueues = [mediaQueue, mlQueue, lightQueue];

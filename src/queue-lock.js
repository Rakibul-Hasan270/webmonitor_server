import { randomUUID } from 'node:crypto';
import { QueueLock } from './models.js';

const lockLeaseMs = 30_000;
const lockRenewIntervalMs = 10_000;
const lockWaitTimeoutMs = 10_000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function acquireQueueLock(key, owner) {
  const deadline = Date.now() + lockWaitTimeoutMs;
  while (Date.now() < deadline) {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + lockLeaseMs);
    const expiredLock = await QueueLock.findOneAndUpdate(
      { _id: key, expiresAt: { $lte: now } },
      { $set: { owner, expiresAt } },
      { new: true }
    );
    if (expiredLock) return;

    try {
      await QueueLock.create({ _id: key, owner, expiresAt });
      return;
    } catch (error) {
      if (error.code !== 11000) throw error;
    }

    await wait(50);
  }

  const error = new Error('Another queue request is being processed. Try again shortly.');
  error.code = 'QUEUE_BUSY';
  throw error;
}

export async function withQueueLock(key, operation) {
  const owner = randomUUID();
  await acquireQueueLock(key, owner);

  let renewalPromise = null;
  let renewalError = null;
  let lockLost = false;
  const renewalTimer = setInterval(() => {
    if (renewalPromise || lockLost) return;
    renewalPromise = QueueLock.findOneAndUpdate(
      { _id: key, owner },
      { $set: { expiresAt: new Date(Date.now() + lockLeaseMs) } },
      { new: true }
    ).then((lock) => {
      if (!lock) {
        lockLost = true;
        renewalError = new Error(`Queue lock "${key}" was lost.`);
      } else {
        renewalError = null;
      }
    }).catch((error) => {
      renewalError = error;
    }).finally(() => {
      renewalPromise = null;
    });
  }, lockRenewIntervalMs);

  try {
    const result = await operation();
    if (renewalError) throw renewalError;
    return result;
  } finally {
    clearInterval(renewalTimer);
    if (renewalPromise) await renewalPromise;
    await QueueLock.deleteOne({ _id: key, owner });
  }
}

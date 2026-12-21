import assert from 'node:assert/strict';
import test from 'node:test';
import { Check, QueueLock, Run, Website } from './models.js';
import { enqueueRun } from './queue.js';

test('serializes concurrent requests so a website gets only one open check', async (t) => {
  const originals = {
    lockFindOneAndUpdate: QueueLock.findOneAndUpdate,
    lockCreate: QueueLock.create,
    lockDeleteOne: QueueLock.deleteOne,
    runFind: Run.find,
    runCreate: Run.create,
    websiteFind: Website.find,
    checkFind: Check.find,
    checkFindOne: Check.findOne,
    checkInsertMany: Check.insertMany,
    checkUpdateMany: Check.updateMany
  };
  t.after(() => {
    QueueLock.findOneAndUpdate = originals.lockFindOneAndUpdate;
    QueueLock.create = originals.lockCreate;
    QueueLock.deleteOne = originals.lockDeleteOne;
    Run.find = originals.runFind;
    Run.create = originals.runCreate;
    Website.find = originals.websiteFind;
    Check.find = originals.checkFind;
    Check.findOne = originals.checkFindOne;
    Check.insertMany = originals.checkInsertMany;
    Check.updateMany = originals.checkUpdateMany;
  });

  let queueLock = null;
  const runs = [];
  const checks = [];
  QueueLock.findOneAndUpdate = async (filter, update) => {
    if (queueLock && queueLock._id === filter._id && queueLock.expiresAt <= filter.expiresAt.$lte) {
      queueLock = { ...queueLock, ...update.$set };
      return queueLock;
    }
    return null;
  };
  QueueLock.create = async (lock) => {
    if (queueLock) {
      const error = new Error('Duplicate queue lock.');
      error.code = 11000;
      throw error;
    }
    queueLock = lock;
    return lock;
  };
  QueueLock.deleteOne = async (filter) => {
    if (queueLock?._id === filter._id && queueLock.owner === filter.owner) queueLock = null;
    return { deletedCount: queueLock ? 0 : 1 };
  };
  Run.find = () => ({
    select() { return this; },
    sort() { return this; },
    lean: async () => runs.filter((run) => run.status === 'running').map(({ _id }) => ({ _id }))
  });
  Run.create = async (input) => {
    const run = { ...input, _id: `run-${runs.length + 1}`, status: 'running' };
    runs.push(run);
    return run;
  };
  Website.find = () => ({
    limit() { return this; },
    lean: async () => [{ _id: 'site-a', active: true }]
  });
  Check.find = (filter) => ({
    select() { return this; },
    lean: async () => checks.filter((check) => (
      filter.run.$in.includes(check.run)
      && filter.status.$in.includes(check.status)
      && filter.website.$in.includes(check.website)
    ))
  });
  Check.findOne = () => ({
    sort() { return this; },
    select() { return this; },
    lean: async () => checks.find((check) => check.status === 'pending') || null
  });
  Check.insertMany = async (items) => {
    const inserted = items.map((item) => ({
      ...item,
      _id: `check-${checks.length + 1}`,
      status: 'pending',
      priority: 0
    }));
    checks.push(...inserted);
    return inserted;
  };
  Check.updateMany = async (filter, update) => {
    for (const check of checks) {
      if (filter._id.$in.includes(check._id) && check.status === filter.status) {
        Object.assign(check, update.$set);
      }
    }
  };

  const results = await Promise.all([
    enqueueRun({ websiteIds: ['site-a'] }),
    enqueueRun({ websiteIds: ['site-a'] })
  ]);

  assert.equal(runs.length, 1);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].website, 'site-a');
  assert.equal(results.filter((result) => result.created).length, 2);
});

import { describe, expect, it, vi } from 'vitest';
import { ApiError, type AtlasClient, type SyncOp } from '@atlas/core/api';
import { createOutbox, type OutboxHooks } from './outbox';
import { ago } from './time';

const id = '11111111-1111-4111-8111-111111111111';
const mk = (sync: AtlasClient['sync']) => {
  const applied: string[] = [];
  const failed: string[] = [];
  const hooks: OutboxHooks = {
    applied: (op) => void applied.push(op.opId),
    failed: (op) => void failed.push(op.opId),
    state: () => undefined,
    signedOut: () => undefined,
  };
  const box = createOutbox({ sync } as AtlasClient, hooks);
  return { box, applied, failed };
};
const ok = (ops: SyncOp[]) => ({ results: ops.map((o) => ({ opId: o.opId, status: 'ok' as const, result: null, error: null })), serverTime: new Date().toISOString() });

describe('outbox', () => {
  it('merges edits to one node that have not gone out yet', async () => {
    const sync = vi.fn(async (ops: SyncOp[]) => ok(ops));
    const { box, applied } = mk(sync as unknown as AtlasClient['sync']);
    box.add({ opId: 'op-aaaaaaaa', op: 'update_node', id, patch: { title: 'A' } }, 5);
    box.add({ opId: 'op-bbbbbbbb', op: 'update_node', id, patch: { bodyMd: 'B' } }, 5);
    expect(box.size).toBe(1);
    await box.flush();
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync.mock.calls[0]![0]).toEqual([{ opId: 'op-aaaaaaaa', op: 'update_node', id, patch: { title: 'A', bodyMd: 'B' } }]);
    expect(applied).toEqual(['op-aaaaaaaa']);
    expect(box.size).toBe(0);
  });

  it('keeps ops while the network is down and sends them in order afterwards', async () => {
    let down = true;
    const sync = vi.fn(async (ops: SyncOp[]) => {
      if (down) throw new ApiError(0, 'network');
      return ok(ops);
    });
    const { box, applied } = mk(sync as unknown as AtlasClient['sync']);
    box.add({ opId: 'op-11111111', op: 'create_node', node: { id, kind: 'note', title: 'x', parentId: id } }, 1000);
    box.add({ opId: 'op-22222222', op: 'delete_node', id }, 1000);
    await box.flush();
    expect(box.size).toBe(2);
    expect(box.online).toBe(false);
    down = false;
    await box.flush();
    expect(applied).toEqual(['op-11111111', 'op-22222222']);
    expect(box.size).toBe(0);
    box.stop();
  });

  it('drops an op the server refuses', async () => {
    const sync = vi.fn(async (ops: SyncOp[]) => ({
      results: ops.map((o) => ({ opId: o.opId, status: 'error' as const, result: null, error: { code: 'not_found', message: 'gone' } })),
      serverTime: new Date().toISOString(),
    }));
    const { box, failed } = mk(sync as unknown as AtlasClient['sync']);
    box.add({ opId: 'op-33333333', op: 'delete_node', id }, 1000);
    await box.flush();
    expect(failed).toEqual(['op-33333333']);
    expect(box.size).toBe(0);
    box.stop();
  });
});

describe('ago', () => {
  const now = Date.parse('2026-11-27T12:00:00Z');
  it('says it plainly', () => {
    expect(ago('2026-11-27T11:59:50Z', now)).toBe('Just now');
    expect(ago('2026-11-27T11:30:00Z', now)).toBe('30 min ago');
    expect(ago('', now)).toBe('');
  });
});

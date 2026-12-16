// Opening a task from a notification (REMINDERS S2): the link `/?item=<id>` (the app was closed) and the service
// worker's `atlas-open` message (the app was already open). Both end in the same place as a search result:
// fly to the item's place and open its note sheet.
import { useEffect, useRef } from 'react';
import type { SearchResult } from '@atlas/core/api';
import { atlas } from '../data/api';
import { itemFromSearch } from '../itemLink';
import { isPlaceKind, toast } from './store';

type Open = (r: Pick<SearchResult, 'id' | 'kind' | 'placeId' | 'attachment'>) => void;

export function useItemLinks(open: Open, ready: boolean) {
  const openRef = useRef(open);
  openRef.current = open;
  const waiting = useRef<string | null>(null);
  const readyRef = useRef(ready);
  readyRef.current = ready;

  const go = useRef(async (id: string) => {
    try {
      const d = await atlas.getNode(id, 0);
      if (d.node.deletedAt) return toast('That item was deleted');
      openRef.current({ id, kind: d.node.kind, placeId: isPlaceKind(d.node.kind) ? null : d.node.parentId, attachment: undefined } as Parameters<Open>[0]);
    } catch {
      toast('Could not open that item', { tone: 'error' });
    }
  });

  // the address the app was opened with: take the id out of it so a reload does not open it again
  useEffect(() => {
    const id = itemFromSearch(location.search);
    if (!id) return;
    const url = new URL(location.href);
    url.searchParams.delete('item');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    waiting.current = id;
  }, []);

  // a tap on a notification while the app is open
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const f = (e: MessageEvent) => {
      const id = e.data?.type === 'atlas-open' ? itemFromSearch(`item=${e.data.item}`) : null;
      if (!id) return;
      if (readyRef.current) void go.current(id);
      else waiting.current = id;
    };
    navigator.serviceWorker.addEventListener('message', f);
    return () => navigator.serviceWorker.removeEventListener('message', f);
  }, []);

  // open what was asked for once the map is ready
  useEffect(() => {
    if (!ready || !waiting.current) return;
    const id = waiting.current;
    waiting.current = null;
    void go.current(id);
  }, [ready]);
}

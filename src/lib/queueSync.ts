/**
 * 원본 재생목록이 바뀌었을 때 대기열에 반영하는 계산.
 *
 * 마지막으로 본 원본(base)과 지금 원본(latest)을 비교해서 원본에서 실제로 바뀐 것만 반영한다.
 * 사용자가 대기열에서 직접 바꾼 순서나 뺀 곡은 원본이 그대로인 한 건드리지 않는다.
 */
import type { Track } from '../../shared/types';
import type { QueueItem, SyncResult } from '../store/player';
import { uid } from './format';

/** Spotify 곡은 YouTube 곡으로 바뀌어 있어도 원래 ID로 비교한다 */
export const trackKey = (t: Track) => t.sourceId ?? t.videoId;

export interface QueueState {
  queue: QueueItem[];
  index: number;
  shuffle: boolean;
  /** 셔플 전 순서(uid) */
  originalOrder: string[] | null;
  /** 마지막으로 본 원본의 곡 순서 (예전에 저장된 대기열에는 없다) */
  sourceKeys: string[] | null;
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((k, i) => k === b[i]);

/** 곡마다 몇 번 들어 있는지 */
function count(keys: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1);
  return m;
}
/** a의 순서대로, b에도 있는 만큼만 */
function common(a: string[], b: string[]): string[] {
  const left = count(b);
  return a.filter((k) => {
    const n = left.get(k) ?? 0;
    if (n) left.set(k, n - 1);
    return n > 0;
  });
}

/** 대기열을 어떻게 바꿀지. 이 재생목록에서 온 곡이 없으면 null, 화면에 알릴 변경이 없으면 result가 null */
export function syncQueue(s: QueueState, path: string, latest: Track[]): { patch: Partial<QueueState>; result: SyncResult | null } | null {
  const current = s.queue[s.index];
  // 원래 순서 (셔플 중이면 셔플 전 순서)
  const byUid = new Map(s.queue.map((q) => [q.uid, q]));
  let natural = s.queue;
  if (s.shuffle && s.originalOrder) {
    const known = new Set(s.originalOrder);
    natural = [...s.originalOrder.map((u) => byUid.get(u)).filter((q): q is QueueItem => !!q), ...s.queue.filter((q) => !known.has(q.uid))];
  }
  const mine = natural.filter((q) => q.from === path);
  if (!mine.length) return null;

  const latestKeys = latest.map(trackKey);
  const mineKeys = mine.map((q) => trackKey(q.track));
  const base = s.sourceKeys ?? (same([...mineKeys].sort(), [...latestKeys].sort()) ? latestKeys : mineKeys);
  const sourceChanged = !same(base, latestKeys);
  const reordered = sourceChanged && !same(common(base, latestKeys), common(latestKeys, base));

  // 사용자가 대기열에서 뺀 곡 (원본에는 있었는데 대기열에 없는 만큼). 다시 넣지 않는다
  const dropped = count(base);
  for (const k of mineKeys) dropped.set(k, (dropped.get(k) ?? 0) - 1);

  // 원본 순서대로: 이미 있던 곡은 그대로(Spotify 곡은 찾아 둔 YouTube 곡 유지), 원본에 새로 생긴 곡은 새 항목으로
  const pool = new Map<string, QueueItem[]>();
  for (const q of mine) {
    const k = trackKey(q.track);
    const list = pool.get(k);
    if (list) list.push(q);
    else pool.set(k, [q]);
  }
  let metaChanged = false;
  const added = new Set<string>();
  const ordered: QueueItem[] = [];
  for (const t of latest) {
    const k = trackKey(t);
    const old = pool.get(k)?.shift();
    if (old) {
      const keepTrack = !!old.track.sourceId || JSON.stringify(old.track) === JSON.stringify(t);
      if (!keepTrack) metaChanged = true;
      ordered.push(keepTrack ? old : { ...old, track: t });
    } else if ((dropped.get(k) ?? 0) > 0) {
      dropped.set(k, dropped.get(k)! - 1);
    } else {
      const item = { uid: uid(), track: t, from: path };
      added.add(item.uid);
      ordered.push(item);
    }
  }
  const updated = new Map(ordered.map((q) => [q.uid, q]));
  // 원본에서 빠진 곡. 지금 재생 중인 곡은 끝까지 재생한다
  const removed = new Set(mine.filter((q) => !updated.has(q.uid) && q.uid !== current?.uid).map((q) => q.uid));

  const patch: Partial<QueueState> = { sourceKeys: latestKeys };
  if (!added.size && !removed.size && !reordered && !metaChanged) return { patch, result: null };

  let next: QueueItem[];
  if (reordered) {
    // 원본의 순서를 따른다. 직접 추가한 곡(과 원본에서 빠졌지만 재생 중인 곡)은 바로 앞에 있던 재생목록 곡 뒤에 그대로 둔다
    const anchored = new Map<string, QueueItem[]>([['', []], ...ordered.map((q): [string, QueueItem[]] => [q.uid, []])]);
    let anchor = '';
    for (const q of natural) {
      if (updated.has(q.uid)) anchor = q.uid;
      else if (!removed.has(q.uid)) anchored.get(anchor)!.push(q);
    }
    next = [...anchored.get('')!, ...ordered.flatMap((q) => [q, ...anchored.get(q.uid)!])];
  } else {
    // 지금 대기열의 순서를 유지하고, 새 곡만 원본에서 바로 앞에 있는 곡 뒤에 끼운다 (그 뒤에 직접 추가한 곡이 있으면 그다음)
    const after = new Map<string, QueueItem[]>();
    let anchor = '';
    for (const q of ordered) {
      if (!added.has(q.uid)) anchor = q.uid;
      else after.set(anchor, [...(after.get(anchor) ?? []), q]);
    }
    next = [];
    let waiting = after.get('') ?? [];
    for (const q of natural) {
      if (removed.has(q.uid)) continue;
      if (q.from === path) {
        next.push(...waiting);
        waiting = after.get(q.uid) ?? [];
      }
      next.push(updated.get(q.uid) ?? q);
    }
    next.push(...waiting);
  }

  if (s.shuffle) {
    // 셔플 중: 지금 순서는 유지하고, 빠진 곡은 지우고, 새 곡은 아직 안 들은 쪽에 무작위로 끼운다
    const nextByUid = new Map(next.map((q) => [q.uid, q]));
    const queue = s.queue.filter((q) => nextByUid.has(q.uid)).map((q) => nextByUid.get(q.uid)!);
    const at = Math.max(0, queue.findIndex((q) => q.uid === current?.uid));
    for (const q of next) if (added.has(q.uid)) queue.splice(at + 1 + Math.floor(Math.random() * (queue.length - at)), 0, q);
    patch.originalOrder = next.map((q) => q.uid);
    patch.queue = queue;
  } else {
    patch.queue = next;
  }
  patch.index = current ? Math.max(0, patch.queue.findIndex((q) => q.uid === current.uid)) : 0;
  const quiet = !added.size && !removed.size && !reordered;
  return { patch, result: quiet ? null : { added: added.size, removed: removed.size, reordered } };
}

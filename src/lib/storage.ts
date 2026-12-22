/**
 * zustand persist용 저장소.
 *
 * 기본 저장소는 상태가 바뀔 때마다(재생 위치는 1초에 4번) 저장할 내용 전체를 문자열로 바꿔 localStorage에 쓴다.
 * 여기서는 저장할 내용이 실제로 바뀌었을 때만, 잠깐 모았다가 한 번에 쓴다.
 * 저장 공간이 가득 차도 재생이 멈추지 않게 쓰기 오류는 넘긴다. 창을 닫거나 다른 앱으로 갈 때는 바로 쓴다.
 */
import type { PersistStorage, StorageValue } from 'zustand/middleware';

const flushers = new Set<() => void>();
/** 모아 둔 저장을 지금 바로 한다 */
export const flushStorage = () => flushers.forEach((f) => f());

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushStorage);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flushStorage());
}

/** 창을 닫거나 화면이 가려질 때 실행할 저장 작업 등록 */
export const onLeave = (fn: () => void) => void flushers.add(fn);

function sameFields(a: object, b: object): boolean {
  const ka = Object.keys(a) as (keyof typeof a)[];
  return ka.length === Object.keys(b).length && ka.every((k) => Object.is(a[k], b[k]));
}

export function lazyStorage<S extends object>(delayMs = 400): PersistStorage<S> {
  let last: StorageValue<S> | null = null;
  let pending: { name: string; value: StorageValue<S> } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!pending) return;
    const { name, value } = pending;
    pending = null;
    try {
      localStorage.setItem(name, JSON.stringify(value));
    } catch {
      /* 저장 공간이 가득 찼거나 막혀 있음: 이번 세션에서는 메모리에 있는 값으로 계속 쓴다 */
    }
  };
  flushers.add(flush);

  return {
    getItem: (name) => {
      try {
        const raw = localStorage.getItem(name);
        return raw ? (JSON.parse(raw) as StorageValue<S>) : null;
      } catch {
        return null;
      }
    },
    setItem: (name, value) => {
      if (last && last.version === value.version && sameFields(last.state, value.state)) return;
      last = value;
      pending = { name, value };
      timer ??= setTimeout(flush, delayMs);
    },
    removeItem: (name) => {
      pending = null;
      last = null;
      try {
        localStorage.removeItem(name);
      } catch {
        /* noop */
      }
    },
  };
}

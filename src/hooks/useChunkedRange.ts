import { startTransition, useEffect, useRef, useState, type RefObject } from 'react';

/** 처음에 그릴 줄 수 (기준 줄의 위·아래) */
const BEFORE = 20;
const AFTER = 50;
const STEP = 120;

interface Range {
  from: number;
  to: number;
}
const around = (at: number): Range => ({ from: Math.max(0, at - BEFORE), to: at + AFTER });

/**
 * 아주 긴 목록(1000곡 이상)을 한 번에 그리면 화면이 그동안 멈춘다. 보이는 부분부터 그리고 나머지는 나눠서 채운다.
 * 결국 모든 줄이 그려지므로 브라우저의 페이지 내 찾기(Ctrl+F)도 그대로 쓸 수 있다.
 * anchor: 먼저 그릴 기준 줄. 돌려준 범위 밖의 줄은 같은 높이의 빈칸으로 두어야 스크롤 위치가 맞는다.
 */
export function useChunkedRange(total: number, anchor = 0): Range {
  const [range, setRange] = useState(() => around(Math.min(Math.max(0, anchor), Math.max(0, total - 1))));
  const done = range.from === 0 && range.to >= total;
  useEffect(() => {
    if (done) return;
    const timer = setTimeout(() => {
      startTransition(() => setRange((r) => ({ from: Math.max(0, r.from - STEP), to: Math.max(r.to, Math.min(total, r.to + STEP)) })));
    }, 16);
    return () => clearTimeout(timer);
  }, [done, range, total]);
  return { from: Math.min(range.from, total), to: Math.min(range.to, total) };
}

/** 감지용 요소가 빈칸 밖(그려진 쪽)으로 나와 있는 길이. global.css의 .range-sensor와 같아야 한다 */
const SENSOR = 1500;

/**
 * 기준 줄(지금 곡) 둘레만 그리고, 그린 부분의 끝이 가까워질 때만 그쪽으로 더 그린다. 멀리 건너뛰면 그 둘레를 그린다.
 * 줄마다 끌기 처리가 붙는 대기열처럼 한 줄이 무거운 목록에 쓴다.
 * above·below는 위·아래 빈칸 안에 두는 감지용 요소(.range-sensor)에 단다.
 */
export function useNearbyRange(
  total: number,
  anchor: number,
  rowHeight: number,
): Range & { above: RefObject<HTMLDivElement | null>; below: RefObject<HTMLDivElement | null> } {
  const [range, setRange] = useState(() => around(anchor));
  const above = useRef<HTMLDivElement>(null);
  const below = useRef<HTMLDivElement>(null);
  // 곡이 바뀌었는데 그려 둔 범위 밖이면 새 곡 둘레부터 다시 그린다
  const [lastAnchor, setLastAnchor] = useState(anchor);
  if (anchor !== lastAnchor) {
    setLastAnchor(anchor);
    if (anchor < range.from || anchor >= range.to) setRange(around(anchor));
  }

  // 범위가 바뀔 때마다 새로 지켜본다 (지켜보기 시작하면 지금 보이는지를 바로 알려 주므로 보이는 곳이 다 찰 때까지 이어진다)
  useEffect(() => {
    const io = new IntersectionObserver((entries) => {
      let { from, to } = range;
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const up = e.target === above.current;
        // 화면에 보이는 빈칸 중 그려진 쪽에서 가장 먼 줄
        const edge = up ? e.intersectionRect.top - e.boundingClientRect.top : e.intersectionRect.bottom - e.boundingClientRect.top - SENSOR;
        const row = Math.floor(edge / rowHeight) + (up ? 0 : range.to);
        if (up ? row < range.from - STEP : row > range.to + STEP) {
          ({ from, to } = around(row));
          break;
        }
        if (up) from = Math.max(0, from - STEP);
        else to = Math.min(total, to + STEP);
      }
      if (from !== range.from || to !== range.to) startTransition(() => setRange({ from, to }));
    });
    if (above.current) io.observe(above.current);
    if (below.current) io.observe(below.current);
    return () => io.disconnect();
  }, [range, total, rowHeight]);

  return { from: Math.min(range.from, total), to: Math.min(range.to, total), above, below };
}

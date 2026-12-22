/**
 * 페이지 이동에 따라 할 일: 스크롤 위치 되돌리기, '지금 재생 중' 화면을 뒤로 가기로 닫기, 떠 있는 창 닫기.
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType, type Location } from 'react-router-dom';
import { onLeave } from '../lib/storage';
import { usePlayer } from '../store/player';
import { useUi } from '../store/ui';

/* ------------------------------ 스크롤 위치 ------------------------------ */

const KEY = 'om-scroll';
/** 방문 기록 항목마다 마지막 스크롤 위치 */
const positions: Record<string, number> = (() => {
  try {
    // 주소를 새로 입력해서 들어온 경우는 새 방문이므로 되돌리지 않는다 (새로고침·뒤로 가기만)
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (nav?.type === 'navigate') return {};
    return JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
})();
if (typeof window !== 'undefined') {
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  onLeave(() => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(positions).slice(-60))));
    } catch {
      /* noop */
    }
  });
}

const entryOf = (l: Location) => `${l.key}|${l.pathname}${l.search}`;

/** 뒤로 가기로 돌아온 페이지에서 되돌릴 스크롤 위치 (긴 목록이 그 근처부터 그리도록) */
export function useRestoredScroll(): number {
  const location = useLocation();
  return useNavigationType() === 'POP' ? (positions[entryOf(location)] ?? 0) : 0;
}

/** 내용이 채워져 그만큼 길어질 때까지 기다렸다가 스크롤한다. 사용자가 먼저 움직이면 그만둔다 */
function restoreScroll(y: number, done: () => void): () => void {
  let raf = 0;
  const deadline = performance.now() + 5000;
  const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
  const stop = () => {
    cancelAnimationFrame(raf);
    events.forEach((e) => window.removeEventListener(e, stop));
    done();
  };
  const step = () => {
    const room = document.documentElement.scrollHeight - window.innerHeight;
    if (room >= y || performance.now() > deadline) {
      window.scrollTo(0, y);
      stop();
    } else raf = requestAnimationFrame(step);
  };
  events.forEach((e) => window.addEventListener(e, stop, { passive: true }));
  step();
  return stop;
}

/* ------------------------------------------------------------------ */

const hasNp = (l: Location) => !!(l.state as { np?: boolean } | null)?.np;

export function NavigationEffects() {
  const location = useLocation();
  const type = useNavigationType();
  const navigate = useNavigate();
  const current = useRef(location);
  const lastPage = useRef<string | null>(null);
  const restoring = useRef<(() => void) | null>(null);
  /** 플레이어 화면을 여닫느라 우리가 시작한 이동 중 아직 끝나지 않은 것 */
  const moving = useRef<'PUSH' | 'POP' | null>(null);

  // 지금 페이지의 스크롤 위치를 기억한다
  useEffect(() => {
    const onScroll = () => {
      if (!restoring.current) positions[entryOf(current.current)] = window.scrollY;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  /*
   * '지금 재생 중' 화면을 열면 방문 기록에 같은 주소를 하나 더 쌓아서, 휴대폰의 뒤로 가기로 닫을 수 있게 한다.
   * 화면의 버튼으로 닫으면 쌓아 둔 기록도 함께 되돌린다.
   * 이동은 바로 끝나지 않으므로 한 번에 하나만 하고, 끝난 뒤에 화면과 다시 맞춘다 (빠르게 여닫아도 기록이 두 개 쌓이지 않게)
   */
  const match = useCallback(() => {
    const l = current.current;
    const open = useUi.getState().nowPlayingOpen;
    if (moving.current || open === hasNp(l)) return;
    moving.current = open ? 'PUSH' : 'POP';
    if (open) navigate(l.pathname + l.search, { state: { ...(l.state as object | null), np: true } });
    else navigate(-1);
  }, [navigate]);
  useEffect(() => useUi.subscribe((s, prev) => s.nowPlayingOpen !== prev.nowPlayingOpen && match()), [match]);

  useLayoutEffect(() => {
    const page = location.pathname + location.search;
    const first = lastPage.current === null;
    const samePage = lastPage.current === page;
    const ours = moving.current === type;
    current.current = location;
    lastPage.current = page;

    const ui = useUi.getState();
    if (ours) {
      moving.current = null;
      match(); // 이동하는 사이에 다시 여닫았으면 한 번 더
    } else {
      ui.setNowPlaying(hasNp(location) && usePlayer.getState().queue.length > 0);
    }
    // 브라우저의 뒤로/앞으로 가기를 누르면 떠 있던 창과 메뉴는 닫는다
    if (type === 'POP' && !first && !ours) {
      if (ui.dialog) ui.setDialog(null);
      if (ui.menu) ui.closeMenu();
    }

    if (samePage) {
      positions[entryOf(location)] ??= window.scrollY;
      return;
    }
    restoring.current?.();
    const y = type === 'POP' ? (positions[entryOf(location)] ?? 0) : 0;
    if (!y) {
      window.scrollTo(0, 0);
      return;
    }
    let done = false;
    const cancel = restoreScroll(y, () => {
      done = true;
      restoring.current = null;
    });
    if (!done) restoring.current = cancel;
    // location이 바뀔 때만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location]);

  return null;
}

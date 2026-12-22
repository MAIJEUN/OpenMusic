import { useEffect } from 'react';
import { player } from '../store/player';
import { toast, useUi } from '../store/ui';

/** 글자를 입력하거나 초점이 있는 요소가 직접 쓰는 키인지 (그러면 단축키로 가로채지 않는다) */
function belongsToTarget(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  if (!el?.matches) return false;
  // 볼륨 같은 막대는 화살표 키만 직접 쓴다
  if (el.matches('input[type="range"]')) return e.key.startsWith('Arrow');
  if (el.isContentEditable || el.matches('input, textarea, select')) return true;
  // 키보드로 버튼에 초점을 옮긴 상태면 스페이스는 그 버튼을 누르는 키다 (마우스로 누른 버튼은 제외)
  return e.key === ' ' && el.matches('button:focus-visible, [role="button"]:focus-visible, summary:focus-visible');
}

/**
 * YouTube Music과 비슷한 키보드 단축키
 * Space/K 재생·일시중지, J/L 또는 ←/→ 탐색, N/P 다음·이전 곡, =/- 볼륨, M 음소거, R 반복, S 셔플, F 플레이어 페이지
 */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (belongsToTarget(e)) return;
      const ui = useUi.getState();
      if (ui.dialog || ui.menu) return;
      const p = player();
      const current = p.current();
      let handled = true;
      switch (e.key) {
        case ' ':
        case 'k':
        case 'K':
          p.togglePlay();
          break;
        case 'j':
        case 'J':
          p.seekBy(-10);
          break;
        case 'l':
        case 'L':
          p.seekBy(10);
          break;
        case 'ArrowLeft':
          p.seekBy(e.shiftKey ? -5 : -10);
          break;
        case 'ArrowRight':
          p.seekBy(e.shiftKey ? 5 : 10);
          break;
        case 'n':
        case 'N':
          p.next();
          break;
        case 'p':
        case 'P':
          p.prev();
          break;
        case '=':
          p.setVolume(p.volume + 5);
          break;
        case '-':
          p.setVolume(p.volume - 5);
          break;
        case 'm':
        case 'M':
          p.toggleMute();
          break;
        case 'r':
        case 'R':
          p.cycleRepeat();
          break;
        case 's':
        case 'S':
          p.toggleShuffle();
          toast(p.shuffle ? '셔플 사용 안함' : '셔플 사용');
          break;
        case 'f':
        case 'F':
          if (current) ui.setNowPlaying(!ui.nowPlayingOpen);
          break;
        default:
          handled = false;
      }
      if (handled) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

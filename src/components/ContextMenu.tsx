import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useUi } from '../store/ui';

export function ContextMenu() {
  const menu = useUi((s) => s.menu);
  const close = useUi((s) => s.closeMenu);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!menu || !ref.current) {
      setPos(null);
      return;
    }
    const { width, height } = ref.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = menu.anchor ? menu.anchor.right - width : menu.x;
    let top = menu.anchor ? menu.anchor.bottom + 4 : menu.y;
    if (left + width > vw - 8) left = vw - width - 8;
    if (left < 8) left = 8;
    if (top + height > vh - 8) top = menu.anchor ? Math.max(8, menu.anchor.top - height - 4) : Math.max(8, vh - height - 8);
    setPos({ left, top });
  }, [menu]);

  // 열리면 첫 항목으로 초점을 옮기고, 닫히면 메뉴를 연 버튼으로 돌려준다
  useLayoutEffect(() => {
    if (!menu) return;
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    return () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const t = setTimeout(() => {
      window.addEventListener('pointerdown', outside, true);
      window.addEventListener('wheel', outside, { passive: true });
      window.addEventListener('resize', close);
    });
    // 안드로이드의 뒤로 가기로 메뉴만 닫는다 (지원하는 브라우저만)
    const watcher = 'CloseWatcher' in window ? new CloseWatcher() : null;
    if (watcher) watcher.onclose = close;
    return () => {
      clearTimeout(t);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('wheel', outside);
      window.removeEventListener('resize', close);
      watcher?.destroy();
    };
  }, [menu, close]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to =
      e.key === 'ArrowDown'
        ? (at + 1) % items.length
        : e.key === 'ArrowUp'
          ? (at <= 0 ? items.length : at) - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : -1;
    if (to < 0) return;
    e.preventDefault();
    items[to]?.focus();
  };

  if (!menu) return null;
  return (
    <>
      <div className="menu-backdrop" onClick={close} />
      <div
        ref={ref}
        className="menu"
        role="menu"
        aria-label="작업 메뉴"
        onKeyDown={onKeyDown}
        style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
      >
        {menu.items.map((item, i) =>
          item === 'divider' ? (
            <div key={i} className="menu__divider" role="separator" />
          ) : (
            <button
              key={i}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={`menu__item ${item.danger ? 'menu__item--danger' : ''}`}
              onClick={() => {
                close();
                item.onSelect();
              }}
            >
              <span className="menu__icon">{item.icon}</span>
              <span>{item.label}</span>
            </button>
          ),
        )}
      </div>
    </>
  );
}

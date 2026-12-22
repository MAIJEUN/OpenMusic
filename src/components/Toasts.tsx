import { useLayoutEffect, useRef } from 'react';
import { useUi } from '../store/ui';

export function Toasts() {
  const toasts = useUi((s) => s.toasts);
  const dismiss = useUi((s) => s.dismissToast);
  const dialogOpen = useUi((s) => !!s.dialog);
  const ref = useRef<HTMLDivElement>(null);

  // 창(<dialog>)은 브라우저가 맨 위 층에 그려서 z-index로는 그 위에 올릴 수 없다. 창이 떠 있는 동안은 안내도 그 층에 올린다
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el?.showPopover) return;
    if (dialogOpen && toasts.length) {
      el.popover = 'manual';
      el.showPopover();
      return () => {
        el.hidePopover();
        el.popover = null;
      };
    }
  }, [toasts, dialogOpen]);

  return (
    <div ref={ref} className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="toast">
          <span>{t.text}</span>
          {t.action && (
            <button
              type="button"
              className="toast__action"
              onClick={() => {
                t.action?.();
                dismiss(t.id);
              }}
            >
              {t.actionLabel ?? '실행'}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** 플랫폼의 '닫기' 동작(안드로이드 뒤로 가기, Esc)을 받는 브라우저 API. 아직 TypeScript 기본 타입에 없다 */
interface CloseWatcher extends EventTarget {
  onclose: ((e: Event) => void) | null;
  requestClose(): void;
  destroy(): void;
}
declare var CloseWatcher: { new (): CloseWatcher };

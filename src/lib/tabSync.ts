/**
 * 같은 브라우저의 다른 탭에서 바꾼 내용을 이 탭에도 반영한다.
 *
 * 탭마다 보관함을 통째로 저장하므로, 서로의 변경을 모르면 나중에 저장한 탭이 다른 탭에서 만든 재생목록·좋아요를 지워 버린다.
 * 다른 탭이 저장하면(storage 이벤트) 로그인 동기화와 같은 방법으로 항목 단위로 합친다.
 */
import { useEffect } from 'react';
import { asLibrary, mergeLibrary, sameLibrary } from './librarySync';
import { applyPrefs, asPrefs, localPrefs, mergePrefs, samePrefs } from './prefsSync';
import { CLEARED_KEY, MEASURED_KEY } from '../player/loudnessMeter';
import { useAuth } from '../store/auth';
import { useLibrary } from '../store/library';

const parse = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};
const stateOf = (raw: string) => (parse(raw) as { state?: Record<string, unknown> } | null)?.state;

function mergeOtherPrefs(other: Record<string, unknown>) {
  const local = localPrefs();
  const remote = asPrefs({ ...local, ...other });
  if (!remote) return;
  const merged = mergePrefs(local, remote);
  if (!samePrefs(merged, local)) applyPrefs(local, merged);
}

export function useTabSync() {
  useEffect(() => {
    const apply = (key: string | null, raw: string | null) => {
      if (!raw) return;
      if (key === 'om-library') {
        const s = useLibrary.getState();
        const local = { saved: s.saved, playlists: s.playlists, liked: s.liked, deleted: s.deleted };
        const merged = mergeLibrary(local, asLibrary(stateOf(raw)));
        if (!sameLibrary(merged, local)) s.replaceAll(merged);
      } else if (key === 'om-ui') {
        mergeOtherPrefs(stateOf(raw) ?? {});
      } else if (key === MEASURED_KEY) {
        mergeOtherPrefs({ measured: parse(raw) });
      } else if (key === CLEARED_KEY) {
        mergeOtherPrefs({ measuredClearedAt: Number(raw) });
      } else if (key === 'om-auth') {
        // 다른 탭에서 로그인·로그아웃
        void useAuth.persist.rehydrate();
      }
    };
    const onStorage = (e: StorageEvent) => e.storageArea === localStorage && apply(e.key, e.newValue);
    // 뒤로 가기로 되살아난 페이지는 그동안의 storage 이벤트를 받지 못했으므로 다시 읽는다
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) for (const key of ['om-library', 'om-ui', 'om-auth']) apply(key, localStorage.getItem(key));
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', onShow);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', onShow);
    };
  }, []);
}

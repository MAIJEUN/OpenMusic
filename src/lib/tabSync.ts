/**
 * 같은 브라우저의 다른 탭에서 바꾼 내용을 이 탭에도 반영한다.
 *
 * 탭마다 보관함을 통째로 저장하므로, 서로의 변경을 모르면 나중에 저장한 탭이 다른 탭에서 만든 재생목록·좋아요를 지워 버린다.
 * 다른 탭이 저장하면(storage 이벤트) 로그인 동기화와 같은 방법으로 항목 단위로 합친다.
 * 다른 탭에서 다른 계정으로 로그인했으면 합치지 않고 그쪽 내용으로 바꾼다.
 */
import { useEffect } from 'react';
import { asLibrary, mergeLibrary, sameLibrary } from './librarySync';
import { applyPrefs, asPrefs, emptyPrefs, localPrefs, mergePrefs, samePrefs } from './prefsSync';
import { enterSpace, localLibrary, markSpace } from './space';
import { CLEARED_KEY, MEASURED_KEY } from '../player/loudnessMeter';
import { useAuth } from '../store/auth';
import { useLibrary, type Space } from '../store/library';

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

/** 다른 탭이 저장한 것이 지금 이 탭의 보관함과 다른 계정의 것인지 */
const otherAccount = (theirs: Space | undefined, ours: Space) => !!theirs?.id && !!ours.id && theirs.id !== ours.id;

export function useTabSync() {
  useEffect(() => {
    const apply = (key: string | null, raw: string | null) => {
      if (!raw) return;
      const ours = useLibrary.getState().space;
      if (key === 'om-library') {
        const state = stateOf(raw);
        const theirs = state?.space as Space | undefined;
        if (theirs && otherAccount(theirs, ours)) {
          if (theirs.at > ours.at) enterSpace(theirs, asLibrary(state), emptyPrefs());
          // 전 계정의 내용을 늦게 저장한 탭: 지금 계정의 것으로 되돌려 쓴다 (그 탭은 그것을 보고 바뀐다)
          else markSpace({ ...ours });
          return;
        }
        const local = localLibrary();
        const merged = mergeLibrary(local, asLibrary(state));
        if (!sameLibrary(merged, local)) useLibrary.getState().replaceAll(merged);
        if (theirs?.id && !ours.id) markSpace(theirs);
      } else if (key === 'om-ui') {
        const { space, ...prefs } = stateOf(raw) ?? {};
        if (otherAccount(space as Space | undefined, ours)) {
          if ((space as Space).at < ours.at) markSpace({ ...ours });
          return;
        }
        mergeOtherPrefs(prefs);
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

/**
 * 보관함의 주인. 이 브라우저에 있는 보관함과 설정이 어느 계정의 것인지 기억해서, 다른 계정으로 로그인해도 섞이지 않게 한다.
 *
 * - 아직 주인이 없는 보관함(로그인한 적 없음): 처음 로그인한 계정의 것이 되고, 그 계정의 보관함과 합친다
 * - 주인과 같은 계정으로 다시 로그인: 그동안 바뀐 것을 합친다
 * - 다른 계정으로 로그인: 합치지 않고 그 계정의 보관함으로 바꾼다. 전 계정에 아직 서버로 올리지 못한 변경이 있으면
 *   이 브라우저에 따로 두었다가 그 계정으로 다시 로그인할 때 합친다
 */
import { emptyLibrary } from './librarySync';
import { applyPrefs, emptyPrefs, localPrefs, type Prefs } from './prefsSync';
import { flushStorage } from './storage';
import { useLibrary, type LibraryData, type Space } from '../store/library';
import { useUi } from '../store/ui';

const STASH_KEY = 'om-stash';
type Stash = Record<string, { library: LibraryData; prefs: Prefs }>;

function readStash(): Stash {
  try {
    return (JSON.parse(localStorage.getItem(STASH_KEY) ?? '{}') as Stash | null) ?? {};
  } catch {
    return {};
  }
}
function writeStash(s: Stash): boolean {
  try {
    if (Object.keys(s).length) localStorage.setItem(STASH_KEY, JSON.stringify(s));
    else localStorage.removeItem(STASH_KEY);
    return true;
  } catch {
    return false;
  }
}

export const localLibrary = (): LibraryData => {
  const s = useLibrary.getState();
  return { saved: s.saved, playlists: s.playlists, liked: s.liked, deleted: s.deleted };
};

/** 동기화 결과를 반영하는 중인지 (그 변경을 사용자가 바꾼 것으로 보고 다시 저장하지 않게) */
let quiet = false;
export const isQuiet = () => quiet;
export function quietly(fn: () => void) {
  const before = quiet;
  quiet = true;
  try {
    fn();
  } finally {
    quiet = before;
  }
}

/** 주인 표시만 바꾸고 설정 쪽에도 같은 표시를 남긴다 */
export function markSpace(space: Space) {
  useLibrary.getState().setSpace(space);
  useUi.setState({});
}

/** 보관함과 설정을 통째로 바꾼다 (합치지 않음) */
export function enterSpace(space: Space, library: LibraryData, prefs: Prefs) {
  quietly(() => {
    useLibrary.getState().replaceAll(library);
    markSpace(space);
    applyPrefs(localPrefs(), prefs);
  });
}

/** 로그인한 계정의 보관함으로 맞춘다. 전 계정의 변경을 보관하지 못했으면 false */
export function ensureSpace(userId: string): boolean {
  const { space } = useLibrary.getState();
  if (space.id === userId) return true;
  const at = Date.now();
  if (space.id === null) {
    quietly(() => markSpace({ id: userId, at, unsynced: true }));
    return true;
  }

  const stash = readStash();
  let kept = true;
  if (space.unsynced) {
    stash[space.id] = { library: localLibrary(), prefs: localPrefs() };
    kept = writeStash(stash);
  }
  const mine = stash[userId];
  enterSpace({ id: userId, at, unsynced: !!mine }, mine?.library ?? emptyLibrary(), mine?.prefs ?? emptyPrefs());
  // 다른 탭이 두 계정의 것을 섞지 않도록 바로 저장하고, 옮긴 다음에 보관본을 지운다
  flushStorage();
  if (mine) {
    delete stash[userId];
    writeStash(stash);
  }
  return kept;
}

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Track } from '../../shared/types';
import { isSpotifyId } from '../../shared/links';
import { api, ApiError } from '../lib/api';
import { shuffleArray, uid } from '../lib/format';
import { syncQueue, trackKey } from '../lib/queueSync';
import { lazyStorage, onLeave } from '../lib/storage';
import type { Engine, EngineState } from '../player/engine';
import { toast } from './ui';

export interface QueueItem {
  uid: string;
  track: Track;
  /** 재생목록에서 온 곡이면 그 재생목록 경로 (원본이 바뀌면 대기열에도 반영하기 위해) */
  from?: string;
}

/** 원본 재생목록 변경을 대기열에 반영한 결과 */
export interface SyncResult {
  added: number;
  removed: number;
  reordered: boolean;
}

export type Repeat = 'off' | 'all' | 'one';
export type Status = 'idle' | 'loading' | 'playing' | 'paused' | 'buffering' | 'ended';

export interface PlaySource {
  title: string;
  /** 앱 내부 경로 (재생 중인 출처 클릭 시 이동) */
  path?: string;
}

interface PlayerState {
  queue: QueueItem[];
  index: number;
  source: PlaySource | null;
  /** 셔플 모드 (재생목록을 바꿔도 유지된다) */
  shuffle: boolean;
  /** 셔플 전 순서(uid) — 셔플 해제 시 복원 */
  originalOrder: string[] | null;
  /** 재생 중인 재생목록 원본에서 마지막으로 본 곡 순서. 원본이 바뀌었는지 이것과 비교한다 */
  sourceKeys: string[] | null;
  repeat: Repeat;
  status: Status;
  position: number;
  duration: number;
  volume: number;
  muted: boolean;
  /** 실제로 재생 중인 영상 ID (노래/동영상 전환으로 곡의 다른 버전을 틀 수 있다) */
  playingId: string | null;

  current: () => QueueItem | undefined;
  /**
   * 대기열을 새로 만들고 재생한다.
   * - opts.shuffle: true면 셔플 모드를 켠다 (생략하면 현재 셔플 모드를 따른다)
   * - opts.randomStart: 셔플 중일 때 첫 곡도 무작위로 고른다 (재생/셔플 버튼). 없으면 startIndex 곡이 먼저 재생된다.
   */
  playTracks: (
    tracks: Track[],
    startIndex?: number,
    source?: PlaySource | null,
    opts?: { shuffle?: boolean; randomStart?: boolean; autoplay?: boolean },
  ) => void;
  playNext: (tracks: Track[]) => void;
  addToQueue: (tracks: Track[]) => void;
  removeFromQueue: (uid: string) => void;
  moveInQueue: (from: number, to: number) => void;
  jumpTo: (uid: string) => void;
  clearQueue: () => void;
  togglePlay: () => void;
  play: () => void;
  pause: () => void;
  next: () => void;
  prev: () => void;
  seek: (seconds: number) => void;
  seekBy: (delta: number) => void;
  setVolume: (v: number) => void;
  toggleMute: () => void;
  cycleRepeat: () => void;
  toggleShuffle: () => void;
  /** 다음 곡으로 크로스페이드 (엔진이 지원하지 않으면 바로 다음 곡) */
  crossfadeNext: (seconds: number) => void;
  /** 같은 곡의 다른 버전(노래 ↔ 뮤직비디오)으로 바꿔 튼다. mapTime은 지금 위치 → 새 영상 위치 */
  switchSource: (videoId: string, duration?: number, mapTime?: (t: number) => number) => void;
  /**
   * 원본 재생목록(path)의 최신 곡 목록을 대기열에 반영한다 (추가·삭제·순서 변경).
   * 지금 재생 중인 곡은 원본에서 빠져도 끝까지 재생한다. 바뀐 게 없으면 null
   */
  syncFromSource: (path: string, latest: Track[]) => SyncResult | null;

  /* 엔진 → 스토어 */
  _onEngineState: (s: EngineState) => void;
  _onEngineError: (code: number) => void;
  _tick: () => void;
}

let engine: Engine | null = null;

/**
 * 사용자가 재생을 원하는 상태인지. 모바일 브라우저는 화면이 꺼지거나 다른 앱으로 가면 영상을 멈추는데,
 * 그런 '저절로 멈춤'과 사용자가 누른 일시정지를 구분해서 저절로 멈춘 경우만 다시 재생한다.
 * 곡을 찾거나 불러오는 중에 누른 재생·일시정지도 여기에 남아서, 준비가 끝났을 때 그대로 따른다.
 */
let wantPlay = false;
export const isUserPaused = () => !wantPlay;
/** 불러오는 중에 멈춘 곡이 뒤늦게 재생을 시작하면 다시 멈출 때까지의 시각 */
let holdUntil = 0;
/** 곡을 불러올 때마다 늘어나는 번호 (이전에 부탁한 곡 찾기 결과 무시) */
let loadSeq = 0;

/** 곡 → 실제로 틀 영상. 노래/동영상 설정에 따라 바깥(useAudioVersion)에서 바꿔 끼운다 */
export type SourceResolver = (track: Track) => { videoId: string; duration?: number };
let resolveSource: SourceResolver = (t) => ({ videoId: t.videoId, duration: t.duration });
export function setSourceResolver(fn: SourceResolver) {
  resolveSource = fn;
}
export const sourceOf = (t: Track) => resolveSource(t);
let consecutiveErrors = 0;

/** YouTube 플레이어에는 없는 오류 코드: Spotify 곡과 같은 곡을 YouTube Music에서 찾지 못함 */
export const NOT_FOUND_ERROR = -404;

/**
 * Spotify 곡은 재생할 수 없어서 YouTube Music에서 같은 곡을 찾아 대신 튼다.
 * 찾으면 대기열의 곡 정보를 YouTube 곡으로 바꿔서(제목·가수는 Spotify 그대로) 이후로는 일반 곡처럼 다룬다.
 */
const matching = new Map<string, Promise<Track | null>>();
function matchSpotify(track: Track): Promise<Track | null> {
  let p = matching.get(track.videoId);
  if (!p) {
    p = api
      .match({ title: track.title, artist: (track.artists ?? []).map((a) => a.name).join(', '), duration: track.duration })
      .then((yt) =>
        yt
          ? {
              ...track,
              videoId: yt.videoId,
              sourceId: track.videoId,
              isVideo: yt.isVideo,
              duration: yt.duration ?? track.duration,
              thumbnail: track.thumbnail || yt.thumbnail,
              album: track.album ?? yt.album,
              artists: (track.artists ?? []).length ? track.artists : yt.artists,
            }
          : null,
      )
      .catch((err) => {
        matching.delete(track.videoId);
        throw err;
      });
    matching.set(track.videoId, p);
  }
  return p;
}

/**
 * 탐색 처리.
 * YouTube 플레이어는 seekTo 직후 한동안 예전 재생 시간을 돌려주기 때문에,
 * 그 값을 그대로 쓰면 화면이 뒤로 튀고 연속 탐색(방향키 연타)이 예전 위치 기준으로 계산된다.
 * - 화면 위치는 목표 위치로 즉시 바꾸고
 * - 실제 seek는 연타가 멈춘 뒤 한 번만 보내며
 * - 플레이어가 목표 근처에 도착할 때까지(최대 2.5초) 플레이어가 주는 시간을 무시한다.
 */
let pendingSeek: { target: number; sentAt: number } | null = null;
let seekTimer: ReturnType<typeof setTimeout> | null = null;
const SEEK_DEBOUNCE_MS = 140;

function cancelPendingSeek() {
  if (seekTimer) clearTimeout(seekTimer);
  seekTimer = null;
  pendingSeek = null;
}

export function attachEngine(e: Engine) {
  engine = e;
}

const toItems = (tracks: Track[], from?: string): QueueItem[] => tracks.map((track) => ({ uid: uid(), track, ...(from ? { from } : {}) }));

/** first를 맨 앞에 두고 나머지를 무작위로 섞는다 */
function shuffleWithFirst(items: QueueItem[], first: QueueItem | undefined): QueueItem[] {
  if (!first) return shuffleArray(items);
  return [first, ...shuffleArray(items.filter((i) => i.uid !== first.uid))];
}

const POSITION_KEY = 'om-position';

/**
 * 저장할 대기열. 보통은 전부 저장하고, 아주 길면 지금 곡 주변만 남긴다.
 * (바뀌지 않았으면 같은 객체를 돌려줘서 다시 저장하지 않게 한다)
 */
const MAX_SAVED = 3000;
let savedCache: { queue: QueueItem[]; index: number; out: { queue: QueueItem[]; index: number } } | null = null;
function savedQueue(queue: QueueItem[], index: number) {
  if (queue.length <= MAX_SAVED) return { queue, index };
  if (savedCache?.queue !== queue || savedCache.index !== index) {
    const from = Math.min(Math.max(0, index - 500), queue.length - MAX_SAVED);
    savedCache = { queue, index, out: { queue: queue.slice(from, from + MAX_SAVED), index: index - from } };
  }
  return savedCache.out;
}

export const usePlayer = create<PlayerState>()(
  persist(
    (set, get) => {
      /** 대기열의 Spotify 곡을 YouTube 곡으로 바꾼다. 못 찾으면 false */
      const resolveItem = async (uid: string): Promise<boolean> => {
        const item = get().queue.find((q) => q.uid === uid);
        if (!item || !isSpotifyId(item.track.videoId)) return !!item;
        const found = await matchSpotify(item.track);
        if (!found) return false;
        set({ queue: get().queue.map((q) => (q.uid === uid ? { ...q, track: found } : q)) });
        return true;
      };

      /** 다음 몇 곡을 미리 찾아 둔다 (곡 사이에 기다리지 않게, 썸네일도 채워지게) */
      const prefetch = () => {
        const { queue, index } = get();
        for (const q of queue.slice(index + 1, index + 3)) {
          if (isSpotifyId(q.track.videoId)) resolveItem(q.uid).catch(() => {});
        }
      };

      /** 현재 인덱스의 곡을 엔진에 로드 */
      const loadCurrent = (autoplay = true, start = 0) => {
        const item = get().queue[get().index];
        const seq = ++loadSeq;
        wantPlay = autoplay;
        holdUntil = 0;
        if (!item) {
          set({ status: 'idle', position: 0, duration: 0 });
          return;
        }
        if (isSpotifyId(item.track.videoId)) {
          // YouTube Music에서 같은 곡을 찾은 뒤 다시 로드
          engine?.pause();
          set({ status: autoplay ? 'loading' : 'paused', position: start, duration: item.track.duration ?? 0, playingId: null });
          const stale = () => seq !== loadSeq || get().queue[get().index]?.uid !== item.uid;
          resolveItem(item.uid)
            .then((ok) => {
              if (stale()) return;
              // 찾는 동안 누른 재생·일시정지와 옮긴 위치를 따른다
              if (ok) loadCurrent(wantPlay, get().position);
              else get()._onEngineError(NOT_FOUND_ERROR);
            })
            .catch((err) => {
              if (stale()) return;
              if (err instanceof ApiError && err.status === 0) {
                // 네트워크가 끊긴 것: 다음 곡도 못 찾을 테니 넘기지 않고 멈춘다 (재생을 누르면 다시 찾는다)
                wantPlay = false;
                set({ status: 'idle' });
                toast(err.message);
              } else get()._onEngineError(NOT_FOUND_ERROR);
            });
          return;
        }
        cancelPendingSeek();
        const src = resolveSource(item.track);
        const dur = src.duration ?? item.track.duration;
        set({ status: autoplay ? 'loading' : 'paused', position: start, duration: dur ?? 0, playingId: src.videoId });
        engine?.load(src.videoId, { autoplay, start, durationHint: dur });
        prefetch();
      };

      const goTo = (index: number, autoplay = true) => {
        set({ index });
        loadCurrent(autoplay);
      };

      /** '모두 반복'으로 한 바퀴를 다 돌았을 때: 셔플 중이면 새 순서로 다시 섞는다 */
      const reshuffleForNextRound = () => {
        const s = get();
        if (s.shuffle && s.queue.length > 2) {
          const last = s.queue[s.queue.length - 1];
          let queue = shuffleArray(s.queue);
          // 방금 들은 곡이 바로 다시 나오지 않게
          if (queue[0].uid === last.uid) queue = [...queue.slice(1), queue[0]];
          set({ queue });
        }
      };

      const wrapAround = () => {
        reshuffleForNextRound();
        goTo(0);
      };

      return {
        queue: [],
        index: 0,
        source: null,
        shuffle: false,
        originalOrder: null,
        sourceKeys: null,
        repeat: 'off',
        status: 'idle',
        position: 0,
        duration: 0,
        volume: 100,
        muted: false,
        playingId: null,

        current: () => get().queue[get().index],

        playTracks: (tracks, startIndex = 0, source = null, opts = {}) => {
          if (!tracks.length) return;
          let items = toItems(tracks, source?.path);
          let index = Math.min(Math.max(0, startIndex), items.length - 1);
          const shuffle = opts.shuffle ?? get().shuffle;
          let originalOrder: string[] | null = null;
          if (shuffle) {
            originalOrder = items.map((i) => i.uid);
            items = shuffleWithFirst(items, opts.randomStart ? undefined : items[index]);
            index = 0;
          }
          consecutiveErrors = 0;
          set({ queue: items, index, source, shuffle, originalOrder, sourceKeys: source?.path ? tracks.map(trackKey) : null });
          loadCurrent(opts.autoplay ?? true);
        },

        playNext: (tracks) => {
          if (!tracks.length) return;
          const s = get();
          if (!s.queue.length) return get().playTracks(tracks);
          const items = toItems(tracks);
          const queue = [...s.queue.slice(0, s.index + 1), ...items, ...s.queue.slice(s.index + 1)];
          set({
            queue,
            originalOrder: s.originalOrder ? [...s.originalOrder, ...items.map((i) => i.uid)] : null,
          });
          toast(tracks.length > 1 ? `${tracks.length}곡을 다음에 재생합니다` : '다음 곡으로 재생됩니다');
        },

        addToQueue: (tracks) => {
          if (!tracks.length) return;
          const s = get();
          if (!s.queue.length) return get().playTracks(tracks);
          const items = toItems(tracks);
          const queue = [...s.queue, ...items];
          set({
            queue,
            originalOrder: s.originalOrder ? [...s.originalOrder, ...items.map((i) => i.uid)] : null,
          });
          toast(tracks.length > 1 ? `${tracks.length}곡을 현재 재생목록에 추가했습니다` : '현재 재생목록에 추가되었습니다');
        },

        removeFromQueue: (id) => {
          const s = get();
          const i = s.queue.findIndex((q) => q.uid === id);
          if (i < 0) return;
          const queue = s.queue.filter((q) => q.uid !== id);
          const originalOrder = s.originalOrder?.filter((u) => u !== id) ?? null;
          if (i < s.index) {
            set({ queue, index: s.index - 1, originalOrder });
          } else if (i === s.index) {
            if (!queue.length) {
              engine?.pause();
              wantPlay = false;
              set({ queue, index: 0, originalOrder, status: 'idle', position: 0, duration: 0 });
              return;
            }
            const index = Math.min(i, queue.length - 1);
            const wasPlaying = s.status === 'playing' || s.status === 'loading' || s.status === 'buffering';
            set({ queue, index, originalOrder });
            loadCurrent(wasPlaying);
          } else {
            set({ queue, originalOrder });
          }
        },

        moveInQueue: (from, to) => {
          const s = get();
          if (from === to || from < 0 || to < 0 || from >= s.queue.length || to >= s.queue.length) return;
          const currentUid = s.queue[s.index]?.uid;
          const queue = s.queue.slice();
          const [moved] = queue.splice(from, 1);
          queue.splice(to, 0, moved);
          set({ queue, index: Math.max(0, queue.findIndex((q) => q.uid === currentUid)) });
        },

        jumpTo: (id) => {
          const i = get().queue.findIndex((q) => q.uid === id);
          if (i < 0) return;
          if (i === get().index) return get().togglePlay();
          consecutiveErrors = 0;
          goTo(i);
        },

        clearQueue: () => {
          engine?.pause();
          wantPlay = false;
          set({ queue: [], index: 0, status: 'idle', position: 0, duration: 0, source: null, originalOrder: null, sourceKeys: null });
        },

        togglePlay: () => {
          const s = get();
          if (!s.queue.length) return;
          if (s.status === 'playing' || s.status === 'buffering' || s.status === 'loading') get().pause();
          else get().play();
        },

        play: () => {
          const s = get();
          if (!s.queue.length) return;
          if (s.status === 'idle' || s.status === 'ended' || !s.playingId) {
            // 새로고침 후 복원된 상태이거나, 끝났거나, 아직 틀 영상을 찾지 못한 상태 → 다시 로드
            loadCurrent(true, s.status === 'ended' ? 0 : s.position);
            return;
          }
          wantPlay = true;
          holdUntil = 0;
          engine?.play();
        },

        pause: () => {
          const { status } = get();
          wantPlay = false;
          engine?.pause();
          if (status === 'loading' || status === 'buffering') {
            // 아직 소리가 나기 전이면 플레이어가 '멈춤'을 알려 주지 않을 수 있다
            holdUntil = Date.now() + 3000;
            set({ status: 'paused' });
          }
        },

        next: () => {
          const s = get();
          if (!s.queue.length) return;
          consecutiveErrors = 0;
          if (s.index < s.queue.length - 1) return goTo(s.index + 1);
          if (s.repeat !== 'off') return wrapAround();
          toast('재생목록의 마지막 곡입니다');
        },

        prev: () => {
          const s = get();
          if (!s.queue.length) return;
          if (s.position > 3 || s.index === 0) {
            get().seek(0);
            if (s.status === 'ended' || s.status === 'idle') loadCurrent(true);
            return;
          }
          consecutiveErrors = 0;
          goTo(s.index - 1);
        },

        seek: (seconds) => {
          const d = get().duration;
          const t = Math.max(0, d ? Math.min(seconds, d - 0.5) : seconds);
          if (get().status === 'idle') {
            set({ position: t });
            loadCurrent(false, t);
            return;
          }
          pendingSeek = { target: t, sentAt: 0 };
          if (seekTimer) clearTimeout(seekTimer);
          seekTimer = setTimeout(() => {
            seekTimer = null;
            if (!pendingSeek) return;
            pendingSeek.sentAt = Date.now();
            engine?.seek(pendingSeek.target);
          }, SEEK_DEBOUNCE_MS);
          // 곡 끝부분으로 옮기면 이 순간 바로 다음 곡으로 넘어갈 수 있다. 위의 예약보다 늦게 바꿔야 그 예약이 함께 취소된다
          set({ position: t });
        },

        seekBy: (delta) => get().seek(get().position + delta),

        setVolume: (v) => {
          const volume = Math.round(Math.min(100, Math.max(0, v)));
          set({ volume, muted: volume === 0 });
          engine?.setVolume(volume);
          engine?.setMuted(volume === 0);
        },

        toggleMute: () => {
          const s = get();
          const muted = !s.muted;
          const volume = !muted && s.volume === 0 ? 50 : s.volume;
          set({ muted, volume });
          engine?.setVolume(volume);
          engine?.setMuted(muted);
        },

        cycleRepeat: () => {
          const order: Repeat[] = ['off', 'all', 'one'];
          const repeat = order[(order.indexOf(get().repeat) + 1) % order.length];
          set({ repeat });
          toast(repeat === 'off' ? '반복 사용 안함' : repeat === 'all' ? '모두 반복' : '한 곡 반복');
        },

        toggleShuffle: () => {
          const s = get();
          if (!s.queue.length) {
            set({ shuffle: !s.shuffle });
            return;
          }
          const current = s.queue[s.index];
          if (!s.shuffle) {
            // 지금 곡을 맨 앞에 두고, 이미 들은 곡을 포함한 나머지 전체를 섞는다
            set({
              shuffle: true,
              originalOrder: s.queue.map((q) => q.uid),
              queue: shuffleWithFirst(s.queue, current),
              index: 0,
            });
          } else {
            const byUid = new Map(s.queue.map((q) => [q.uid, q]));
            const restored: QueueItem[] = [];
            for (const id of s.originalOrder ?? []) {
              const item = byUid.get(id);
              if (item) {
                restored.push(item);
                byUid.delete(id);
              }
            }
            restored.push(...byUid.values());
            set({
              shuffle: false,
              originalOrder: null,
              queue: restored,
              index: Math.max(0, restored.findIndex((q) => q.uid === current?.uid)),
            });
          }
        },

        crossfadeNext: (seconds) => {
          const s = get();
          if (!s.queue.length) return;
          if (!engine?.crossfade) return get().next();
          let nextIndex = s.index + 1;
          if (nextIndex >= s.queue.length) {
            if (s.repeat === 'off') return;
            reshuffleForNextRound();
            nextIndex = 0;
          }
          const item = get().queue[nextIndex];
          // 아직 YouTube에서 찾지 못한 Spotify 곡은 크로스페이드 없이 넘어간다
          if (isSpotifyId(item.track.videoId)) return goTo(nextIndex);
          cancelPendingSeek();
          consecutiveErrors = 0;
          loadSeq++;
          wantPlay = true;
          holdUntil = 0;
          const src = resolveSource(item.track);
          const dur = src.duration ?? item.track.duration;
          set({ index: nextIndex, position: 0, duration: dur ?? 0, status: 'loading', playingId: src.videoId });
          engine.crossfade(src.videoId, seconds, { durationHint: dur });
          prefetch();
        },

        switchSource: (videoId, duration, mapTime) => {
          const s = get();
          if (!engine || s.playingId === videoId || !s.queue[s.index]) return;
          const playing = s.status === 'playing' || s.status === 'buffering' || s.status === 'loading';
          const pos = mapTime ? mapTime(s.position) : s.position;
          const start = Math.max(0, Math.min(pos, (duration ?? Infinity) - 1));
          cancelPendingSeek();
          set({ playingId: videoId, position: start, ...(duration ? { duration } : {}), status: playing ? 'loading' : s.status });
          engine.load(videoId, { autoplay: playing, start, durationHint: duration });
        },

        syncFromSource: (path, latest) => {
          const r = syncQueue(get(), path, latest);
          // 재생은 그대로 이어진다
          if (r) set(r.patch);
          return r?.result ?? null;
        },

        _onEngineState: (state) => {
          if (!wantPlay && Date.now() < holdUntil && (state === 'playing' || state === 'buffering')) {
            // 불러오는 중에 멈췄는데 뒤늦게 시작함
            engine?.pause();
            return;
          }
          switch (state) {
            case 'playing': {
              wantPlay = true;
              consecutiveErrors = 0;
              const d = engine?.getDuration() ?? 0;
              set({ status: 'playing', ...(d > 0 ? { duration: d } : {}) });
              break;
            }
            case 'paused':
              set({ status: 'paused' });
              break;
            case 'buffering':
              set({ status: 'buffering' });
              break;
            case 'cued':
              if (get().status === 'loading') set({ status: 'paused' });
              break;
            case 'ended': {
              const s = get();
              if (s.repeat === 'one') {
                engine?.seek(0);
                engine?.play();
                return;
              }
              if (s.index < s.queue.length - 1) return goTo(s.index + 1);
              if (s.repeat === 'all') return wrapAround();
              set({ status: 'ended', position: s.duration });
              break;
            }
            default:
              break;
          }
        },

        _onEngineError: (code) => {
          const s = get();
          const item = s.current();
          // 재생하려던 게 아니면(새로고침 뒤 준비만 하던 곡) 조용히 두고, 재생을 누를 때 다시 시도한다
          if (!wantPlay) {
            set({ status: 'idle' });
            return;
          }
          const stop = () => {
            wantPlay = false;
            set({ status: 'idle' });
          };
          const reason =
            code === NOT_FOUND_ERROR
              ? 'YouTube Music에서 같은 곡을 찾지 못했습니다'
              : code === 101 || code === 150 || code === 153
              ? '소유자가 다른 웹사이트에서의 재생을 허용하지 않은 곡입니다'
              : code === 100
                ? '삭제되었거나 비공개인 곡입니다'
                : '재생할 수 없는 곡입니다';
          toast(`${item ? `'${item.track.title}': ` : ''}${reason}`);
          consecutiveErrors++;
          if (consecutiveErrors >= Math.min(8, s.queue.length)) {
            stop();
            if (s.queue.length > 1) toast('연속으로 재생할 수 없는 곡이 많아 재생을 멈췄습니다');
            return;
          }
          const last = s.index >= s.queue.length - 1;
          if (last && s.repeat !== 'all') return stop();
          // 안내를 읽을 틈을 두고 넘어간다. 그 사이 사용자가 다른 곡으로 옮겼으면 그대로 둔다
          setTimeout(() => {
            if (get().queue[get().index]?.uid !== item?.uid) return;
            if (!wantPlay) set({ status: 'idle' });
            else if (get().index >= get().queue.length - 1) wrapAround();
            else goTo(get().index + 1);
          }, 600);
        },

        _tick: () => {
          if (!engine) return;
          const s = get();
          if (s.status !== 'playing' && s.status !== 'buffering') return;
          const position = engine.getTime();
          const d = engine.getDuration();
          const durationPatch = d > 0 && Math.abs(d - s.duration) > 0.5 ? { duration: d } : {};
          if (pendingSeek) {
            // 아직 seek를 보내기 전이거나, 플레이어가 목표 위치에 도착하기 전이면 화면 위치를 유지
            const arrived = pendingSeek.sentAt > 0 && Math.abs(position - pendingSeek.target) < 1.5;
            const timedOut = pendingSeek.sentAt > 0 && Date.now() - pendingSeek.sentAt > 2500;
            if (!arrived && !timedOut) {
              if (Object.keys(durationPatch).length) set(durationPatch);
              return;
            }
            pendingSeek = null;
          }
          set({ position, ...durationPatch });
        },
      };
    },
    {
      name: 'om-player',
      version: 1,
      storage: lazyStorage(),
      partialize: (s) => ({
        ...savedQueue(s.queue, s.index),
        source: s.source,
        shuffle: s.shuffle,
        originalOrder: s.originalOrder,
        sourceKeys: s.sourceKeys,
        repeat: s.repeat,
        volume: s.volume,
        muted: s.muted,
        duration: s.duration,
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        try {
          state.position = Number(localStorage.getItem(POSITION_KEY)) || 0;
        } catch {
          /* noop */
        }
        state.status = 'idle';
      },
    },
  ),
);

/** 재생 위치는 자주 바뀌므로 별도 키에 가끔 저장한다 */
const savePosition = () => {
  try {
    localStorage.setItem(POSITION_KEY, String(Math.floor(usePlayer.getState().position)));
  } catch {
    /* noop */
  }
};
let lastSaved = 0;
usePlayer.subscribe((s, prev) => {
  const now = Date.now();
  // 곡이 바뀌면 바로 저장한다 (새로고침했을 때 이전 곡의 위치에서 시작하지 않게)
  if (now - lastSaved < 3000 && s.index === prev.index && s.queue === prev.queue) return;
  lastSaved = now;
  savePosition();
});
onLeave(savePosition);

export const player = () => usePlayer.getState();

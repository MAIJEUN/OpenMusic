import { useEffect } from 'react';
import type { Counterpart, Track } from '../../shared/types';
import { api } from '../lib/api';
import { skipSegments } from '../lib/sponsorblock';
import { setSourceResolver, usePlayer } from '../store/player';
import { isVersionOff, useUi } from '../store/ui';

/**
 * YouTube Music처럼 '노래'를 고르면 노래(음원) 버전, '동영상'을 고르면 뮤직비디오를 튼다.
 * 곡마다 짝이 되는 다른 버전과 두 영상의 시간 대응을 받아 두고, 재생할 영상을 바꿔 끼운다.
 */

const cache = new Map<string, Counterpart | null>();
const pending = new Map<string, Promise<Counterpart | null>>();

/**
 * 시간 대응표가 없을 때 뮤직비디오와 노래의 시간 차이(= 뮤직비디오 인트로 길이)를 추정한다.
 * 가사 자동 싱크와 같은 값을 써서, 노래 ↔ 동영상 전환 때도 같은 부분부터 이어서 튼다.
 * 1) SponsorBlock '노래가 아닌 구간'이 영상 맨 앞에 있으면 그 끝
 * 2) 영상 끝의 노래 아닌 구간(아웃트로) 시작 지점 − 노래 길이
 */
async function withEstimatedSegments(selfId: string, cp: Counterpart | null): Promise<Counterpart | null> {
  if (!cp || cp.segments.length || cp.self === cp.other.kind) return cp;
  const selfIsVideo = cp.self === 'video';
  const videoId = selfIsVideo ? selfId : cp.other.videoId;
  const videoDur = selfIsVideo ? cp.selfDuration : cp.other.duration;
  const songDur = selfIsVideo ? cp.other.duration : cp.selfDuration;
  const segs = await skipSegments(videoId);
  let shift: number | null = null;
  const intro = segs.find((g) => g.start < 2 && g.category === 'music_offtopic');
  if (intro) shift = intro.end;
  else if (songDur && videoDur) {
    const outro = segs.find((g) => g.start > 10 && g.end >= videoDur - 1.5);
    const guess = outro ? outro.start - songDur : NaN;
    if (guess > 0.5 && guess < 60) shift = guess;
  }
  if (shift === null) return cp;
  const duration = songDur ?? 24 * 3600;
  return {
    ...cp,
    estimated: true,
    segments: [selfIsVideo ? { self: shift, other: 0, duration } : { self: 0, other: shift, duration }],
  };
}

function fetchCounterpart(videoId: string): Promise<Counterpart | null> {
  // 사용자가 '다른 곡이 나와요'로 전환을 끈 곡
  if (isVersionOff(videoId)) return Promise.resolve(null);
  // SoundCloud·Spotify 곡은 노래/동영상 짝이 없다
  if (videoId.includes(':')) return Promise.resolve(null);
  if (cache.has(videoId)) return Promise.resolve(cache.get(videoId)!);
  let p = pending.get(videoId);
  if (!p) {
    p = api
      .counterpart(videoId)
      .then((cp) => withEstimatedSegments(videoId, cp).catch(() => cp))
      .then((cp) => {
        cache.set(videoId, cp);
        return cp;
      })
      // 네트워크 오류는 '짝 없음'으로 기억하지 않고 다음에 다시 묻는다
      .catch(() => null)
      .finally(() => pending.delete(videoId));
    pending.set(videoId, p);
  }
  return p;
}

/** 이미 받아 둔 짝 정보 (없으면 undefined) */
export const cachedCounterpart = (videoId: string) => cache.get(videoId);
export { fetchCounterpart };

/** 지금 설정(노래/동영상)에 맞는 영상 */
function pick(track: Track, cp: Counterpart | null | undefined) {
  if (isVersionOff(track.videoId)) return { videoId: track.videoId, duration: track.duration };
  const want = useUi.getState().npMode === 'song' ? 'song' : 'video';
  if (cp && cp.self !== want && cp.other.kind === want) return { videoId: cp.other.videoId, duration: cp.other.duration };
  return { videoId: track.videoId, duration: track.duration };
}

/** 시간 대응표로 한 영상의 위치를 다른 영상의 위치로 바꾼다 (from: 원래 곡 기준인지) */
export function mapTime(cp: Counterpart, t: number, fromSelf: boolean): number {
  const segs = cp.segments;
  if (!segs.length) return t;
  for (const g of segs) {
    const a = fromSelf ? g.self : g.other;
    const b = fromSelf ? g.other : g.self;
    if (t >= a && t < a + g.duration) return b + (t - a);
  }
  // 대응 구간 밖(인트로·아웃트로)이면 가장 가까운 구간 기준으로 옮긴다
  const first = segs[0];
  const a = fromSelf ? first.self : first.other;
  const b = fromSelf ? first.other : first.self;
  return Math.max(0, b + (t - a));
}

export function useAudioVersion() {
  useEffect(() => {
    setSourceResolver((track) => pick(track, cache.get(track.videoId)));

    let running = 0;
    const sync = async () => {
      const id = ++running;
      const s = usePlayer.getState();
      const item = s.queue[s.index];
      if (!item) return;
      // 다음 곡 짝도 미리 받아 두면 곡이 넘어갈 때 바로 맞는 버전이 나온다
      const nextItem = s.queue[s.index + 1];
      if (nextItem) void fetchCounterpart(nextItem.track.videoId);

      const cp = await fetchCounterpart(item.track.videoId);
      if (id !== running) return;
      const now = usePlayer.getState();
      if (now.queue[now.index]?.uid !== item.uid || !now.playingId) return;
      // 전환을 끈 곡인데 다른 버전을 틀고 있으면 원래 영상으로 (같은 부분부터)
      if (isVersionOff(item.track.videoId)) {
        if (now.playingId !== item.track.videoId) {
          const was = cache.get(item.track.videoId);
          now.switchSource(item.track.videoId, item.track.duration, was ? (t) => mapTime(was, t, false) : undefined);
        }
        return;
      }
      const target = pick(item.track, cp);
      if (target.videoId === now.playingId || !cp) return;
      // 지금 재생 위치를 새 영상의 같은 부분으로 옮긴다.
      // 가사 싱크를 직접 맞춰 둔 값도 반영 (가사 기준으로 두 영상의 실제 시간 차이를 알 수 있다)
      const fromSelf = now.playingId === item.track.videoId;
      const offs = useUi.getState().lyricsOffsets;
      const offFrom = offs[now.playingId] ?? 0;
      const offTo = offs[target.videoId] ?? 0;
      now.switchSource(target.videoId, target.duration, (t) => mapTime(cp, t - offFrom, fromSelf) + offTo);
    };

    let lastUid: string | undefined;
    let hadPlaying = false;
    const unsubPlayer = usePlayer.subscribe((s) => {
      const uid = s.queue[s.index]?.uid;
      // 곡이 바뀌었거나, 새로고침 후 처음으로 영상이 준비됐을 때
      if (uid !== lastUid || (!!s.playingId && !hadPlaying)) {
        lastUid = uid;
        void sync();
      }
      hadPlaying = !!s.playingId;
    });
    const unsubUi = useUi.subscribe((s, prev) => {
      if (s.npMode !== prev.npMode || s.versionOff !== prev.versionOff) void sync();
    });
    void sync();
    return () => {
      unsubPlayer();
      unsubUi();
    };
  }, []);
}

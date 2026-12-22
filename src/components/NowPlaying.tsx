import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { useAsync } from '../hooks/useAsync';
import { useNearbyRange } from '../hooks/useChunkedRange';
import { useMedia } from '../hooks/useMedia';
import { useLinger } from '../hooks/useLinger';
import { MdDragIndicator, MdMusicNote, MdRefresh, MdVisibilityOff, MdKeyboardArrowDown, MdMoreVert, MdPause, MdPlayArrow, MdPlaylistAdd, MdSkipNext, MdSkipPrevious } from 'react-icons/md';
import { flushSync } from 'react-dom';
import { Link, useLocation } from 'react-router-dom';
import type { Counterpart, LyricLine, LyricWord, Lyrics, Track } from '../../shared/types';
import { api } from '../lib/api';
import { skipSegments } from '../lib/sponsorblock';
import { fetchCounterpart, mapTime } from '../player/useAudioVersion';
import { artistNames, formatTime } from '../lib/format';
import { player, usePlayer, type QueueItem } from '../store/player';
import { toast, useUi, type LyricsOverride, type MenuState, type NowPlayingTab } from '../store/ui';
import { Equalizer } from './Equalizer';
import { IconButton } from './IconButton';
import { openMenuFromEvent, saveTracksTo, trackMenuItems } from './menus';
import { CurrentHeart, PlayPauseIcon, ProgressBar, RepeatButton, ShuffleButton } from './PlayerBar';
import { justDragged, SortableList } from './sortable';
import { Thumb } from './Thumb';

const TABS: { id: NowPlayingTab; label: string }[] = [
  { id: 'upnext', label: '다음 트랙' },
  { id: 'lyrics', label: '가사' },
];

/** 노래/동영상 전환으로 다른 곡이 나올 때 끄는 버튼 */
function VersionNote({ track }: { track: Track }) {
  const playingId = usePlayer((s) => s.playingId);
  const off = useUi((s) => (s.versionOff[track.videoId] ?? 0) > 0);
  const set = (v: boolean) => useUi.getState().setVersionOff(track.videoId, v);
  if (off) {
    return (
      <div className="np__version-note">
        이 곡은 노래/동영상 전환을 껐어요 ·{' '}
        <button type="button" onClick={() => set(false)}>
          다시 켜기
        </button>
      </div>
    );
  }
  if (!playingId || playingId === track.videoId) return null;
  return (
    <div className="np__version-note">
      <button
        type="button"
        onClick={() => {
          set(true);
          toast('이 곡은 원래 영상으로만 틀게요', { actionLabel: '실행취소', action: () => set(false) });
        }}
      >
        다른 곡이 나오나요?
      </button>
    </div>
  );
}

export function NowPlaying() {
  const open = useUi((s) => s.nowPlayingOpen);
  const setOpen = useUi((s) => s.setNowPlaying);
  const tab = useUi((s) => s.npTab);
  const setTab = useUi((s) => s.setNpTab);
  const mode = useUi((s) => s.npMode);
  const setMode = useUi((s) => s.setNpMode);
  const setVideoSlot = useUi((s) => s.setVideoSlot);
  const item = usePlayer((s) => s.queue[s.index]);
  // 닫혀 있을 때는 대기열·가사를 그리지 않는다 (닫히는 애니메이션이 끝날 때까지는 남겨 둔다)
  const showPanel = useLinger(open, 350);
  /** '전체 가사'로 보고 있는 곡 (화면을 닫았다 열어도 유지) */
  const [plainFor, setPlainFor] = useState<string | null>(null);

  // 큐가 비면 닫기
  useEffect(() => {
    if (!item && open) setOpen(false);
  }, [item, open, setOpen]);

  // ESC로 닫기
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !useUi.getState().menu && !useUi.getState().dialog) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  const t = item?.track;

  return (
    <div className={`np ${open ? 'np--open' : ''}`} aria-hidden={!open}>
      {t && (
        <>
          <div className="np__bg">
            <Thumb src={t.thumbnail} videoId={t.videoId} size={120} />
          </div>
          <div className="np__layout">
            <div className="np__main">
              <div className="np__mobile-head">
                <IconButton label="닫기" onClick={() => setOpen(false)}>
                  <MdKeyboardArrowDown />
                </IconButton>
              </div>
              <div className="np__mode">
                <div className="np__toggle" role="group" aria-label="재생할 버전">
                  <button type="button" aria-pressed={mode === 'song'} className={mode === 'song' ? 'is-active' : ''} onClick={() => setMode('song')}>
                    노래
                  </button>
                  <button type="button" aria-pressed={mode === 'video'} className={mode === 'video' ? 'is-active' : ''} onClick={() => setMode('video')}>
                    동영상
                  </button>
                </div>
                <VersionNote track={t} />
              </div>
              <div className={`np__art ${mode === 'video' ? 'np__art--video' : ''}`}>
                {mode === 'video' ? (
                  <div className="np__video-slot" ref={setVideoSlot} />
                ) : (
                  <Thumb src={t.thumbnail} videoId={t.videoId} size={720} className="np__cover" />
                )}
              </div>

              {/* 모바일용 정보 + 컨트롤 */}
              <div className="np__mobile-info">
                <div className="np__mobile-title-row">
                  <div className="np__mobile-text">
                    <div className="np__mobile-title">{t.title}</div>
                    <div className="np__mobile-artist">{artistNames(t.artists)}</div>
                  </div>
                  <CurrentHeart />
                </div>
                <ProgressBar className="np__mobile-progress" />
                <MobileTimes />
                <div className="np__mobile-controls">
                  <ShuffleButton />
                  <IconButton label="이전 곡" size="lg" onClick={() => player().prev()}>
                    <MdSkipPrevious />
                  </IconButton>
                  <button type="button" className="np__big-play" aria-label="재생/일시중지" onClick={() => player().togglePlay()}>
                    <PlayPauseIcon />
                  </button>
                  <IconButton label="다음 곡" size="lg" onClick={() => player().next()}>
                    <MdSkipNext />
                  </IconButton>
                  <RepeatButton />
                </div>
              </div>
            </div>

            <div className="np__side">
              <div className="np__tabs" role="tablist">
                {TABS.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    role="tab"
                    aria-selected={tab === x.id}
                    className={`np__tab ${tab === x.id ? 'np__tab--active' : ''}`}
                    onClick={() => setTab(x.id)}
                  >
                    {x.label}
                  </button>
                ))}
              </div>
              <div className={`np__panel ${tab === 'lyrics' ? 'np__panel--lyrics' : ''}`}>
                {showPanel && tab === 'upnext' && <UpNextPanel onClose={() => setOpen(false)} />}
                {showPanel && tab === 'lyrics' && (
                  <LyricsPanel key={t.videoId} track={t} plain={plainFor === t.videoId} onPlain={(v) => setPlainFor(v ? t.videoId : null)} />
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function MobileTimes() {
  const position = usePlayer((s) => s.position);
  const duration = usePlayer((s) => s.duration);
  return (
    <div className="np__mobile-times">
      <span>{formatTime(position)}</span>
      <span>{formatTime(duration)}</span>
    </div>
  );
}

/* ------------------------------ 다음 트랙 ------------------------------ */

/** 대기열 줄 높이. global.css의 .queue-item과 같아야 한다 */
const QUEUE_ROW_H = 56;

function UpNextPanel({ onClose }: { onClose: () => void }) {
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const source = usePlayer((s) => s.source);
  const location = useLocation();
  const listRef = useRef<HTMLDivElement>(null);
  // 좁은 화면에서는 목록이 화면 전체와 함께 스크롤되어 지금 곡으로 맞춰 줄 수 없다. 지난 곡을 접어서 지금 곡부터 보이게 한다
  const narrow = useMedia('(max-width: 640px)');
  const [showPast, setShowPast] = useState(false);
  const start = narrow && !showPast ? index : 0;
  const { from, to, above, below } = useNearbyRange(queue.length - start, index - start, QUEUE_ROW_H);
  const ids = useMemo(() => queue.map((q) => q.uid), [queue]);

  // 현재 곡이 보이도록 스크롤 (열 때는 바로, 곡이 넘어갈 때는 부드럽게)
  const opened = useRef(false);
  useLayoutEffect(() => {
    const behavior = opened.current ? 'smooth' : 'instant';
    opened.current = true;
    // 패널 자체가 스크롤 영역일 때만 패널 안에서 스크롤한다 (모바일에서 페이지 전체가 밀리지 않도록)
    const panel = listRef.current?.closest('.np__panel') as HTMLElement | null;
    const el = listRef.current?.querySelector('.queue-item--current') as HTMLElement | null;
    if (!panel || !el || getComputedStyle(panel).overflowY !== 'auto') return;
    const top = el.offsetTop - panel.offsetTop;
    if (top < panel.scrollTop || top + el.offsetHeight > panel.scrollTop + panel.clientHeight) {
      panel.scrollTo({ top: top - 120, behavior });
    }
  }, [index]);

  // 지난 곡을 펼칠 때 지금 곡이 화면에서 같은 자리에 있도록 그만큼 스크롤한다 (지난 곡은 위로 올려서 본다)
  const openPast = () => {
    const at = () => listRef.current?.querySelector('.queue-item--current')?.getBoundingClientRect().top ?? 0;
    const before = at();
    flushSync(() => setShowPast(true));
    const scroller = listRef.current?.closest('.np__layout');
    if (scroller) scroller.scrollTop += at() - before;
  };

  const space = (rows: number, sensor: RefObject<HTMLDivElement | null>, side: string) =>
    rows > 0 && (
      <div className="range-space" style={{ height: rows * QUEUE_ROW_H }} aria-hidden>
        <div ref={sensor} className={`range-sensor range-sensor--${side}`} />
      </div>
    );

  return (
    <div className="upnext" ref={listRef}>
      <div className="upnext__head">
        <div className="upnext__source">
          {source && (
            <>
              <span className="upnext__source-label">재생 중인 출처</span>
              {source.path ? (
                <Link
                  className="upnext__source-title link"
                  to={source.path}
                  onClick={(e) => {
                    // 다른 페이지로 가면 이 화면은 저절로 닫힌다. 이미 그 페이지 위라면 닫기만 한다
                    if (location.pathname + location.search !== source.path) return;
                    e.preventDefault();
                    onClose();
                  }}
                >
                  {source.title}
                </Link>
              ) : (
                <span className="upnext__source-title">{source.title}</span>
              )}
            </>
          )}
        </div>
        {/* 현재 재생목록(대기열)을 내 재생목록으로 저장 */}
        <button
          type="button"
          className="btn btn--outline btn--sm upnext__save"
          disabled={!queue.length}
          onClick={() => saveTracksTo(queue.map((q) => q.track), source?.title)}
        >
          <MdPlaylistAdd /> 저장
        </button>
      </div>
      {start > 0 && (
        <button type="button" className="upnext__past" onClick={openPast}>
          지난 곡 {start}개 보기
        </button>
      )}
      <div className="queue-list" role="list" aria-label="다음 트랙">
        <SortableList ids={ids} onMove={(a, b) => player().moveInQueue(a, b)}>
          {space(from, above, 'above')}
          {queue.slice(start + from, start + to).map((q, n) => (
            <QueueRow key={q.uid} item={q} current={start + from + n === index} past={start + from + n < index} />
          ))}
          {space(queue.length - start - to, below, 'below')}
        </SortableList>
      </div>
    </div>
  );
}

const QueueRow = memo(function QueueRow({ item, current, past }: { item: QueueItem; current: boolean; past: boolean }) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.uid });
  const status = usePlayer((s) => (current ? s.status : 'idle'));
  const playing = current && (status === 'playing' || status === 'buffering' || status === 'loading');
  const t = item.track;

  const menu = (e: MouseEvent) => {
    if (justDragged()) {
      e.preventDefault();
      return;
    }
    openMenuFromEvent(e, trackMenuItems(t, { queueUid: item.uid }));
  };

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`queue-item ${current ? 'queue-item--current' : ''} ${past ? 'queue-item--past' : ''} ${isDragging ? 'queue-item--dragging' : ''}`}
      onClick={() => !justDragged() && player().jumpTo(item.uid)}
      onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && player().jumpTo(item.uid)}
      onContextMenu={menu}
      {...listeners}
      role="listitem"
      tabIndex={0}
      aria-current={current || undefined}
      title="클릭해서 재생 · 끌어서 순서 변경"
    >
      <div className="queue-item__thumb">
        <Thumb src={t.thumbnail} videoId={t.videoId} size={32} />
        <div className={`queue-item__overlay ${current ? 'queue-item__overlay--visible' : ''}`}>
          {current && playing ? (
            <>
              <span className="queue-item__eq"><Equalizer /></span>
              <span className="queue-item__pause"><MdPause /></span>
            </>
          ) : (
            <MdPlayArrow />
          )}
        </div>
      </div>
      <div className="queue-item__text">
        <div className="queue-item__title">{t.title}</div>
        <div className="queue-item__artist">{artistNames(t.artists)}</div>
      </div>
      <div className="queue-item__end">
        <span className="queue-item__duration">{t.duration ? formatTime(t.duration) : ''}</span>
        <span className="queue-item__tools" onClick={(e) => e.stopPropagation()}>
          <IconButton label="작업 메뉴" size="sm" onClick={menu}>
            <MdMoreVert />
          </IconButton>
        </span>
        {/* 줄 어디를 잡아도 끌 수 있지만, 끌 수 있다는 표시로 손잡이를 항상 보여준다 */}
        <span className="queue-item__handle" aria-hidden>
          <MdDragIndicator />
        </span>
      </div>
    </div>
  );
});

/* ------------------------------ 가사 ------------------------------ */

function LyricsPanel({ track, plain, onPlain }: { track: Track; plain: boolean; onPlain: (plain: boolean) => void }) {
  const playingId = usePlayer((s) => s.playingId) ?? track.videoId;
  const playDuration = usePlayer((s) => s.duration);
  // 노래 ↔ 뮤직비디오 짝: 가사는 노래(음원) 시간 기준이라 뮤직비디오를 틀 때는 시간을 옮겨야 한다
  const cpState = useAsync<Counterpart | null>(() => fetchCounterpart(track.videoId), [track.videoId]);
  const cp = cpState.data ?? null;
  const song =
    cp?.self === 'song' || (!cp && !track.isVideo)
      ? { videoId: track.videoId, duration: track.duration }
      : cp?.other.kind === 'song'
        ? { videoId: cp.other.videoId, duration: cp.other.duration }
        : null;

  // 영상별 가사 설정 (숨기기 / 직접 고른 원곡)
  const override = useUi((s) => s.lyricsOverrides[track.videoId]);
  const setOverride = (o: LyricsOverride | null) => useUi.getState().setLyricsOverride(track.videoId, o);
  const { loading, data, error, reload } = useAsync<Lyrics | null>(
    () =>
      cpState.loading || override?.hidden
        ? cpState.loading
          ? new Promise<Lyrics | null>(() => {})
          : Promise.resolve(null)
        : api.lyrics(song?.videoId ?? playingId, {
            title: track.title,
            artist: artistNames(track.artists),
            album: track.album?.name,
            duration: Math.round(song?.duration || playDuration || track.duration || 0) || undefined,
            original: override?.original,
          }),
    [track.videoId, cpState.loading, override?.hidden, override?.original?.videoId],
  );
  // 가사가 다른 곡으로 잡혔을 때: 다른 원곡 후보 고르기 / 이 영상에서 숨기기
  const openFixMenu = (e: MouseEvent) => {
    const items: MenuState['items'] = [];
    for (const alt of data?.original?.alternatives ?? []) {
      items.push({
        label: `${alt.artist} - ${alt.title}${alt.duration ? ` (${formatTime(alt.duration)})` : ''}`,
        icon: <MdMusicNote />,
        onSelect: () => setOverride({ original: alt }),
      });
    }
    if (override?.original) items.push({ label: '자동으로 찾은 가사로 되돌리기', icon: <MdRefresh />, onSelect: () => setOverride(null) });
    if (items.length) items.push('divider');
    items.push({ label: '이 영상에서 가사 숨기기', icon: <MdVisibilityOff />, onSelect: () => setOverride({ hidden: true }) });
    openMenuFromEvent(e, items);
  };
  const mode = plain ? 'plain' : 'synced';

  // 자동 싱크: 지금 재생 중인 영상의 시간으로 가사 시간을 옮긴다
  const sponsor = useAsync(() => skipSegments(playingId), [playingId]);
  const auto = useMemo(() => {
    const lines = data?.synced;
    if (!lines?.length) return null;
    // 커버곡에 원곡 가사를 쓰는 경우: 가사 시간은 원곡 기준이라 이 영상의 노래/동영상 짝 정보와는 무관하다
    const borrowed = !!data?.original;
    // 1) 노래를 틀고 있으면 그대로
    if (!borrowed && song && playingId === song.videoId) return { lines, how: '' };
    // 2) YouTube Music의 노래 ↔ 뮤직비디오 시간 대응표
    if (!borrowed && cp && song && cp.segments.length) {
      const fromSelf = song.videoId === track.videoId;
      const shift = (t: number) => mapTime(cp, t, fromSelf);
      return {
        lines: lines.map((l) => shiftLine(l, shift)),
        how: cp.estimated ? '인트로 길이 추정' : 'YouTube Music 시간 대응',
      };
    }
    // 3) 뮤직비디오 앞부분의 '노래가 아닌 구간'(SponsorBlock) 길이만큼 미룬다
    const intro = sponsor.data?.find((g) => g.start < 2 && g.category === 'music_offtopic');
    const shiftAll = (d: number, how: string) => ({ lines: lines.map((l) => shiftLine(l, (x) => x + d)), how });
    if (intro) return shiftAll(intro.end, '인트로 길이');
    // 4) 노래 길이와 뮤직비디오의 '노래가 끝나는 지점'(아웃트로 시작) 차이 = 인트로 길이로 본다
    const songLen = borrowed ? data?.duration : (song?.duration ?? data?.duration);
    const outro = sponsor.data?.find((g) => g.start > 10 && g.end >= playDuration - 1.5);
    if (songLen && outro) {
      const guess = outro.start - songLen;
      if (guess > 0.5 && guess < 60) return shiftAll(guess, '노래·영상 길이 차이');
    }
    return { lines, how: '' };
  }, [data, song?.videoId, song?.duration, playingId, cp, sponsor.data, track.videoId, playDuration]);

  // 직접 맞춘 싱크는 영상별로 저장해서 다시 들어와도 유지
  const offset = useUi((s) => s.lyricsOffsets[playingId] ?? 0);
  const setOffset = (v: number) => useUi.getState().setLyricsOffset(playingId, Math.round(v * 10) / 10);

  if (loading || cpState.loading) return <div className="panel-spinner"><div className="spinner" /></div>;
  if (override?.hidden)
    return (
      <div className="panel-empty">
        이 영상에서는 가사를 숨겼어요
        <button type="button" className="btn btn--outline lyrics__restore" onClick={() => setOverride(null)}>
          가사 다시 보기
        </button>
      </div>
    );
  if (error)
    return (
      <div className="panel-empty">
        가사를 불러오지 못했습니다
        <button type="button" className="btn btn--outline lyrics__restore" onClick={reload}>
          다시 시도
        </button>
      </div>
    );
  if (!data) return <div className="panel-empty">가사를 사용할 수 없습니다</div>;
  const synced = !!auto && mode === 'synced';

  return (
    <div className="lyrics">
      {auto ? (
        <div className="lyrics__bar">
          <div className="lyrics__switch" role="group" aria-label="가사 보기 방식">
            <button type="button" aria-pressed={!plain} className={plain ? '' : 'is-active'} onClick={() => onPlain(false)}>
              실시간 가사
            </button>
            <button type="button" aria-pressed={plain} className={plain ? 'is-active' : ''} onClick={() => onPlain(true)}>
              전체 가사
            </button>
          </div>
          {synced && (
            <div
              className="lyrics__offset"
              title={`가사가 노래보다 빠르거나 느리면 조절하세요${auto.how ? ` (자동 싱크: ${auto.how})` : ''}`}
            >
              <button type="button" aria-label="가사 0.5초 빠르게" onClick={() => setOffset(offset - 0.5)}>
                −
              </button>
              <button type="button" className="lyrics__offset-value" aria-label="싱크 초기화" onClick={() => setOffset(0)}>
                {offset !== 0 ? `${offset > 0 ? '+' : ''}${offset.toFixed(1)}초` : auto.how ? '자동' : '싱크'}
              </button>
              <button type="button" aria-label="가사 0.5초 느리게" onClick={() => setOffset(offset + 0.5)}>
                +
              </button>
            </div>
          )}
        </div>
      ) : null}

      {synced ? (
        <SyncedLines key={playingId} lines={auto!.lines} offset={offset} />
      ) : (
        <p className="lyrics__text">{data.text}</p>
      )}
      {data.original && (
        <p className="lyrics__note">
          커버곡이라 원곡({data.original.artist} - {data.original.title}) 가사를 보여드려요.
          {data.synced?.length && mode === 'synced' && !data.original.timingMatches ? ' 원곡과 박자가 달라 어긋나면 싱크 버튼으로 맞춰 주세요.' : ''}
        </p>
      )}
      {data.source && <p className="lyrics__source">{data.source}</p>}
      <button type="button" className="lyrics__fix" onClick={openFixMenu}>
        가사가 맞지 않나요?
      </button>
    </div>
  );
}

/** 가사 한 줄의 시간(단어 포함)을 함께 옮긴다 */
function shiftLine(l: LyricLine, fn: (t: number) => number): LyricLine {
  return {
    ...l,
    start: fn(l.start),
    end: fn(l.end),
    ...(l.words ? { words: l.words.map((w) => ({ ...w, start: fn(w.start), end: fn(w.end) })) } : {}),
  };
}

/**
 * 단어별 시간이 있는 줄: 노래방처럼 단어마다 부르는 만큼 차오른다.
 * 재생 위치는 0.25초마다 갱신되므로, 그 사이는 화면 갱신마다 시간을 이어서 계산해 부드럽게 채운다.
 */
function ActiveWords({ words }: { words: LyricWord[] }) {
  const position = usePlayer((s) => s.position);
  const playing = usePlayer((s) => s.status === 'playing');
  const base = useRef({ pos: position, at: performance.now() });
  if (base.current.pos !== position) base.current = { pos: position, at: performance.now() };
  const [, frame] = useState(0);
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const loop = () => {
      frame((n) => n + 1);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing]);
  // 다음 위치 갱신이 늦어져도 너무 앞서 나가지 않게 0.5초까지만 이어서 계산
  const t = playing ? base.current.pos + Math.min(0.5, (performance.now() - base.current.at) / 1000) : position;
  return (
    <>
      {words.map((w, i) => {
        const p = Math.min(1, Math.max(0, (t - w.start) / Math.max(0.05, w.end - w.start)));
        return (
          <span key={i} className="synced__word" style={{ ['--wp' as string]: `${(p * 100).toFixed(1)}%` }}>
            {w.text}
          </span>
        );
      })}
    </>
  );
}

/** 가장 가까운 스크롤 가능한 부모 */
function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/** 재생 위치에 맞춰 현재 줄을 강조하고 가운데로 스크롤하는 실시간 가사 */
function SyncedLines({ lines, offset = 0 }: { lines: LyricLine[]; offset?: number }) {
  const position = usePlayer((s) => s.position);
  const ref = useRef<HTMLDivElement>(null);
  const userScrollAt = useRef(0);
  const shifted = useMemo(() => lines.map((l) => shiftLine(l, (x) => x + offset)), [lines, offset]);

  // 지금 줄: 시작 시간이 지난 마지막 줄 (살짝 앞당겨서 말하기 전에 강조)
  const t = position + 0.2;
  let active = -1;
  for (let i = 0; i < shifted.length && shifted[i].start <= t; i++) active = i;
  const cur = shifted[active];
  const next = shifted[active + 1];
  // 간주: 줄 사이(또는 첫 줄 전)에 2.5초 넘게 비는 구간이면 다음 줄이 시작될 때까지 • • • 로 표시
  const lineEnd = cur ? Math.min(cur.end, next?.start ?? cur.end) : 0;
  const gapStart = cur ? lineEnd + 0.3 : 0;
  const gapEnd = cur ? next?.start : shifted[0]?.start;
  const inGap = gapEnd !== undefined && gapEnd - (cur ? lineEnd : 0) > 2.5 && t > gapStart && t < gapEnd;
  const gapProgress = inGap && gapEnd !== undefined ? Math.min(1, Math.max(0, (t - gapStart) / Math.max(0.1, gapEnd - gapStart))) : 0;
  const focus = inGap ? (cur ? active + 0.5 : -0.5) : active;

  const lit = inGap ? -1 : active;

  // 간주 표시(• • •)는 끝날 때 바로 사라지지 않고 잠깐 머물며 사라진다
  const lastGap = useRef<{ anchor: number; progress: number } | null>(null);
  if (inGap) lastGap.current = { anchor: cur ? active : -1, progress: gapProgress };
  const [leavingGap, setLeavingGap] = useState<{ anchor: number } | null>(null);
  useEffect(() => {
    if (inGap || !lastGap.current) {
      setLeavingGap(null);
      return;
    }
    setLeavingGap({ anchor: lastGap.current.anchor });
    lastGap.current = null;
    const timer = setTimeout(() => setLeavingGap(null), 550);
    return () => clearTimeout(timer);
  }, [inGap]);

  // 사용자가 직접 스크롤하면 4초 동안은 자동 스크롤을 멈춘다
  useEffect(() => {
    const parent = scrollParent(ref.current);
    if (!parent) return;
    const mark = () => (userScrollAt.current = performance.now());
    const opts = { passive: true } as const;
    parent.addEventListener('wheel', mark, opts);
    parent.addEventListener('touchmove', mark, opts);
    return () => {
      parent.removeEventListener('wheel', mark);
      parent.removeEventListener('touchmove', mark);
    };
  }, []);

  useEffect(() => {
    if (performance.now() - userScrollAt.current < 4000) return;
    const target = ref.current?.querySelector<HTMLElement>('.synced__line--active, .synced__gap:not(.synced__gap--out)');
    const parent = scrollParent(ref.current);
    if (!target || !parent) return;
    const pr = parent.getBoundingClientRect();
    const lr = target.getBoundingClientRect();
    // 지금 줄이 화면의 위쪽 40% 지점에 오도록 (아래에 다음 가사가 더 많이 보이게)
    const top = parent.scrollTop + (lr.top - pr.top) - parent.clientHeight * 0.4 + lr.height / 2;
    parent.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }, [focus]);

  const gapAnchor = inGap ? (cur ? active : -1) : leavingGap ? leavingGap.anchor : null;
  const gap = (
    <div
      key={`gap-${gapAnchor}`}
      className={`synced__gap ${inGap ? '' : 'synced__gap--out'}`}
      aria-hidden
      style={{ ['--gp' as string]: inGap ? gapProgress : 1 }}
    >
      <span />
      <span />
      <span />
    </div>
  );

  return (
    <div ref={ref} className="synced">
      {gapAnchor === -1 && gap}
      {shifted.map((l, i) => {
        const isActive = i === lit;
        const dist = Math.min(4, Math.abs(i - focus));
        return (
          <Fragment key={i}>
            <p
              className={`synced__line ${isActive ? 'synced__line--active' : i <= active ? 'synced__line--past' : ''} ${isActive && l.words ? 'synced__line--words' : ''}`}
              style={{ ['--d' as string]: dist }}
              onClick={() => {
                userScrollAt.current = 0;
                player().seek(Math.max(0, l.start));
              }}
            >
              {isActive && l.words ? <ActiveWords words={l.words} /> : l.text}
            </p>
            {gapAnchor === i && gap}
          </Fragment>
        );
      })}
    </div>
  );
}

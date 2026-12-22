import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { MdContentCopy, MdMoreVert, MdPause, MdPlayArrow, MdShuffle } from 'react-icons/md';
import { Navigate, useParams, useSearchParams } from 'react-router-dom';
import type { CollectionDetail, Track } from '../../shared/types';
import { isMixList } from '../../shared/links';
import { IconButton } from '../components/IconButton';
import { askCopyLinked, collectionMenuItems, openMenuFromEvent } from '../components/menus';
import { ErrorView, Loading } from '../components/PageState';
import { Thumb } from '../components/Thumb';
import { TrackList } from '../components/TrackRow';
import { api, isJustFetched, loadAllTracks, PartialLoadError } from '../lib/api';
import { formatTotal } from '../lib/format';
import { LIKED_ID, isLocalId, useLibrary, type CollectionInfo } from '../store/library';
import { LikedPage, LocalPlaylistPage } from './MyPlaylistPage';
import { player, usePlayer } from '../store/player';
import { applyLatest, fillQueueLater } from '../player/usePlaylistSync';
import { toast, type LinkedEdit } from '../store/ui';

export function PlaylistRoute() {
  const [params] = useSearchParams();
  const id = params.get('list');
  if (!id) return <Navigate to="/" replace />;
  if (id === LIKED_ID) return <LikedPage />;
  if (isLocalId(id)) return <LocalPlaylistPage key={id} id={id} />;
  return <RemoteCollection key={id} kind={isMixList(id) ? 'radio' : 'playlist'} id={id} />;
}

export function BrowseRoute() {
  const { id = '' } = useParams();
  if (id.startsWith('VL')) return <Navigate to={`/playlist?list=${encodeURIComponent(id.slice(2))}`} replace />;
  if (!id.startsWith('MPRE')) return <Navigate to="/" replace />;
  return <RemoteCollection key={id} kind="album" id={id} />;
}

async function fetchCollection(kind: 'playlist' | 'album' | 'radio', id: string): Promise<CollectionDetail> {
  if (kind === 'album') return api.album(id);
  if (kind === 'playlist') return api.playlist(id);
  const res = await api.upNext(undefined, id);
  return {
    kind: 'radio',
    id,
    title: res.title || '믹스',
    subtitle: '믹스',
    thumbnail: res.tracks[0]?.thumbnail,
    tracks: res.tracks,
  };
}

/** 화면에 보이는 곡 목록이 같은지 (순서·제목·썸네일) */
const sameTracks = (a: Track[], b: Track[]) =>
  a.length === b.length && a.every((t, i) => t.videoId === b[i].videoId && t.title === b[i].title && t.thumbnail === b[i].thumbnail);

/** 끝까지 받은 목록. 다시 들어왔을 때(뒤로 가기 등) 기다리지 않고 바로 보여준다 */
interface FullList {
  detail: CollectionDetail;
  tracks: Track[];
}
const fullLists = new Map<string, FullList>();
function keepFull(id: string, list: FullList) {
  fullLists.delete(id);
  fullLists.set(id, list);
  if (fullLists.size > 10) fullLists.delete(fullLists.keys().next().value as string);
}

const pathOf = (d: CollectionDetail) => (d.kind === 'album' ? `/browse/${d.id}` : `/playlist?list=${encodeURIComponent(d.id)}`);

function RemoteCollection({ kind, id }: { kind: 'playlist' | 'album' | 'radio'; id: string }) {
  const [kept] = useState(() => fullLists.get(id));
  const [detail, setDetail] = useState<CollectionDetail | null>(kept?.detail ?? null);
  const [tracks, setTracks] = useState<Track[]>(kept?.tracks ?? []);
  const [complete, setComplete] = useState(!!kept);
  const [error, setError] = useState<string | null>(null);
  /** 이어받기가 중간에 끊긴 곳 */
  const [failed, setFailed] = useState<{ detail: CollectionDetail; tracks: Track[]; token: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const fullRef = useRef<Promise<Track[]>>(Promise.resolve(tracks));

  useEffect(() => {
    let alive = true;
    const show = (fn: () => void) => alive && fn();

    /** 첫 페이지. 서버에 저장돼 있던 것이면 먼저 보여주고 원본을 새로 받는다 (원본 재생목록의 추가·삭제·순서 변경 반영) */
    const firstPage = async (): Promise<CollectionDetail> => {
      let d = kept?.detail;
      if (!d) {
        const first = await fetchCollection(kind, id);
        d = first;
        show(() => {
          setDetail(first);
          setTracks(first.tracks);
        });
      }
      if (kind !== 'playlist' || isJustFetched(d)) return d;
      const old = d;
      return api.playlistFresh(id).catch(() => old);
    };

    const load = async (): Promise<Track[]> => {
      let d: CollectionDetail;
      try {
        d = failed?.detail ?? (await firstPage());
      } catch (err) {
        show(() => setError((err as Error).message));
        return [];
      }
      // 전에 다 받아 둔 목록이고 새로 받은 것도 없으면 할 일이 없다
      if (kept && d === kept.detail) return kept.tracks;
      const fresh = isJustFetched(d);
      show(() => setDetail(d));
      try {
        // 받는 동안 이미 보여주던 목록보다 짧아지면 보던 위치를 잃으므로, 더 길어질 때만 바꾼다
        const all = await loadAllTracks(d, (t) => show(() => setTracks((prev) => (t.length > prev.length ? t : prev))), failed ?? undefined);
        keepFull(id, { detail: d, tracks: all });
        show(() => {
          setTracks((prev) => (sameTracks(prev, all) ? prev : all));
          setComplete(true);
        });
        // 재생 중인 대기열에도 반영
        if (alive && fresh) applyLatest(pathOf(d), all);
        return all;
      } catch (err) {
        // 중간에 끊기면 그때까지 받은 곡은 그대로 두고, 나머지를 다시 불러올 수 있게 한다
        if (kept) return kept.tracks;
        const partial = err instanceof PartialLoadError ? err : null;
        const got = partial?.tracks ?? d.tracks;
        show(() => {
          if (partial) setFailed({ detail: d, tracks: partial.tracks, token: partial.token });
          setTracks(got);
          setComplete(true);
          toast(`일부 곡을 불러오지 못했습니다 (${got.length}곡까지). ${(err as Error).message}`);
        });
        return got;
      }
    };

    setError(null);
    setFailed(null);
    if (!kept) setComplete(false);
    const loading = load();
    fullRef.current = kept ? Promise.resolve(kept.tracks) : loading;
    return () => {
      alive = false;
    };
    // 다시 시도할 때만 새로 (id가 바뀌면 컴포넌트가 새로 만들어진다)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  // 연 재생목록/앨범은 사이드바에 자동 등록 (이미 있으면 제목·썸네일 갱신)
  useEffect(() => {
    if (!detail || detail.kind === 'radio') return;
    useLibrary.getState().register({ ...toCollectionInfo(detail), kind: detail.kind === 'album' ? 'album' : 'playlist' });
  }, [detail]);

  const retry = () => setAttempt((n) => n + 1);
  if (error) return <ErrorView message={error} onRetry={retry} />;
  if (!detail) return <Loading />;

  return (
    <CollectionView
      detail={detail}
      tracks={tracks}
      complete={complete}
      getAllTracks={() => fullRef.current}
      path={pathOf(detail)}
      registrable={detail.kind !== 'radio'}
      onResume={failed ? retry : undefined}
    />
  );
}

function toCollectionInfo(d: CollectionDetail): CollectionInfo {
  return {
    kind: d.kind === 'album' ? 'album' : 'playlist',
    id: d.id,
    title: d.title,
    subtitle: [d.kind === 'album' ? '앨범' : '재생목록', d.author?.name].filter(Boolean).join(' • '),
    thumbnail: d.thumbnail,
  };
}

interface ViewProps {
  detail: CollectionDetail;
  tracks: Track[];
  complete: boolean;
  getAllTracks: () => Promise<Track[]>;
  path: string;
  registrable: boolean;
  /** 이어받기가 중간에 끊겼을 때 나머지를 다시 불러오기 */
  onResume?: () => void;
}

function CollectionView({ detail, tracks, complete, getAllTracks, path, registrable, onResume }: ViewProps) {
  const isAlbum = detail.kind === 'album';
  const playingHere = usePlayer((s) => s.source?.path === path && (s.status === 'playing' || s.status === 'buffering' || s.status === 'loading'));
  const isSourceHere = usePlayer((s) => s.source?.path === path && s.queue.length > 0);
  const [expanded, setExpanded] = useState(false);

  const source = { title: detail.title, path };
  const collection = toCollectionInfo(detail);

  /** 지금까지 받은 곡으로 바로 재생을 시작하고, 나머지는 받는 대로 대기열에 채운다 */
  const start = (index: number, opts?: { shuffle?: boolean; randomStart?: boolean }) => {
    player().playTracks(tracks, index, source, opts);
    if (!complete) fillQueueLater(path, getAllTracks());
  };
  const playAll = (shuffle = false) => {
    if (!shuffle && isSourceHere) return player().togglePlay();
    // 셔플 버튼은 셔플을 켜고 무작위 곡부터, 재생 버튼은 셔플이 켜져 있어도 첫 곡부터 (그 뒤 곡들만 섞임)
    start(0, shuffle ? { shuffle: true, randomStart: true } : {});
  };

  const menu = (e: MouseEvent) => openMenuFromEvent(e, collectionMenuItems(collection, getAllTracks));
  // 링크로 가져온 목록은 수정할 수 없어서, 수정하려 하면 복사 안내 창을 띄운다 (복사본에 그 수정을 바로 적용)
  // (곡 줄이 매번 다시 그려지지 않도록 같은 함수를 유지)
  const latest = useRef({ collection, getAllTracks });
  latest.current = { collection, getAllTracks };
  const askEditStable = useCallback((edit: LinkedEdit) => askCopyLinked(latest.current.collection, latest.current.getAllTracks, edit), []);
  const askEdit = registrable ? askEditStable : undefined;
  // 끌어서 순서 바꾸기도 같은 안내로 (곡이 많거나 같은 곡이 두 번 있으면 끌기 없음)
  const draggable = !!askEdit && complete && tracks.length > 1 && tracks.length <= 300 && new Set(tracks.map((t) => t.videoId)).size === tracks.length;
  const onMove = draggable
    ? (from: number, to: number) => askEdit({ type: 'move', videoId: tracks[from].videoId, targetVideoId: tracks[to].videoId, title: tracks[from].title })
    : undefined;

  const total = formatTotal(tracks);
  const secondLine =
    detail.secondSubtitle ??
    [tracks.length ? `${tracks.length}곡` : '', total].filter(Boolean).join(' • ');

  return (
    <div className="collection">
      <div className="collection__backdrop">
        {detail.thumbnail && <Thumb src={detail.thumbnail} size={120} />}
      </div>
      <div className="collection__layout">
        <header className="collection__header">
          <div className="collection__art">
            <Thumb src={detail.thumbnail} videoId={tracks[0]?.videoId} size={264} />
          </div>
          <h1 className="collection__title">{detail.title}</h1>
          {detail.author && <div className="collection__author">{detail.author.name}</div>}
          <div className="collection__meta">{detail.subtitle}</div>
          {secondLine && <div className="collection__meta">{secondLine}</div>}
          {detail.description && (
            <p className={`collection__desc ${expanded ? 'collection__desc--expanded' : ''}`} onClick={() => setExpanded((x) => !x)}>
              {detail.description}
            </p>
          )}
          <div className="collection__actions">
            <IconButton label="셔플" className="icon-btn--filled" onClick={() => playAll(true)} disabled={!tracks.length}>
              <MdShuffle />
            </IconButton>
            {registrable && (
              <IconButton label="내 재생목록으로 복사" className="icon-btn--filled" onClick={() => askCopyLinked(collection, getAllTracks)} disabled={!tracks.length}>
                <MdContentCopy />
              </IconButton>
            )}
            <button type="button" className="play-big" aria-label={playingHere ? '일시중지' : '재생'} onClick={() => playAll(false)} disabled={!tracks.length}>
              {playingHere ? <MdPause /> : <MdPlayArrow />}
            </button>
            {registrable ? (
              <IconButton label="더보기" className="icon-btn--filled" onClick={menu}>
                <MdMoreVert />
              </IconButton>
            ) : (
              <span className="collection__action-spacer" />
            )}
          </div>
        </header>

        <div className="collection__body">
          {tracks.length ? (
            <TrackList tracks={tracks} numbered={isAlbum} showAlbum={!isAlbum} onPlayIndex={start} onLinkedEdit={askEdit} onMove={onMove} />
          ) : (
            <div className="panel-empty">이 재생목록에 재생 가능한 곡이 없습니다</div>
          )}
          {!complete && (
            <div className="collection__more">
              <div className="spinner spinner--sm" /> 나머지 곡을 불러오는 중… ({tracks.length}곡)
            </div>
          )}
          {complete && onResume && (
            <div className="collection__more">
              {tracks.length}곡까지 불러왔어요.
              <button type="button" className="btn btn--outline" onClick={onResume}>
                나머지 곡 불러오기
              </button>
            </div>
          )}
          {isAlbum && total && <div className="collection__footer">{`${tracks.length}곡 • ${total}`}</div>}
        </div>
      </div>
    </div>
  );
}

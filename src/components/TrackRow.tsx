import { memo, useCallback, useMemo, useRef, type MouseEvent } from 'react';
import { MdExplicit, MdFavorite, MdFavoriteBorder, MdMoreVert, MdPause, MdPlayArrow } from 'react-icons/md';
import type { Track } from '../../shared/types';
import type { LinkedEdit } from '../store/ui';
import { useChunkedRange } from '../hooks/useChunkedRange';
import { albumOrExtra, artistNames, formatTime } from '../lib/format';
import { isLikedIn, useLibrary } from '../store/library';
import { player, usePlayer } from '../store/player';
import { Equalizer } from './Equalizer';
import { IconButton } from './IconButton';
import { openMenuFromEvent, toggleLikeWithToast, trackMenuItems } from './menus';
import { useRestoredScroll } from './NavigationEffects';
import { SortableItem, SortableList } from './sortable';
import { Thumb } from './Thumb';

interface Props {
  track: Track;
  /** 목록에서 몇 번째 곡인지 */
  index: number;
  /** 앨범처럼 번호를 보여줄 때 */
  number?: number;
  showAlbum?: boolean;
  /** 이 곡부터 재생. 줄이 매번 다시 그려지지 않도록 늘 같은 함수여야 한다 */
  onPlayIndex: (index: number) => void;
  /** 내 재생목록 화면이면 그 ID (메뉴에 '이 재생목록에서 삭제' 표시) */
  playlistId?: string;
  /** 링크로 가져온 재생목록 화면이면: 수정하려 할 때 (복사 안내) */
  onLinkedEdit?: (edit: LinkedEdit) => void;
}

export const TrackRow = memo(function TrackRow({ track, index, number, showAlbum = true, onPlayIndex, playlistId, onLinkedEdit }: Props) {
  const isCurrent = usePlayer((s) => {
    const cur = s.queue[s.index]?.track;
    return !!cur && (cur.videoId === track.videoId || cur.sourceId === track.videoId);
  });
  const isPlaying = usePlayer((s) => isCurrent && (s.status === 'playing' || s.status === 'buffering' || s.status === 'loading'));
  const liked = useLibrary((s) => isLikedIn(s.liked, track.videoId));

  const handlePlay = (e?: MouseEvent) => {
    e?.stopPropagation();
    if (isCurrent) player().togglePlay();
    else onPlayIndex(index);
  };

  const openMenu = (e: MouseEvent) => openMenuFromEvent(e, trackMenuItems(track, { playlistId, onLinkedEdit }));
  const artists = artistNames(track.artists);
  const albumText = albumOrExtra(track);

  return (
    <div
      className={`track-row ${isCurrent ? 'track-row--current' : ''}`}
      onClick={() => handlePlay()}
      onContextMenu={openMenu}
      role="row"
    >
      <div className="track-row__lead">
        {number !== undefined ? (
          <div className="track-row__number">
            {isCurrent ? <Equalizer paused={!isPlaying} /> : <span>{number}</span>}
            <button type="button" className="track-row__num-play" aria-label={isPlaying ? '일시중지' : '재생'} onClick={handlePlay}>
              {isPlaying ? <MdPause /> : <MdPlayArrow />}
            </button>
          </div>
        ) : (
          <div className="track-row__thumb">
            <Thumb src={track.thumbnail} videoId={track.videoId} size={48} />
            <button
              type="button"
              className={`track-row__overlay ${isCurrent ? 'track-row__overlay--visible' : ''}`}
              aria-label={isPlaying ? '일시중지' : '재생'}
              onClick={handlePlay}
            >
              {isCurrent && isPlaying ? (
                <>
                  <span className="track-row__eq"><Equalizer /></span>
                  <span className="track-row__pause"><MdPause /></span>
                </>
              ) : (
                <MdPlayArrow />
              )}
            </button>
          </div>
        )}
      </div>

      <div className="track-row__main">
        <div className="track-row__title" title={track.title}>
          {track.title}
        </div>
        <div className="track-row__sub">
          {track.explicit && <MdExplicit className="explicit" aria-label="청소년 유해" />}
          {[artists, showAlbum ? albumText : ''].filter(Boolean).join(' • ')}
        </div>
      </div>

      <div className="track-row__col track-row__artists" title={artists}>
        {track.explicit && <MdExplicit className="explicit" aria-label="청소년 유해" />}
        {artists}
      </div>

      {showAlbum && (
        <div className="track-row__col track-row__album" title={albumText}>
          {albumText}
        </div>
      )}

      <div className="track-row__actions" onClick={(e) => e.stopPropagation()}>
        <IconButton
          label={liked ? '좋아요 취소' : '좋아요'}
          size="sm"
          className={`heart-btn ${liked ? 'heart-btn--on' : ''}`}
          onClick={() => toggleLikeWithToast(track)}
        >
          {liked ? <MdFavorite /> : <MdFavoriteBorder />}
        </IconButton>
        <IconButton label="작업 메뉴" size="sm" onClick={openMenu}>
          <MdMoreVert />
        </IconButton>
      </div>

      <div className="track-row__duration">{track.duration ? formatTime(track.duration) : ''}</div>
    </div>
  );
});

interface ListProps {
  tracks: Track[];
  numbered?: boolean;
  showAlbum?: boolean;
  onPlayIndex: (index: number) => void;
  playlistId?: string;
  /** 주면 끌어서 순서를 바꿀 수 있다 (곡은 videoId로 구분되어야 함) */
  onMove?: (from: number, to: number) => void;
  onLinkedEdit?: (edit: LinkedEdit) => void;
}

/** 곡 줄 높이. global.css의 .track-row와 같아야 한다 */
const ROW_H = 56;

export function TrackList({ tracks, numbered, showAlbum, onPlayIndex, playlistId, onMove, onLinkedEdit }: ListProps) {
  // 부르는 쪽에서 매번 새 함수를 넘겨도 곡 줄에는 같은 함수를 준다
  const latest = useRef(onPlayIndex);
  latest.current = onPlayIndex;
  const play = useCallback((i: number) => latest.current(i), []);
  const { from, to } = useChunkedRange(tracks.length, Math.floor(useRestoredScroll() / ROW_H));
  const sortable = !!onMove;
  const ids = useMemo(() => (sortable ? tracks.map((t) => t.videoId) : []), [sortable, tracks]);

  const space = (rows: number) => rows > 0 && <div style={{ height: rows * ROW_H }} aria-hidden />;
  const rows = tracks.slice(from, to).map((t, n) => {
    const i = from + n;
    const row = (
      <TrackRow
        key={`${t.videoId}-${i}`}
        track={t}
        index={i}
        number={numbered ? i + 1 : undefined}
        showAlbum={showAlbum}
        onPlayIndex={play}
        playlistId={playlistId}
        onLinkedEdit={onLinkedEdit}
      />
    );
    return onMove ? (
      <SortableItem key={t.videoId} id={t.videoId}>
        {row}
      </SortableItem>
    ) : (
      row
    );
  });
  const body = (
    <>
      {space(from)}
      {rows}
      {space(tracks.length - to)}
    </>
  );
  return (
    <div className={`track-list ${onMove ? 'track-list--sortable' : ''}`} role={onMove ? 'list' : 'table'}>
      {onMove ? (
        <SortableList ids={ids} onMove={onMove}>
          {body}
        </SortableList>
      ) : (
        body
      )}
    </div>
  );
}

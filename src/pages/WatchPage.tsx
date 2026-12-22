import { useState } from 'react';
import { Navigate, useNavigationType, useSearchParams } from 'react-router-dom';
import { isMixList } from '../../shared/links';
import { ErrorView, Loading } from '../components/PageState';
import { useAsync } from '../hooks/useAsync';
import { api, loadAllTracks } from '../lib/api';
import { player } from '../store/player';
import { useUi } from '../store/ui';
import { HomePage } from './HomePage';

/** 이번 방문에서 이미 연 링크. 뒤로 가기로 돌아왔을 때 듣던 대기열을 다시 덮어쓰지 않게 한다 */
const opened = new Set<string>();

async function load(v: string, list: string | null) {
  // 이 사이트를 이미 누른 적이 있으면(예: 링크를 붙여넣음) 바로 재생할 수 있다.
  // 링크로 막 들어온 경우는 브라우저가 자동재생을 막으므로 대기 상태로 두고, 재생 버튼을 누르면 시작한다
  const autoplay = navigator.userActivation?.hasBeenActive ?? false;
  if (list && !isMixList(list)) {
    const detail = await api.playlist(list);
    const tracks = await loadAllTracks(detail);
    if (tracks.length) {
      const index = Math.max(0, tracks.findIndex((t) => t.videoId === v));
      player().playTracks(tracks, index, { title: detail.title, path: `/playlist?list=${encodeURIComponent(list)}` }, { autoplay });
      return;
    }
  }
  const res = await api.upNext(v, list ?? undefined);
  if (!res.tracks.length) throw new Error('곡 정보를 찾을 수 없습니다.');
  const index = Math.max(0, res.tracks.findIndex((t) => t.videoId === v));
  player().playTracks(res.tracks, index, { title: res.title || '뮤직 스테이션' }, { autoplay });
}

/** /watch?v=...&list=... 링크로 들어오면 해당 곡(과 재생목록)을 대기열에 올리고 플레이어 페이지를 연다 */
export function WatchPage() {
  const [params] = useSearchParams();
  const v = params.get('v');
  if (!v) return <Navigate to="/" replace />;
  const list = params.get('list');
  return <Watch key={`${v}|${list ?? ''}`} v={v} list={list} />;
}

function Watch({ v, list }: { v: string; list: string | null }) {
  const type = useNavigationType();
  const key = `${v}|${list ?? ''}`;
  // 뒤로 가기로 돌아왔거나, 새로고침했는데 이 곡이 이미 대기열에 있으면 그대로 둔다
  const [keep] = useState(() => type === 'POP' && (opened.has(key) || player().current()?.track.videoId === v));
  const { loading, error, reload } = useAsync(async () => {
    if (!keep) await load(v, list);
    if (!opened.has(key) || !keep) useUi.getState().setNowPlaying(true);
    opened.add(key);
  }, []);
  if (loading && !keep) return <Loading label="곡을 불러오는 중…" />;
  if (error) return <ErrorView message={`곡을 불러오지 못했습니다. ${error}`} onRetry={reload} />;
  return <HomePage />;
}

/**
 * youtubei.js(InnerTube) 기반 YouTube Music 데이터 제공자.
 * 재생 자체는 브라우저의 YouTube IFrame Player가 담당하고, 서버는 메타데이터만 가져온다.
 */
import { Innertube, YTMusic, YTNodes } from 'youtubei.js';
import type { ArtistRef, CollectionDetail, Counterpart, ContinuationPage, Lyrics, MatchQuery, SearchFilter, SearchResult, Track, UpNext } from '../shared/types.js';
import { stripVL } from '../shared/links.js';
import { fetchLyrics, titleCandidates, type LyricsQuery } from './lyrics.js';
import { findAll } from './json.js';
import { rawContinuation, rawPlaylist } from './rawPlaylist.js';
import { bestThumb, parseDuration, parseRuns, runsOf, textOf, trackFromListItem, trackFromPanelVideo, type TrackFallback } from './normalize.js';
import type { Provider } from './provider.js';
import { scCollection, scSearch } from './soundcloud.js';
import { spotifyCollection } from './spotify.js';
import { deezerLoudness } from './deezer.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyNode = any;

export const ytOptions = { lang: 'ko', location: 'KR' };

let innertube: Promise<Innertube> | null = null;

function yt(): Promise<Innertube> {
  if (!innertube) {
    innertube = Innertube.create({
      lang: ytOptions.lang,
      location: ytOptions.location,
      retrieve_player: false,
      // 서버리스 환경의 CPU/요청 수를 아끼기 위해 세션 정보를 로컬에서 생성한다.
      generate_session_locally: true,
    }).catch((err) => {
      innertube = null;
      throw err;
    });
  }
  return innertube;
}

/**
 * 재생목록 이어받기 토큰을 꺼낸다. 서버리스(Workers) 환경에서도 동작하도록
 * 서버에 상태를 저장하지 않고 InnerTube continuation 문자열을 그대로 클라이언트에 넘긴다.
 */
function continuationToken(pl: AnyNode): string | undefined {
  const items: AnyNode[] = Array.from(pl?.items ?? pl?.contents ?? []);
  const item = items.find((i) => i?.type === 'ContinuationItem');
  const fromItem = item?.endpoint?.payload?.token;
  if (typeof fromItem === 'string') return fromItem;
  const shelf: AnyNode = pl?.page?.contents_memo?.getType?.(YTNodes.MusicPlaylistShelf)?.[0];
  const fromShelf = shelf?.continuation ?? pl?.page?.continuation_contents?.continuation;
  return typeof fromShelf === 'string' ? fromShelf : undefined;
}

interface HeaderInfo {
  title: string;
  subtitle?: string;
  secondSubtitle?: string;
  description?: string;
  thumbnail?: string;
  author?: ArtistRef;
  year?: string;
}

function parseHeader(header: AnyNode): HeaderInfo {
  let h = header;
  if (h?.type === 'MusicEditablePlaylistDetailHeader') h = h.header;
  if (!h) return { title: '' };

  const subtitleRuns = runsOf(h.subtitle);
  const info = parseRuns(subtitleRuns);
  const base: HeaderInfo = {
    title: textOf(h.title),
    subtitle: textOf(h.subtitle) || undefined,
    secondSubtitle: textOf(h.second_subtitle) || undefined,
    year: info.year ?? h.year,
  };

  if (h.type === 'MusicResponsiveHeader') {
    const strap = parseRuns(runsOf(h.strapline_text_one));
    const strapText = textOf(h.strapline_text_one);
    return {
      ...base,
      description: textOf(h.description?.description) || undefined,
      thumbnail: bestThumb(h.thumbnail),
      author: strap.artists[0] ?? info.artists[0] ?? (strapText ? { name: strapText } : undefined),
    };
  }
  // MusicDetailHeader (구형)
  return {
    ...base,
    description: textOf(h.description) || undefined,
    thumbnail: bestThumb(h.thumbnails),
    author: h.author ? { name: h.author.name, id: h.author.channel_id } : info.artists[0],
  };
}

function tracksFrom(items: AnyNode, fallback: TrackFallback = {}): Track[] {
  const arr: AnyNode[] = Array.isArray(items) ? items : [];
  return arr.map((i) => trackFromListItem(i, fallback)).filter((t): t is Track => !!t);
}

async function getPlaylist(id: string): Promise<CollectionDetail> {
  if (id.startsWith('sp:')) return spotifyCollection(id);
  if (id.startsWith('sc:')) return scCollection(id);
  // 가벼운 원본 JSON 해석을 먼저 시도하고, 안 되면 youtubei.js 파서로
  try {
    const raw = await rawPlaylist(await yt(), id);
    if (raw) return raw;
  } catch {
    /* 아래 기존 경로로 */
  }
  const music = (await yt()).music;
  const playlist = await music.getPlaylist(id);
  const h = parseHeader(playlist.header);
  const thumbnail = h.thumbnail ?? bestThumb(playlist.background);
  const tracks = tracksFrom(playlist.items);

  return {
    kind: 'playlist',
    id: stripVL(id),
    title: h.title,
    subtitle: h.subtitle,
    secondSubtitle: h.secondSubtitle,
    author: h.author,
    description: h.description,
    thumbnail,
    year: h.year,
    tracks,
    continuation: continuationToken(playlist),
  };
}

async function getContinuation(token: string): Promise<ContinuationPage> {
  const session = await yt();
  try {
    const raw = await rawContinuation(session, token);
    if (raw) return raw;
  } catch {
    /* 아래 기존 경로로 */
  }
  const response = await session.actions.execute('/browse', { client: 'YTMUSIC', continuation: token });
  const next = new YTMusic.Playlist(response, session.actions);
  return { tracks: tracksFrom(next.items), continuation: continuationToken(next) };
}

async function getAlbum(id: string): Promise<CollectionDetail> {
  const music = (await yt()).music;
  const album = await music.getAlbum(id);
  const h = parseHeader(album.header);
  const thumbnail = h.thumbnail ?? bestThumb(album.background);
  const fallback: TrackFallback = {
    album: { name: h.title, id },
    artists: h.author ? [h.author] : undefined,
    thumbnail,
  };
  let audioPlaylistId: string | undefined;
  try {
    audioPlaylistId = album.url ? new URL(album.url).searchParams.get('list') ?? undefined : undefined;
  } catch {
    /* noop */
  }
  return {
    kind: 'album',
    id,
    title: h.title,
    subtitle: h.subtitle,
    secondSubtitle: h.secondSubtitle,
    author: h.author,
    description: h.description,
    thumbnail,
    year: h.year,
    tracks: tracksFrom(album.contents, fallback),
    audioPlaylistId,
  };
}

async function upNext(videoId?: string, playlistId?: string): Promise<UpNext> {
  const session = await yt();
  if (!videoId && !playlistId) throw Object.assign(new Error('videoId 또는 playlistId가 필요합니다.'), { status: 400 });

  // 라디오(자동 믹스)는 RDAMVM + videoId 목록을 요청한다.
  const list = playlistId ?? `RDAMVM${videoId}`;
  const response: AnyNode = await session.actions.execute('/next', {
    client: 'YTMUSIC',
    parse: true,
    ...(videoId ? { videoId } : {}),
    playlistId: list,
    isAudioOnly: true,
  });
  const panel: AnyNode = response.contents_memo?.getType?.(YTNodes.PlaylistPanel)?.[0];
  let tracks: Track[] = [];
  if (panel) {
    tracks = (Array.from(panel.contents ?? []) as AnyNode[])
      .map(trackFromPanelVideo)
      .filter((t): t is Track => !!t);
  }
  if (!tracks.length && videoId) {
    // 라디오가 비어있으면 youtubei.js의 기본 automix 경로를 시도
    const fallback: AnyNode = await session.music.getUpNext(videoId, true);
    tracks = (Array.from(fallback?.contents ?? []) as AnyNode[])
      .map(trackFromPanelVideo)
      .filter((t): t is Track => !!t);
    return { playlistId: fallback?.playlist_id, title: fallback?.title, tracks };
  }
  return { playlistId: panel?.playlist_id ?? list, title: panel?.title, tracks };
}

async function lyrics(videoId: string, q: LyricsQuery = {}): Promise<Lyrics | null> {
  return fetchLyrics(await yt(), videoId, q);
}

const kindOf = (r: AnyNode): 'song' | 'video' =>
  r?.navigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType === 'MUSIC_VIDEO_TYPE_ATV'
    ? 'song'
    : 'video';

/** 제목 비교용 후보 ("가수 - 제목", 'Ditto' 같은 표기를 모두 풀어서) */
const normTitles = (t: string, artist?: string) =>
  titleCandidates(t, artist)
    .map((x) => x.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, ''))
    .filter(Boolean);

/** 노래 ↔ 뮤직비디오 짝과 두 영상의 시간 대응 (YouTube Music '노래/동영상' 전환과 같은 데이터) */
async function counterpart(videoId: string): Promise<Counterpart | null> {
  const res = await (await yt()).actions.execute('/next', {
    videoId,
    playlistId: `RDAMVM${videoId}`,
    isAudioOnly: true,
    enablePersistentPlaylistPanel: true,
    tunerSettingValue: 'AUTOMIX_SETTING_NORMAL',
    client: 'YTMUSIC',
  });

  // 1) YouTube Music이 짝과 시간 대응표를 직접 주는 경우
  for (const w of findAll(res.data, 'playlistPanelVideoWrapperRenderer')) {
    const self = w?.primaryRenderer?.playlistPanelVideoRenderer;
    if (self?.videoId !== videoId) continue;
    const cp = w?.counterpart?.[0];
    const other = cp?.counterpartRenderer?.playlistPanelVideoRenderer;
    if (!other?.videoId) break;
    const ms = (v: unknown) => Number(v) / 1000;
    const segments = (Array.from(cp?.segmentMap?.segment ?? []) as AnyNode[])
      .map((g) => ({
        self: ms(g.primaryVideoStartTimeMilliseconds),
        other: ms(g.counterpartVideoStartTimeMilliseconds),
        duration: ms(g.durationMilliseconds),
      }))
      .filter((g) => Number.isFinite(g.self) && Number.isFinite(g.other) && Number.isFinite(g.duration));
    return {
      self: kindOf(self),
      selfDuration: parseDuration(textOf(self.lengthText)),
      other: {
        videoId: String(other.videoId),
        kind: kindOf(other),
        duration: parseDuration(textOf(other.lengthText)),
        title: textOf(other.title) || undefined,
      },
      segments,
    };
  }

  // 2) 없으면 같은 제목·가수의 다른 버전을 검색해서 찾는다 (시간 대응표는 없음)
  const self = findAll(res.data, 'playlistPanelVideoRenderer').find((r) => r?.videoId === videoId);
  if (!self) return null;
  const selfKind = kindOf(self);
  const title = textOf(self.title);
  const artist = String(self.longBylineText?.runs?.[0]?.text ?? '').trim();
  const selfDur = parseDuration(textOf(self.lengthText));
  if (!title) return null;
  const want = selfKind === 'song' ? 'video' : 'song';
  const cands = titleCandidates(title, artist);
  const found = await search(`${cands[cands.length - 1] ?? title} ${artist}`.trim(), want);
  const keys = normTitles(title, artist);
  const titleKey = norm(title);
  const selfArtists = splitArtists(artist);
  const matches = found.tracks.filter((t) => {
    if (t.videoId === videoId) return false;
    // 제목이 (꾸밈말을 뺀 뒤) 완전히 같아야 한다 — 'Love'와 'Love Story'는 다른 곡
    const ks = normTitles(t.title, artistNamesOf(t));
    const titleOk = ks.some((k) => keys.includes(k));
    // 가수가 겹쳐야 한다. 뮤직비디오는 올린 채널이 가수 칸에 있을 때가 많아서 상대 제목에 가수 이름이 있으면 인정
    const theirArtists = splitArtists(artistNamesOf(t));
    const artistOk =
      selfArtists.some((a) => theirArtists.some((b) => a === b || (Math.min(a.length, b.length) >= 2 && (a.includes(b) || b.includes(a))))) ||
      theirArtists.some((b) => b.length >= 2 && titleKey.includes(b)) ||
      selfArtists.some((a) => a.length >= 2 && norm(t.title).includes(a));
    // 노래가 뮤직비디오보다 길지 않고, 뮤직비디오의 인트로·아웃트로는 길어야 몇 분
    const extra = !selfDur || !t.duration ? 0 : want === 'song' ? selfDur - t.duration : t.duration - selfDur;
    const durOk = extra >= -5 && extra <= 240;
    // '동영상'은 공식 뮤직비디오여야 한다 — 가사 영상·커버·라이브·리믹스 등은 길이가 노래와 같아도 다른 영상.
    // YouTube Music이 공식 뮤직비디오(OMV)로 표시한 영상이거나, 사용자 영상이면 제목에 공식 뮤직비디오 표시가 있어야 한다
    const variantOk =
      want === 'song' ||
      (!VIDEO_VARIANT.test(t.title) && (t.musicVideoType === 'OMV' || OFFICIAL_VIDEO.test(t.title)));
    return titleOk && artistOk && durOk && variantOk;
  });
  if (!matches.length) return null;
  // 공식 뮤직비디오 표시가 있는 영상을 먼저, 그다음 길이가 비슷한 순서
  const official = (t: Track) => (want === 'video' ? (t.musicVideoType === 'OMV' ? 2 : 0) + (OFFICIAL_VIDEO.test(t.title) ? 1 : 0) : 0);
  const best = matches.sort(
    (a, b) => official(b) - official(a) || Math.abs((a.duration ?? 0) - (selfDur ?? 0)) - Math.abs((b.duration ?? 0) - (selfDur ?? 0)),
  )[0];
  return {
    self: selfKind,
    selfDuration: selfDur,
    other: { videoId: best.videoId, kind: want, duration: best.duration, title: best.title },
    segments: [],
  };
}

/** 공식 뮤직비디오가 아닌 영상 (가사 영상·커버·라이브·리믹스·반복 재생 등) */
const VIDEO_VARIANT =
  /(siriusxm|session|acoustic|unplugged|concert|\btour\b|fancam|직캠|radio|라디오|interview|lyrics?|가사|歌詞|color\s*coded|cover|커버|カバー|翻唱|reaction|리액션|\blive\b|라이브|karaoke|노래방|instrumental|\binst\b|sped\s*up|slowed|nightcore|\b8d\b|1\s*hour|1시간|loop|piano|피아노|remix|fan\s*made|teaser|티저|dance\s*practice|안무|performance|무대|eng\s*sub|vietsub|español|subtitulad)/i;
/** 공식 뮤직비디오 표시 */
const OFFICIAL_VIDEO = /(official|\bm\/?v\b|뮤직비디오|music\s*video)/i;

const artistNamesOf = (t: Track) => (t.artists ?? []).map((a) => a.name).join(', ');
const norm = (s: string) => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
/** 'A, B & C feat. D' → 비교용 가수 이름들 (빈 이름은 빼서, 가수 정보가 없는 결과가 아무 곡과 맞지 않게) */
const splitArtists = (s: string) =>
  s
    .split(/\s*(?:,|&|\bx\b|×|\bfeat\.?|\bft\.?|\bwith\b)\s*/i)
    .map(norm)
    .filter(Boolean);

async function search(query: string, filter: SearchFilter): Promise<SearchResult> {
  if (filter === 'soundcloud') return { query, filter, tracks: await scSearch(query) };
  const music = (await yt()).music;
  const res: AnyNode = await music.search(query, { type: filter });
  const tracks: Track[] = [];
  const seen = new Set<string>();
  const shelves: AnyNode[] = Array.from(res.contents ?? []);
  for (const node of shelves) {
    const items: AnyNode[] =
      node?.type === 'ItemSection' ? Array.from(node.contents ?? []).flatMap((n: AnyNode) => Array.from(n?.contents ?? [])) : Array.from(node?.contents ?? []);
    for (const t of tracksFrom(items)) {
      if (seen.has(t.videoId)) continue;
      seen.add(t.videoId);
      tracks.push(filter === 'video' ? { ...t, isVideo: true } : t);
    }
  }
  return { query, filter, tracks };
}

/**
 * 다른 서비스(Spotify) 곡과 같은 YouTube Music 노래 찾기.
 * 제목이 같거나 비슷하고, 가수가 겹치고, 길이가 비슷한 노래를 고른다. 노래가 없으면 뮤직비디오도 본다.
 */
async function match(q: MatchQuery): Promise<Track | null> {
  // Spotify 제목의 '(feat. …)', '- Remastered 2011' 같은 꾸밈말은 YouTube Music 제목과 다를 수 있어 떼고 찾는다
  const title =
    q.title
      .replace(/\s*[([](feat|ft|with)\.?\s[^)\]]*[)\]]/gi, '')
      .replace(/\s+-\s+[^-]*(remaster|version|live|mono|stereo|edit|mix)[^-]*$/i, '')
      .trim() || q.title;
  const keys = [...new Set([...normTitles(title, q.artist), ...normTitles(q.title, q.artist)])];
  const artistKeys = q.artist
    .split(/\s*,\s*/)
    .map((a) => a.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, ''))
    .filter(Boolean);
  const rate = (t: Track, i: number) => {
    const ks = normTitles(t.title, artistNamesOf(t));
    const exact = ks.some((k) => keys.includes(k));
    const similar = exact || ks.some((k) => keys.some((key) => k.length > 1 && key.length > 1 && (k.includes(key) || key.includes(k))));
    if (!similar) return null;
    const names = artistNamesOf(t).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
    const artistOk = !artistKeys.length || artistKeys.some((a) => names.includes(a) || (names.length > 1 && a.includes(names)));
    const diff = q.duration && t.duration ? Math.abs(q.duration - t.duration) : 0;
    return { t, artistOk, diff, score: (exact ? 30 : 10) - Math.min(diff, 60) - i * 2 - (t.isVideo ? 15 : 0) };
  };
  type Rated = NonNullable<ReturnType<typeof rate>>;
  const best = (list: Rated[]) => list.sort((a, b) => b.score - a.score)[0]?.t ?? null;
  const others: Rated[] = [];
  // 같은 가수의 노래 → 같은 가수의 영상 → (그래도 없으면) 다른 사람이 올린 같은 곡 순서
  for (const filter of ['song', 'video'] as const) {
    const found = await search(`${title} ${q.artist.split(',')[0]}`.trim(), filter);
    const rated = found.tracks
      .slice(0, 10)
      .map(rate)
      .filter((x): x is Rated => !!x);
    const own = best(rated.filter((x) => x.artistOk));
    if (own) return own;
    // 커버·피아노 버전 같은 건 길이가 거의 같고 제목에 다른 버전 표시가 없을 때만
    others.push(...rated.filter((x) => x.diff <= 3 && !VARIANT_TITLE.test(x.t.title) && !VARIANT_TITLE.test(artistNamesOf(x.t))));
  }
  return best(others);
}

/** 다른 버전(커버·연주곡 등)으로 보이는 제목·채널 */
const VARIANT_TITLE = /(cover|커버|カバー|piano|피아노|instrumental|inst\.|karaoke|노래방|remix|lofi|lo-fi|sped|slowed|nightcore|8d|acoustic|music box|orgel|오르골)/i;

export const youtubeProvider: Provider = {
  match,
  loudness: deezerLoudness,
  playlist: getPlaylist,
  continuation: getContinuation,
  album: getAlbum,
  upNext,
  lyrics,
  counterpart,
  search,
};

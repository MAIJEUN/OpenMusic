/** 서버와 클라이언트가 공유하는 정규화된 데이터 모델 */

export interface ArtistRef {
  name: string;
  /** 채널 ID (UC...) */
  id?: string;
}

export interface AlbumRef {
  name: string;
  /** 앨범 browseId (MPREb_...) */
  id?: string;
}

export interface Track {
  videoId: string;
  title: string;
  artists: ArtistRef[];
  album?: AlbumRef;
  /** 초 단위 길이 */
  duration?: number;
  thumbnail?: string;
  explicit?: boolean;
  /** true면 뮤직비디오/일반 동영상, false면 오디오 트랙(ATV) */
  isVideo?: boolean;
  /** 조회수, 재생 횟수 등 부가 정보 */
  extra?: string;
  /** 다른 서비스 곡의 원본 페이지 주소 (SoundCloud·Spotify) */
  url?: string;
  /** 다른 서비스 곡을 YouTube에서 찾아 바꾼 경우 원래 곡 ID (sp:…) */
  sourceId?: string;
  /** YouTube Music의 영상 종류 (OMV: 공식 뮤직비디오, UGC: 사용자가 올린 영상, ATV: 노래) */
  musicVideoType?: string;
}

export interface CollectionDetail {
  kind: 'playlist' | 'album' | 'radio';
  id: string;
  title: string;
  /** 예: "재생목록 • 2024", "앨범 • 2023" */
  subtitle?: string;
  /** 예: "100곡 • 6시간 이상" */
  secondSubtitle?: string;
  author?: ArtistRef;
  description?: string;
  thumbnail?: string;
  year?: string;
  tracks: Track[];
  /** 남은 트랙을 불러오기 위한 토큰 */
  continuation?: string;
  /** 앨범의 OLAK... 재생목록 ID */
  audioPlaylistId?: string;
}

export interface ContinuationPage {
  tracks: Track[];
  continuation?: string;
}

export type SearchFilter = 'song' | 'video' | 'soundcloud';

/** 곡 음량을 찾기 위한 정보 (볼륨 균형 조정) */
export interface LoudnessQuery {
  title: string;
  artist: string;
  /** 초 */
  duration?: number;
  /** 뮤직비디오면 길이가 음원과 달라도 된다 */
  isVideo?: boolean;
}

/** 곡 전체의 평균 음량 (대략 LUFS, 클수록 큰 소리) */
export interface Loudness {
  loudness: number;
  source: 'deezer' | 'mock';
  /** 음량을 가져온 곡 */
  match?: string;
}

/** 다른 서비스 곡과 같은 YouTube Music 곡을 찾기 위한 정보 */
export interface MatchQuery {
  title: string;
  /** 쉼표로 구분한 가수 이름 */
  artist: string;
  /** 초 */
  duration?: number;
}

export interface SearchResult {
  query: string;
  filter: SearchFilter;
  tracks: Track[];
}

/** 커버곡의 원곡 후보 */
export interface OriginalSong {
  videoId: string;
  title: string;
  artist: string;
  duration?: number;
}

export interface Lyrics {
  text: string;
  source?: string;
  /** 시간 동기화 가사 (있을 때만) */
  synced?: LyricLine[];
  /** 가사가 맞춰진 음원 길이(초). 재생 중인 영상 길이와 다르면 싱크가 어긋날 수 있다 */
  duration?: number;
  /** 커버곡 등이라 원곡 가사를 대신 보여줄 때의 원곡 정보 */
  original?: {
    videoId?: string;
    title: string;
    artist: string;
    /** 원곡과 길이가 비슷해서 시간 동기화 가사를 그대로 써도 될 것 같은지 */
    timingMatches: boolean;
    /** 다른 원곡 후보 (가사가 다른 곡으로 잡혔을 때 사용자가 고를 수 있게) */
    alternatives?: OriginalSong[];
  };
}

/**
 * YouTube Music의 노래 ↔ 동영상 짝 (음원 버전 ATV ↔ 뮤직비디오 OMV).
 * segments는 두 영상의 같은 부분 시간 대응(초): self 시간 → other 시간
 */
export interface Counterpart {
  /** 요청한 영상의 종류 */
  self: 'song' | 'video';
  /** 요청한 영상 길이(초) */
  selfDuration?: number;
  /** segments가 YouTube Music 데이터가 아니라 인트로 길이로 추정한 값인지 (브라우저에서 채움) */
  estimated?: boolean;
  other: { videoId: string; kind: 'song' | 'video'; duration?: number; title?: string };
  segments: { self: number; other: number; duration: number }[];
}

/** 시간이 붙은 가사 한 줄 (초) */
export interface LyricLine {
  start: number;
  end: number;
  text: string;
  /** 단어(글자)별 시간 — 있을 때만 노래방 효과를 보여준다 */
  words?: LyricWord[];
}

export interface LyricWord {
  start: number;
  end: number;
  /** 앞뒤 공백 포함 원문 조각 */
  text: string;
}

export interface UpNext {
  playlistId?: string;
  title?: string;
  tracks: Track[];
}

export interface ServerConfig {
  mock: boolean;
  lang: string;
  location: string;
  /** 로그인 설정 (없으면 로그인 기능을 숨긴다) */
  auth?: {
    /** Google 로그인 클라이언트 ID */
    googleClientId?: string;
    /** 목 데이터 모드: Google 없이 테스트 계정 로그인 */
    testLogin?: boolean;
  };
}

/** 로그인한 사용자 */
export interface AuthUser {
  /** g:<Google 계정 ID> */
  id: string;
  email?: string;
  name: string;
  picture?: string;
}

/** 서버에 저장된 사용자 데이터 (rev: 저장할 때마다 1씩 늘어나는 버전) */
export interface SyncDoc {
  rev: number;
  data: unknown;
  updatedAt?: number;
}

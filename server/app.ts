/**
 * 런타임 독립적인 API 앱 (Hono). Node 서버(server/node.ts)와
 * Cloudflare Worker(worker/index.ts)가 같은 라우트를 공유한다.
 */
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { Context, MiddlewareHandler } from 'hono';
import type { SearchFilter, ServerConfig } from '../shared/types.js';
import type { Provider } from './provider.js';
import type { Auth } from './auth.js';
import { fetchWithTimeout } from './http.js';

const MIN = 60_000;
/** '없음'(null) 결과는 잠깐만 기억한다 — 외부 서비스가 잠시 실패해서 못 찾은 것일 수 있다 */
const NULL_TTL_MS = 5 * MIN;

/** 중계할 이미지 형식. SVG는 스크립트를 담을 수 있어서 우리 주소로 내보내지 않는다 */
const IMAGE_TYPES = /^image\/(jpeg|png|webp|gif|avif)\b/i;

/** 이미지 중계를 허용하는 호스트 (YouTube/Google 썸네일 서버) */
const IMAGE_HOSTS = [
  /^i\d?\.ytimg\.com$/,
  /^(lh\d|yt\d)\.(googleusercontent|ggpht)\.com$/,
  /\.googleusercontent\.com$/,
  /\.ggpht\.com$/,
  // SoundCloud·Spotify 앨범 아트
  /^i\d?\.sndcdn\.com$/,
  /^i\.scdn\.co$/,
  /^image-cdn-[\w-]+\.spotifycdn\.com$/,
];

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function createApp(provider: Provider, config: ServerConfig, auth?: Auth) {
  /* 간단한 메모리 캐시 (Worker에서는 isolate 단위로 유지된다) */
  const cache = new Map<string, { value: unknown; expires: number }>();
  async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>, nullTtlMs = ttlMs): Promise<T> {
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.value as T;
    const value = await fn();
    if (cache.size >= 300) cache.delete(cache.keys().next().value as string);
    cache.set(key, { value, expires: Date.now() + (value === null ? nullTtlMs : ttlMs) });
    return value;
  }

  const need = (v: string | undefined, name: string) => {
    const s = v?.trim();
    if (!s) throw new HttpError(400, `${name} 값이 필요합니다.`);
    return s;
  };

  const app = new Hono().basePath('/api');

  // GitHub Pages 등 다른 주소의 웹 앱도 쓸 수 있게 허용한다 (로그인은 쿠키가 아닌 Authorization 헤더로)
  app.use('*', cors({ origin: '*', allowMethods: ['GET', 'POST', 'PUT', 'OPTIONS'], allowHeaders: ['Content-Type', 'Authorization'], maxAge: 86400 }));

  // 브라우저/CDN 캐시 시간 (초). 오류 응답이나 이미 따로 정한 응답은 건드리지 않는다
  const ttl =
    (sec: number): MiddlewareHandler =>
    async (c, next) => {
      await next();
      if (c.res.ok && !c.res.headers.has('Cache-Control')) c.header('Cache-Control', `public, max-age=${sec}`);
    };
  /** fresh=1: 원본 재생목록이 바뀌었는지 확인할 때 캐시를 건너뛰고 새로 받는다 (받은 결과는 캐시에 넣어 둔다) */
  const freshOr = async <T,>(c: Context, key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> => {
    if (c.req.query('fresh') !== '1') return cached(key, ttlMs, fn);
    const value = await fn();
    cache.set(key, { value, expires: Date.now() + ttlMs });
    c.header('Cache-Control', 'no-store');
    return value;
  };
  /** 결과가 없으면(null) 브라우저도 잠깐만 기억하게 한다 */
  const shortIfNull = (c: Context, value: unknown) => {
    if (value === null) c.header('Cache-Control', `public, max-age=${NULL_TTL_MS / 1000}`);
  };

  const publicConfig: ServerConfig = auth?.enabled
    ? { ...config, auth: { googleClientId: auth.googleClientId, testLogin: !!auth.testLogin } }
    : config;
  app.get('/config', (c) => c.json(publicConfig));

  /* ---------------- 로그인 · 동기화 (응답은 사람마다 다르므로 절대 캐시하지 않는다) ---------------- */
  const noStore = async (c: { header: (k: string, v: string) => void }, next: () => Promise<void>) => {
    await next();
    c.header('Cache-Control', 'no-store');
  };
  app.use('/auth/*', noStore);
  app.use('/sync', noStore);
  const needAuth = () => {
    if (!auth?.enabled) throw new HttpError(404, '로그인 기능이 꺼져 있습니다.');
    return auth;
  };
  const userOf = async (c: { req: { header: (k: string) => string | undefined } }) => {
    const a = needAuth();
    const token = c.req.header('Authorization')?.replace(/^Bearer\s+/i, '');
    const user = await a.verify(token);
    if (!user) throw new HttpError(401, '로그인이 필요합니다.');
    return user;
  };

  app.post('/auth/google', async (c) => {
    const a = needAuth();
    const body = (await c.req.json().catch(() => ({}))) as { credential?: string };
    if (!body.credential) throw new HttpError(400, 'credential 값이 필요합니다.');
    try {
      return c.json(await a.loginWithGoogle(body.credential));
    } catch (e) {
      throw new HttpError(401, (e as Error).message);
    }
  });

  app.post('/auth/test', async (c) => {
    const a = needAuth();
    if (!a.testLogin) throw new HttpError(404, '테스트 로그인은 목 데이터 모드에서만 쓸 수 있습니다.');
    const { n } = await c.req.json<{ n?: unknown }>().catch(() => ({ n: 1 }));
    return c.json(await a.testLogin(Number.isInteger(n) ? (n as number) : 1));
  });

  app.get('/auth/me', async (c) => c.json({ user: await userOf(c) }));

  app.get('/sync', async (c) => {
    const user = await userOf(c);
    return c.json(await needAuth().load(user));
  });

  app.put('/sync', async (c) => {
    const user = await userOf(c);
    const body = (await c.req.json().catch(() => null)) as { baseRev?: number; data?: unknown } | null;
    if (!body || typeof body.baseRev !== 'number' || body.data === undefined) throw new HttpError(400, 'baseRev와 data 값이 필요합니다.');
    const size = JSON.stringify(body.data).length;
    if (size > 5_000_000) throw new HttpError(413, '저장할 데이터가 너무 큽니다.');
    const r = await needAuth().save(user, body.baseRev, body.data);
    return r.ok ? c.json({ rev: r.rev }) : c.json({ conflict: true, doc: r.doc }, 409);
  });

  app.get('/playlist/:id', async (c) => {
    const id = need(c.req.param('id'), 'id');
    const load = async () => ({ detail: await provider.playlist(id), at: Date.now() });
    const { detail, at } = await freshOr(c, `playlist:${id}`, 5 * MIN, load);
    // age: 원본에서 받은 지 몇 초 지났는지. 방금 받은 것이면 화면에서 다시 확인하지 않아도 된다
    c.header('Cache-Control', 'no-store');
    return c.json({ ...detail, age: Math.round((Date.now() - at) / 1000) });
  });

  app.get('/continuation', ttl(300), async (c) => {
    const token = need(c.req.query('token'), 'token');
    return c.json(await freshOr(c, `cont:${token}`, 5 * MIN, () => provider.continuation(token)));
  });

  app.get('/album/:id', ttl(1800), async (c) => {
    const id = need(c.req.param('id'), 'id');
    return c.json(await cached(`album:${id}`, 30 * MIN, () => provider.album(id)));
  });

  app.get('/upnext', ttl(600), async (c) => {
    const v = c.req.query('v')?.trim() || undefined;
    const list = c.req.query('list')?.trim() || undefined;
    if (!v && !list) throw new HttpError(400, 'v 또는 list 값이 필요합니다.');
    return c.json(await cached(`upnext:${v}:${list}`, 10 * MIN, () => provider.upNext(v, list)));
  });

  app.get('/search', ttl(600), async (c) => {
    const q = need(c.req.query('q'), 'q');
    const f = c.req.query('filter');
    const filter: SearchFilter = f === 'video' || f === 'soundcloud' ? f : 'song';
    return c.json(await cached(`search:${filter}:${q}`, 10 * MIN, () => provider.search(q, filter)));
  });

  app.get('/lyrics/:id', ttl(3600), async (c) => {
    const id = need(c.req.param('id'), 'id');
    const str = (k: string) => c.req.query(k)?.trim().slice(0, 200) || undefined;
    const duration = Number(c.req.query('duration')) || undefined;
    const origId = str('orig');
    const original = origId
      ? { videoId: origId, title: str('origTitle') ?? '', artist: str('origArtist') ?? '', duration: Number(c.req.query('origDur')) || undefined }
      : undefined;
    const q = { title: str('title'), artist: str('artist'), album: str('album'), duration, original };
    const lyrics = await cached(`lyrics:${id}:${origId ?? ''}`, 60 * MIN, () => provider.lyrics(id, q), NULL_TTL_MS);
    shortIfNull(c, lyrics);
    return c.json(lyrics);
  });

  app.get('/match', ttl(86400), async (c) => {
    const title = need(c.req.query('title'), 'title').slice(0, 200);
    const artist = (c.req.query('artist') ?? '').trim().slice(0, 200);
    const duration = Number(c.req.query('duration')) || undefined;
    return c.json(await cached(`match:${title}:${artist}:${duration ?? ''}`, 24 * 60 * MIN, () => provider.match({ title, artist, duration })));
  });

  app.get('/loudness', ttl(86400), async (c) => {
    const title = need(c.req.query('title'), 'title').slice(0, 200);
    const artist = (c.req.query('artist') ?? '').trim().slice(0, 200);
    const duration = Number(c.req.query('duration')) || undefined;
    const isVideo = c.req.query('video') === '1';
    const key = `loud:${title}:${artist}:${duration ?? ''}:${isVideo}`;
    return c.json(await cached(key, 24 * 60 * MIN, () => provider.loudness({ title, artist, duration, isVideo })));
  });

  app.get('/counterpart/:id', ttl(86400), async (c) => {
    const id = need(c.req.param('id'), 'id');
    return c.json(await cached(`counterpart:${id}`, 24 * 60 * MIN, () => provider.counterpart(id)));
  });

  // 앨범 아트 색상 추출용 이미지 중계. 브라우저 캔버스로 픽셀을 읽으려면 CORS 허용이 필요한데
  // Google 이미지 서버는 이를 보장하지 않아서, 허용된 호스트의 이미지만 그대로 전달한다.
  app.get('/image', async (c) => {
    const raw = need(c.req.query('url'), 'url');
    let target: URL;
    try {
      target = new URL(raw);
    } catch {
      throw new HttpError(400, '잘못된 이미지 주소입니다.');
    }
    if (target.protocol !== 'https:' || !IMAGE_HOSTS.some((re) => re.test(target.hostname))) {
      throw new HttpError(400, '허용되지 않은 이미지 주소입니다.');
    }
    const upstream = await fetchWithTimeout(target.toString(), {}, 10_000);
    const type = upstream.headers.get('Content-Type') ?? '';
    // 다른 주소로 넘겨졌다면 그 주소도 허용된 곳이어야 한다
    const finalHost = upstream.url ? new URL(upstream.url).hostname : target.hostname;
    if (!upstream.ok || !IMAGE_TYPES.test(type) || !IMAGE_HOSTS.some((re) => re.test(finalHost))) {
      throw new HttpError(502, '이미지를 가져오지 못했습니다.');
    }
    return new Response(upstream.body, {
      headers: {
        'Content-Type': type,
        'Cache-Control': 'public, max-age=86400',
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  });

  app.notFound((c) => c.json({ error: '알 수 없는 API입니다.' }, 404));

  app.onError((err, c) => {
    const status = err instanceof HttpError ? err.status : 502;
    console.error('[api]', c.req.path, err.message);
    c.header('Cache-Control', 'no-store');
    return c.json(
      {
        error:
          status !== 502
            ? err.message
            : /^\/api\/(auth|sync)/.test(c.req.path)
              ? `로그인 서버에 문제가 생겼습니다. (${err.message})`
              : `음악 정보를 가져오지 못했습니다. (${err.message})`,
      },
      status as 400,
    );
  });

  return app;
}

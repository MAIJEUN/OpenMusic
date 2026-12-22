/** 외부 서비스 요청. 응답이 없으면 끊어서, 한 곳이 느려도 전체가 멈추지 않게 한다 */
export async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 6000): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
  } catch (err) {
    if ((err as Error).name === 'TimeoutError') throw new Error(`${new URL(url).hostname} 응답이 너무 늦습니다`);
    throw err;
  }
}

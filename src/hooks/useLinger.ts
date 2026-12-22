import { useEffect, useState } from 'react';

/** 켜지면 바로 true, 꺼지면 ms 뒤에 false (닫히는 애니메이션이 끝날 때까지 내용을 남겨 두기 위해) */
export function useLinger(on: boolean, ms: number): boolean {
  const [lingering, setLingering] = useState(on);
  useEffect(() => {
    if (on) {
      setLingering(true);
      return;
    }
    const timer = setTimeout(() => setLingering(false), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on || lingering;
}

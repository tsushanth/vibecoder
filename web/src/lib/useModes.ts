'use client';

import { useEffect, useState } from 'react';
import { api } from './api';
import { loadModes, MODES_OFF, type Modes } from './slides';

// One request per page load; both off until it answers (so with both off nothing ever appears or moves).
let pending: Promise<Modes> | null = null;

export function useModes(): Modes {
  const [modes, setModes] = useState<Modes>(MODES_OFF);
  useEffect(() => {
    let live = true;
    pending ??= loadModes((p) => api.get<unknown>(p), process.env.NEXT_PUBLIC_MODES_OVERRIDE, process.env.NODE_ENV === 'development');
    void pending.then((m) => { if (live) setModes(m); });
    return () => { live = false; };
  }, []);
  return modes;
}

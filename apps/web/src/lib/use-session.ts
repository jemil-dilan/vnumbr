'use client';

import { useEffect, useState } from 'react';
import { apiRequest } from './api';
import type { SessionProfile } from './session';

export type SessionState =
  | { status: 'loading'; profile: null }
  | { status: 'anonymous'; profile: null }
  | { status: 'authenticated'; profile: SessionProfile };

/** Reads the server session once per mount; 401 means anonymous, not an error. */
export function useSession(): SessionState {
  const [state, setState] = useState<SessionState>({ status: 'loading', profile: null });

  useEffect(() => {
    let active = true;
    apiRequest('/auth/me')
      .then(async (response) => {
        if (!active) return;
        if (!response.ok) {
          setState({ status: 'anonymous', profile: null });
          return;
        }
        const profile = await response.json() as SessionProfile;
        if (active) setState({ status: 'authenticated', profile });
      })
      .catch(() => {
        if (active) setState({ status: 'anonymous', profile: null });
      });
    return () => { active = false; };
  }, []);

  return state;
}

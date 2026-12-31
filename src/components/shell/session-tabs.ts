'use client';

import { useEffect } from 'react';

import { type ClientSession, loadSession, setClientSession } from '@/lib/session-client';

const CHANNEL = 'codereview:session';

/** Who a tab found to be signed in; null for nobody. It goes from tab to tab and is kept nowhere. */
interface TabMessage {
  login: string | null;
}

/**
 * All tabs of a browser share one sign-in. When it ends in one of them, or becomes another person's, the others still show
 * what was private: they hear of it here, take it off the page and ask the server.
 *
 * A tab says what it found each time it finds something, and only one that shows an account listens. So a sign-in that ran
 * out is noticed as well, and two tabs that agree have nothing to tell each other.
 */
export function useSessionInOtherTabs(session: ClientSession): void {
  const login = session.state === 'signed_in' ? session.viewer.login : session.state === 'signed_out' ? null : undefined;

  useEffect(() => {
    if (login === undefined || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(CHANNEL);
    const close = () => channel.close();
    channel.postMessage({ login } satisfies TabMessage);
    if (login === null) return close();

    channel.onmessage = ({ data }: MessageEvent<Partial<TabMessage> | null>) => {
      if (data?.login !== login) void askAgain(login);
    };
    // An open channel can keep a page out of the memory for Back, where it hears nothing. It asks when it returns.
    window.addEventListener('pagehide', close);
    return () => {
      window.removeEventListener('pagehide', close);
      close();
    };
  }, [login]);
}

/** The same as after Back: nothing private until the answer is there, and a new page for somebody else. */
async function askAgain(login: string): Promise<void> {
  setClientSession({ state: 'unknown' });
  const session = await loadSession({ force: true });
  if (session.state === 'signed_in' && session.viewer.login !== login) window.location.reload();
}

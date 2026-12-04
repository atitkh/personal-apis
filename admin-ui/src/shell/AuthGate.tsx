import { Alert, Button, Center, Loader, Stack } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { ReactNode, useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api, setUnauthorizedHandler } from '../api';
import { SignIn } from './SignIn';

type State = 'checking' | 'in' | 'out' | 'ended' | 'unreachable';

// Shows the sign-in screen in place of the app. The route stays in the URL, so signing in returns to it.
// When a session ends mid-visit the app stays mounted but hidden, so unsaved text is not thrown away.
export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>('checking');
  const [error, setError] = useState('');
  const qc = useQueryClient();
  const consent = useLocation().pathname === '/consent';

  const check = useCallback(() => {
    setState('checking');
    api<{ authenticated: boolean }>('/session')
      .then((s) => setState(s.authenticated ? 'in' : 'out'))
      .catch((e: Error) => { setError(e.message); setState('unreachable'); });
  }, []);
  useEffect(() => {
    setUnauthorizedHandler(() => setState((s) => (s === 'in' ? 'ended' : s)));
    check();
  }, [check]);

  if (state === 'checking') return <Center mih="100dvh"><Loader aria-label="Loading" /></Center>;
  if (state === 'unreachable') {
    return <Center mih="100dvh" p="md"><Stack maw={420}><Alert color="red" title="Cannot continue">{error}</Alert><Button onClick={check}>Try again</Button></Stack></Center>;
  }
  const signedIn = () => { setState('in'); void qc.invalidateQueries(); };
  if (state === 'out') {
    return <SignIn onSignedIn={signedIn} note={consent ? 'Sign in to approve an app that wants to connect to the hub.' : undefined} />;
  }
  return (
    <>
      {state === 'ended' && <SignIn onSignedIn={signedIn} note="Your session ended. Sign in again to go back to where you were." />}
      <div style={{ display: state === 'ended' ? 'none' : 'contents' }}>{children}</div>
    </>
  );
}

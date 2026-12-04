import { Alert, Button, Card, Center, PasswordInput, Stack, ThemeIcon, Title } from '@mantine/core';
import { IconHexagonLetterH, IconInfoCircle } from '@tabler/icons-react';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { api } from '../api';

// One field for the admin key; the server sets an HttpOnly session cookie. The key is only sent to /login, never kept.
export function SignIn({ onSignedIn, note }: { onSignedIn: () => void; note?: string }) {
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api('/login', { method: 'POST', body: JSON.stringify({ key }) });
      setKey('');
      onSignedIn();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
      input.current?.select();
    }
  };

  return (
    <Center component="main" mih="100dvh" p="md">
      <Card w="100%" maw={380} p="xl" withBorder>
        <form onSubmit={submit}>
          <Stack>
            <ThemeIcon size={48} radius="md" variant="gradient" gradient={{ from: 'brand.6', to: 'grape.5', deg: 135 }}><IconHexagonLetterH size={28} /></ThemeIcon>
            <Title order={1} size="h3">Personal hub</Title>
            {note && <Alert icon={<IconInfoCircle size={18} />} role="status">{note}</Alert>}
            <PasswordInput ref={input} label="Admin key" name="key" autoComplete="current-password" spellCheck={false} required value={key} onChange={(e) => setKey(e.currentTarget.value)} error={error ? <span role="alert">{error}</span> : undefined} />
            <Button type="submit" fullWidth loading={busy}>Sign in</Button>
          </Stack>
        </form>
      </Card>
    </Center>
  );
}

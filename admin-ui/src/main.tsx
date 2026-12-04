import React from 'react';
import ReactDOM from 'react-dom/client';
import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HashRouter } from 'react-router-dom';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import '@mantine/charts/styles.css';
import '@mantine/spotlight/styles.css';
import './theme.css';
import { cssVariables, theme } from './theme';
import { App } from './App';
import { AuthGate } from './shell/AuthGate';
import { DirtyHost } from './components/dirty';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <MantineProvider theme={theme} cssVariablesResolver={cssVariables} defaultColorScheme="dark">
      <Notifications />
      <QueryClientProvider client={queryClient}>
        <HashRouter>
          <DirtyHost />
          <AuthGate>
            <App />
          </AuthGate>
        </HashRouter>
      </QueryClientProvider>
    </MantineProvider>
  </React.StrictMode>,
);

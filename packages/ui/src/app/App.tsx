import { BrowserRouter } from 'react-router';
import { ToastProvider } from '../components/ui';
import { I18nProvider } from '../lib/i18n';
import { Boot } from './Boot';

/** Browser history: the desktop protocol and the Linux server both answer unknown paths with index.html. */
export function App() {
  return (
    <I18nProvider>
      <ToastProvider>
        <BrowserRouter>
          <Boot />
        </BrowserRouter>
      </ToastProvider>
    </I18nProvider>
  );
}

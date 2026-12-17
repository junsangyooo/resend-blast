import { Navigate, useLocation, useParams, useSearchParams } from 'react-router';
import { paths } from '../../lib/routes';
import { EmailEditor } from './EmailEditor';
import { EmailList } from './EmailList';
import { isKind } from './model';

/** /emails (list), /emails/new?kind=html|text|studio (until the first save) and /emails/:id. */
export function EmailsPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const location = useLocation();
  if (!id) return <EmailList />;
  const isNew = id === 'new';
  const kind = params.get('kind');
  if (isNew && !isKind(kind)) return <Navigate to={paths.emails()} replace />;
  // After the first save the address changes to the new id; the editor that created it stays mounted.
  const editorKey = (location.state as { editorKey?: string } | null)?.editorKey ?? id;
  return <EmailEditor key={editorKey} routeId={isNew ? null : id} kind={isKind(kind) ? kind : 'html'} />;
}

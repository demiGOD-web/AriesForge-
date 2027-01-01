import { useParams } from 'react-router-dom';
import { DEPARTMENTS } from '../departments';

export function NotPortedPage() {
  const { slug } = useParams();
  const screen = DEPARTMENTS.flatMap((d) => d.screens).find((s) => !s.to && s.slug === slug);
  return (
    <div>
      <div className="page-header"><h1 className="page-title">{screen?.label ?? 'Screen not found'}</h1></div>
      <div className="card"><div className="empty-state">{screen ? 'This screen has not been ported from the old app yet.' : 'There is no screen at this address.'}</div></div>
    </div>
  );
}

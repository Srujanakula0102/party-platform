type SkeletonVariant = 'auth' | 'settings' | 'list' | 'voters' | 'table' | 'dashboard' | 'metrics' | 'progress';

const shapes: Record<SkeletonVariant, string[]> = {
  auth: ['heading', 'line', 'field', 'field', 'field'],
  settings: ['list', 'panel'],
  list: ['field', 'field', 'field', 'field'],
  voters: ['voter', 'voter', 'voter'],
  table: ['tableHeading', 'row', 'row', 'row', 'row'],
  dashboard: ['chart', 'chart', 'panel', 'panel'],
  metrics: ['metric', 'metric', 'metric', 'metric'],
  progress: ['progress'],
};

export function LoadingSkeleton({ label, variant }: { label: string; variant: SkeletonVariant }) {
  return <div className={'loading-skeleton loading-skeleton--' + variant} role="status">
    <span className="sr-only">{label}</span>
    <div className="skeleton-grid" aria-hidden="true">
      {shapes[variant].map((shape, index) => <span key={index} className={'skeleton-block skeleton-' + shape} />)}
    </div>
  </div>;
}


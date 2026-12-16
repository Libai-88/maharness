import { Skeleton } from '../ui/skeleton';

function LoadingRows() {
  return (
    <div className="overflow-hidden rounded-2xl border border-border/70 bg-card">
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex items-start gap-4 border-b border-border/60 px-5 py-4 last:border-b-0">
          <Skeleton className="h-12 w-16 shrink-0" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-44 max-w-full" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function AutomationsLoading() {
  return (
    <main data-testid="automations-loading" className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-5 md:p-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-3 w-28" />
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-4 w-72 max-w-full" />
        </div>
        <Skeleton className="h-8 w-32" />
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.65fr)] lg:items-start">
        <LoadingRows />
        <Skeleton className="h-[420px] rounded-2xl" />
      </div>
    </main>
  );
}

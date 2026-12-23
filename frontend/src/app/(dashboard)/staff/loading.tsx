export default function StaffLoading() {
  return (
    <div className="space-y-4 p-1" aria-busy="true" aria-label="Loading staff page">
      <div className="h-7 w-48 animate-pulse rounded-xl bg-muted" />
      <div className="h-4 w-72 max-w-full animate-pulse rounded-lg bg-muted" />
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="h-28 animate-pulse rounded-2xl border border-border bg-card" />
        <div className="h-28 animate-pulse rounded-2xl border border-border bg-card" />
        <div className="h-28 animate-pulse rounded-2xl border border-border bg-card" />
      </div>
      <div className="h-48 animate-pulse rounded-2xl border border-border bg-card" />
    </div>
  );
}

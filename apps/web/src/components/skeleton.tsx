// Placeholder block for content that is still loading. The caller sets its
// size and shape with className. It is decorative (aria-hidden): the
// surrounding region announces the loading state. The highlight starts
// outside the block and only sweeps across it while motion is allowed, so
// with reduced motion the block stays plain and static.
export function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`relative overflow-hidden rounded-md bg-border ${className}`}
    >
      <div className="absolute inset-0 animate-shimmer bg-linear-to-r from-transparent via-foreground/10 to-transparent [transform:translateX(-100%)]" />
    </div>
  );
}

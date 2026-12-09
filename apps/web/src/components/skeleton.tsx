// Placeholder block for content that is still loading. The caller sets its
// size and shape with className. It is decorative (aria-hidden): the
// surrounding region announces the loading state. The fill (--skeleton) has
// 3:1 against the background and the surface, so it stays visible when
// static. The highlight starts outside the block and only sweeps across it
// while motion is allowed, so with reduced motion the block stays plain.
export function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`relative overflow-hidden rounded-md bg-skeleton ${className}`}
    >
      <div className="absolute inset-0 animate-shimmer bg-linear-to-r from-transparent via-foreground/20 to-transparent [transform:translateX(-100%)]" />
    </div>
  );
}

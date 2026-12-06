// Public area: configuration, access and public web lane (FEF-01 map in
// docs/design-docs/target-architecture.md §7.1). A route group only organizes
// files: "(public)" adds no URL segment and no access check. Pages here are
// read-only business information; there is no public booking.
export default function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}

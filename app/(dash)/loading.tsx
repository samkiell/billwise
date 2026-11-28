import { SkeletonRows } from "@/components/ui";

export default function Loading() {
  return (
    <div>
      <div className="skeleton mb-6 h-10 w-56" />
      <SkeletonRows n={6} />
    </div>
  );
}

import { Screen } from "@/components/patterns/layout";
import { PublicNav } from "@/components/site/public-nav";
import { Skeleton } from "@/components/ui/eyebrow";

// design/search.html 5: the page's shape in grey while a search runs.
export default function SearchLoading() {
  return (
    <Screen className="px-5 lg:max-w-270">
      <PublicNav section="jobs" signedIn={null} parent={null} />
      <Skeleton className="mt-2 h-4 w-2/5" />
      <Skeleton className="mt-3 h-8 w-4/5" />
      <Skeleton className="mt-2 h-4 w-1/4" />
      <div className="mt-5 flex gap-2">
        {[24, 28, 26].map((width) => (
          <Skeleton key={width} className="h-10 rounded-full" style={{ width: `${width}%` }} />
        ))}
      </div>
      <div className="mt-6 grid grid-cols-1 gap-3 lg:grid-cols-2 lg:gap-4">
        {[0, 1, 2, 3].map((card) => (
          <div key={card} className="flex flex-col gap-3 rounded-card bg-surface p-4 ring-1 ring-line">
            <div className="flex items-start gap-3">
              <Skeleton className="size-11 rounded-control" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-3.5 w-2/5" />
                <Skeleton className="h-4.5 w-4/5" />
              </div>
            </div>
            <Skeleton className="h-7 w-3/5" />
            <Skeleton className="h-11 rounded-full" />
          </div>
        ))}
      </div>
    </Screen>
  );
}

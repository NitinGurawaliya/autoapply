import { Screen } from "@/components/patterns/layout";
import { PublicNav } from "@/components/site/public-nav";
import { Skeleton } from "@/components/ui/eyebrow";

// design/companies-v2.html 9: the company page's shape in grey (cover, logo, name, the three numbers, tabs, roles).
export default function CompanyLoading() {
  return (
    <Screen className="px-5 lg:max-w-270">
      <PublicNav section="companies" signedIn={null} parent={null} />
      <div className="-mx-5 h-24 bg-sunk lg:mx-0 lg:h-37 lg:rounded-card" />
      <div className="-mt-9 lg:-mt-11 lg:flex lg:items-end lg:gap-5 lg:px-10">
        <Skeleton className="size-17 rounded-card ring-4 ring-background lg:size-24" />
        <div className="lg:flex-1">
          <Skeleton className="mt-3 h-7 w-2/5 lg:mt-0" />
          <Skeleton className="mt-2 h-4 w-1/3" />
        </div>
        <Skeleton className="mt-4 h-16 rounded-card lg:mt-0 lg:w-105" />
      </div>
      <Skeleton className="mt-5 h-12 rounded-card lg:hidden" />
      <div className="mt-5 flex flex-col gap-2.5 lg:mt-8 lg:w-[calc(100%-392px)]">
        {[62, 48, 70, 55].map((width) => (
          <div key={width} className="flex items-center gap-3.5 rounded-card bg-surface py-4 pr-3.5 pl-4 shadow-lift">
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-4" style={{ width: `${width}%` }} />
              <Skeleton className="h-3 w-2/5" />
            </div>
            <Skeleton className="size-11 rounded-full" />
          </div>
        ))}
      </div>
    </Screen>
  );
}

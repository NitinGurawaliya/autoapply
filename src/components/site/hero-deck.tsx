import { cn } from "cn";
import { CompanyMark } from "@/components/ui/marks";
import { PhoneLoop } from "@/components/site/media";
import { Drift, MoodFace } from "@/components/site/motion";
import styles from "./hero.module.css";

// The landing page's hero pieces (design/journey.html Landing, D3): Wingman saying hello above the headline, and the
// scene under the buttons, a phone playing the swipe with real open jobs floating beside it on a wide screen.

export type DeckCard = { id: string; title: string; company: string; logoUrl: string | null; location: string; experience: string; posted: string };

/** "Hi, I'm Wingman." The face pops in (scale and a small turn), then the bubble beside it (hero.module.css). Inside a
 * StartsMood, the face reacts to the buttons under the headline. */
export function Hello() {
  return (
    <div className="inline-flex items-center gap-4">
      <span className={cn("flex rounded-card shadow-lift", styles.pop)}>
        <MoodFace size={76} />
      </span>
      <p className={cn("relative m-0 max-w-75 rounded-panel bg-surface px-4 py-3 text-left text-base leading-snug shadow-soft", styles.say)}>
        <span aria-hidden="true" className="absolute top-1/2 -left-1.5 -mt-1.75 size-3.5 rotate-45 bg-surface" />
        <span className="relative">
          Hi, I&apos;m <b className="font-semibold">Wingman</b>. I do the job forms. All of them.
        </span>
      </p>
    </div>
  );
}

// Where the six jobs float on a wide screen: three to each side of the phone, as the journey places them.
const SPOTS = [
  { left: "16.9%", top: 140 },
  { left: "12.7%", top: 330 },
  { left: "19.5%", top: 520 },
  { left: "83.1%", top: 140 },
  { left: "87.3%", top: 330 },
  { left: "80.5%", top: 520 },
];

/** The phone with the swipe clip, on the sunk panel, and today's real open jobs floating around it (wide screens only). */
export function HeroScene({ jobs }: { jobs: DeckCard[] }) {
  return (
    <div className="relative mt-14 h-160">
      <div aria-hidden="true" className="absolute inset-x-0 top-37.5 bottom-0 rounded-t-[2.5rem] bg-sunk" />
      {jobs.slice(0, SPOTS.length).map((job, index) => (
        <Drift
          key={job.id}
          delay={index * 1.3}
          style={SPOTS[index]}
          className="absolute z-2 hidden -translate-x-1/2 -translate-y-1/2 items-center gap-2.5 rounded-panel bg-surface py-2.5 pr-3.5 pl-2.5 text-left shadow-lift lg:flex"
        >
          <CompanyMark name={job.company} logoUrl={job.logoUrl} size={40} />
          <span className="flex max-w-48 flex-col">
            <span className="truncate type-body leading-tight font-semibold" title={job.company}>
              {job.company}
            </span>
            <span className="truncate type-meta text-muted-foreground" title={job.title}>
              {job.title}
            </span>
          </span>
        </Drift>
      ))}
      <PhoneLoop name="phone-swipe" label="Swiping right on a job card, and Sent" className="absolute top-0 left-1/2 z-3 w-75 -translate-x-1/2" />
    </div>
  );
}

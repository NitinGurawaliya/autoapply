import { cookies } from "next/headers";
import { signIn } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { SignInScreen } from "./sign-in-screen";
import { SPLASH_COOKIE } from "./splash-cookie";

const LINK_ERRORS: Record<string, string> = {
  used: "That sign-in link was already used. Write app to SwipeApply on WhatsApp for a new one.",
  expired: "That sign-in link has expired. Write app to SwipeApply on WhatsApp for a new one.",
  unknown: "That sign-in link didn't work. Write app to SwipeApply on WhatsApp for a new one.",
  unavailable: "Signing in with a link isn't available right now.",
};

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ link?: string; linkError?: string }> }) {
  const seen = (await cookies()).get(SPLASH_COOKIE)?.value === "1";
  const { link, linkError } = await searchParams;
  // Y11: the one-time link `app` sends in the chat. A button posts it, so a link scanner opening the page never spends it.
  if (typeof link === "string" && link) {
    return (
      <SignInScreen
        showSplash={false}
        signIn={
          <form method="post" action="/api/auth/phone/chat">
            <input type="hidden" name="token" value={link} />
            <Button type="submit" variant="primary" size="xl" className="w-full">
              Continue to SwipeApply
            </Button>
          </form>
        }
      />
    );
  }
  const linkMessage = typeof linkError === "string" ? (LINK_ERRORS[linkError] ?? LINK_ERRORS.unknown) : null;
  return (
    <SignInScreen
      showSplash={!seen && !linkMessage}
      signIn={
        <>
        {linkMessage ? <p className="m-0 mb-3 text-sm text-muted-foreground" role="alert">{linkMessage}</p> : null}
        <form
          action={async () => {
            "use server";
            await signIn("google", { redirectTo: "/" });
          }}
        >
          <Button type="submit" variant="primary" size="xl" className="w-full gap-3">
            <span aria-hidden="true" className="flex size-6 items-center justify-center rounded-full bg-primary-foreground text-xs font-bold text-primary">
              G
            </span>
            Continue with Google
          </Button>
        </form>
        </>
      }
    />
  );
}

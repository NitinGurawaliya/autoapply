import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser, homePath, signIn } from "@/lib/auth";
import { googleMoveOpen } from "@/lib/google-move";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PhoneCodeForm } from "@/components/account/phone-code-form";
import { businessChatUrl, phoneSignInEnabled, whatsappOnboardingEnabled } from "@/modules/whatsapp";
import { PhoneScreen } from "./phone-screen";
import { SignInScreen } from "./sign-in-screen";
import { SPLASH_COOKIE } from "./splash-cookie";

const LINK_ERRORS: Record<string, string> = {
  used: "That sign-in link was already used. Write app to Wingman on WhatsApp for a new one.",
  expired: "That sign-in link has expired. Write app to Wingman on WhatsApp for a new one.",
  unknown: "That sign-in link didn't work. Write app to Wingman on WhatsApp for a new one.",
  unavailable: "Signing in with a link isn't available right now.",
};

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ link?: string; linkError?: string }> }) {
  const user = await getCurrentUser();
  if (user) redirect(homePath(user));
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
              Continue to Wingman
            </Button>
          </form>
        }
      />
    );
  }
  const linkMessage = typeof linkError === "string" ? (LINK_ERRORS[linkError] ?? LINK_ERRORS.unknown) : null;

  // Y12 (design/sign-in-phone.html): the number and a code on WhatsApp; Google only as the move's one-time way back in.
  if (phoneSignInEnabled()) {
    const google = googleMoveOpen();
    // Y15: with the chat's onboarding on, a new person can start in WhatsApp itself ("Hi" to the business number).
    const chat = whatsappOnboardingEnabled() ? businessChatUrl() : null;
    return (
      <PhoneScreen showSplash={!seen && !linkMessage}>
        {linkMessage ? (
          <p className="m-0 mb-4 type-meta text-muted-foreground" role="alert">
            {linkMessage}
          </p>
        ) : null}
        <PhoneCodeForm
          mode="signin"
          heading="Sign in with your WhatsApp number"
          lead="We send a 6-digit code to WhatsApp. No password."
          whatsappAppUrl={businessChatUrl()}
          below={
            <>
              <p className="m-0 mt-3.5 type-meta text-pretty text-muted-foreground">
                We&apos;ll send a code on WhatsApp. By continuing you agree to the{" "}
                <Link href="/terms" className="underline underline-offset-2 hover:text-foreground">
                  Terms
                </Link>{" "}
                and{" "}
                <Link href="/privacy" className="underline underline-offset-2 hover:text-foreground">
                  Privacy Policy
                </Link>{" "}
                and to messages from Wingman on WhatsApp.
              </p>
              {chat ? (
                <a href={`${chat}?text=Hi`} className={cn(buttonVariants({ variant: "underline", size: "text" }), "-ml-1 px-1")}>
                  Or start on WhatsApp
                </a>
              ) : null}
              {google ? (
                <form
                  className="mt-5 border-t border-line pt-3.5"
                  action={async () => {
                    "use server";
                    await signIn("google", { redirectTo: "/add-number" });
                  }}
                >
                  <p className="m-0 type-meta text-muted-foreground">Signed up with Google before?</p>
                  <Button type="submit" variant="underline" size="text" className="-ml-1 px-1">
                    Sign in once to add your number
                  </Button>
                </form>
              ) : null}
            </>
          }
        />
      </PhoneScreen>
    );
  }

  return (
    <SignInScreen
      showSplash={!seen && !linkMessage}
      signIn={
        <>
          {linkMessage ? <p className="m-0 mb-3 type-meta text-muted-foreground" role="alert">{linkMessage}</p> : null}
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

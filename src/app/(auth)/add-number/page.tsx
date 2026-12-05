import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { googleMoveOpen, numberOnlyFrom } from "@/lib/google-move";
import { buttonVariants } from "@/components/ui/button";
import { PhoneCodeForm } from "@/components/account/phone-code-form";
import { businessChatUrl, linkStatus, phoneSignInEnabled } from "@/modules/whatsapp";
import { PhoneScreen } from "../sign-in/phone-screen";

export const dynamic = "force-dynamic";

/**
 * Y12 (design/sign-in-phone.html screen 9, TDD 4.5 S4): where "Signed up with Google before?" lands. A Google account
 * adds its number with a code on WhatsApp; from then on the number signs in to the same account. Later, until the last
 * day of the move. A user who already has a number, or with sign-in by number off, goes home.
 */
export default async function AddNumberPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  if (!phoneSignInEnabled()) redirect("/");
  if ((await linkStatus(user.id)).linked) redirect("/");
  const from = numberOnlyFrom();
  return (
    <PhoneScreen showSplash={false}>
      <PhoneCodeForm
        mode="add"
        heading="Add your WhatsApp number"
        lead={from ? `From ${from} it's how you sign in.` : "It's how you sign in from now on."}
        whatsappAppUrl={businessChatUrl()}
        after="/"
        below={
          googleMoveOpen() ? (
            <div className="mt-2 flex justify-center">
              <Link href="/" className={buttonVariants({ variant: "underline", size: "text" })}>
                Later
              </Link>
            </div>
          ) : null
        }
      />
    </PhoneScreen>
  );
}

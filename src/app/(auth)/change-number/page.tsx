import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { buttonVariants } from "@/components/ui/button";
import { PhoneCodeForm } from "@/components/account/phone-code-form";
import { businessChatUrl, linkStatus, phoneSignInEnabled } from "@/modules/whatsapp";
import { PhoneScreen } from "../sign-in/phone-screen";

export const dynamic = "force-dynamic";

/**
 * Y16 (TDD 4.5 S6): Change number, from the Account card. The new number gets a code on WhatsApp; once it is typed the
 * account signs in with the new number and the old one finds nothing. The same screens as sign-in (design/sign-in-phone.html).
 * A user with no number adds one instead; with sign-in by number off, the card never offers this.
 */
export default async function ChangeNumberPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  if (!phoneSignInEnabled()) redirect("/account");
  const status = await linkStatus(user.id);
  if (!status.linked) redirect("/add-number");
  return (
    <PhoneScreen showSplash={false}>
      <PhoneCodeForm
        mode="change"
        heading="Change your WhatsApp number"
        lead={`Now ${status.phoneMasked}. The new number gets a code on WhatsApp, and from then on you sign in with it.`}
        whatsappAppUrl={businessChatUrl()}
        after="/account"
        below={
          <div className="mt-2 flex justify-center">
            <Link href="/account" className={buttonVariants({ variant: "underline", size: "text" })}>
              Cancel
            </Link>
          </div>
        }
      />
    </PhoneScreen>
  );
}

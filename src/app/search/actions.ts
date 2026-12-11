"use server";

import { signIn } from "@/lib/auth";

/** The sign-in card on a search (design/search.html 2): Google, then back to the same search. */
export async function signInToSearch(path: string) {
  await signIn("google", { redirectTo: /^\/search(?:[/?]|$)/.test(path) ? path : "/search" });
}

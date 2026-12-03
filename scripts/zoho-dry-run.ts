// A Zoho Recruit dry run on a real posting (3 Dec: the experience table), in the stealthy Chrome, for one user: reads the
// form, answers it from the profile and saved answers, fills it, and STOPS: no resume upload, no CAPTCHA, Submit is
// never pressed, nothing is written to an application. Prints each field's value and source, then PASS when every field
// the run answered was filled (the experience row too, when the form has the table), FAIL otherwise.
//   npx tsx scripts/zoho-dry-run.ts --user <user id> --url <a Zoho Recruit job url> [--shot <png path>]
import { db } from "../src/lib/db";
import { openBrowser } from "../src/modules/apply/browser";
import { zohoAdapter } from "../src/modules/apply/adapters/zohorecruit";
import { resolveForm } from "../src/modules/apply/resolveForm";

function arg(name: string) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

async function main() {
  const userId = arg("--user");
  const url = arg("--url");
  if (!userId || !url || !zohoAdapter.matches(url)) throw new Error("usage: --user <user id> --url <zoho recruit job url>");
  const [profile, answers, job] = await Promise.all([
    db.profile.findUnique({ where: { userId } }),
    db.answer.findMany({ where: { userId } }),
    db.job.findFirst({ where: { applyUrl: url }, include: { company: { select: { name: true } } } }),
  ]);
  if (!profile) throw new Error("no profile");
  const jobInfo = { company: job?.company.name ?? new URL(url).hostname.split(".")[0], title: job?.title ?? "", location: job?.location ?? "", country: job?.country ?? "IN", description: job?.description ?? "" };
  const session = await openBrowser(url, userId, { window: true });
  let ok = false;
  try {
    const fields = await zohoAdapter.inspect(session.page);
    console.log(`${fields.length} fields`);
    const { resolved } = await resolveForm({ userId, source: "zohorecruit", fields, profile, answers, job: jobInfo, draftEssays: false });
    const values = resolved.values.filter((value) => value.type !== "file");
    // Contact details are never printed (CLAUDE.md: no emails or phone numbers in logs).
    const shown = (value: (typeof values)[number]) => (/email|phone|mobile/i.test(`${value.key} ${value.label}`) ? "(set)" : value.value.slice(0, 50));
    for (const value of values) console.log(`  ${value.label.slice(0, 60)} = ${shown(value)} [${value.source}]`);
    for (const question of resolved.pending) console.log(`  PENDING${question.required ? "*" : ""}: ${question.label.slice(0, 80)}`);
    const filled = await zohoAdapter.fill(session.page, values);
    const entries = values.filter((value) => value.selector.startsWith('[data-sa-entry="experience"]'));
    const rowFilled = filled.filter((value) => value.selector.startsWith('[data-sa-entry="experience"]')).length;
    console.log(`filled ${filled.length} of ${values.length}; experience row: ${entries.length ? `${rowFilled} of ${entries.length} parts` : "no table on this form"}`);
    // What the row shows on the page now: its boxes, the four duration dropdowns and the "currently" box.
    const table = session.page.locator('[class*="crc-section-"][aria-label*="Experience" i]').first();
    if (entries.length) {
      const row = await table.evaluate((element) => ({
        boxes: [...element.querySelectorAll("input[type=text][name]")].map((input) => (input as HTMLInputElement).value).filter(Boolean),
        dates: [...element.querySelectorAll("lyte-drop-button")].map((button) => (button.textContent ?? "").replace(/\s+/g, " ").trim()),
        current: [...element.querySelectorAll("input[type=checkbox]")].some((input) => (input as HTMLInputElement).checked),
      })).catch(() => null);
      console.log(`row on the page: ${JSON.stringify(row)}`);
    }
    ok = filled.length === values.length;
    const shot = arg("--shot");
    if (shot) {
      await table.scrollIntoViewIfNeeded().catch(() => undefined);
      await session.page.screenshot({ path: shot, timeout: 10_000 }).catch(() => console.log("(no screenshot)"));
    }
  } catch (error) {
    console.log(`STOPPED: ${error instanceof Error ? error.message : error}`);
  } finally {
    await session.close();
    await db.$disconnect();
  }
  console.log(ok ? "PASS: filled, Submit NOT pressed" : "FAIL");
  process.exit(ok ? 0 : 1);
}
main();

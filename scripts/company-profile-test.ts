// C3 (docs/companies/TDD.md 4.2, 6): the rules that turn Wikidata and a home page into a company's facts, on fixtures.
// No network, no database. npx tsx scripts/company-profile-test.ts
import { bareName, domainOf, foldItem, metaDescription, pickIndustry, pickListing, robotsAllowsHome, siteVariants, sizeBand } from "../src/modules/jobs/company-profile";

let failed = 0;
function ok(name: string, pass: boolean, detail = "") {
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || !detail ? "" : `: ${detail}`}`);
  if (!pass) failed += 1;
}
const b = (value: string) => ({ value });

ok("a domain is asked in its eight spellings", siteVariants("infosys.com").length === 8 && siteVariants("infosys.com").includes("https://www.infosys.com/"));
ok("a website folds back to its domain", domainOf("https://www.Infosys.com/en/") === "infosys.com" && domainOf("http://razorpay.com") === "razorpay.com");
ok("employee bands", sizeBand(8) === "1-10" && sizeBand(200) === "51-200" && sizeBand(4000) === "1K-5K" && sizeBand(200364) === "10K+" && sizeBand(null) === null && sizeBand(0) === null);
ok(
  "an Indian listing first, a numeric BSE code dropped",
  pickListing([{ exchange: "Nasdaq", ticker: "INFY" }, { exchange: "Bombay Stock Exchange", ticker: "500209" }, { exchange: "National Stock Exchange of India", ticker: "INFY" }]) === "NSE: INFY",
);
ok("a listing without an Indian exchange", pickListing([{ exchange: "New York Stock Exchange", ticker: "ACN" }]) === "NYSE: ACN");
ok("no listing", pickListing([]) === null);
ok("the best-known industry", pickIndustry([{ label: "economics of banking", links: 3 }, { label: "financial technology", links: 40 }]) === "Financial technology");
ok("an industry's 'industry' dropped and capitalised", pickIndustry([{ label: "software industry", links: 10 }]) === "Software");
ok("an unlabelled industry is no industry", pickIndustry([{ label: "Q12345", links: 1 }]) === null);
ok("legal endings dropped from a name", bareName("Infosys Limited") === "Infosys" && bareName("Kreditbee Tech Pvt. Ltd.") === "Kreditbee Tech" && bareName("Razorpay Software Private Limited") === "Razorpay Software");

const infosys = foldItem("Q26989", [
  { links: b("80"), desc: b("Indian multinational information technology company"), indL: b("IT service management"), indLinks: b("20"), hqL: b("Bengaluru"), inc: b("+1981-07-02T00:00:00Z"), emp: b("200364"), exL: b("National Stock Exchange of India"), tick: b("INFY") },
  { indL: b("IT service management"), hqL: b("Bengaluru"), inc: b("+1981-07-02T00:00:00Z"), emp: b("158000"), exL: b("Nasdaq"), tick: b("INFY") },
]);
ok("an item folds into its facts", infosys.founded === 1981 && infosys.hq === "Bengaluru" && infosys.size === "10K+" && infosys.listed === "NSE: INFY" && infosys.industry === "IT service management" && infosys.filled === 6, JSON.stringify(infosys));
ok("the most people when counts differ", infosys.employees === 200364);
const bare = foldItem("Q1", [{ hqL: b("Q42") }]);
ok("an unlabelled headquarters is no headquarters", bare.hq === null && bare.filled === 0);

ok("robots: an open site", robotsAllowsHome("User-agent: *\nDisallow: /admin\n"));
ok("robots: a closed site", !robotsAllowsHome("User-agent: *\nDisallow: /\n"));
ok("robots: closed only to another crawler", robotsAllowsHome("User-agent: BadBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n"));
ok("robots: none at all", robotsAllowsHome(""));

ok("a meta description", metaDescription(`<head><meta name="description" content="Razorpay helps businesses accept payments &amp; more online."></head>`) === "Razorpay helps businesses accept payments & more online.");
ok("og:description when there is no description", metaDescription(`<meta property="og:description" content='Payments infrastructure for Indian businesses.'>`) === "Payments infrastructure for Indian businesses.");
ok("a description too short to say anything", metaDescription(`<meta name="description" content="Home">`) === null);

console.log(failed ? `FAIL company-profile-test (${failed})` : "PASS company-profile-test");
if (failed) process.exitCode = 1;

// Q2 (docs/search/TDD.md 4.1): spellings and suburbs map to one city key; no false hits on words that only contain a
// city's name. Pure, no database. npx tsx scripts/cities-test.ts
import { cityKeys, cityLabel, CITIES } from "../src/modules/jobs/cities";

let failed = 0;
function same(input: string, got: string[], want: string[]) {
  const pass = got.length === want.length && got.every((key, i) => key === want[i]);
  if (!pass) failed += 1;
  console.log(`${pass ? "ok  " : "FAIL"} ${input} -> [${got.join(", ")}]${pass ? "" : ` want [${want.join(", ")}]`}`);
}

const cases: Array<[string, string[], boolean?, string[]?]> = [
  ["Bangalore, KA, India", ["bengaluru"]],
  ["Bengaluru", ["bengaluru"]],
  ["bangalore, India", ["bengaluru"]],
  ["Whitefield, Karnataka", ["bengaluru"]],
  ["Gurgaon, Haryana", ["delhi-ncr"]],
  ["Gurugram", ["delhi-ncr"]],
  ["Noida, UP, India", ["delhi-ncr"]],
  ["New Delhi", ["delhi-ncr"]],
  ["Navi Mumbai, Maharashtra", ["mumbai"]],
  ["Thane", ["mumbai"]],
  ["Hybrid - Bengaluru, Pune, Chennai", ["bengaluru", "pune", "chennai"]],
  ["Hyderabad/Secunderabad", ["hyderabad"]],
  ["HITEC City, Hyderabad", ["hyderabad"]],
  ["Cochin, Kerala", ["kochi"]],
  ["Trivandrum", ["thiruvananthapuram"]],
  ["Mohali, Punjab", ["chandigarh"]],
  ["Gandhinagar (GIFT City)", ["ahmedabad"]],
  ["Remote, India", ["remote"]],
  ["India", []],
  ["Karnataka, India", []],
  // Whole words only: "Agrawal Nagar" is not Agra, "Salempur" not Salem, "Goals" not Goa.
  ["Agrawal Nagar", []],
  ["Salempur", []],
  ["Goals Tower, Mumbai", ["mumbai"]],
  ["Pune-Hinjewadi", ["pune"]],
];
for (const [location, want] of cases) same(location, cityKeys(location), want);

// The board's offices count; a remote job gets "remote" even when its line does not say so.
same("India + offices [Pune, Maharashtra, India]", cityKeys("India", ["Pune, Maharashtra, India"]), ["pune"]);
same("Bengaluru, remote flag", cityKeys("Bengaluru", [], true), ["bengaluru", "remote"]);
same("Remote line, remote flag (once)", cityKeys("Remote - India", [], true), ["remote"]);

const labelled = cityLabel("delhi-ncr") === "Delhi NCR" && cityLabel("nowhere") === null;
if (!labelled) failed += 1;
console.log(`${labelled ? "ok  " : "FAIL"} labels`);
const unique = new Set(CITIES.map((city) => city.key)).size === CITIES.length;
if (!unique) failed += 1;
console.log(`${unique ? "ok  " : "FAIL"} keys unique`);

console.log(failed === 0 ? "PASS cities-test" : `FAIL cities-test (${failed})`);
process.exit(failed === 0 ? 0 : 1);

// The model's JSON with a stray word on a line of its own (lib/llm.ts parseJson). No network. npx tsx scripts/llm-json-test.ts
import { parseJson } from "@/lib/llm";

let failed = 0;
function check(name: string, ok: boolean) {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
}
const fails = (raw: string) => {
  try {
    parseJson(raw);
    return false;
  } catch {
    return true;
  }
};
const same = (raw: string, value: unknown) => JSON.stringify(parseJson(raw)) === JSON.stringify(value);

check("good JSON is read as it is", same('{"a": [\n null,\n true\n]}', { a: [null, true] }));
check("a stray word on its own line is left out", same('{\n "n": 0,\n "level": "fits"\n immunotherapy\n}', { n: 0, level: "fits" }));
check("null and true on their own lines stay", same('{"a": [\n null,\n true\n]\n oops\n}', { a: [null, true] }));
check("an answer cut short still fails", fails('{\n "n": 0,\n "why": "Front'));
check("plain words still fail", fails("sorry\nno"));
console.log(failed === 0 ? "PASS llm-json-test" : `FAIL llm-json-test (${failed})`);
process.exit(failed === 0 ? 0 : 1);

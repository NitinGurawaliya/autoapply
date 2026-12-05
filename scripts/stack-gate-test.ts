// The exact-stack gate and Naukri's stack searches (owner, 4 Dec): pure, no database. Prints PASS or FAIL.
//   npx tsx scripts/stack-gate-test.ts
import { planSearches, stackPhrases } from "../src/modules/jobs/fetchers/naukri";
import { offStack } from "../src/modules/jobs/stack";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

// A MERN, Next.js and AI candidate (the shape of the profile that saw Java and .NET cards), in resume order.
const mern = ["GitHub", "Python", "FastAPI", "PostgreSQL", "LLM", "Node.js", "TypeScript", "Express", "MongoDB", "LangChain", "Next.js", "JavaScript", "C++", "React", "HTML", "CSS"];
const shows = new Set(mern);
const job = (title: string, skillsRequired: string[], skills = skillsRequired) => ({ title, skills, skillsRequired });

// 1. Off-stack postings (from the Naukri cards that candidate skipped).
check("Java by title", offStack(job("Java Full Stack Developer with React.Js", ["Java", "React"]), shows) !== null);
check("Java by title, Node listed too", offStack(job("JAVA+NodeJS+Angular Developer", ["Node.js", "Angular", "Java", "Spring Boot"]), shows) !== null);
check(".NET by skills", offStack(job("Software Engineer", ["Azure", "ASP.NET"]), shows) !== null);
check(".NET by skills, React listed too", offStack(job("Software Developer", [".NET", "React", "C#"]), shows) !== null);
check("C# and Angular full stack", offStack(job("Fullstack Developer", ["Angular", "C#", "ASP.NET", "SQL Server"]), shows) !== null);
check("Spring Boot AI role", offStack(job("AI Engineer", ["Java", "Generative AI", "Spring Boot", "RAG", "LLM"]), shows) !== null);
check("Angular by title", offStack(job("Angular Developer", ["TypeScript"]), shows) !== null);
check("PHP by skills", offStack(job("Moodle Developer (Junior)", ["Hadoop", "PHP", "Docker"]), shows) !== null);

// 2. On-stack or unknown: kept.
check("Node and React", offStack(job("Full Stack Developer", ["React", "Node.js", "MongoDB"]), shows) === null);
check("Python AI", offStack(job("AI/ML Engineer", ["Machine learning", "Generative AI", "LLM", "Python"]), shows) === null);
check("one of several stacks is theirs", offStack(job("Software Engineer", ["Python", "Java"]), shows) === null);
check("no stack named", offStack(job("Software Engineer", ["REST", "SQL", "CI/CD"]), shows) === null);
check("JavaScript is not Java", offStack(job("JavaScript Developer", ["JavaScript"]), shows) === null);
check("required skills empty: every named skill is read", offStack(job("Backend Developer", [], ["Java", "Spring Boot"]), shows) !== null);
check("a Java candidate keeps Java jobs", offStack(job("Java Developer", ["Java", "Spring Boot"]), new Set(["Java", "Spring Boot", "SQL"])) === null);

// 2b. 5 Dec, cards that passed: a list of every stack led by .NET, and an Angular ask beside ML.
check("every stack listed, led by .NET", offStack(job("Software Developer", [".NET", "SQL", "C#", "Angular", "AWS", "JavaScript", "Java", "MySQL", "PHP", "Python", "C++"]), shows) !== null);
check("Angular asked, React not", offStack(job("Associate Engineer", ["Machine learning", "AI agents", "Angular", "Azure", "AWS"]), shows) !== null);
check("Angular or React: kept", offStack(job("Frontend Engineer", ["Angular", "React", "TypeScript"]), shows) === null);
check("Python first among three: kept", offStack(job("Backend Engineer", ["Python", "Java", "Go"]), shows) === null);
check("a backend candidate is not held to a framework", offStack(job("Backend Engineer", ["Python", "Angular"]), new Set(["Python", "FastAPI", "SQL"])) === null);

// 3. Searches by stack.
const tracks = ["ml_ai", "fullstack", "backend", "frontend", "software"];
const { phrases } = stackPhrases(mern, tracks);
check("stack phrases in resume order", phrases.join("|") === "python developer|generative ai engineer|mern stack developer|nodejs developer|nextjs developer|react developer", phrases.join("|"));
const plan = planSearches({ tracks, currentTitle: "AI Engineer", city: "Mohali", yearsExperience: 1, skills: mern }, 15);
const firstRound = plan.filter((s) => s.location === null).map((s) => s.keyword);
check("title, then stacks, across India first", firstRound.join("|") === "ai engineer|python developer|generative ai engineer|mern stack developer|nodejs developer|nextjs developer|react developer", firstRound.join("|"));
check("no field phrase a stack covers, no software engineer", !plan.some((s) => /^(full stack|backend|frontend) developer$|^software engineer$/.test(s.keyword)));
check("then their city", plan[firstRound.length]?.location === "Mohali" && plan.length === 15, plan.map((s) => `${s.keyword}@${s.location ?? "India"}`).join(", "));
check("their years", plan.every((s) => s.experience === 1));
check("no Java or .NET search for them", !plan.some((s) => /java developer|dotnet/.test(s.keyword)));
const javaPlan = planSearches({ tracks: ["backend"], currentTitle: null, city: null, yearsExperience: 3, skills: ["Java", "Spring Boot", "SQL"] }, 5);
check("a Java candidate searches Java", javaPlan[0]?.keyword === "java developer" && javaPlan[0].location === null, javaPlan.map((s) => s.keyword).join("|"));
const devops = planSearches({ tracks: ["devops"], currentTitle: null, city: "Pune", yearsExperience: 4, skills: ["Docker", "Kubernetes"] }, 3);
check("no stack: the field's phrases as before", devops.map((s) => `${s.keyword}@${s.location}`).join("|") === "devops engineer@Pune|devops engineer@bengaluru|devops engineer@hyderabad", devops.map((s) => `${s.keyword}@${s.location}`).join("|"));
check("a phrase only for the user's own fields", stackPhrases(["React", "Python", "FastAPI"], ["backend"]).phrases.join("|") === "python developer");

console.log(failed === 0 ? "PASS stack-gate-test" : `FAIL stack-gate-test: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

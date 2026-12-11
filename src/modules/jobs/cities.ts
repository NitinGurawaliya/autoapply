/**
 * City keys for search (Phase Q, docs/search/TDD.md 4.1): which Indian cities a job is in, read from its location line
 * and the board's offices. One key per city, spellings and suburbs folded in (Bangalore = Bengaluru, Gurgaon and Noida
 * count in delhi-ncr, Thane and Navi Mumbai in mumbai). "remote" is a key too: the search shows it beside the cities.
 * Pure code, no database: storeJobs, the backfill and the search page all read it.
 */

export type City = { key: string; label: string; words: string[] };

// Order is the order a filter lists them in when counts tie. Words are matched as whole words, lower case.
export const CITIES: readonly City[] = [
  { key: "bengaluru", label: "Bengaluru", words: ["bengaluru", "bangalore", "banglore", "bengalore", "blr", "whitefield", "electronic city", "manyata", "koramangala", "hsr layout", "doddaballapura", "bngl"] },
  { key: "mumbai", label: "Mumbai", words: ["mumbai", "bombay", "navi mumbai", "thane", "powai", "andheri", "goregaon", "vikhroli", "malad", "airoli"] },
  { key: "delhi-ncr", label: "Delhi NCR", words: ["delhi", "new delhi", "ncr", "noida", "greater noida", "gurgaon", "gurugram", "ghaziabad", "faridabad", "manesar"] },
  { key: "hyderabad", label: "Hyderabad", words: ["hyderabad", "secunderabad", "hitec city", "hitech city", "gachibowli", "nanakramguda", "hafeezpet", "raidurg", "madhapur", "kondapur", "shaikpet", "nampally", "khairatabad", "hayathnagar", "lingampally", "kukatpally", "banjara hills", "jubilee hills"] },
  { key: "pune", label: "Pune", words: ["pune", "hinjewadi", "hinjawadi", "kharadi", "pimpri", "chinchwad", "magarpatta", "viman nagar"] },
  { key: "chennai", label: "Chennai", words: ["chennai", "madras", "guindy", "sriperumbudur", "sholinganallur", "perungudi"] },
  { key: "kolkata", label: "Kolkata", words: ["kolkata", "calcutta", "salt lake", "howrah"] },
  { key: "ahmedabad", label: "Ahmedabad", words: ["ahmedabad", "ahmadabad", "gandhinagar", "gift city", "sanand"] },
  { key: "kochi", label: "Kochi", words: ["kochi", "cochin", "ernakulam", "kakkanad", "infopark"] },
  { key: "coimbatore", label: "Coimbatore", words: ["coimbatore"] },
  { key: "jaipur", label: "Jaipur", words: ["jaipur"] },
  { key: "indore", label: "Indore", words: ["indore"] },
  { key: "chandigarh", label: "Chandigarh", words: ["chandigarh", "mohali", "panchkula", "zirakpur"] },
  { key: "lucknow", label: "Lucknow", words: ["lucknow"] },
  { key: "thiruvananthapuram", label: "Thiruvananthapuram", words: ["thiruvananthapuram", "trivandrum", "technopark"] },
  { key: "bhubaneswar", label: "Bhubaneswar", words: ["bhubaneswar", "bhubaneshwar"] },
  { key: "nagpur", label: "Nagpur", words: ["nagpur"] },
  { key: "vadodara", label: "Vadodara", words: ["vadodara", "baroda"] },
  { key: "surat", label: "Surat", words: ["surat"] },
  { key: "visakhapatnam", label: "Visakhapatnam", words: ["visakhapatnam", "vizag", "vishakhapatnam"] },
  { key: "vijayawada", label: "Vijayawada", words: ["vijayawada"] },
  { key: "mysuru", label: "Mysuru", words: ["mysuru", "mysore"] },
  { key: "mangaluru", label: "Mangaluru", words: ["mangaluru", "mangalore"] },
  { key: "nashik", label: "Nashik", words: ["nashik", "nasik"] },
  { key: "bhopal", label: "Bhopal", words: ["bhopal"] },
  { key: "guwahati", label: "Guwahati", words: ["guwahati"] },
  { key: "goa", label: "Goa", words: ["goa", "panaji", "panjim", "margao", "verna"] },
  { key: "dehradun", label: "Dehradun", words: ["dehradun"] },
  { key: "hosur", label: "Hosur", words: ["hosur"] },
  { key: "udaipur", label: "Udaipur", words: ["udaipur"] },
  { key: "agra", label: "Agra", words: ["agra"] },
  { key: "kanpur", label: "Kanpur", words: ["kanpur"] },
  { key: "patna", label: "Patna", words: ["patna"] },
  { key: "ranchi", label: "Ranchi", words: ["ranchi"] },
  { key: "raipur", label: "Raipur", words: ["raipur"] },
  { key: "madurai", label: "Madurai", words: ["madurai"] },
  { key: "tiruchirappalli", label: "Tiruchirappalli", words: ["tiruchirappalli", "trichy", "tiruchirapalli"] },
  { key: "hubballi", label: "Hubballi", words: ["hubballi", "hubli", "dharwad"] },
  { key: "belagavi", label: "Belagavi", words: ["belagavi", "belgaum"] },
  { key: "siliguri", label: "Siliguri", words: ["siliguri"] },
  { key: "jammu", label: "Jammu", words: ["jammu"] },
  { key: "ludhiana", label: "Ludhiana", words: ["ludhiana"] },
  { key: "amritsar", label: "Amritsar", words: ["amritsar"] },
  { key: "rajkot", label: "Rajkot", words: ["rajkot"] },
  { key: "aurangabad", label: "Aurangabad", words: ["aurangabad", "chhatrapati sambhajinagar"] },
  { key: "jodhpur", label: "Jodhpur", words: ["jodhpur"] },
  { key: "varanasi", label: "Varanasi", words: ["varanasi"] },
  { key: "guntur", label: "Guntur", words: ["guntur"] },
  { key: "tirupati", label: "Tirupati", words: ["tirupati"] },
  { key: "warangal", label: "Warangal", words: ["warangal"] },
  { key: "kozhikode", label: "Kozhikode", words: ["kozhikode", "calicut"] },
  { key: "thrissur", label: "Thrissur", words: ["thrissur", "trichur"] },
  { key: "salem", label: "Salem", words: ["salem"] },
  { key: "vellore", label: "Vellore", words: ["vellore"] },
  { key: "prayagraj", label: "Prayagraj", words: ["prayagraj", "allahabad"] },
  { key: "pondicherry", label: "Puducherry", words: ["pondicherry", "puducherry"] },
];

export const REMOTE: City = { key: "remote", label: "Remote", words: ["remote", "work from home", "wfh", "anywhere in india"] };

const ALL: readonly City[] = [...CITIES, REMOTE];
const LABEL = new Map(ALL.map((city) => [city.key, city.label]));

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[\\s-]*");
const PATTERNS = ALL.map((city) => ({ key: city.key, re: new RegExp(`(?:^|[^a-z])(?:${city.words.map(escape).join("|")})(?![a-z])`) }));

/** The city keys a job is in, in CITIES order: from its location line and the board's offices; "remote" when remote. */
export function cityKeys(location: string, offices: readonly string[] = [], remote = false): string[] {
  const text = [location, ...offices].join(" ; ").toLowerCase();
  const keys = PATTERNS.filter((pattern) => pattern.re.test(text)).map((pattern) => pattern.key);
  if (remote && !keys.includes(REMOTE.key)) keys.push(REMOTE.key);
  return keys;
}

/** A city key's name for people ("delhi-ncr" → "Delhi NCR"); null for an unknown key. */
export function cityLabel(key: string): string | null {
  return LABEL.get(key) ?? null;
}

export const isCityKey = (key: string) => LABEL.has(key);

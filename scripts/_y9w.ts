import { db } from "@/lib/db";
async function main() {
  const start = new Date();
  for (let i = 0; i < 48; i += 1) {
    const row = await db.whatsAppMessage.findFirst({ where: { kind: "drop", createdAt: { gt: start } }, select: { status: true, error: true, createdAt: true } });
    if (row) { console.log("drop row:", JSON.stringify(row)); break; }
    await new Promise((r) => setTimeout(r, 15000));
  }
  const link = (await db.whatsAppLink.findMany({ select: { plan: true } }))[0];
  console.log("plan:", JSON.stringify(link.plan));
  await db.$disconnect();
}
void main();

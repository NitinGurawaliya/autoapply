import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import type { AddNumberDeps, ChangeNumberDeps, IdentityStore } from "./identity";
import type { PhoneCodeStore } from "./phone-code";
import { isOwnNumber, type ConversationState, type DayPlan } from "./state";

/**
 * Phase Y, Y2: the one place the WhatsApp module touches the database. The rest of the module takes a `Store`, so the
 * rules (a code claimed once, a duplicate wamid stored once, a test profile refused) are tested offline against an
 * in-memory one (scripts/whatsapp-test.ts) and run here against Postgres.
 */

export type MessageRow = {
  wamid: string;
  userId: string | null;
  direction: "in" | "out";
  kind: string;
  applicationId?: string | null;
};

export type CodeRow = { code: string; userId: string; expiresAt: Date; usedAt: Date | null };

export type LinkRow = {
  userId: string;
  phone: string;
  linkedAt: Date;
  optedOutAt: Date | null;
  pausedUntil: Date | null;
  timezone: string;
  morningAt: string;
  dropsPerDay: number;
  lastInboundAt: Date | null;
  lastOutboundAt: Date | null;
  /** Y5: drops sent in a row with no reply; the back-off reads it, the user's next message resets it. */
  ignored: number;
  /** The two Json columns as stored; the module reads them through readState and readPlan (Zod), never raw. */
  state: unknown;
  plan: unknown;
};

/** The settings a user may change (PATCH /api/whatsapp/settings), validated by schedule.ts changeSettings. */
export type SettingsWrite = { morningAt?: string; timezone?: string; dropsPerDay?: number; pausedUntil?: Date | null };
/** What a consent word changes on the link (consent.ts). */
export type ConsentPatch = { optedOutAt?: Date | null; pausedUntil?: Date | null };

export interface Store {
  /** Stores one message; false when its wamid is already stored (a second delivery of the same inbound). */
  insertMessage(row: MessageRow): Promise<boolean>;
  applyStatus(wamid: string, status: string, error: string | null): Promise<void>;
  /** Messages from numbers nobody linked, kept 24 hours. */
  pruneStrangerMessages(now: Date): Promise<number>;

  saveCode(row: { code: string; userId: string; expiresAt: Date }): Promise<void>;
  findCode(code: string): Promise<CodeRow | null>;
  /** One step: marks the code used only if it is still unused and unexpired; true for exactly one caller. */
  consumeCode(code: string, now: Date): Promise<boolean>;
  /** Codes the user asked for and never used, and every expired code. */
  deleteStaleCodes(userId: string, now: Date): Promise<void>;

  findLinkByPhone(phone: string): Promise<LinkRow | null>;
  findLinkByUser(userId: string): Promise<LinkRow | null>;
  /** null when there is no such user. */
  userIsTest(userId: string): Promise<boolean | null>;
  /** Binds the number to the user, replacing the user's earlier link; the window opens now. */
  upsertLink(userId: string, phone: string, now: Date): Promise<void>;
  deleteLink(userId: string): Promise<void>;
  touchInbound(userId: string, now: Date): Promise<void>;
  touchOutbound(userId: string, now: Date): Promise<void>;

  /** Y3: every link that has not stopped (the nudge reads each one's plan; a paused one is skipped by the caller). */
  listActiveLinks(): Promise<LinkRow[]>;
  saveState(userId: string, state: ConversationState): Promise<void>;
  /** null clears it: the next nudge draws today's again. */
  savePlan(userId: string, plan: DayPlan | null): Promise<void>;
  updateSettings(userId: string, patch: SettingsWrite): Promise<void>;

  /** Y5: outbound messages to the user since `since` (every kind, the failed ones too): the day's cap reads it. */
  countOutboundSince(userId: string, since: Date): Promise<number>;
  /** Y5: a drop went out; one more without a reply (the back-off). */
  bumpIgnored(userId: string): Promise<void>;
  /** Y5: STOP confirmed (`optedOutAt` set), start or any message after it (cleared), pause N days (`pausedUntil`). */
  updateConsent(userId: string, patch: ConsentPatch): Promise<void>;
  /** Y5: account delete. The link, every message row and every link code of the user (WhatsAppMessage has no foreign key). */
  forgetUser(userId: string): Promise<void>;

  /** Y4: a send that failed for good (TDD 4.10): an outbound row with status failed and the error code, never a text. */
  recordFailedSend(row: { userId: string; kind: string; applicationId: string | null; error: string }): Promise<void>;
}

const linkSelect = { userId: true, phone: true, linkedAt: true, optedOutAt: true, pausedUntil: true, timezone: true, morningAt: true, dropsPerDay: true, lastInboundAt: true, lastOutboundAt: true, ignored: true, state: true, plan: true } as const;

export const prismaStore: Store = {
  async insertMessage(row) {
    try {
      await db.whatsAppMessage.create({ data: { wamid: row.wamid, userId: row.userId, direction: row.direction, kind: row.kind, applicationId: row.applicationId ?? null } });
      return true;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return false;
      throw error;
    }
  },
  async applyStatus(wamid, status, error) {
    await db.whatsAppMessage.updateMany({ where: { wamid, direction: "out" }, data: { status, error } });
  },
  async pruneStrangerMessages(now) {
    const result = await db.whatsAppMessage.deleteMany({ where: { userId: null, createdAt: { lt: new Date(now.getTime() - 24 * 3600_000) } } });
    return result.count;
  },

  async saveCode(row) {
    await db.whatsAppLinkCode.create({ data: row });
  },
  async findCode(code) {
    return db.whatsAppLinkCode.findUnique({ where: { code } });
  },
  async consumeCode(code, now) {
    const result = await db.whatsAppLinkCode.updateMany({ where: { code, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
    return result.count === 1;
  },
  async deleteStaleCodes(userId, now) {
    await db.whatsAppLinkCode.deleteMany({ where: { OR: [{ userId, usedAt: null }, { expiresAt: { lt: new Date(now.getTime() - 3600_000) } }] } });
  },

  async findLinkByPhone(phone) {
    return db.whatsAppLink.findUnique({ where: { phone }, select: linkSelect });
  },
  async findLinkByUser(userId) {
    return db.whatsAppLink.findUnique({ where: { userId }, select: linkSelect });
  },
  async userIsTest(userId) {
    const profile = await db.profile.findUnique({ where: { userId }, select: { isTest: true } });
    if (profile) return profile.isTest;
    const user = await db.user.findUnique({ where: { id: userId }, select: { id: true } });
    return user ? false : null;
  },
  async upsertLink(userId, phone, now) {
    const fresh = { phone, linkedAt: now, optedOutAt: null, pausedUntil: null, lastInboundAt: now, ignored: 0, state: Prisma.DbNull, plan: Prisma.DbNull };
    await db.whatsAppLink.upsert({ where: { userId }, create: { userId, ...fresh }, update: fresh });
  },
  async deleteLink(userId) {
    await db.whatsAppLink.deleteMany({ where: { userId } });
  },
  async touchInbound(userId, now) {
    await db.whatsAppLink.updateMany({ where: { userId }, data: { lastInboundAt: now, ignored: 0 } });
  },
  async touchOutbound(userId, now) {
    await db.whatsAppLink.updateMany({ where: { userId }, data: { lastOutboundAt: now } });
  },

  async listActiveLinks() {
    return (await db.whatsAppLink.findMany({ where: { optedOutAt: null }, select: linkSelect })).filter((link) => !isOwnNumber(link.phone));
  },
  async saveState(userId, state) {
    await db.whatsAppLink.updateMany({ where: { userId }, data: { state } });
  },
  async savePlan(userId, plan) {
    await db.whatsAppLink.updateMany({ where: { userId }, data: { plan: plan ?? Prisma.DbNull } });
  },
  async updateSettings(userId, patch) {
    await db.whatsAppLink.updateMany({
      where: { userId },
      data: {
        ...(patch.morningAt ? { morningAt: patch.morningAt } : {}),
        ...(patch.timezone ? { timezone: patch.timezone } : {}),
        ...(patch.dropsPerDay !== undefined ? { dropsPerDay: patch.dropsPerDay } : {}),
        ...(patch.pausedUntil !== undefined ? { pausedUntil: patch.pausedUntil } : {}),
      },
    });
  },

  async countOutboundSince(userId, since) {
    return db.whatsAppMessage.count({ where: { userId, direction: "out", createdAt: { gte: since } } });
  },
  async bumpIgnored(userId) {
    await db.whatsAppLink.updateMany({ where: { userId }, data: { ignored: { increment: 1 } } });
  },
  async updateConsent(userId, patch) {
    await db.whatsAppLink.updateMany({
      where: { userId },
      data: { ...(patch.optedOutAt !== undefined ? { optedOutAt: patch.optedOutAt } : {}), ...(patch.pausedUntil !== undefined ? { pausedUntil: patch.pausedUntil } : {}) },
    });
  },
  async forgetUser(userId) {
    await db.$transaction([
      db.whatsAppMessage.deleteMany({ where: { userId } }),
      db.whatsAppLinkCode.deleteMany({ where: { userId } }),
      db.whatsAppLink.deleteMany({ where: { userId } }),
    ]);
  },

  async recordFailedSend(row) {
    // Meta gave no message id, so the row gets one of ours (wamid is unique).
    await db.whatsAppMessage.create({ data: { wamid: `failed:${randomUUID()}`, userId: row.userId, direction: "out", kind: row.kind, applicationId: row.applicationId, status: "failed", error: row.error.slice(0, 60) } });
  },
};

/** Y10 (identity.ts): phone-made users. The one other place in the module that touches Prisma, kept beside the Store. */
export const prismaIdentityStore: IdentityStore = {
  async createUserWithLink(row) {
    try {
      const user = await db.$transaction(async (tx) => {
        const created = await tx.user.create({ data: { email: row.email, name: row.name, createdVia: row.createdVia }, select: { id: true } });
        await tx.whatsAppLink.create({ data: { userId: created.id, phone: row.phone, source: row.source, consentAt: row.consentAt, linkedAt: row.consentAt, lastInboundAt: row.lastInboundAt } });
        return created;
      });
      return { userId: user.id };
    } catch (error) {
      // The number got linked in the meantime (unique phone): the caller treats the message as that user's.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
      throw error;
    }
  },
  async findIdentity(userId) {
    const user = await db.user.findUnique({ where: { id: userId }, select: { createdVia: true, whatsapp: { select: { phone: true, source: true } } } });
    return user ? { createdVia: user.createdVia, phone: user.whatsapp?.phone ?? null, linkSource: user.whatsapp?.source ?? null } : null;
  },
  async deleteUser(userId) {
    // Imported here: the account module reaches back into this module for forgetWhatsApp.
    const { deleteAccount } = await import("@/modules/account");
    await deleteAccount(userId);
  },
};

/** Y11 (phone-code.ts): one-time codes and chat sign-in tokens, hashes only. */
export const prismaPhoneCodeStore: PhoneCodeStore = {
  async insert(row) {
    await db.phoneCode.create({ data: row });
  },
  async closeOpen(phoneKey, purpose, now) {
    await db.phoneCode.updateMany({ where: { phoneKey, purpose, usedAt: null }, data: { usedAt: now } });
  },
  async newestOpen(phoneKey, purpose) {
    return db.phoneCode.findFirst({ where: { phoneKey, purpose, usedAt: null }, orderBy: { createdAt: "desc" } });
  },
  async bumpAttempts(id) {
    const row = await db.phoneCode.update({ where: { id }, data: { attempts: { increment: 1 } }, select: { attempts: true } });
    return row.attempts;
  },
  async spend(id, now) {
    const result = await db.phoneCode.updateMany({ where: { id, usedAt: null }, data: { usedAt: now } });
    return result.count === 1;
  },
  async findByHash(codeHash, purpose) {
    return db.phoneCode.findFirst({ where: { codeHash, purpose } });
  },
};

/** Y12: adding a number with a code (identity.ts addNumber). */
export const prismaChangeNumberDeps: ChangeNumberDeps = {
  findLinkByPhone: (phone) => prismaStore.findLinkByPhone(phone),
  userIsTest: (userId) => prismaStore.userIsTest(userId),
  findLinkByUser: (userId) => db.whatsAppLink.findUnique({ where: { userId }, select: { phone: true } }),
  async moveLink(userId, phone) {
    try {
      const moved = await db.whatsAppLink.updateMany({ where: { userId }, data: { phone, source: "phone_code", lastInboundAt: null, ignored: 0, state: Prisma.DbNull } });
      return moved.count === 1;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return false;
      throw error;
    }
  },
};

export const prismaAddNumberDeps: AddNumberDeps = {
  findLinkByPhone: (phone) => prismaStore.findLinkByPhone(phone),
  userIsTest: (userId) => prismaStore.userIsTest(userId),
  async addLink(userId, phone, now) {
    // A fresh link for the number: no window opened (the user did not write to us), nothing left of an old number's state.
    const fresh = { phone, source: "phone_code", consentAt: now, linkedAt: now, optedOutAt: null, pausedUntil: null, lastInboundAt: null, ignored: 0, state: Prisma.DbNull, plan: Prisma.DbNull };
    try {
      await db.whatsAppLink.upsert({ where: { userId }, create: { userId, ...fresh }, update: fresh });
      return true;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return false;
      throw error;
    }
  },
};

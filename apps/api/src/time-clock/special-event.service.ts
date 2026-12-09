import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { PatchSpecialEvent, SpecialEventResponse } from '../contracts/time-clock.contracts';

/** Who did it, for the audit log: a signed-in user, or an iPad. */
export type EventActor = { actorType: 'user' | 'device'; actorId: string | null };

type Row = { id: string; name: string; retiredAt: Date | null; updatedAt: Date; _count: { timeEntries: number } };

const COUNT = { _count: { select: { timeEntries: { where: { deletedAt: null } } } } } as const;

/**
 * Special events (Plan 62): a tag a time entry may carry beside its resort. An event is a
 * name in an org, at no resort (R1). Names are unique among current events, ignoring case
 * (the column's collation) and surrounding spaces (the contract trims) (R4).
 */
@Injectable()
export class SpecialEventService {
  constructor(private readonly prisma: PrismaService) {}

  async list(orgId: string, withRetired: boolean): Promise<SpecialEventResponse[]> {
    const rows = await this.prisma.specialEvent.findMany({
      where: { orgId, ...(withRetired ? {} : { retiredAt: null }) },
      include: COUNT,
      orderBy: { name: 'asc' },
    });
    return rows.map(toResponse);
  }

  /** A new event, or the current one already called that, so two iPads get one (R4). */
  async create(orgId: string, name: string, actor: EventActor): Promise<SpecialEventResponse> {
    const id = await this.prisma.$transaction(async (tx) => {
      // One create per org at a time, so two at once can't both miss the other's name.
      await tx.$queryRaw`SELECT id FROM Organization WHERE id = ${orgId} FOR UPDATE`;
      const current = await tx.specialEvent.findFirst({ where: { orgId, name, retiredAt: null }, select: { id: true } });
      if (current) return current.id;
      const made = await tx.specialEvent.create({ data: { orgId, name }, select: { id: true } });
      await audit(tx, orgId, actor, 'time_clock.special_event.created', made.id, { name });
      return made.id;
    });
    return this.get(orgId, id);
  }

  /** Rename, retire or restore (R4, R5). Retiring stops every iPad tagging with it. */
  async patch(orgId: string, id: string, body: PatchSpecialEvent, actor: EventActor): Promise<SpecialEventResponse> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM Organization WHERE id = ${orgId} FOR UPDATE`;
      const event = await tx.specialEvent.findFirst({ where: { id, orgId } });
      if (!event) throw new NotFoundException('Special event not found');

      const name = body.name ?? event.name;
      const retired = body.retired ?? event.retiredAt !== null;
      if (!retired) {
        const taken = await tx.specialEvent.findFirst({ where: { orgId, name, retiredAt: null, id: { not: id } } });
        if (taken) {
          throw new ConflictException({ message: `There's already a current event called “${taken.name}”.`, code: 'name_taken' });
        }
      }

      await tx.specialEvent.update({
        where: { id },
        data: { name, retiredAt: retired ? (event.retiredAt ?? new Date()) : null },
      });
      if (retired && !event.retiredAt) {
        // The iPads hear of it on their next devices/me (R5); they keep their resort.
        await tx.device.updateMany({ where: { orgId, specialEventId: id }, data: { specialEventId: null } });
        await audit(tx, orgId, actor, 'time_clock.special_event.retired', id, { name });
      } else if (!retired && event.retiredAt) {
        await audit(tx, orgId, actor, 'time_clock.special_event.restored', id, { name });
      }
      if (name !== event.name) {
        // Entries carry the name (specialEventName): touch them so the walk re-sends them.
        await tx.timeEntry.updateMany({ where: { orgId, specialEventId: id }, data: { updatedAt: new Date() } });
        await audit(tx, orgId, actor, 'time_clock.special_event.renamed', id, { from: event.name, to: name });
      }
    });
    return this.get(orgId, id);
  }

  /**
   * That a tag names an event of this org. A retired one is still accepted, since the
   * clock-in was real (R5); `current` refuses it, for choosing one now.
   */
  async assertIn(orgId: string, id: string, opts: { current?: boolean } = {}): Promise<{ id: string; name: string }> {
    const event = await this.prisma.specialEvent.findFirst({
      where: { id, orgId, ...(opts.current ? { retiredAt: null } : {}) },
      select: { id: true, name: true },
    });
    if (!event) {
      throw new BadRequestException({
        message: opts.current ? 'That special event is retired or not one of this organization’s.' : 'That special event is not one of this organization’s.',
        code: 'unknown_special_event',
      });
    }
    return event;
  }

  /** The ids among these that name an event of this org, retired or not (intake, R5). */
  async known(orgId: string, ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await this.prisma.specialEvent.findMany({ where: { orgId, id: { in: ids } }, select: { id: true } });
    return new Set(rows.map((r) => r.id));
  }

  private async get(orgId: string, id: string): Promise<SpecialEventResponse> {
    const row = await this.prisma.specialEvent.findFirstOrThrow({ where: { id, orgId }, include: COUNT });
    return toResponse(row);
  }
}

function audit(
  tx: Prisma.TransactionClient,
  orgId: string,
  actor: EventActor,
  action: string,
  targetId: string,
  metadata: Prisma.InputJsonValue,
) {
  return tx.auditLog.create({
    data: { actorType: actor.actorType, actorId: actor.actorId, orgId, action, targetType: 'special_event', targetId, metadata },
  });
}

function toResponse(r: Row): SpecialEventResponse {
  return {
    id: r.id,
    name: r.name,
    retiredAt: r.retiredAt?.toISOString() ?? null,
    entryCount: r._count.timeEntries,
    updatedAt: r.updatedAt.toISOString(),
  };
}

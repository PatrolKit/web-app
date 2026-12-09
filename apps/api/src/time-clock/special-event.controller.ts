import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../common/guards/jwt-auth.guard';
import type { AuthenticatedDevice } from '../common/guards/device-auth.guard';
import { OrDeviceAuthGuard } from '../common/guards/or-device-auth.guard';
import { OrgContextGuard } from '../common/guards/org-context.guard';
import { ModuleEnabledGuard } from '../common/guards/module-enabled.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RequirePermissions } from '../common/decorators/require-permissions.decorator';
import { RequireDeviceRole } from '../common/decorators/require-device-role.decorator';
import { RequireModule } from '../common/decorators/require-module.decorator';
import { TIME_CLOCK_TABLET_ROLES } from '../contracts/devices.contracts';
import { CreateSpecialEventDto, PatchSpecialEventDto, SpecialEventListQueryDto } from '../contracts/time-clock.contracts';
import { SpecialEventService, type EventActor } from './special-event.service';

type Caller = Request & { user?: AuthenticatedUser; device?: AuthenticatedDevice };

const actorOf = (req: Caller): EventActor =>
  req.device ? { actorType: 'device', actorId: req.device.deviceId } : { actorType: 'user', actorId: req.user?.userId ?? null };

/**
 * Special events (Plan 62 §3.3). Staff list, create and manage them; a time clock iPad
 * lists and creates them (U3). A route that names no device role refuses devices.
 */
@Controller('orgs/:orgId/time-clock/special-events')
@UseGuards(OrDeviceAuthGuard, OrgContextGuard, ModuleEnabledGuard, PermissionsGuard)
@RequireModule('time_tracking')
export class SpecialEventController {
  constructor(private readonly events: SpecialEventService) {}

  @Get()
  @RequireDeviceRole(...TIME_CLOCK_TABLET_ROLES)
  @RequirePermissions('time_tracking:report')
  list(@Param('orgId') orgId: string, @Query() query: SpecialEventListQueryDto) {
    return this.events.list(orgId, query.retired === true);
  }

  @Post()
  @RequireDeviceRole(...TIME_CLOCK_TABLET_ROLES)
  @RequirePermissions('time_tracking:manage')
  create(@Param('orgId') orgId: string, @Body() body: CreateSpecialEventDto, @Req() req: Caller) {
    return this.events.create(orgId, body.name, actorOf(req));
  }

  @Patch(':eventId')
  @RequirePermissions('time_tracking:manage')
  patch(@Param('orgId') orgId: string, @Param('eventId') eventId: string, @Body() body: PatchSpecialEventDto, @Req() req: Caller) {
    return this.events.patch(orgId, eventId, body, actorOf(req));
  }
}

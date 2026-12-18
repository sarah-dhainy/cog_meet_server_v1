import type { Logger } from 'pino';
import type { MediaEngine } from '../media/media.engine.js';
import { isOverTime } from '../policy/policy.service.js';
import type { TenantStore } from '../tenants/tenants.store.js';
import { parseEngineRoomName } from './room-names.js';

/**
 * Closes rooms that have run past their plan's time limit, so a room someone
 * forgot to end cannot run all night. Runs every COGMEET_ROOM_SWEEP_SECONDS.
 */
export class RoomSweeper {
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly engine: MediaEngine,
    private readonly tenants: TenantStore,
    private readonly logger: Logger,
    private readonly onSwept: (tenant: string) => void = () => {},
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** One pass. Returns how many rooms were closed. */
  async sweep(): Promise<number> {
    let closed = 0;
    for (const room of await this.engine.listRooms()) {
      const parsed = parseEngineRoomName(room.name);
      const owner = parsed && this.tenants.findProject(parsed.tenant, parsed.project);
      if (!parsed || !owner) continue;
      if (!isOverTime(room.createdAt, owner.tenant.plan, this.now())) continue;
      if (await this.engine.deleteRoom(room.name)) {
        closed++;
        this.onSwept(parsed.tenant);
        this.logger.info(
          {
            event: 'room.max_duration_reached',
            tenant: parsed.tenant,
            project: parsed.project,
            room: parsed.room,
            context: { max_room_minutes: owner.tenant.plan.maxRoomMinutes },
          },
          'room closed at its time limit',
        );
      }
    }
    return closed;
  }

  start(intervalSeconds: number): void {
    this.timer = setInterval(() => {
      this.sweep().catch((err: unknown) =>
        this.logger.error(
          { event: 'exception.server_error', err, context: { job: 'room_sweeper' } },
          'room sweep failed',
        ),
      );
    }, intervalSeconds * 1000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}

import type { Executor } from "../db/client.ts";
import type { Clock } from "./clock.ts";

/**
 * Required by every domain operation. restaurantId comes from the bearer token
 * and nowhere else, which is what isolates one restaurant from another.
 */
export interface Context {
  readonly db: Executor;
  readonly clock: Clock;
  readonly restaurantId: string;
  /** Who is acting, recorded in history. */
  readonly actor: string;
  /** Set only while a confirmed proposal is being executed. */
  readonly proposalId?: string;
}

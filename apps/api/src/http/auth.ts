import { eq } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import type { Db } from "../db/client.ts";
import { apiTokens } from "../db/schema.ts";
import { sha256 } from "../domain/hash.ts";

/** The bearer token alone decides which restaurant a request may touch. */
export async function authenticate(
  db: Db,
  header: string | undefined,
): Promise<{ restaurantId: string; actor: string }> {
  const token = /^Bearer +(\S+)$/i.exec(header ?? "")?.[1];
  if (token) {
    const [row] = await db
      .select({ restaurantId: apiTokens.restaurantId, actor: apiTokens.label })
      .from(apiTokens)
      .where(eq(apiTokens.tokenHash, await sha256(token)));
    if (row) return row;
  }
  throw new HTTPException(401, { message: "A valid bearer token is required." });
}

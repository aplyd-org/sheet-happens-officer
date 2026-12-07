import { currentUser } from "@/lib/auth";
import { handle } from "@/lib/http";
import { getPlan } from "@/lib/plan";

type Ctx = { params: Promise<{ id: string }> };

// Timeline tab: the whole plan of one project, with its tasks and people.
export const GET = handle(async (_req: Request, ctx: Ctx) => Response.json(await getPlan(await currentUser(), (await ctx.params).id)));

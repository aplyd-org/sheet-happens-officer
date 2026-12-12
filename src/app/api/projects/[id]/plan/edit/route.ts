import { currentUser } from "@/lib/auth";
import { handle } from "@/lib/http";
import { checkPlanWrite, editPlan } from "@/lib/plan";

type Ctx = { params: Promise<{ id: string }> };

// Timeline tab: one change to the plan (the engine calls the screen made), replayed and saved; answers with the new plan.
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const me = await currentUser();
  const { id } = await ctx.params;
  await checkPlanWrite(me, id); // outsiders and Viewers are refused before the body is read (APL-2651)
  const body = await req.json().catch(() => null);
  return Response.json(await editPlan(me, id, body));
});

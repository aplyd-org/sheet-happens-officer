import { currentUser } from "@/lib/auth";
import { handle, parseBody } from "@/lib/http";
import { checkRecordWrite, setTaskPlan } from "@/lib/plan";
import { taskPlanUpdate } from "@/lib/plan-schemas";

type Ctx = { params: Promise<{ id: string }> };

// Put a task under a micro achievement (or take it out), and set its planned / actual hours.
export const PATCH = handle(async (req: Request, ctx: Ctx) => {
  const me = await currentUser();
  const { id } = await ctx.params;
  await checkRecordWrite(me, "task", id);
  return Response.json(await setTaskPlan(me, id, await parseBody(req, taskPlanUpdate)));
});

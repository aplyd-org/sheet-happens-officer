import { currentUser } from "@/lib/auth";
import { handle, parseBody } from "@/lib/http";
import { addMicroTask, checkRecordWrite } from "@/lib/plan";
import { microTaskCreate } from "@/lib/plan-schemas";

type Ctx = { params: Promise<{ id: string }> };

// A new project task, placed straight under this micro achievement.
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const me = await currentUser();
  const { id } = await ctx.params;
  await checkRecordWrite(me, "micro", id);
  return Response.json({ task: await addMicroTask(me, id, await parseBody(req, microTaskCreate)) }, { status: 201 });
});

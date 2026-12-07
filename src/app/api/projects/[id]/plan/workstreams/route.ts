import { currentUser } from "@/lib/auth";
import { handle, parseBody } from "@/lib/http";
import { addWorkstream, checkProjectWrite } from "@/lib/plan";
import { workstreamCreate } from "@/lib/plan-schemas";

type Ctx = { params: Promise<{ id: string }> };

export const POST = handle(async (req: Request, ctx: Ctx) => {
  const me = await currentUser();
  const { id } = await ctx.params;
  await checkProjectWrite(me, id);
  return Response.json({ workstream: await addWorkstream(me, id, await parseBody(req, workstreamCreate)) }, { status: 201 });
});

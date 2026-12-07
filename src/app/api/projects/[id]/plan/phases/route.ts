import { currentUser } from "@/lib/auth";
import { handle, parseBody } from "@/lib/http";
import { addPhase, checkProjectWrite } from "@/lib/plan";
import { phaseCreate } from "@/lib/plan-schemas";

type Ctx = { params: Promise<{ id: string }> };

export const POST = handle(async (req: Request, ctx: Ctx) => {
  const me = await currentUser();
  const { id } = await ctx.params;
  await checkProjectWrite(me, id);
  return Response.json({ phase: await addPhase(me, id, await parseBody(req, phaseCreate)) }, { status: 201 });
});

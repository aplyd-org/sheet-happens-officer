import { currentUser } from "@/lib/auth";
import { handle, parseBody } from "@/lib/http";
import { checkRecordWrite, removePhase, updatePhase } from "@/lib/plan";
import { phaseUpdate } from "@/lib/plan-schemas";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = handle(async (req: Request, ctx: Ctx) => {
  const me = await currentUser();
  const { id } = await ctx.params;
  await checkRecordWrite(me, "phase", id);
  await updatePhase(me, id, await parseBody(req, phaseUpdate));
  return Response.json({ status: "ok" });
});

export const DELETE = handle(async (_req: Request, ctx: Ctx) => {
  await removePhase(await currentUser(), (await ctx.params).id);
  return Response.json({ status: "ok" });
});

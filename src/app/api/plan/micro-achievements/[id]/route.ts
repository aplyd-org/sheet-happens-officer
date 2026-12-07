import { currentUser } from "@/lib/auth";
import { handle, parseBody } from "@/lib/http";
import { checkRecordWrite, removeMicro, updateMicro } from "@/lib/plan";
import { microUpdate } from "@/lib/plan-schemas";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = handle(async (req: Request, ctx: Ctx) => {
  const me = await currentUser();
  const { id } = await ctx.params;
  await checkRecordWrite(me, "micro", id);
  await updateMicro(me, id, await parseBody(req, microUpdate));
  return Response.json({ status: "ok" });
});

export const DELETE = handle(async (_req: Request, ctx: Ctx) => {
  await removeMicro(await currentUser(), (await ctx.params).id);
  return Response.json({ status: "ok" });
});

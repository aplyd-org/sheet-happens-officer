import { currentUser } from "@/lib/auth";
import { handle, parseBody } from "@/lib/http";
import { checkRecordWrite, removeDeliverable, updateDeliverable } from "@/lib/plan";
import { deliverableUpdate } from "@/lib/plan-schemas";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = handle(async (req: Request, ctx: Ctx) => {
  const me = await currentUser();
  const { id } = await ctx.params;
  await checkRecordWrite(me, "deliverable", id);
  await updateDeliverable(me, id, await parseBody(req, deliverableUpdate));
  return Response.json({ status: "ok" });
});

export const DELETE = handle(async (_req: Request, ctx: Ctx) => {
  await removeDeliverable(await currentUser(), (await ctx.params).id);
  return Response.json({ status: "ok" });
});

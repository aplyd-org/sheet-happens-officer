import { currentUser } from "@/lib/auth";
import { handle, parseBody } from "@/lib/http";
import { checkRecordWrite, removeWorkstream, updateWorkstream } from "@/lib/plan";
import { workstreamUpdate } from "@/lib/plan-schemas";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = handle(async (req: Request, ctx: Ctx) => {
  const me = await currentUser();
  const { id } = await ctx.params;
  await checkRecordWrite(me, "workstream", id);
  await updateWorkstream(me, id, await parseBody(req, workstreamUpdate));
  return Response.json({ status: "ok" });
});

export const DELETE = handle(async (_req: Request, ctx: Ctx) => {
  await removeWorkstream(await currentUser(), (await ctx.params).id);
  return Response.json({ status: "ok" });
});
